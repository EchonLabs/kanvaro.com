/**
 * Everyday write tools, group C (task 5a): test management, help articles, notifications and
 * your own time. Catalogue rows W16–W19 (0.6).
 *
 * Security, on top of the shared write rules (each part or action sends only its own fields):
 * - Test management: Kanvaro grants these from the role alone, and QA engineers and testers hold
 *   them for every project (F21). The server first checks project access and the permission
 *   (`requireAccess`); for an update it reads the item to learn its project. Test cases join a
 *   plan only through `test-plans/{id}/test-cases`, which checks they are from the same project.
 *   Not offered: attachments, custom fields, and bug creation (Kanvaro's route always fails).
 * - Help articles: the slug is checked here (`^[a-z0-9-]+$`), because Kanvaro builds a file path
 *   from it without checking on update (F20). Only public articles: Kanvaro's "internal" ones
 *   are readable by anyone, signed in or not (F24), and a new one must say it is public and have
 *   a summary (Kanvaro hides articles without one). Templates are not written until F12 is fixed.
 * - Time: always your own (decision D11). Kanvaro computes the duration from start and end
 *   (`duration` and rates are never sent, F19); times are checked here (start before end, not in
 *   the future, at most 24 hours); only entries no one has approved or rejected can be edited; a
 *   task must be in the project (read as you first).
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { PRIORITIES, actionFields, date, given, kanvaroId, needsChange, personId, resolvePerson, saved, text, unwrap } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'
import { projectOf, requireAccess } from './access.js'
import type { Fields } from './shapes.js'
import { PROJECT_REF, TITLE_REF } from './shapes.js'

const tags = () => z.array(text(40)).max(20)

// --- W16 testing_save ---------------------------------------------------------------------

type Part = 'test_suite' | 'test_case' | 'test_plan' | 'test_execution'

/** For each part: its route, permissions, and the fields a create or an update takes. */
const TESTING: Record<Part, { route: string; create: string; update: string; createFields: string[]; required: string[]; updateFields: string[] }> = {
  test_suite: {
    route: 'test-suites', create: 'test_suite:create', update: 'test_suite:update',
    createFields: ['projectId', 'name', 'description', 'parentSuiteId', 'tags'], required: ['projectId', 'name'],
    updateFields: ['name', 'description', 'parentSuiteId', 'tags', 'isActive'],
  },
  test_case: {
    route: 'test-cases', create: 'test_case:create', update: 'test_case:update',
    createFields: ['projectId', 'testSuiteId', 'title', 'description', 'preconditions', 'steps', 'expectedResult', 'testData', 'priority', 'category', 'automationStatus', 'requirements', 'estimatedMinutes', 'tags'],
    required: ['projectId', 'testSuiteId', 'title', 'description'],
    updateFields: ['testSuiteId', 'title', 'description', 'preconditions', 'steps', 'expectedResult', 'testData', 'priority', 'category', 'automationStatus', 'requirements', 'estimatedMinutes', 'tags', 'isActive'],
  },
  test_plan: {
    route: 'test-plans', create: 'test_plan:create', update: 'test_plan:update',
    createFields: ['projectId', 'name', 'description', 'version', 'assigneeId', 'startDate', 'endDate', 'tags'], required: ['projectId', 'name'],
    updateFields: ['name', 'description', 'version', 'assigneeId', 'status', 'startDate', 'endDate', 'tags', 'isActive', 'addTestCaseIds'],
  },
  test_execution: {
    route: 'test-executions', create: 'test_execution:create', update: 'test_execution:update',
    createFields: ['testCaseId', 'testPlanId', 'result', 'actualResult', 'comments', 'executionMinutes', 'environment', 'version'], required: ['testCaseId', 'result'],
    updateFields: ['result', 'actualResult', 'comments', 'executionMinutes', 'environment', 'version'],
  },
}

