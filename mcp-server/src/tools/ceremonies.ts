/**
 * Read tools, group 2 (task 4.3): stand-ups, planning poker and sprint events.
 * Catalogue rows R12–R16 (0.6). Kanvaro checks every permission (stand-up and sprint
 * permissions, and the admin role for the organisation oversight view).
 *
 * Stand-up and poker results are Kanvaro's own computed views, so they are kept whole: the
 * filter still drops secrets, rates and internal fields, and reduces people to id, name,
 * email and role.
 */
import { z } from 'zod'
import type { Tool } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { date, includeOf, kanvaroId, personId, resolvePerson, unwrap, withSections } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'
import type { Fields } from './shapes.js'
import { ATTACHMENT, PROJECT_REF, SPRINT_REF, itemWith } from './shapes.js'

const EVENT_TYPES = ['planning', 'review', 'retrospective', 'daily_standup', 'demo', 'other'] as const
const EVENT_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled'] as const

export const SPRINT_EVENT: Fields = {
  _id: true, title: true, description: true, eventType: true, status: true,
  sprint: SPRINT_REF, project: PROJECT_REF,
  scheduledDate: true, startTime: true, endTime: true, actualDate: true, duration: true,
  facilitator: 'user', attendees: 'user', outcomes: true, location: true, meetingLink: true,
  recurrence: true, isRecurringSeries: true, attachments: ATTACHMENT,
  createdAt: true, updatedAt: true,
}

const sprintEvents = defineTool({
  name: 'sprint_events',
  title: 'Sprint events',
  description: descriptionOf('sprint_events'),
  kind: 'read',
  input: {
    id: kanvaroId().optional().describe('One event. Leave out to list events.'),
    projectId: kanvaroId().optional(),
    sprintId: kanvaroId().optional(),
    eventType: z.enum(EVENT_TYPES).optional(),
    status: z.enum(EVENT_STATUSES).optional(),
    from: date().optional(),
    to: date().optional(),
  },
  filter: { data: SPRINT_EVENT },
  target: i => (i.id ? `sprint_event:${i.id}` : i.sprintId ? `sprint:${i.sprintId}` : i.projectId ? `project:${i.projectId}` : undefined),
  run: async ({ id, ...filters }, ctx) => {
    if (id) {
      if (Object.values(filters).some(v => v !== undefined)) throw new ToolInputError('Give either an event id or filters, not both.')
      return { data: await ctx.kanvaro.get(apiPath('sprint-events', 'view-sprint-event', id)) }
    }
    const list = await ctx.kanvaro.get('/api/sprint-events', {
      query: { projectId: filters.projectId, sprintId: filters.sprintId, eventType: filters.eventType, status: filters.status, startDate: filters.from, endDate: filters.to },
    })
    return { data: unwrap(list) }
  },
})

const STANDUP_SECTIONS = ['allocations', 'blockers', 'carry_forward', 'checks', 'debt', 'summary', 'variance', 'yesterday', 'sprint_close'] as const

const standupGet = defineTool({
  name: 'standup_get',
  title: 'Get a stand-up',
  description: descriptionOf('standup_get'),
  kind: 'read',
  input: {
    id: kanvaroId(),
    include: includeOf(STANDUP_SECTIONS),
    memberId: personId().optional().describe('For debt: one person (a user id, or "me"). Leave out for everyone you may see.'),
  },
  filter: itemWith(true),
  target: i => `standup:${i.id}`,
  run: (i, ctx) => {
    const p = (...rest: string[]) => apiPath('standups', i.id, ...rest)
    // No `refresh`: Kanvaro rebuilds stale snapshots itself, and a forced rebuild writes.
    return withSections(ctx, p(), {
      allocations: { path: p('allocations') },
      blockers: { path: p('blockers') },
      carry_forward: { path: p('carry-forward') },
      checks: { path: p('checks') },
      debt: { path: p('debt'), opts: { query: { memberId: resolvePerson(i.memberId, ctx) } } },
      summary: { path: p('summary') },
      variance: { path: p('variance') },
      yesterday: { path: p('yesterday') },
      sprint_close: { path: p('sprint-close') },
    }, i.include)
  },
})

const myStandup = defineTool({
  name: 'my_standup',
  title: 'My stand-up today',
  description: descriptionOf('my_standup'),
  kind: 'read',
  input: {},
  filter: { standupId: true, standup: true, candidates: true },
  run: async (_i, ctx) => {
    const [mine, candidates] = await Promise.all([
      ctx.kanvaro.get<{ data?: { standupId?: string | null } }>('/api/my/standup'),
      ctx.kanvaro.get('/api/my/standup/candidates').then(unwrap),
    ])
    const standupId = mine.data?.standupId ?? null
    const standup = standupId ? unwrap(await ctx.kanvaro.get(apiPath('standups', standupId))) : null
    return { standupId, standup, candidates }
  },
})

const standupHealth = defineTool({
  name: 'standup_health',
  title: 'Stand-up health',
  description: descriptionOf('standup_health'),
  kind: 'read',
  input: {
    sprintId: kanvaroId().optional(),
    from: date().optional(),
    to: date().optional(),
    oversight: z.boolean().optional().describe('true: the organisation-wide oversight view (admins only) instead of health for a sprint or period.'),
  },
  filter: true,
  target: i => (i.sprintId ? `sprint:${i.sprintId}` : undefined),
  run: (i, ctx) => {
    if (i.oversight) {
      if (i.sprintId || i.from || i.to) throw new ToolInputError('The oversight view takes no sprint or dates.')
      return ctx.kanvaro.get('/api/organization/standup-oversight').then(unwrap)
    }
    return ctx.kanvaro.get('/api/standup/health', { query: { sprintId: i.sprintId, from: i.from, to: i.to } }).then(unwrap)
  },
})

const pokerGet = defineTool({
  name: 'poker_get',
  title: 'Planning poker',
  description: descriptionOf('poker_get'),
  kind: 'read',
  input: {
    id: kanvaroId().optional().describe('A session. Leave out to list the sessions open for you.'),
    include: includeOf(['results'] as const),
    taskId: kanvaroId().optional().describe('With id: the reveal state of one task in the session.'),
  },
  filter: itemWith(true),
  target: i => (i.id ? `poker_session:${i.id}` : undefined),
  run: (i, ctx) => {
    if (!i.id) {
      if (i.include?.length || i.taskId) throw new ToolInputError('results and taskId need a session id.')
      return ctx.kanvaro.get('/api/poker-sessions/open-for-me').then(body => ({ data: unwrap(body) }))
    }
    const p = (...rest: string[]) => apiPath('poker-sessions', i.id!, ...rest)
    const sections: Record<string, { path: string }> = { results: { path: p('results') } }
    const wanted: string[] = [...(i.include ?? [])]
    if (i.taskId) {
      sections.reveal_state = { path: p('tasks', i.taskId, 'reveal-state') }
      wanted.push('reveal_state')
    }
    return withSections(ctx, p(), sections, wanted)
  },
})

export const ceremonyTools: readonly Tool[] = [sprintEvents, standupGet, myStandup, standupHealth, pokerGet]
