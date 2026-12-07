/**
 * Critical write tools, group A (task 5b): deleting things. Catalogue row C1:
 *   work items      task, story, epic, sprint, comment, task link (dependency)
 *   project setup   status, category, version, calendar day (working-calendar override)
 *   ceremonies      sprint event, stand-up allocation
 *   testing         test case, test plan, test cases in a plan, test suite, test execution
 *   other           help article, notification
 *
 * Every call needs the user's confirmation in the client (decision D5, define.ts): the first
 * round only reads what would go and shows the user; Kanvaro deletes for good (no bin).
 *
 * Security, on top of Kanvaro's own checks:
 * - What would be deleted is read as the user first, so something they can't see is "not found".
 * - The server checks project access and the permission (`requireAccess`) wherever Kanvaro
 *   checks too little: task delete checks `task:delete` organisation-wide (F22); statuses check
 *   nothing, versions only membership, sprint events a "view" permission (F18); test items the
 *   role alone (F21).
 * - The same reads and checks run again just before the delete, in case anything changed.
 * - Help articles: the slug is checked here (Kanvaro builds a file path from it, F20).
 * Not offered: deleting a project (Kanvaro leaves its tasks, sprints and stories pointing at
 * nothing), attachments (Kanvaro deletes by position in a list, which can shift), and templates
 * (no permission check yet, F12).
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { kanvaroId, unwrap } from './inputs.js'
import type { CallOptions } from './define.js'
import { KanvaroError, apiPath } from '../kanvaro/client.js'
import { projectOf, requireAccess } from './access.js'
import { standupVersion } from './ceremony-writes.js'

const TYPES = [
  'task', 'story', 'epic', 'sprint', 'comment', 'dependency',
  'status', 'category', 'version', 'calendar_day',
  'sprint_event', 'allocation',
  'test_case', 'test_plan', 'test_plan_cases', 'test_suite', 'test_execution',
  'article', 'notification',
] as const
type ItemType = (typeof TYPES)[number]

interface Input {
  type: ItemType
  id?: string
  slug?: string
  commentId?: string
  targetTaskId?: string
  relationship?: 'blocked_by' | 'blocking'
  key?: string
  moveToKey?: string
  versionId?: string
  overrideId?: string
  allocationId?: string
  testCaseIds?: string[]
}

type Item = Record<string, unknown>
type Request = { method: 'DELETE' | 'POST'; path: string; opts?: CallOptions }

/**
 * One type: the fields it takes (all required unless listed in `optional`), and `check`, which
 * reads what would go as the user, checks access, and returns the summary and the request that
 * deletes it.
 */
interface DeleteSpec {
  fields: (keyof Input)[]
  optional?: (keyof Input)[]
  check: (i: Input, ctx: ToolContext) => Promise<{ summary: string; request: Request }>
}

const FOREVER = 'This cannot be undone.'
const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const quoted = (v: unknown) => `"${text(v) || 'untitled'}"`
const label = (i: Item) => [text(i.displayId), quoted(i.title ?? i.name)].filter(Boolean).join(' ')
const inProject = (i: Item) => (i.project && typeof i.project === 'object' && 'name' in i.project ? ` in ${text(i.project.name)}` : '')
const plain = (html: unknown, max = 80) => {
  const t = text(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}
const personName = (p: unknown) => (p && typeof p === 'object' ? [text((p as Item).firstName), text((p as Item).lastName)].filter(Boolean).join(' ') : '') || 'someone'
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const day = (v: unknown) => text(v).slice(0, 10)

/** Reads one item as the user (Kanvaro's `{ success, data }` or the item itself). */
const read = async (ctx: ToolContext, ...path: string[]) => unwrap(await ctx.kanvaro.get(apiPath(...path))) as Item
/** Reads the project as the user, checks access and the permissions, and returns it. */
async function project(ctx: ToolContext, id: string, ...permissions: string[]): Promise<Item> {
  const p = await read(ctx, 'projects', id)
  await requireAccess(ctx, id, ...permissions)
  return p
}
/** How many tasks of a project match (Kanvaro's list total). */
async function countTasks(ctx: ToolContext, projectId: string, filter: Record<string, string>): Promise<number> {
  const r = await ctx.kanvaro.get<{ pagination?: { total?: unknown } }>('/api/tasks', { query: { project: projectId, ...filter }, paging: { page: 1, limit: 1 } })
  return typeof r.pagination?.total === 'number' ? r.pagination.total : 0
}
/** The first object in `v` (at any depth) whose `_id` or `id` is `id`. */
function findById(v: unknown, id: string, depth = 0): Item | undefined {
  if (!v || typeof v !== 'object' || depth > 6) return undefined
  if (!Array.isArray(v) && (String((v as Item)._id) === id || (v as Item).id === id)) return v as Item
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const found = findById(x, id, depth + 1)
    if (found) return found
  }
  return undefined
}
const del = (path: string, opts?: CallOptions): Request => ({ method: 'DELETE', path, ...(opts ? { opts } : {}) })

