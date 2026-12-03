/**
 * Read tools, group 1 (task 4.3): projects, tasks, stories, epics and sprints.
 * Catalogue rows R1–R11 (0.6). Kanvaro checks every permission; these tools only choose the
 * route, translate the input names and declare the fields returned.
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { PRIORITIES, date, includeOf, kanvaroId, label, personId, resolvePerson, search, withSections } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'
import {
  BACKLOG_ITEM, EPIC, PROJECT, PROJECT_DETAIL, SPRINT, SPRINT_DETAIL, STORY, TASK, TASK_DETAIL,
  itemWith, listOf,
} from './shapes.js'

const PROJECT_STATUSES = ['draft', 'planning', 'active', 'on_hold', 'completed', 'cancelled'] as const
const TASK_TYPES = ['bug', 'feature', 'improvement', 'task', 'subtask'] as const
const ITEM_STATUSES = ['backlog', 'todo', 'inprogress', 'done', 'cancelled'] as const // stories and epics
const SPRINT_STATUSES = ['draft', 'planning', 'planned', 'active', 'completed', 'cancelled'] as const

// --- Projects ---------------------------------------------------------------------------

const projectsList = defineTool({
  name: 'projects_list',
  title: 'List projects',
  description: descriptionOf('projects_list'),
  kind: 'read',
  paged: true,
  input: {
    search: search().optional(),
    status: z.enum(PROJECT_STATUSES).optional(),
    priority: z.enum(PRIORITIES).optional(),
  },
  filter: listOf(PROJECT),
  run: (i, ctx) => ctx.kanvaro.get('/api/projects', { query: { search: i.search, status: i.status, priority: i.priority }, paging: ctx.paging }),
})

const PROJECT_SECTIONS = [
  'team', 'insights', 'statuses', 'task_categories', 'versions', 'attachments',
  'working_calendar', 'working_days', 'member_capacity', 'standup_settings',
] as const

const projectGet = defineTool({
  name: 'project_get',
  title: 'Get a project',
  description: descriptionOf('project_get'),
  kind: 'read',
  input: {
    id: kanvaroId(),
    include: includeOf(PROJECT_SECTIONS),
    from: date().optional().describe('For working_days: first day (YYYY-MM-DD).'),
    to: date().optional().describe('For working_days: last day (YYYY-MM-DD).'),
    asOf: date().optional().describe('For member_capacity: the day to report (YYYY-MM-DD).'),
  },
  filter: itemWith(PROJECT_DETAIL),
  target: i => `project:${i.id}`,
  run: (i, ctx) => {
    const p = (...rest: string[]) => apiPath('projects', i.id, ...rest)
    return withSections(ctx, p(), {
      team: { path: p('team') },
      insights: { path: p('insights') },
      statuses: { path: p('statuses') },
      task_categories: { path: p('task-categories') },
      versions: { path: p('versions') },
      attachments: { path: p('attachments') },
      working_calendar: { path: p('working-calendar') },
      working_days: { path: p('working-calendar', 'working-days'), opts: { query: { from: i.from, to: i.to } } },
      member_capacity: { path: p('member-capacity'), opts: { query: { asOf: i.asOf } } },
      standup_settings: { path: p('standup-settings') },
    }, i.include)
  },
})

const projectTasks = defineTool({
  name: 'project_tasks',
  title: 'All tasks of a project',
  description: descriptionOf('project_tasks'),
  kind: 'read',
  input: { id: kanvaroId() },
  filter: { data: TASK },
  target: i => `project:${i.id}`,
  run: (i, ctx) => ctx.kanvaro.get(apiPath('projects', i.id, 'tasks')),
})

// --- Tasks ------------------------------------------------------------------------------

/** Filters the backlog view accepts (Kanvaro's backlog route takes no others). */
const BACKLOG_FILTERS = new Set(['view', 'projectId', 'status', 'priority', 'assigneeId', 'createdById', 'createdFrom', 'createdTo', 'search'])

