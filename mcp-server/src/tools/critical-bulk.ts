/**
 * Critical write tools, group A (task 5b): changing many tasks at once. Catalogue row C2.
 *   update_many   the same change to up to 50 tasks
 *   create_many   up to 50 tasks in one project
 *   reorder       the order of tasks in one column (status) of a project
 *
 * Every call needs the user's confirmation in the client (decision D5, define.ts); the summary
 * lists what will change.
 *
 * Security: Kanvaro's own bulk routes are never called (finding F25):
 * - `POST tasks/bulk` sets whatever object it is sent on every task (project, creator, rates,
 *   other people's comments…), and its `delete` action deletes with only `task:update`, for any
 *   project (tested: a tester deleted a task of a project they are not on).
 * - `POST tasks/bulk-create` takes assignees as sent (rates included) and checks no membership.
 * - `POST tasks/sync` applies the request as a Mongo update (operators included).
 * Instead each task goes through Kanvaro's single-task create or update, with its field list and
 * checks, one after another, with the same fields as task_create and task_update. Reorder uses
 * Kanvaro's reorder route (positions only), after the server's own access check. CSV import is not
 * offered: the AI can read a CSV and use create_many.
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { actionFields, date, kanvaroId, label, needsChange, personId, unwrap } from './inputs.js'
import { KanvaroError, apiPath } from '../kanvaro/client.js'
import { requireAccess } from './access.js'
import { canSeeProject, taskBody, taskFields } from './work-writes.js'

const MAX_TASKS = 50

type Item = Record<string, unknown>
const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const taskName = (t: Item) => [text(t.displayId), `"${text(t.title) || 'untitled'}"`].filter(Boolean).join(' ')
const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && '_id' in v ? String(v._id) : '')
/** "A, B, C and 7 more" */
const listOf = (names: string[], show = 5) => (names.length <= show ? names.join(', ') : `${names.slice(0, show).join(', ')} and ${names.length - show} more`)
const unique = (ids: readonly string[]) => new Set(ids).size === ids.length

/** The changes update_many may make to every task (a subset of task_update). */
const CHANGES = z.object({
  status: label().optional().describe('A status of the project, e.g. done.'),
  priority: taskFields.priority,
  dueDate: date().optional(),
  assigneeIds: z.array(personId()).max(20).optional().describe('Replaces the assignees: user ids, or "me".'),
  labels: taskFields.labels,
  isBillable: z.boolean().optional(),
}).strict()

/** One task for create_many (the fields of task_create, without the project). */
const NEW_TASK = z.object({
  title: z.string().trim().min(1).max(300),
  category: label().describe('A task category of the project.'),
  ...taskFields,
}).strict()

/** "you and 2 others", "3 people", "nobody" */
function people(ids: readonly string[]): string {
  const me = ids.includes('me')
  const others = ids.filter(x => x !== 'me').length
  const rest = others === 0 ? '' : me ? `${others} other${others === 1 ? '' : 's'}` : `${others} ${others === 1 ? 'person' : 'people'}`
  return [me ? 'you' : '', rest].filter(Boolean).join(' and ') || 'nobody'
}

/** "status to "done", priority to high" */
function describeChanges(c: z.infer<typeof CHANGES>): string {
  const parts = [
    c.status !== undefined && `status to "${c.status}"`,
    c.priority !== undefined && `priority to ${c.priority}`,
    c.dueDate !== undefined && `due date to ${c.dueDate}`,
    c.assigneeIds !== undefined && `assignees to ${people(c.assigneeIds)}`,
    c.labels !== undefined && `labels to ${c.labels.length ? c.labels.join(', ') : 'none'}`,
    c.isBillable !== undefined && (c.isBillable ? 'billable' : 'not billable'),
  ].filter(Boolean)
  return parts.join(', ')
}

/** Reads each task as the user: one they can't see is "not found" (and nothing is changed). */
async function readTasks(ctx: ToolContext, ids: readonly string[]): Promise<Item[]> {
  const tasks: Item[] = []
  for (const id of ids) tasks.push(unwrap(await ctx.kanvaro.get(apiPath('tasks', id))) as Item)
  return tasks
}