/** Work items and test items: read, check access (and a permission), delete by id. */
function byId(route: string, what: string, permission?: string, extra = ''): DeleteSpec {
  return {
    fields: ['id'],
    check: async (i, ctx) => {
      const item = await read(ctx, route, i.id!)
      await requireAccess(ctx, projectOf(item), ...(permission ? [permission] : []))
      return { summary: `Delete ${what} ${label(item)}${inProject(item)}.${extra} ${FOREVER}`, request: del(apiPath(route, i.id!)) }
    },
  }
}

const DELETE: Record<ItemType, DeleteSpec> = {
  task: {
    fields: ['id'],
    check: async (i, ctx) => {
      const item = await read(ctx, 'tasks', i.id!)
      await requireAccess(ctx, projectOf(item), 'task:delete')
      const comments = Array.isArray(item.comments) ? item.comments.length : 0
      return { summary: `Delete task ${label(item)}${inProject(item)}${comments ? `, with its ${plural(comments, 'comment')}` : ''}. ${FOREVER}`, request: del(apiPath('tasks', i.id!)) }
    },
  },
  // Kanvaro also lets the creator delete a story or an epic, so only project access is checked here.
  story: byId('stories', 'story', undefined, ' Its tasks are not deleted.'),
  epic: byId('epics', 'epic', undefined, ' Its tasks are not deleted.'),
  sprint: {
    fields: ['id'],
    check: async (i, ctx) => {
      const item = await read(ctx, 'sprints', i.id!)
      await requireAccess(ctx, projectOf(item), 'sprint:delete')
      const dates = [day(item.startDate), day(item.endDate)].filter(Boolean).join(' to ')
      return { summary: `Delete sprint ${label(item)}${inProject(item)} (${text(item.status) || 'unknown status'}${dates ? `, ${dates}` : ''}). Its tasks are not deleted. ${FOREVER}`, request: del(apiPath('sprints', i.id!)) }
    },
  },
  comment: {
    fields: ['id', 'commentId'],
    check: async (i, ctx) => {
      const item = await read(ctx, 'tasks', i.id!)
      await requireAccess(ctx, projectOf(item))
      const c = (Array.isArray(item.comments) ? (item.comments as Item[]) : []).find(x => String(x._id) === i.commentId)
      if (!c) throw new ToolInputError('That comment is not on this task.')
      return { summary: `Delete the comment by ${personName(c.author)} on task ${label(item)}: "${plain(c.content)}". ${FOREVER}`, request: del(apiPath('tasks', i.id!, 'comments'), { body: { commentId: i.commentId } }) }
    },
  },
  dependency: {
    fields: ['id', 'targetTaskId', 'relationship'],
    check: async (i, ctx) => {
      if (i.targetTaskId === i.id) throw new ToolInputError('A task cannot depend on itself.')
      const item = await read(ctx, 'tasks', i.id!)
      await requireAccess(ctx, projectOf(item))
      const other = await read(ctx, 'tasks', i.targetTaskId!)
      const how = i.relationship === 'blocked_by' ? 'is blocked by' : 'blocks'
      return { summary: `Remove the link: task ${label(item)} ${how} ${label(other)}.`, request: del(apiPath('tasks', i.id!, 'dependencies'), { body: { targetTaskId: i.targetTaskId, relationship: i.relationship } }) }
    },
  },
  status: {
    fields: ['id', 'key'],
    check: async (i, ctx) => {
      const p = await project(ctx, i.id!, 'project:update')
      const statuses = unwrap(await ctx.kanvaro.get(apiPath('projects', i.id!, 'statuses'))) as Item[]
      const s = (Array.isArray(statuses) ? statuses : []).find(x => x.key === i.key)
      if (!s) throw new ToolInputError('That status is not in this project (project_get include statuses).')
      const n = await countTasks(ctx, i.id!, { status: i.key! })
      return { summary: `Delete status ${quoted(s.title)} from project ${quoted(p.name)}.${n ? ` Its ${plural(n, 'task')} move to To do.` : ''} ${FOREVER}`, request: del(apiPath('projects', i.id!, 'statuses'), { query: { key: i.key } }) }
    },
  },
  category: {
    fields: ['id', 'key'],
    optional: ['moveToKey'],
    check: async (i, ctx) => {
      const p = await project(ctx, i.id!, 'project:update')
      const list = unwrap(await ctx.kanvaro.get(apiPath('projects', i.id!, 'task-categories'))) as Item[]
      const categories = Array.isArray(list) ? list : []
      const c = categories.find(x => x.key === i.key)
      if (!c) throw new ToolInputError('That category is not in this project (project_get include task_categories).')
      const to = i.moveToKey ? categories.find(x => x.key === i.moveToKey && x.key !== i.key) : undefined
      if (i.moveToKey && !to) throw new ToolInputError('moveToKey must be another category of this project.')
      const n = await countTasks(ctx, i.id!, { category: i.key! })
      const tasks = n ? ` Its ${plural(n, 'task')} ${to ? `move to ${quoted(to.title)}` : 'lose their category'}.` : ''
      const body = to ? { key: i.key, action: 'migrate', targetKey: i.moveToKey } : { key: i.key, action: 'unassign' }
      return { summary: `Delete category ${quoted(c.title)} from project ${quoted(p.name)}.${tasks} ${FOREVER}`, request: del(apiPath('projects', i.id!, 'task-categories'), { body }) }
    },
  },
  version: {
    fields: ['id', 'versionId'],
    check: async (i, ctx) => {
      // Kanvaro lets any member delete a version; the server asks for project:update (F18).
      const p = await project(ctx, i.id!, 'project:update')
      const v = (Array.isArray(p.versions) ? (p.versions as Item[]) : []).find(x => String(x._id) === i.versionId)
      if (!v) throw new ToolInputError('That version is not in this project (project_get include versions).')
      return { summary: `Delete version ${text(v.version)} ${quoted(v.name)} from project ${quoted(p.name)}. ${FOREVER}`, request: del(apiPath('projects', i.id!, 'versions', i.versionId!)) }
    },
  },
  calendar_day: {
    fields: ['id', 'overrideId'],
    check: async (i, ctx) => {
      const p = await project(ctx, i.id!, 'standup:configure')
      const cal = unwrap(await ctx.kanvaro.get(apiPath('projects', i.id!, 'working-calendar'))) as Item
      const o = findById((cal.calendar as Item | undefined)?.overrides, i.overrideId!)
      if (!o) throw new ToolInputError('That day is not in this project\'s working calendar (project_get include working_calendar).')
      return { summary: `Remove ${quoted(o.name)} (${day(o.date)}, ${text(o.effect).replace(/_/g, ' ')}) from project ${quoted(p.name)}'s working calendar. Stand-ups on that day may change. ${FOREVER}`, request: del(apiPath('projects', i.id!, 'working-calendar', 'overrides', i.overrideId!)) }
    },
  },
  sprint_event: {
    fields: ['id'],
    check: async (i, ctx) => {
      const path = apiPath('sprint-events', 'view-sprint-event', i.id!)
      const e = await read(ctx, 'sprint-events', 'view-sprint-event', i.id!)
      // Kanvaro checks only `sprint_event:view`, which team members hold for every project (F18).
      await requireAccess(ctx, projectOf(e), 'sprint_event:view')
      return { summary: `Delete the ${text(e.eventType).replace(/_/g, ' ') || 'sprint'} event ${quoted(e.title)}${inProject(e)} on ${day(e.scheduledDate)}. ${FOREVER}`, request: del(path) }
    },
  },
  allocation: {
    fields: ['id', 'allocationId'],
    check: async (i, ctx) => {
      const version = await standupVersion(ctx, i.id!)
      const board = unwrap(await ctx.kanvaro.get(apiPath('standups', i.id!, 'allocations')))
      const a = findById(board, i.allocationId!)
      if (!a) throw new ToolInputError('That allocation is not in this stand-up (standup_get include allocations).')
      const minutes = typeof a.plannedMinutes === 'number' ? ` (${a.plannedMinutes} minutes)` : ''
      const task = a.task && typeof a.task === 'object' ? ` on task ${label(a.task as Item)}` : ''
      return { summary: `Remove ${personName(a.member)}'s allocation${task}${minutes} from this stand-up. ${FOREVER}`, request: del(apiPath('standups', i.id!, 'allocations', i.allocationId!), { standupVersion: version }) }
    },
  },
  test_case: byId('test-cases', 'test case', 'test_case:delete'),
  test_plan: byId('test-plans', 'test plan', 'test_plan:delete', ' Its test cases are not deleted.'),
  test_suite: byId('test-suites', 'test suite', 'test_suite:delete', ' Its test cases are not deleted.'),
  // Kanvaro deletes a test result with the update permission.
  test_execution: {
    fields: ['id'],
    check: async (i, ctx) => {
      const e = await read(ctx, 'test-executions', i.id!)
      await requireAccess(ctx, projectOf(e), 'test_execution:update')
      const tc = e.testCase && typeof e.testCase === 'object' ? ` of test case ${label(e.testCase as Item)}` : ''
      return { summary: `Delete the ${text(e.status) || 'recorded'} test result${tc}${day(e.executedAt) ? ` from ${day(e.executedAt)}` : ''}. ${FOREVER}`, request: del(apiPath('test-executions', i.id!)) }
    },
  },
  test_plan_cases: {
    fields: ['id', 'testCaseIds'],
    check: async (i, ctx) => {
      const plan = await read(ctx, 'test-plans', i.id!)
      await requireAccess(ctx, projectOf(plan), 'test_plan:manage')
      return { summary: `Take ${plural(i.testCaseIds!.length, 'test case')} out of test plan ${label(plan)}${inProject(plan)}. The test cases themselves stay.`, request: del(apiPath('test-plans', i.id!, 'test-cases'), { body: { testCaseIds: i.testCaseIds } }) }
    },
  },
  article: {
    fields: ['slug'],
    check: async (i, ctx) => {
      const doc = (await ctx.kanvaro.get<Item | null>('/api/docs', { query: { action: 'doc', slug: i.slug } })) ?? undefined
      if (!doc || typeof doc !== 'object') {
        throw new ToolInputError('No help article with that slug. Kanvaro refreshes its list of articles every 5 minutes, so one created just now may not show yet.')
      }
      return { summary: `Delete the help article ${quoted(doc.title)} (${i.slug!}). ${FOREVER}`, request: del(apiPath('docs', 'admin', i.slug!)) }
    },
  },
  notification: {
    fields: ['id'],
    check: async (i, ctx) => {
      const r = unwrap(await ctx.kanvaro.get('/api/notifications', { query: { limit: 100, offset: 0 } })) as { notifications?: Item[] }
      const n = (r.notifications ?? []).find(x => String(x._id) === i.id)
      if (!n) throw new KanvaroError('not_found')
      return { summary: `Delete your notification ${quoted(n.title)}. ${FOREVER}`, request: { method: 'POST', path: '/api/notifications', opts: { body: { action: 'delete', notificationId: i.id } } } }
    },
  },
}