const TASK_FILTERS = {
  view: z.enum(['all', 'backlog']).optional().describe('"backlog": the backlog (tasks, stories and epics not yet in a sprint). Default "all".'),
  projectId: kanvaroId().optional(),
  sprintId: kanvaroId().optional(),
  storyId: kanvaroId().optional(),
  status: label().optional().describe('A status key, e.g. todo, in_progress, review, testing, done (projects can add their own).'),
  excludeStatus: label().optional(),
  priority: z.enum(PRIORITIES).optional(),
  type: z.enum(TASK_TYPES).optional(),
  category: label().optional(),
  assigneeId: personId().optional().describe('A user id, or "me".'),
  createdById: personId().optional().describe('A user id, or "me".'),
  dueFrom: date().optional(),
  dueTo: date().optional(),
  createdFrom: date().optional(),
  createdTo: date().optional(),
  search: search().optional(),
}

type TaskFilters = z.infer<z.ZodObject<typeof TASK_FILTERS>>

const tasksList = defineTool({
  name: 'tasks_list',
  title: 'List tasks',
  description: descriptionOf('tasks_list'),
  kind: 'read',
  paged: true,
  input: TASK_FILTERS,
  filter: listOf(BACKLOG_ITEM), // tasks, plus the backlog's stories and epics
  target: i => (i.projectId ? `project:${i.projectId}` : undefined),
  run: (i, ctx) => (i.view === 'backlog' ? backlog(i, ctx) : allTasks(i, ctx)),
})

function allTasks(i: TaskFilters, ctx: ToolContext) {
  return ctx.kanvaro.get('/api/tasks', {
    query: {
      project: i.projectId, sprint: i.sprintId, story: i.storyId,
      status: i.status, excludeStatus: i.excludeStatus,
      priority: i.priority, type: i.type, category: i.category,
      assignedTo: resolvePerson(i.assigneeId, ctx), createdBy: resolvePerson(i.createdById, ctx),
      dueDateFrom: i.dueFrom, dueDateTo: i.dueTo,
      createdAtFrom: i.createdFrom, createdAtTo: i.createdTo,
      search: i.search,
    },
    paging: ctx.paging,
  })
}

function backlog(i: TaskFilters, ctx: ToolContext) {
  const unsupported = Object.entries(i).filter(([k, v]) => v !== undefined && !BACKLOG_FILTERS.has(k)).map(([k]) => k)
  if (unsupported.length > 0) {
    throw new ToolInputError(`The backlog view can't filter by ${unsupported.join(', ')}. It takes projectId, status, priority, assigneeId, createdById, createdFrom, createdTo and search.`)
  }
  return ctx.kanvaro.get('/api/backlog', {
    query: {
      project: i.projectId, status: i.status, priority: i.priority,
      assignedTo: resolvePerson(i.assigneeId, ctx), createdBy: resolvePerson(i.createdById, ctx),
      createdAtFrom: i.createdFrom, createdAtTo: i.createdTo,
      search: i.search,
    },
    paging: ctx.paging,
  })
}

const taskGet = defineTool({
  name: 'task_get',
  title: 'Get a task',
  description: descriptionOf('task_get'),
  kind: 'read',
  input: {
    id: kanvaroId(),
    include: includeOf(['history', 'dependencies', 'attachments'] as const),
    cursor: z.string().max(64).optional().describe('For history: the nextCursor from the previous result, to get older entries.'),
  },
  filter: itemWith(TASK_DETAIL),
  target: i => `task:${i.id}`,
  run: (i, ctx) => {
    const p = (...rest: string[]) => apiPath('tasks', i.id, ...rest)
    return withSections(ctx, p(), {
      history: { path: p('activities'), opts: { query: { cursor: i.cursor, limit: 25 } } },
      dependencies: { path: p('dependencies') },
      attachments: { path: p('attachments') },
    }, i.include)
  },
})

// --- Stories and epics ------------------------------------------------------------------

