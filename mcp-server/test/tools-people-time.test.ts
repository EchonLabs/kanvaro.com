/**
 * Task 4.3, groups 5 and 6: people, search and time tracking, against a fake Kanvaro API.
 */
import { describe, expect, it } from 'vitest'
import { peopleTools } from '../src/tools/people.js'
import { timeTools } from '../src/tools/time.js'
import { readTools } from '../src/tools/index.js'
import { ID, ME, harness, kanvaroUser, ok } from './helpers/tools.js'

const ORG = '6650f1c2a9e4b3d2c1f00c33'
const person = { id: ME, name: 'Ana Silva', email: 'ana@x', role: 'team_member' }
const query = (u: URL | undefined) => Object.fromEntries(u?.searchParams ?? [])
/** Kanvaro, with the organisation route the "me" filters need. */
const kanvaro = (body: unknown) => harness(path => (path === '/api/organization' ? ok({ id: ORG }) : ok(body)))

describe('groups 5 and 6 read tools', () => {
  it('all 29 read tools are registered (28 of the catalogue and team_overview), read-only', () => {
    expect(readTools).toHaveLength(29)
    expect([...peopleTools, ...timeTools].map(t => t.name)).toEqual(['people_list', 'search', 'time_view'])
    for (const t of readTools) expect(t.annotations.readOnlyHint, t.name).toBe(true)
  })

  it('people_list: members reduced to id, name, email and role; no invitations', async () => {
    const h = harness(() => ok({
      success: true,
      data: { members: [{ ...kanvaroUser, phone: '555', hourlyRate: 50, customRole: { name: 'X' } }], pendingInvitations: [{ email: 'new@x' }], pagination: { total: 1 } },
    }))
    const { json } = await h.call('people_list', { search: 'ana', role: 'team_member', status: 'active' })
    expect(h.calls[0]?.pathname).toBe('/api/members')
    expect(query(h.calls[0])).toEqual({ search: 'ana', role: 'team_member', status: 'active', page: '1', limit: '25' })
    expect(json).toEqual({ data: [person], pagination: { total: 1 } })
  })

  it('people_list: one person by id', async () => {
    const h = harness(() => ok(kanvaroUser))
    expect((await h.call('people_list', { id: ME })).json).toEqual({ data: person })
    expect(h.calls[0]?.pathname).toBe(`/api/users/${ME}`)
    expect((await h.call('people_list', { id: ME, search: 'x' })).text).toBe('Give either a person id or filters, not both.')
  })

  it('search: Kanvaro\'s names, "me", page → offset within Kanvaro\'s limit of 50', async () => {
    const h = harness(() => ok({ results: [{ id: 't1', title: 'Login bug', type: 'task', metadata: { assignee: kanvaroUser } }], total: 1, aggregations: {}, took: 3 }))
    const { json } = await h.call('search', { search: 'login bug', type: 'task', assigneeId: 'me', page: 2, limit: 100 })
    expect(query(h.calls[0])).toEqual({ q: 'login bug', type: 'task', assignee: ME, limit: '50', offset: '50' })
    expect(json).toEqual({ results: [{ id: 't1', title: 'Login bug', type: 'task', metadata: { assignee: person } }], total: 1, page: 2, limit: 50 })
    expect((await h.call('search', { search: 'x' })).result.isError).toBe(true)
  })

  it('time_view entries: filters in Kanvaro\'s names, no costs', async () => {
    const h = kanvaro({ timeEntries: [{ _id: ID, duration: 60, cost: 50, hourlyRate: 50, user: kanvaroUser }], totals: { totalDuration: 60, totalCost: 50 }, pagination: { total: 1 } })
    const { json } = await h.call('time_view', { part: 'entries', projectId: ID, from: '2026-11-17', to: '2026-11-21', billable: true, approval: 'pending' })
    expect(h.calls[0]?.pathname).toBe('/api/time-tracking/entries')
    expect(query(h.calls[0])).toEqual({ projectId: ID, startDate: '2026-11-17', endDate: '2026-11-21', isBillable: 'true', isApproved: 'false', page: '1', limit: '25' })
    expect(json).toEqual({ data: [{ _id: ID, duration: 60, user: person }], totals: { totalDuration: 60 }, pagination: { total: 1 } })
  })

  it('time_view: "me" is the server\'s identity; anyone else is refused before Kanvaro is called', async () => {
    const h = kanvaro({ success: true, data: [] })
    await h.call('time_view', { part: 'entries', memberId: 'me' })
    expect(query(h.calls[1])).toMatchObject({ userId: ME, organizationId: ORG })
    const other = await h.call('time_view', { part: 'report', memberId: ID })
    expect(other.text).toBe('report can filter only by memberId "me". For someone else, use employee_projects or employee_tasks.')
    expect(h.calls).toHaveLength(2)
  })

  it('time_view: employee views take employeeId; no cost report (a CSV download)', async () => {
    const h = kanvaro({})
    await h.call('time_view', { part: 'employee_tasks', memberId: ID, projectId: ID, search: 'login' })
    expect(h.calls[0]?.pathname).toBe('/api/time-tracking/hr/employee-tasks')
    expect(query(h.calls[0])).toEqual({ employeeId: ID, projectId: ID, search: 'login', page: '1', limit: '25' })
    expect((await h.call('time_view', { part: 'employee_tasks', memberId: ID })).text).toBe('employee_tasks needs a memberId and a projectId.')
    expect((await h.call('time_view', { part: 'cost_report' })).result.isError).toBe(true)
  })

  it('time_view refuses inputs the part does not use, and filters mixed with an id', async () => {
    const h = kanvaro({})
    expect((await h.call('time_view', { part: 'summary', projectId: ID })).text).toBe('summary doesn\'t take: projectId.')
    expect((await h.call('time_view', { part: 'entries', id: ID, projectId: ID })).text).toBe('Give either a time entry id or filters, not both.')
    expect(h.calls).toHaveLength(0)
  })
})