const INPUT_FIELDS: (keyof Input)[] = ['id', 'slug', 'commentId', 'targetTaskId', 'relationship', 'key', 'moveToKey', 'versionId', 'overrideId', 'allocationId', 'testCaseIds']

/** Each type takes only its own fields, and needs all of them except the optional ones. */
function checkFields(i: Input): DeleteSpec {
  const spec = DELETE[i.type]
  const extra = INPUT_FIELDS.filter(k => i[k] !== undefined && !spec.fields.includes(k) && !spec.optional?.includes(k))
  if (extra.length) throw new ToolInputError(`${i.type} does not take: ${extra.join(', ')}.`)
  const missing = spec.fields.filter(k => i[k] === undefined)
  if (missing.length) throw new ToolInputError(`${i.type} needs: ${missing.join(', ')}.`)
  return spec
}

const deleteItem = defineTool({
  name: 'delete_item',
  title: 'Delete an item',
  description: descriptionOf('delete_item'),
  kind: 'critical',
  input: {
    type: z.enum(TYPES),
    id: kanvaroId().optional().describe('The item; for a comment, link or allocation its task or stand-up; for setup items the project; for test_plan_cases the plan.'),
    slug: z.string().regex(/^[a-z0-9-]{1,100}$/, 'must be lowercase letters, numbers and hyphens').optional().describe('article: its slug.'),
    commentId: kanvaroId().optional(),
    targetTaskId: kanvaroId().optional().describe('dependency: the other task of the link.'),
    relationship: z.enum(['blocked_by', 'blocking']).optional().describe('dependency: as it was linked (task_link).'),
    key: z.string().regex(/^[a-z0-9_-]{1,60}$/, 'must be a status or category key').optional().describe('status or category: its key.'),
    moveToKey: z.string().regex(/^[a-z0-9_-]{1,60}$/, 'must be a category key').optional().describe('category: move its tasks to this category (default: they lose their category).'),
    versionId: kanvaroId().optional(),
    overrideId: kanvaroId().optional().describe('calendar_day: the day in the working calendar.'),
    allocationId: kanvaroId().optional(),
    testCaseIds: z.array(kanvaroId()).min(1).max(200).optional().describe('test_plan_cases: the cases to take out.'),
  },
  filter: { deleted: true },
  target: i => `${i.type}:${i.id ?? i.slug ?? ''}`,
  preview: async (i, ctx) => (await checkFields(i).check(i, ctx)).summary,
  run: async (i, ctx) => {
    // Read and check again just before deleting, in case anything changed since the summary.
    const { request } = await checkFields(i).check(i, ctx)
    if (request.method === 'POST') await ctx.kanvaro.post(request.path, request.opts)
    else await ctx.kanvaro.delete(request.path, request.opts)
    return { deleted: { type: i.type, ...(i.id ? { id: i.id } : {}), ...(i.slug ? { slug: i.slug } : {}) } }
  },
})

export const criticalWorkTools: readonly Tool[] = [deleteItem]
