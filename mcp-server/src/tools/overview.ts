/**
 * Read tools, group 3 (task 4.3): dashboard, activity, calendar, notifications and reports.
 * Catalogue rows R17–R21 (0.6). Kanvaro checks every permission (reports need REPORTING_VIEW);
 * these tools choose the route and declare the fields.
 *
 * Money: the dashboard's time "cost" figures come from the user's rate, so they are dropped.
 * Only the budget and burn-rate reports keep budget and rate figures.
 */
import { z } from 'zod'
import type { Tool } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { date, kanvaroId, label, personId, resolvePerson, search, unwrap } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'
import type { Fields } from './shapes.js'
import { PROJECT, PROJECT_REF, TASK } from './shapes.js'

// --- Dashboard --------------------------------------------------------------------------

const DURATION = { duration: true } as const

const dashboard = defineTool({
  name: 'dashboard',
  title: 'My dashboard',
  description: descriptionOf('dashboard'),
  kind: 'read',
  input: {},
  filter: {
    stats: true,
    changes: true,
    recentProjects: { ...PROJECT, tasksCompleted: true, totalTasks: true, hoursTracked: true },
    recentTasks: TASK,
    teamActivity: { id: true, type: true, action: true, target: true, project: true, user: 'user', timestamp: true, status: true, duration: true },
    // Durations only: Kanvaro's "cost" here is the user's own time × rate.
    timeStats: { today: DURATION, week: DURATION, month: DURATION, totalDuration: true },
  },
  run: (_i, ctx) => ctx.kanvaro.get('/api/dashboard').then(unwrap),
})

// --- Activity ---------------------------------------------------------------------------

const ACTIVITY: Fields = {
  id: true, action: true, entityType: true, entityId: true, entityName: true,
  projectId: true, projectName: true, user: 'user', timestamp: true,
}

const activityList = defineTool({
  name: 'activity_list',
  title: 'Recent activity',
  description: descriptionOf('activity_list'),
  kind: 'read',
  paged: true,
  input: {
    projectId: kanvaroId().optional(),
    memberId: personId().optional().describe('Only changes by this person (a user id, or "me").'),
    entityType: label().optional().describe('Kind of item, e.g. task, project, sprint, time_entry, standup.'),
    action: label().optional().describe('e.g. task_created, task_status_changed, time_entry_saved.'),
    dateRange: z.enum(['today', 'week', 'month']).optional().describe('today, the last 7 days, or the last month.'),
    search: search().optional().describe('Text in the item or project name.'),
  },
  filter: { data: ACTIVITY, pagination: true },
  target: i => (i.projectId ? `project:${i.projectId}` : undefined),
  run: async (i, ctx) => {
    const body = await ctx.kanvaro.get<{ activities?: unknown; pagination?: unknown }>('/api/activity', {
      query: { project: i.projectId, user: resolvePerson(i.memberId, ctx), entityType: i.entityType, action: i.action, dateRange: i.dateRange, search: i.search },
      paging: ctx.paging,
    })
    return { data: body.activities ?? [], pagination: body.pagination }
  },
})

// --- Calendar ---------------------------------------------------------------------------

const CALENDAR_ENTRY: Fields = {
  _id: true, title: true, description: true, type: true, status: true, priority: true,
  startDate: true, endDate: true, project: PROJECT_REF,
  assignedTo: { user: 'user' }, createdBy: 'user', labels: true, createdAt: true, updatedAt: true,
}

const calendar = defineTool({
  name: 'calendar',
  title: 'Calendar',
  description: descriptionOf('calendar'),
  kind: 'read',
  input: {
    from: date().optional().describe('First day (YYYY-MM-DD).'),
    to: date().optional().describe('Last day (YYYY-MM-DD).'),
    type: z.enum(['task', 'sprint']).optional().describe('Only task due dates, or only sprints.'),
  },
  filter: { data: CALENDAR_ENTRY },
  run: async (i, ctx) => {
    if (i.from && i.to && i.from > i.to) throw new ToolInputError('from must be on or before to.')
    const body = await ctx.kanvaro.get('/api/calendar', { query: { startDate: i.from, endDate: i.to, type: i.type } })
    return { data: unwrap(body) }
  },
})

