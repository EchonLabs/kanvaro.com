/**
 * Read tool for Phase 6, team overview: one tool, three views, built from Kanvaro's task list.
 *   by_person   open tasks grouped by who they are assigned to
 *   at_risk     overdue tasks, and tasks waiting on unfinished tasks (dependencies)
 *   progress    per project: done, open and overdue
 * Recent activity is activity_list; stand-up blockers are standup_get include blockers.
 *
 * Kanvaro's own permissions decide which tasks each user gets (admin, HR and project managers
 * see every project; QA their projects; everyone else the tasks they are on), so no role check
 * is copied here. Progress is counted from the tasks, not from `reports/projects`, which shows
 * every project to everyone (finding F15).
 *
 * The grouping is done here over paged task lists, at most 500 tasks per call (Kanvaro returns
 * the newest first); when there are more, the answer says so. "Finished" is done or cancelled,
 * as in Kanvaro's own overdue reminders; "overdue" is due before today (UTC).
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { kanvaroId, unwrap } from './inputs.js'
import { apiPath, KanvaroError } from '../kanvaro/client.js'
import { requireAccess } from './access.js'

type Item = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && '_id' in v ? String(v._id) : '')

const MAX_TASKS = 500
const PAGE = 100
/** Tasks listed per group; the rest are counted. */
const LISTED = 10
const FINISHED = ['done', 'cancelled']

const today = () => new Date().toISOString().slice(0, 10)
const dueOf = (t: Item) => str(t.dueDate).slice(0, 10)
const isFinished = (t: Item) => FINISHED.includes(str(t.status))
const isOverdue = (t: Item, day: string) => !isFinished(t) && dueOf(t) !== '' && dueOf(t) < day

/** Up to 500 tasks the user may see, newest first, and how many there are in all. */
async function sweep(ctx: ToolContext, query: Record<string, string | undefined>): Promise<{ tasks: Item[]; total: number }> {
  const tasks: Item[] = []
  let total = 0
  for (let page = 1; page <= MAX_TASKS / PAGE; page++) {
    const r = await ctx.kanvaro.get<{ data?: unknown; pagination?: { total?: unknown } }>('/api/tasks', { query, paging: { page, limit: PAGE } })
    const rows = Array.isArray(r.data) ? (r.data as Item[]) : []
    tasks.push(...rows)
    total = typeof r.pagination?.total === 'number' ? r.pagination.total : tasks.length
    if (page * PAGE >= total || rows.length === 0) break
  }
  return { tasks, total: Math.max(total, tasks.length) }
}

const cutNote = (counted: number, total: number) =>
  (total > counted ? `Counted the newest ${counted} of ${total} tasks; give a projectId for a smaller, complete set.` : undefined)

const personOf = (u: unknown) => {
  const p = (u && typeof u === 'object' ? u : {}) as Item
  return { id: idOf(u), name: [str(p.firstName), str(p.lastName)].filter(Boolean).join(' ') || 'someone' }
}
const assignees = (t: Item) => (Array.isArray(t.assignedTo) ? (t.assignedTo as Item[]) : []).map(a => personOf(a.user)).filter(p => p.id)

/** A task in a few fields. */
function brief(t: Item) {
  const project = t.project && typeof t.project === 'object' ? str((t.project as Item).name) : undefined
  return {
    id: idOf(t), displayId: str(t.displayId) || undefined, title: str(t.title), status: str(t.status), priority: str(t.priority) || undefined,
    dueDate: dueOf(t) || undefined, project, assignees: assignees(t).map(p => p.name),
  }
}

/** Soonest due first; no due date last. */
const byDue = (a: Item, b: Item) => (dueOf(a) || '9999').localeCompare(dueOf(b) || '9999')
const countBy = (tasks: Item[], key: (t: Item) => string) => tasks.reduce<Record<string, number>>((m, t) => ({ ...m, [key(t)]: (m[key(t)] ?? 0) + 1 }), {})

async function byPerson(ctx: ToolContext, projectId: string | undefined) {
  const day = today()
  const { tasks, total } = await sweep(ctx, { project: projectId, excludeStatus: FINISHED.join(',') })
  const groups = new Map<string, { person: { id: string; name: string }; tasks: Item[] }>()
  for (const t of tasks) {
    const people = assignees(t)
    for (const p of people.length ? people : [{ id: '', name: 'Unassigned' }]) {
      const g = groups.get(p.id) ?? { person: p, tasks: [] }
      g.tasks.push(t)
      groups.set(p.id, g)
    }
  }
  const people = [...groups.values()]
    .sort((a, b) => b.tasks.length - a.tasks.length)
    .map(g => ({
      person: g.person.id ? g.person : { name: g.person.name },
      open: g.tasks.length,
      overdue: g.tasks.filter(t => isOverdue(t, day)).length,
      byStatus: countBy(g.tasks, t => str(t.status)),
      tasks: [...g.tasks].sort(byDue).slice(0, LISTED).map(brief),
      more: Math.max(0, g.tasks.length - LISTED) || undefined,
    }))
  return { asOf: day, openTasks: tasks.length, people, note: cutNote(tasks.length, total) }
}