/** The categories of a project, by key and by title (Kanvaro takes either). */
async function categoriesOf(ctx: ToolContext, projectId: string): Promise<Set<string>> {
  const list = unwrap(await ctx.kanvaro.get(apiPath('projects', projectId, 'task-categories'))) as Item[]
  return new Set((Array.isArray(list) ? list : []).flatMap(c => [text(c.key), text(c.title)]).filter(Boolean))
}

const errorText = (err: unknown) => (err instanceof KanvaroError || err instanceof ToolInputError ? err.message : 'failed')

interface BulkInput {
  action: 'update_many' | 'create_many' | 'reorder'
  taskIds?: string[]
  changes?: z.infer<typeof CHANGES>
  projectId?: string
  tasks?: z.infer<typeof NEW_TASK>[]
  status?: string
  orderedTaskIds?: string[]
}

const FIELDS: Record<BulkInput['action'], string[]> = {
  update_many: ['taskIds', 'changes'],
  create_many: ['projectId', 'tasks'],
  reorder: ['projectId', 'status', 'orderedTaskIds'],
}

/**
 * The tasks with each one after the listed tasks it depends on. Kanvaro moves a task's dependents
 * when its due date moves later, so a blocker changed after its dependent would push the dependent
 * past the date just set.
 */
function blockersFirst(tasks: readonly Item[]): string[] {
  const ids = tasks.map(t => idOf(t))
  const listed = new Set(ids)
  const after = new Map(tasks.map(t => [idOf(t), (Array.isArray(t.dependencies) ? t.dependencies : []).map(idOf).filter(d => listed.has(d))] as const))
  const order: string[] = []
  const seen = new Set<string>()
  const visit = (id: string) => {
    if (seen.has(id)) return // also ends a dependency loop
    seen.add(id)
    for (const d of after.get(id) ?? []) visit(d)
    order.push(id)
  }
  ids.forEach(visit)
  return order
}

const SHIFT_NOTE = ' Kanvaro also moves the tasks that depend on any of these (and theirs) by as many days as that task\'s due date moves later, including tasks not listed here.'

/** Checks the input and access, reads what will change, and says what will happen. */
async function plan(i: BulkInput, ctx: ToolContext): Promise<string> {
  return (await planned(i, ctx)).summary
}

async function planned(i: BulkInput, ctx: ToolContext): Promise<{ summary: string; order?: string[] }> {
  actionFields(i as unknown as Record<string, unknown>, FIELDS[i.action], FIELDS[i.action])
  switch (i.action) {
    case 'update_many': {
      if (!unique(i.taskIds!)) throw new ToolInputError('Each task may appear only once in taskIds.')
      const what = describeChanges(i.changes!)
      if (!what) throw new ToolInputError('Give at least one field to change.')
      const tasks = await readTasks(ctx, i.taskIds!)
      return {
        summary: `Change ${tasks.length} task${tasks.length === 1 ? '' : 's'} (${listOf(tasks.map(taskName))}): set ${what}. Kanvaro checks each task; any it refuses stay as they are.${i.changes!.dueDate !== undefined ? SHIFT_NOTE : ''}`,
        order: blockersFirst(tasks),
      }
    }
    case 'create_many': {
      await canSeeProject(ctx, i.projectId!)
      // Kanvaro's task create doesn't check membership (F17): the server does.
      await requireAccess(ctx, i.projectId!, 'task:create')
      const known = await categoriesOf(ctx, i.projectId!)
      const unknown = [...new Set(i.tasks!.map(t => t.category).filter(c => !known.has(c)))]
      if (unknown.length) throw new ToolInputError(`Not a category of this project: ${unknown.join(', ')} (project_get include task_categories).`)
      const project = unwrap(await ctx.kanvaro.get(apiPath('projects', i.projectId!))) as Item
      return { summary: `Create ${i.tasks!.length} task${i.tasks!.length === 1 ? '' : 's'} in project "${text(project.name)}": ${listOf(i.tasks!.map(t => `"${t.title}"`))}.` }
    }
    case 'reorder': {
      if (!unique(i.orderedTaskIds!)) throw new ToolInputError('Each task may appear only once in orderedTaskIds.')
      await requireAccess(ctx, i.projectId!, 'task:update')
      const page = unwrap(await ctx.kanvaro.get('/api/tasks', { query: { project: i.projectId, status: i.status }, paging: { page: 1, limit: 100 } })) as Item[]
      const byId = new Map((Array.isArray(page) ? page : []).map(t => [String(t._id), t]))
      const missing = i.orderedTaskIds!.filter(id => !byId.has(id))
      if (missing.length) throw new ToolInputError(`These tasks are not in the "${i.status!}" column of this project: ${missing.join(', ')}.`)
      return { summary: `Reorder ${i.orderedTaskIds!.length} tasks in the "${i.status!}" column, in this order: ${listOf(i.orderedTaskIds!.map(id => taskName(byId.get(id)!)), 10)}.` }
    }
  }
}