const testingSave = defineTool({
  name: 'testing_save',
  title: 'Create or update test items',
  description: descriptionOf('testing_save'),
  kind: 'write',
  input: {
    part: z.enum(['test_suite', 'test_case', 'test_plan', 'test_execution']),
    id: kanvaroId().optional().describe('Update this item. Leave out to create one.'),
    projectId: kanvaroId().optional().describe('To create a suite, case or plan.'),
    name: text(200).optional().describe('Suite or plan name.'),
    title: text(300).optional().describe('Test case title.'),
    description: text(5000).optional(),
    parentSuiteId: kanvaroId().optional(),
    testSuiteId: kanvaroId().optional().describe('The suite a test case is in (same project).'),
    preconditions: text(5000).optional(),
    steps: z.array(z.object({ step: text(2000), expectedResult: text(2000) }).strict()).max(100).optional(),
    expectedResult: text(5000).optional(),
    testData: text(5000).optional(),
    priority: z.enum(PRIORITIES).optional(),
    category: z.enum(['functional', 'integration', 'regression', 'performance', 'security', 'usability', 'compatibility']).optional(),
    automationStatus: z.enum(['not_automated', 'automated', 'semi_automated', 'deprecated']).optional(),
    requirements: z.array(text(200)).max(50).optional(),
    estimatedMinutes: z.number().int().min(1).max(10_000).optional(),
    version: text(40).optional().describe('Plan or execution: the version tested.'),
    assigneeId: personId().optional().describe('Plan: who owns it.'),
    status: z.enum(['draft', 'active', 'completed', 'cancelled']).optional().describe('Plan update only.'),
    startDate: date().optional(),
    endDate: date().optional(),
    addTestCaseIds: z.array(kanvaroId()).min(1).max(200).optional().describe('Plan update: add these test cases (same project).'),
    testCaseId: kanvaroId().optional().describe('Execution: the case that was run.'),
    testPlanId: kanvaroId().optional().describe('Execution: the plan it was run for.'),
    result: z.enum(['passed', 'failed', 'blocked', 'skipped', 'not_executed']).optional().describe('Execution result.'),
    actualResult: text(5000).optional(),
    comments: text(5000).optional(),
    executionMinutes: z.number().int().min(0).max(10_000).optional(),
    environment: text(100).optional(),
    isActive: z.boolean().optional().describe('Update only.'),
    tags: tags().optional(),
  },
  filter: { data: true },
  target: i => (i.id ? `${i.part}:${i.id}` : i.projectId ? `project:${i.projectId}` : i.testCaseId ? `test_case:${i.testCaseId}` : undefined),
  run: async (i, ctx) => {
    const t = TESTING[i.part]
    if (i.startDate && i.endDate && i.startDate > i.endDate) throw new ToolInputError('startDate must be on or before endDate.')
    const fields = testingBody(i, ctx)
    if (!i.id) {
      actionFields({ ...i, action: `${i.part} create`, part: undefined }, t.createFields, t.required)
      // An execution's project is its test case's (read as you).
      const project = i.part === 'test_execution' ? projectOf(await ctx.kanvaro.get(apiPath('test-cases', i.testCaseId!))) : i.projectId!
      await requireAccess(ctx, project, t.create)
      return saved(await ctx.kanvaro.post(`/api/${t.route}`, { body: given({ ...fields, projectId: i.projectId, testCaseId: i.testCaseId, testPlanId: i.testPlanId }) }))
    }
    actionFields({ ...i, action: `${i.part} update`, part: undefined }, t.updateFields)
    const path = apiPath(t.route, i.id)
    const project = projectOf(await ctx.kanvaro.get(path))
    if (i.addTestCaseIds) {
      if (Object.keys(fields).length) throw new ToolInputError('Adding test cases is its own call: give only id and addTestCaseIds.')
      await requireAccess(ctx, project, 'test_plan:manage')
      return saved(await ctx.kanvaro.post(apiPath('test-plans', i.id, 'test-cases'), { body: { testCaseIds: i.addTestCaseIds } }))
    }
    const body = needsChange(fields)
    await requireAccess(ctx, project, t.update)
    return saved(await ctx.kanvaro.put(path, { body }))
  },
})

/** The editable fields, in Kanvaro's names (shared by create and update; each part takes its own). */
function testingBody(i: Record<string, unknown> & { assigneeId?: string }, ctx: ToolContext): Record<string, unknown> {
  return given({
    name: i.name, title: i.title, description: i.description, parentSuiteId: i.parentSuiteId, testSuiteId: i.testSuiteId,
    preconditions: i.preconditions, steps: i.steps, expectedResult: i.expectedResult, testData: i.testData,
    priority: i.priority, category: i.category, automationStatus: i.automationStatus, requirements: i.requirements,
    estimatedExecutionTime: i.estimatedMinutes, version: i.version, assignedTo: resolvePerson(i.assigneeId, ctx),
    status: i.part === 'test_execution' ? i.result : i.status, startDate: i.startDate, endDate: i.endDate,
    actualResult: i.actualResult, comments: i.comments, executionTime: i.executionMinutes, environment: i.environment,
    isActive: i.isActive, tags: i.tags,
  })
}

// --- W17 docs_save ------------------------------------------------------------------------

const AUDIENCES = ['admin', 'project_manager', 'team_member', 'client', 'viewer', 'self_host_admin'] as const

