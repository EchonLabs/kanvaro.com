/**
 * Task 4.3, group 3: dashboard, activity, calendar, notifications and reports, against a
 * fake Kanvaro API.
 */
import { describe, expect, it } from 'vitest'
import { overviewTools } from '../src/tools/overview.js'
import { ID, ME, harness, kanvaroUser, ok } from './helpers/tools.js'

const person = { id: ME, name: 'Ana Silva', email: 'ana@x', role: 'team_member' }
const query = (u: URL | undefined) => Object.fromEntries(u?.searchParams ?? [])

describe('group 3 read tools', () => {
  it('registers 5 read-only tools', () => {
    expect(overviewTools.map(t => t.name)).toEqual(['dashboard', 'activity_list', 'calendar', 'notifications_list', 'reports'])
    for (const t of overviewTools) expect(t.annotations.readOnlyHint, t.name).toBe(true)
  })

  it('dashboard: keeps counts and durations, drops cost and project budgets', async () => {
    const h = harness(() => ok({
      success: true,
      data: {
        stats: { activeProjects: 2, hoursTracked: 90 },
        changes: { activeProjects: 1 },
        recentProjects: [{ _id: ID, name: 'Alpha', budget: { total: 9000 }, progress: 40, totalTasks: 5, hoursTracked: 30 }],
        recentTasks: [{ _id: 't1', title: 'Fix login', assignedTo: [{ user: kanvaroUser, hourlyRate: 50 }] }],
        teamActivity: [{ id: 'task-t1', type: 'task', action: 'updated', target: 'Fix login', user: kanvaroUser, timestamp: 'x' }],
        timeStats: { today: { duration: 30, cost: 25 }, week: { duration: 60, cost: 50 }, month: { duration: 90, cost: 75 }, totalDuration: 90, totalCost: 75 },
      },
    }))
    const { json } = await h.call('dashboard', {})
    expect(h.calls[0]?.pathname).toBe('/api/dashboard')
    expect(json).toEqual({
      stats: { activeProjects: 2, hoursTracked: 90 },
      changes: { activeProjects: 1 },
      recentProjects: [{ _id: ID, name: 'Alpha', progress: 40, totalTasks: 5, hoursTracked: 30 }],
      recentTasks: [{ _id: 't1', title: 'Fix login', assignedTo: [{ user: person }] }],
      teamActivity: [{ id: 'task-t1', type: 'task', action: 'updated', target: 'Fix login', user: person, timestamp: 'x' }],
      timeStats: { today: { duration: 30 }, week: { duration: 60 }, month: { duration: 90 }, totalDuration: 90 },
    })
  })

  it('activity_list: Kanvaro\'s names, "me", paging, and the list under data', async () => {
    const h = harness(() => ok({
      success: true,
      activities: [{ id: 'a1', action: 'task_created', entityType: 'task', entityName: 'Fix login', details: { old: 1 }, user: kanvaroUser, timestamp: 'x' }],
      pagination: { page: 2, limit: 10, total: 11 },
    }))
    const { json } = await h.call('activity_list', { projectId: ID, memberId: 'me', dateRange: 'week', search: 'login', page: 2, limit: 10 })
    expect(h.calls[0]?.pathname).toBe('/api/activity')
    expect(query(h.calls[0])).toEqual({ project: ID, user: ME, dateRange: 'week', search: 'login', page: '2', limit: '10' })
    expect(json).toEqual({
      data: [{ id: 'a1', action: 'task_created', entityType: 'task', entityName: 'Fix login', user: person, timestamp: 'x' }],
      pagination: { page: 2, limit: 10, total: 11 },
    })
  })

  it('calendar: dates as startDate/endDate, entries with people reduced', async () => {
    const h = harness(() => ok({ success: true, data: [{ _id: 't1', title: 'Fix login', type: 'task', project: { _id: ID, name: 'Alpha', budget: 1 }, assignedTo: [{ user: kanvaroUser, hourlyRate: 50 }], createdBy: kanvaroUser }] }))
    const { json } = await h.call('calendar', { from: '2026-12-01', to: '2026-12-07', type: 'task' })
    expect(query(h.calls[0])).toEqual({ startDate: '2026-12-01', endDate: '2026-12-07', type: 'task' })
    expect(json).toEqual({ data: [{ _id: 't1', title: 'Fix login', type: 'task', project: { _id: ID, name: 'Alpha' }, assignedTo: [{ user: person }], createdBy: person }] })
    expect((await h.call('calendar', { from: '2026-12-07', to: '2026-12-01' })).text).toBe('from must be on or before to.')
  })

  it('notifications_list: page → offset, no metadata', async () => {
    const h = harness(() => ok({
      success: true,
      data: { notifications: [{ _id: 'n1', type: 'invitation', title: 'Invited', message: 'Join', isRead: false, data: { entityType: 'user', metadata: { inviteLink: 'https://x/accept?t=1' } }, sentVia: { email: true }, user: ME }], total: 30, unreadCount: 3 },
    }))
    const { json } = await h.call('notifications_list', { unreadOnly: true, page: 3, limit: 10 })
    expect(query(h.calls[0])).toEqual({ unreadOnly: 'true', limit: '10', offset: '20' })
    expect(json).toEqual({
      notifications: [{ _id: 'n1', type: 'invitation', title: 'Invited', message: 'Join', isRead: false, data: { entityType: 'user' } }],
      total: 30, unreadCount: 3, page: 3, limit: 10,
    })
  })

  it("reports: reads the project first, then the report with Kanvaro's type names", async () => {
    const h = harness(path => (path === '/api/reports' ? ok({ velocity: [10, 12], budget: { total: 9000 } }) : ok({ success: true, data: { _id: ID } })))
    const { json } = await h.call('reports', { report: 'burn_rate', projectId: ID, from: '2026-11-01', to: '2026-11-30' })
    expect(h.calls.map(u => u.pathname)).toEqual([`/api/projects/${ID}`, '/api/reports'])
    expect(query(h.calls[1])).toEqual({ projectId: ID, type: 'burn-rate', startDate: '2026-11-01', endDate: '2026-11-30' })
    // A money report keeps the budget figures …
    expect(json).toEqual({ velocity: [10, 12], budget: { total: 9000 } })
    // … other reports don't.
    expect((await h.call('reports', { report: 'velocity', projectId: ID })).json).toEqual({ velocity: [10, 12] })
  })

  it("reports: a project the user can't see is 'not found', and the report is never asked for (F15)", async () => {
    const h = harness(path => (path === '/api/reports' ? ok({ budget: { total: 9000 } }) : { status: 404, body: { error: 'Project not found' } }))
    const { result, text } = await h.call('reports', { report: 'budget', projectId: ID })
    expect(result.isError).toBe(true)
    expect(text).toBe('Not found, or you do not have access to it.')
    expect(h.calls.map(u => u.pathname)).toEqual([`/api/projects/${ID}`])
  })

  it('reports: gantt uses its own route with "me"; others refuse a missing project or gantt-only inputs', async () => {
    const h = harness(() => ok({}))
    await h.call('reports', { report: 'gantt', projectId: ID, assigneeId: 'me' })
    expect(h.calls[0]?.pathname).toBe('/api/reports/gantt')
    expect(query(h.calls[0])).toEqual({ projectId: ID, assigneeId: ME })
    expect((await h.call('reports', { report: 'velocity' })).text).toBe('The velocity report needs a projectId.')
    expect((await h.call('reports', { report: 'sprint', projectId: ID, sprintId: ID })).text).toBe('sprintId and assigneeId are for the gantt report only.')
    expect(h.calls).toHaveLength(1)
  })

  it('reports: the organisation-wide reports are not offered until Kanvaro scopes them (F15)', async () => {
    const h = harness(() => ok({}))
    for (const report of ['projects', 'team', 'financial']) {
      expect((await h.call('reports', { report })).result.isError, report).toBe(true)
    }
    expect(h.calls).toHaveLength(0)
  })
})