// --- Notifications ----------------------------------------------------------------------

const NOTIFICATION_TYPES = [
  'task', 'project', 'team', 'system', 'budget', 'deadline', 'reminder', 'invitation',
  'time_tracking', 'sprint_event', 'standup',
] as const

const NOTIFICATION: Fields = {
  _id: true, type: true, title: true, message: true, isRead: true, readAt: true, createdAt: true,
  // Not `metadata`: free-form, and invitation notifications can carry links meant for one person.
  data: { entityType: true, entityId: true, action: true, priority: true, projectName: true, url: true },
}

const notificationsList = defineTool({
  name: 'notifications_list',
  title: 'My notifications',
  description: descriptionOf('notifications_list'),
  kind: 'read',
  paged: true,
  input: {
    unreadOnly: z.boolean().optional(),
    type: z.enum(NOTIFICATION_TYPES).optional(),
  },
  filter: { notifications: NOTIFICATION, total: true, unreadCount: true, page: true, limit: true },
  run: async (i, ctx) => {
    const { page, limit } = ctx.paging
    const body = await ctx.kanvaro.get('/api/notifications', {
      query: { unreadOnly: i.unreadOnly ? 'true' : undefined, type: i.type, limit, offset: (page - 1) * limit },
    })
    return { ...(unwrap(body) as object), page, limit }
  },
})

// --- Reports ----------------------------------------------------------------------------
//
// Not offered yet (finding F15): Kanvaro's `reports/projects`, `reports/team` and
// `reports/financial` don't check project membership, and every role holds REPORTING_VIEW
// and FINANCIAL_READ, so a viewer gets every project's figures. Add them once Kanvaro scopes
// them to the caller's projects. (The team report lists members as user records with `stats`
// added: move `stats` next to the person before filtering, or the filter drops it.)

/** Project reports: GET /api/reports?type=… (Kanvaro's names on the right). */
const PROJECT_REPORTS = {
  overview: 'overview', budget: 'budget', burn_rate: 'burn-rate',
  velocity: 'velocity', sprint: 'sprint', team_performance: 'team-performance',
} as const
const REPORTS = ['overview', 'budget', 'burn_rate', 'velocity', 'sprint', 'team_performance', 'gantt'] as const

/** Reports about money: they keep budget and rate figures (Kanvaro checks the permission). */
const MONEY_REPORTS = new Set<string>(['budget', 'burn_rate'])

const reports = defineTool({
  name: 'reports',
  title: 'Reports',
  description: descriptionOf('reports'),
  kind: 'read',
  input: {
    report: z.enum(REPORTS).describe('overview, budget, burn_rate, velocity, sprint, team_performance or gantt.'),
    projectId: kanvaroId().optional().describe('Needed for every report except gantt.'),
    sprintId: kanvaroId().optional().describe('gantt only.'),
    assigneeId: personId().optional().describe('gantt only: a user id, or "me".'),
    from: date().optional(),
    to: date().optional(),
  },
  filter: true,
  allowRates: i => MONEY_REPORTS.has(i.report),
  target: i => (i.projectId ? `project:${i.projectId}` : undefined),
  run: async (i, ctx) => {
    if (i.from && i.to && i.from > i.to) throw new ToolInputError('from must be on or before to.')
    const dates = { startDate: i.from, endDate: i.to }
    if (i.report === 'gantt') {
      return ctx.kanvaro.get('/api/reports/gantt', { query: { projectId: i.projectId, sprintId: i.sprintId, assigneeId: resolvePerson(i.assigneeId, ctx), ...dates } })
    }
    if (i.sprintId || i.assigneeId) throw new ToolInputError('sprintId and assigneeId are for the gantt report only.')
    if (!i.projectId) throw new ToolInputError(`The ${i.report} report needs a projectId.`)
    // Kanvaro's report route checks the permission but not project membership (F15), so the
    // project is read first: someone who can't see it gets "not found", as everywhere else.
    await ctx.kanvaro.get(apiPath('projects', i.projectId))
    return ctx.kanvaro.get('/api/reports', { query: { projectId: i.projectId, type: PROJECT_REPORTS[i.report], ...dates } })
  },
})

export const overviewTools: readonly Tool[] = [dashboard, activityList, calendar, notificationsList, reports]