const docsSave = defineTool({
  name: 'docs_save',
  title: 'Write a help article',
  description: descriptionOf('docs_save'),
  kind: 'write',
  input: {
    action: z.enum(['create', 'update']),
    slug: z.string().regex(/^[a-z0-9-]{1,100}$/, 'must be lowercase letters, numbers and hyphens'),
    title: text(200).describe('Kanvaro needs it on every update too: give the current title to keep it.'),
    summary: text(500).optional().describe('Needed to create: Kanvaro does not show articles without one.'),
    content: z.string().max(100_000).optional().describe('Markdown.'),
    // Kanvaro's "internal" articles are readable by anyone, signed in or not (F24), so only
    // public ones are written here, and the caller must say so.
    visibility: z.literal('public').optional().describe('Needed to create: "public". Articles are visible to anyone, without signing in.'),
    audiences: z.array(z.enum(AUDIENCES)).max(AUDIENCES.length).optional(),
    category: z.enum(['concepts', 'how-to', 'tutorial', 'reference', 'operations', 'self-hosting']).optional(),
    order: z.number().int().min(1).max(10_000).optional(),
  },
  filter: { data: true },
  target: i => `doc:${i.slug}`,
  run: async ({ action, slug, ...fields }, ctx) => {
    if (action === 'create') {
      if (!fields.visibility) throw new ToolInputError('To create, confirm it is public (visibility: "public"): articles are visible to anyone, without signing in.')
      if (!fields.summary) throw new ToolInputError('To create, give a summary: Kanvaro does not show articles without one.')
      return { data: unwrapArticle(await ctx.kanvaro.post('/api/docs/admin', { body: given({ slug, ...fields }) })) }
    }
    return { data: unwrapArticle(await ctx.kanvaro.put(apiPath('docs', 'admin', slug), { body: given(fields) })) }
  },
})

const unwrapArticle = (body: unknown) => (body && typeof body === 'object' && 'article' in body ? body.article : unwrap(body))

// --- W18 notifications_mark ---------------------------------------------------------------

const notificationsMark = defineTool({
  name: 'notifications_mark',
  title: 'Mark notifications read',
  description: descriptionOf('notifications_mark'),
  kind: 'write',
  input: {
    action: z.enum(['read', 'read_all']),
    notificationId: kanvaroId().optional().describe('For read.'),
  },
  filter: { data: true },
  target: i => (i.notificationId ? `notification:${i.notificationId}` : 'notifications'),
  run: async (i, ctx) => {
    if ((i.action === 'read') !== (i.notificationId !== undefined)) throw new ToolInputError('read needs a notificationId; read_all takes none.')
    const body = i.action === 'read' ? { action: 'markAsRead', notificationId: i.notificationId } : { action: 'markAllRead' }
    const r = await ctx.kanvaro.post<{ success?: unknown }>('/api/notifications', { body })
    // Kanvaro answers success: false when nothing changed (already read, or not yours).
    return { data: { changed: r.success === true } }
  },
})

// --- W19 time_log -------------------------------------------------------------------------

export const TIME_ENTRY: Fields = {
  _id: true, description: true, startTime: true, endTime: true, duration: true, isBillable: true, status: true,
  category: true, tags: true, notes: true, isApproved: true, isReject: true, approvedBy: 'user', approvedAt: true,
  project: PROJECT_REF, task: TITLE_REF, user: 'user', createdAt: true, updatedAt: true,
}

const TIME = {
  log: { fields: ['projectId', 'taskId', 'start', 'end', 'description', 'isBillable', 'category', 'tags', 'notes'], required: ['projectId', 'start', 'end', 'description'] },
  edit: { fields: ['id', 'start', 'end', 'description', 'isBillable', 'category', 'tags', 'notes'], required: ['id'] },
  start_timer: { fields: ['projectId', 'taskId', 'description', 'isBillable', 'category', 'tags'], required: ['projectId'] },
  pause: { fields: [], required: [] },
  resume: { fields: [], required: [] },
  stop: { fields: ['description', 'category', 'tags'], required: [] },
} as const

const MAX_ENTRY_MS = 24 * 3_600_000
const CLOCK_SKEW_MS = 5 * 60_000