/** Ids of the tasks a task depends on; Kanvaro's list gives bare ids (it stopped filling them in). */
const depIds = (t: Item) => (Array.isArray(t.dependencies) ? t.dependencies.map(idOf).filter(Boolean) : [])
/** Dependencies looked up one by one, at most this many per call. */
const MAX_LOOKUPS = 25

/**
 * The unfinished tasks that open tasks wait on, by id. Found in the user's own open-task list
 * first; the rest (another project, or past the 500) are read as the user, so a task they can't
 * open is never shown.
 */
async function blockers(ctx: ToolContext, open: Item[]): Promise<Map<string, Item>> {
  const known = new Map(open.map(t => [idOf(t), t] as const))
  const found = new Map<string, Item>()
  const missing: string[] = []
  for (const id of new Set(open.flatMap(depIds))) {
    const t = known.get(id)
    if (t) found.set(id, t)
    else missing.push(id)
  }
  for (const id of missing.slice(0, MAX_LOOKUPS)) {
    try {
      const t = unwrap(await ctx.kanvaro.get(apiPath('tasks', id))) as Item
      if (t && typeof t === 'object' && !isFinished(t)) found.set(id, t)
    } catch (err) {
      if (!(err instanceof KanvaroError) || (err.kind !== 'forbidden' && err.kind !== 'not_found')) throw err
    }
  }
  return found
}

async function atRisk(ctx: ToolContext, projectId: string | undefined) {
  const day = today()
  const yesterday = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  const overdue = await sweep(ctx, { project: projectId, excludeStatus: FINISHED.join(','), dueDateTo: yesterday })
  const open = await sweep(ctx, { project: projectId, excludeStatus: FINISHED.join(',') })
  const late = overdue.tasks.filter(t => isOverdue(t, day)).sort(byDue)
  const daysLate = (t: Item) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${dueOf(t)}T00:00:00Z`)) / 86_400_000)
  const waitingOn = await blockers(ctx, open.tasks)
  const blocked = open.tasks
    .map(t => ({ t, waitingOn: depIds(t).map(id => waitingOn.get(id)).filter((d): d is Item => Boolean(d)) }))
    .filter(x => x.waitingOn.length)
  return {
    asOf: day,
    overdue: { count: late.length, tasks: late.slice(0, 50).map(t => ({ ...brief(t), daysLate: daysLate(t) })) },
    blocked: {
      count: blocked.length,
      tasks: blocked.slice(0, 50).map(x => ({ ...brief(x.t), waitingOn: x.waitingOn.map(d => ({ id: idOf(d), displayId: str(d.displayId) || undefined, title: str(d.title), status: str(d.status) })) })),
    },
    note: [cutNote(overdue.tasks.length, overdue.total), cutNote(open.tasks.length, open.total)].find(Boolean),
  }
}

async function progress(ctx: ToolContext, projectId: string | undefined) {
  const day = today()
  const { tasks, total } = await sweep(ctx, { project: projectId })
  const groups = new Map<string, { name: string; tasks: Item[] }>()
  for (const t of tasks) {
    const id = idOf(t.project)
    const g = groups.get(id) ?? { name: t.project && typeof t.project === 'object' ? str((t.project as Item).name) : '', tasks: [] }
    g.tasks.push(t)
    groups.set(id, g)
  }
  const projects = [...groups.entries()].map(([id, g]) => {
    const done = g.tasks.filter(t => str(t.status) === 'done').length
    const cancelled = g.tasks.filter(t => str(t.status) === 'cancelled').length
    const counted = g.tasks.length - cancelled
    return {
      project: { id, name: g.name },
      tasks: g.tasks.length, done, cancelled, open: counted - done,
      overdue: g.tasks.filter(t => isOverdue(t, day)).length,
      percentDone: counted ? Math.round((done / counted) * 100) : 0,
      byStatus: countBy(g.tasks, t => str(t.status)),
    }
  }).sort((a, b) => a.project.name.localeCompare(b.project.name))
  return { asOf: day, projects, note: cutNote(tasks.length, total) }
}

const teamOverview = defineTool({
  name: 'team_overview',
  title: 'Team overview',
  description: descriptionOf('team_overview'),
  kind: 'read',
  input: {
    view: z.enum(['by_person', 'at_risk', 'progress']).describe('by_person: open tasks per person. at_risk: overdue and blocked tasks. progress: done, open and overdue per project.'),
    projectId: kanvaroId().optional().describe('Only this project.'),
  },
  filter: true,
  target: i => (i.projectId ? `project:${i.projectId}` : undefined),
  run: async (i, ctx) => {
    // A project outside the user's projects is "not found" (the task list would just come back
    // empty). Kanvaro's own list of the user's projects, not its single-project read, which
    // refuses custom roles with view-all rights (F34).
    if (i.projectId) await requireAccess(ctx, i.projectId)
    return i.view === 'by_person' ? byPerson(ctx, i.projectId) : i.view === 'at_risk' ? atRisk(ctx, i.projectId) : progress(ctx, i.projectId)
  },
})

export const teamTools: readonly Tool[] = [teamOverview]
