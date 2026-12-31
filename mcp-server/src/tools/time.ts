/**
 * Read tool, group 6 (task 4.3): time tracking. Catalogue row R27, which waited for Kanvaro
 * fixes F2 (routes with no sign-in that trusted ?userId=) and F3 (cookie-only routes); PR #927
 * fixes both. Kanvaro decides whose time each role may see.
 *
 * Identity rule 4.4: entries and reports take `userId` in the query, which the Kanvaro client
 * only accepts from the server. So `memberId` there can only be "me" (sent as the server's own
 * identity); other people's time goes through the HR views, which take `employeeId`.
 * Costs come from rates, so they are dropped. Kanvaro's time cost report (reports/budget) is
 * a CSV download, so it is not offered.
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { date, kanvaroId, label, ownIdentity, personId, resolvePerson, search, unwrap } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'

const PARTS = ['entries', 'summary', 'my_timer', 'team_timers', 'employees', 'employee_projects', 'employee_tasks', 'report'] as const
type Part = (typeof PARTS)[number]

const INPUTS: Record<Part, readonly string[]> = {
  entries: ['id', 'memberId', 'projectId', 'taskId', 'from', 'to', 'status', 'billable', 'approval'],
  summary: [],
  my_timer: [],
  team_timers: ['memberId', 'projectId'],
  employees: ['search'],
  employee_projects: ['memberId', 'search'],
  employee_tasks: ['memberId', 'projectId', 'search'],
  report: ['reportType', 'memberId', 'projectId', 'taskId', 'from', 'to'],
}

const APPROVAL = { approved: 'true', pending: 'false', rejected: 'rejected' } as const

/** entries and report: only "me" (as the server's identity), or Kanvaro's default scope. */
async function meOnly(part: Part, memberId: string | undefined, ctx: ToolContext) {
  if (memberId === undefined) return undefined
  if (memberId !== 'me') throw new ToolInputError(`${part} can filter only by memberId "me". For someone else, use employee_projects or employee_tasks.`)
  return ownIdentity(ctx)
}

const timeView = defineTool({
  name: 'time_view',
  title: 'Time tracking',
  description: descriptionOf('time_view'),
  kind: 'read',
  paged: true,
  input: {
    part: z.enum(PARTS).describe(
      'entries (time entries, or one with id), summary (your totals), my_timer, team_timers, employees, employee_projects, employee_tasks, report.',
    ),
    id: kanvaroId().optional().describe('entries: one time entry.'),
    memberId: personId().optional().describe('entries, report: only "me". team_timers, employee_projects, employee_tasks: a user id.'),
    projectId: kanvaroId().optional(),
    taskId: kanvaroId().optional(),
    from: date().optional(),
    to: date().optional(),
    status: label().optional().describe('entries: e.g. completed, running.'),
    billable: z.boolean().optional().describe('entries only.'),
    approval: z.enum(['approved', 'pending', 'rejected']).optional().describe('entries only.'),
    reportType: z.enum(['summary', 'byUser', 'byProject', 'byTask', 'billable', 'detailed']).optional().describe('report only (default summary).'),
    search: search().optional().describe('employees, employee_projects, employee_tasks.'),
  },
  filter: true,
  target: i => (i.id ? `time_entry:${i.id}` : i.projectId ? `project:${i.projectId}` : i.memberId && i.memberId !== 'me' ? `user:${i.memberId}` : undefined),
  run: async (i, ctx) => {
    const extra = Object.keys(i).filter(k => k !== 'part' && i[k as keyof typeof i] !== undefined && !INPUTS[i.part].includes(k))
    if (extra.length) throw new ToolInputError(`${i.part} doesn't take: ${extra.join(', ')}.`)
    if (i.from && i.to && i.from > i.to) throw new ToolInputError('from must be on or before to.')
    const dates = { startDate: i.from, endDate: i.to }
    const member = resolvePerson(i.memberId, ctx)
    const t = (...rest: string[]) => apiPath('time-tracking', ...rest)

    switch (i.part) {
      case 'entries': {
        if (i.id) {
          const filters = Object.keys(i).filter(k => k !== 'part' && k !== 'id' && i[k as keyof typeof i] !== undefined)
          if (filters.length) throw new ToolInputError('Give either a time entry id or filters, not both.')
          return { data: unwrap(await ctx.kanvaro.get(t('entries', i.id))) }
        }
        const identity = await meOnly(i.part, i.memberId, ctx)
        const body = await ctx.kanvaro.get<Record<string, unknown>>(t('entries'), {
          query: {
            projectId: i.projectId, taskId: i.taskId, status: i.status, ...dates,
            isBillable: i.billable === undefined ? undefined : String(i.billable),
            isApproved: i.approval ? APPROVAL[i.approval] : undefined,
          },
          paging: ctx.paging,
          ...(identity ? { serverIdentity: identity } : {}),
        })
        // The list comes as `timeEntries`; costs in the totals are dropped by the filter.
        return { data: body.timeEntries ?? body.data ?? [], pagination: body.pagination, totals: body.totals }
      }
      case 'summary':
        return ctx.kanvaro.get(t('stats')).then(unwrap)
      case 'my_timer':
        return ctx.kanvaro.get(t('timer')).then(unwrap)
      case 'team_timers':
        return ctx.kanvaro.get(t('timers', 'all'), { query: { employeeId: member, projectId: i.projectId } }).then(unwrap)
      case 'employees':
        return ctx.kanvaro.get(t('hr', 'employees'), { query: { search: i.search } }).then(unwrap)
      case 'employee_projects':
        if (!member) throw new ToolInputError('employee_projects needs a memberId.')
        return ctx.kanvaro.get(t('hr', 'employee-projects'), { query: { employeeId: member, search: i.search } }).then(unwrap)
      case 'employee_tasks':
        if (!member || !i.projectId) throw new ToolInputError('employee_tasks needs a memberId and a projectId.')
        return ctx.kanvaro.get(t('hr', 'employee-tasks'), { query: { employeeId: member, projectId: i.projectId, search: i.search }, paging: ctx.paging })
      case 'report': {
        const identity = await meOnly(i.part, i.memberId, ctx)
        return ctx.kanvaro.get(t('reports'), {
          query: { reportType: i.reportType, projectId: i.projectId, taskId: i.taskId, ...dates },
          ...(identity ? { serverIdentity: identity } : {}),
        })
      }
    }
  },
})

export const timeTools: readonly Tool[] = [timeView]