const timeLog = defineTool({
  name: 'time_log',
  title: 'Log your time',
  description: descriptionOf('time_log'),
  kind: 'write',
  input: {
    action: z.enum(['log', 'edit', 'start_timer', 'pause', 'resume', 'stop']),
    id: kanvaroId().optional().describe('edit: your time entry.'),
    projectId: kanvaroId().optional(),
    taskId: kanvaroId().optional().describe('A task of that project.'),
    start: z.iso.datetime({ offset: true }).optional().describe('When the work started, e.g. 2026-12-01T09:00:00+05:30.'),
    end: z.iso.datetime({ offset: true }).optional().describe('When it ended. Kanvaro works out the duration.'),
    description: text(1000).optional(),
    isBillable: z.boolean().optional(),
    category: text(60).optional(),
    tags: tags().optional(),
    notes: text(2000).optional(),
  },
  filter: { data: TIME_ENTRY, timer: true },
  target: i => (i.id ? `time_entry:${i.id}` : i.projectId ? `project:${i.projectId}` : 'timer'),
  run: async (i, ctx) => {
    const a = TIME[i.action]
    actionFields(i, a.fields, a.required)
    // `actionFields` lets `id` through for every action; only edit takes one.
    if (i.id && i.action !== 'edit') throw new ToolInputError(`${i.action} does not take: id.`)
    const extras = { description: i.description, isBillable: i.isBillable, category: i.category, tags: i.tags }
    switch (i.action) {
      case 'log': {
        checkTimes(new Date(i.start!), new Date(i.end!))
        await taskInProject(ctx, i.taskId, i.projectId!)
        const r = await ctx.kanvaro.post<{ timeEntry?: unknown }>('/api/time-tracking/entries', {
          bodyUserId: ctx.userId,
          body: given({ projectId: i.projectId, taskId: i.taskId, startTime: i.start, endTime: i.end, notes: i.notes, ...extras }),
        })
        return { data: r.timeEntry }
      }
      case 'edit': {
        const path = apiPath('time-tracking', 'entries', i.id!)
        const entry = (await ctx.kanvaro.get<{ timeEntry?: Record<string, unknown> }>(path)).timeEntry ?? {}
        if (idOf(entry.user) !== ctx.userId) throw new ToolInputError('You can change only your own time entries.')
        if (entry.approvedBy) throw new ToolInputError('This entry has been approved or rejected; ask your manager to change it.')
        const body = needsChange({ startTime: i.start, endTime: i.end, notes: i.notes, ...extras })
        const stored = (v: unknown) => (typeof v === 'string' ? v : '')
        if (i.start || i.end) checkTimes(new Date(i.start ?? stored(entry.startTime)), new Date(i.end ?? stored(entry.endTime)))
        const r = await ctx.kanvaro.put<{ timeEntry?: unknown }>(path, { body })
        return { data: r.timeEntry }
      }
      case 'start_timer': {
        await taskInProject(ctx, i.taskId, i.projectId!)
        const r = await ctx.kanvaro.post<{ activeTimer?: unknown }>('/api/time-tracking/timer', { body: given({ projectId: i.projectId, taskId: i.taskId, ...extras }) })
        return { timer: r.activeTimer }
      }
      case 'stop': {
        const r = await ctx.kanvaro.put<{ timeEntry?: unknown; activeTimer?: unknown }>('/api/time-tracking/timer', { body: given({ action: 'stop', description: i.description, category: i.category, tags: i.tags }) })
        return r.timeEntry ? { data: r.timeEntry } : { timer: r.activeTimer }
      }
      default: {
        const r = await ctx.kanvaro.put<{ activeTimer?: unknown }>('/api/time-tracking/timer', { body: { action: i.action } })
        return { timer: r.activeTimer }
      }
    }
  },
})

const idOf = (v: unknown): string => (typeof v === 'string' ? v : v && typeof v === 'object' && '_id' in v ? String(v._id) : '')

/** Start before end, not in the future, at most 24 hours. */
export function checkTimes(start: Date, end: Date): void {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new ToolInputError('Give both start and end times.')
  if (start >= end) throw new ToolInputError('start must be before end.')
  if (end.getTime() > Date.now() + CLOCK_SKEW_MS) throw new ToolInputError('Time cannot be logged in the future.')
  if (end.getTime() - start.getTime() > MAX_ENTRY_MS) throw new ToolInputError('One entry can be at most 24 hours.')
}

/** A task given with time must be one you can read, in that project (Kanvaro checks neither for the timer, F19). */
export async function taskInProject(ctx: ToolContext, taskId: string | undefined, projectId: string): Promise<void> {
  if (!taskId) return
  const task = await ctx.kanvaro.get(apiPath('tasks', taskId))
  if (projectOf(task) !== projectId) throw new ToolInputError('That task is not in this project.')
}

export const otherWriteTools: readonly Tool[] = [testingSave, docsSave, notificationsMark, timeLog]