const storiesList = defineTool({
  name: 'stories_list',
  title: 'List stories',
  description: descriptionOf('stories_list'),
  kind: 'read',
  paged: true,
  input: {
    projectId: kanvaroId().optional(),
    epicId: kanvaroId().optional(),
    sprintId: kanvaroId().optional(),
    status: z.enum(ITEM_STATUSES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    search: search().optional(),
  },
  filter: listOf(STORY),
  target: i => (i.projectId ? `project:${i.projectId}` : undefined),
  run: (i, ctx) => ctx.kanvaro.get('/api/stories', {
    query: { projectId: i.projectId, epicId: i.epicId, sprintId: i.sprintId, status: i.status, priority: i.priority, search: i.search },
    paging: ctx.paging,
  }),
})

const storyGet = defineTool({
  name: 'story_get',
  title: 'Get a story',
  description: descriptionOf('story_get'),
  kind: 'read',
  input: { id: kanvaroId(), include: includeOf(['attachments'] as const) },
  filter: itemWith(STORY),
  target: i => `story:${i.id}`,
  run: (i, ctx) => withSections(ctx, apiPath('stories', i.id), { attachments: { path: apiPath('stories', i.id, 'attachments') } }, i.include),
})

const epicsList = defineTool({
  name: 'epics_list',
  title: 'List epics',
  description: descriptionOf('epics_list'),
  kind: 'read',
  paged: true,
  input: {
    projectId: kanvaroId().optional(),
    status: z.enum(ITEM_STATUSES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    search: search().optional(),
  },
  filter: listOf(EPIC),
  target: i => (i.projectId ? `project:${i.projectId}` : undefined),
  run: (i, ctx) => ctx.kanvaro.get('/api/epics', {
    query: { project: i.projectId, status: i.status, priority: i.priority, search: i.search },
    paging: ctx.paging,
  }),
})

const epicGet = defineTool({
  name: 'epic_get',
  title: 'Get an epic',
  description: descriptionOf('epic_get'),
  kind: 'read',
  input: { id: kanvaroId(), include: includeOf(['attachments'] as const) },
  filter: itemWith(EPIC),
  target: i => `epic:${i.id}`,
  run: (i, ctx) => withSections(ctx, apiPath('epics', i.id), { attachments: { path: apiPath('epics', i.id, 'attachments') } }, i.include),
})

// --- Sprints ----------------------------------------------------------------------------

const sprintsList = defineTool({
  name: 'sprints_list',
  title: 'List sprints',
  description: descriptionOf('sprints_list'),
  kind: 'read',
  paged: true,
  input: {
    projectId: kanvaroId().optional(),
    status: z.enum(SPRINT_STATUSES).optional(),
    search: search().optional(),
  },
  filter: listOf(SPRINT),
  target: i => (i.projectId ? `project:${i.projectId}` : undefined),
  run: (i, ctx) => ctx.kanvaro.get('/api/sprints', {
    query: { project: i.projectId, status: i.status, search: i.search },
    paging: ctx.paging,
  }),
})

const sprintGet = defineTool({
  name: 'sprint_get',
  title: 'Get a sprint',
  description: descriptionOf('sprint_get'),
  kind: 'read',
  input: {
    id: kanvaroId(),
    include: includeOf(['analytics', 'planning_session', 'planning_checklist', 'standups', 'poker_sessions', 'attachments'] as const),
  },
  filter: itemWith(SPRINT_DETAIL),
  target: i => `sprint:${i.id}`,
  run: (i, ctx) => {
    const p = (...rest: string[]) => apiPath('sprints', i.id, ...rest)
    return withSections(ctx, p(), {
      analytics: { path: p('analytics') },
      planning_session: { path: p('planning-session') },
      planning_checklist: { path: p('planning-session', 'checklist') },
      standups: { path: p('standups') },
      poker_sessions: { path: p('poker-sessions') },
      attachments: { path: p('attachments') },
    }, i.include)
  },
})

export const workTools: readonly Tool[] = [
  projectsList, projectGet, projectTasks,
  tasksList, taskGet,
  storiesList, storyGet, epicsList, epicGet,
  sprintsList, sprintGet,
]