const tasksBulk = defineTool({
  name: 'tasks_bulk',
  title: 'Change many tasks',
  description: descriptionOf('tasks_bulk'),
  kind: 'critical',
  input: {
    action: z.enum(['update_many', 'create_many', 'reorder']),
    taskIds: z.array(kanvaroId()).min(1).max(MAX_TASKS).optional().describe(`update_many: the tasks (at most ${MAX_TASKS}).`),
    changes: CHANGES.optional().describe('update_many: the change for every task.'),
    projectId: kanvaroId().optional().describe('create_many, reorder.'),
    tasks: z.array(NEW_TASK).min(1).max(MAX_TASKS).optional().describe(`create_many: the new tasks (at most ${MAX_TASKS}).`),
    status: label().optional().describe('reorder: the column (status key) whose tasks are reordered.'),
    orderedTaskIds: z.array(kanvaroId()).min(1).max(100).optional().describe('reorder: the tasks of that column, top first.'),
  },
  filter: {
    updated: true, created: { _id: true, displayId: true, title: true }, failed: true, reordered: true,
  },
  target: i => (i.projectId ? `project:${i.projectId}` : i.taskIds?.length === 1 ? `task:${i.taskIds[0]}` : `tasks:${i.taskIds?.length ?? 0}`),
  preview: plan,
  run: async (i, ctx) => {
    const { order } = await planned(i, ctx) // again, just before changing anything
    const failed: { id?: string; title?: string; error: string }[] = []
    if (i.action === 'update_many') {
      const body = needsChange(taskBody(i.changes!, ctx))
      const updated: string[] = []
      for (const id of order ?? i.taskIds!) {
        try {
          await ctx.kanvaro.put(apiPath('tasks', id), { body })
          updated.push(id)
        } catch (err) {
          failed.push({ id, error: errorText(err) })
        }
      }
      if (!updated.length) throw new ToolInputError(`No task was changed. ${failed[0]?.error ?? ''}`.trim())
      return { updated, failed }
    }
    if (i.action === 'create_many') {
      const created: unknown[] = []
      for (const t of i.tasks!) {
        try {
          created.push(unwrap(await ctx.kanvaro.post('/api/tasks', { body: { project: i.projectId, ...taskBody(t, ctx) } })))
        } catch (err) {
          failed.push({ title: t.title, error: errorText(err) })
        }
      }
      if (!created.length) throw new ToolInputError(`No task was created. ${failed[0]?.error ?? ''}`.trim())
      return { created, failed }
    }
    await ctx.kanvaro.post('/api/tasks/reorder', { body: { projectId: i.projectId, status: i.status, orderedTaskIds: i.orderedTaskIds } })
    return { reordered: i.orderedTaskIds!.length }
  },
})

export const criticalBulkTools: readonly Tool[] = [tasksBulk]
