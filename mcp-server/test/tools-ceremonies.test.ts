/**
 * Task 4.3, group 2: stand-ups, planning poker and sprint events, against a fake Kanvaro API.
 */
import { describe, expect, it } from 'vitest'
import { ceremonyTools } from '../src/tools/ceremonies.js'
import { ID, ME, harness, kanvaroUser, ok } from './helpers/tools.js'

const OTHER = '6650f1c2a9e4b3d2c1f00b22'
const person = { id: ME, name: 'Ana Silva', email: 'ana@x', role: 'team_member' }

describe('group 2 read tools', () => {
  it('registers 5 read-only tools', () => {
    expect(ceremonyTools.map(t => t.name)).toEqual(['sprint_events', 'standup_get', 'my_standup', 'standup_health', 'poker_get'])
    for (const t of ceremonyTools) expect(t.annotations.readOnlyHint, t.name).toBe(true)
  })

  it('sprint_events lists with Kanvaro\'s names, wraps the bare array, and keeps only event fields', async () => {
    const h = harness(() => ok([{ _id: ID, title: 'Retro', eventType: 'retrospective', facilitator: kanvaroUser, attendees: [kanvaroUser], remindersSent: [1], notificationSettings: { x: 1 } }]))
    const { json } = await h.call('sprint_events', { sprintId: ID, eventType: 'retrospective', from: '2026-12-01', to: '2026-12-31' })
    expect(h.calls[0]?.pathname).toBe('/api/sprint-events')
    expect(Object.fromEntries(h.calls[0]?.searchParams ?? [])).toEqual({ sprintId: ID, eventType: 'retrospective', startDate: '2026-12-01', endDate: '2026-12-31' })
    expect(json).toEqual({ data: [{ _id: ID, title: 'Retro', eventType: 'retrospective', facilitator: person, attendees: [person] }] })
  })

  it('sprint_events gets one event by id, and refuses an id mixed with filters', async () => {
    const h = harness(() => ok({ _id: ID, title: 'Review' }))
    expect((await h.call('sprint_events', { id: ID })).json).toEqual({ data: { _id: ID, title: 'Review' } })
    expect(h.calls[0]?.pathname).toBe(`/api/sprint-events/view-sprint-event/${ID}`)
    const mixed = await h.call('sprint_events', { id: ID, sprintId: ID })
    expect(mixed.text).toBe('Give either an event id or filters, not both.')
    expect(h.calls).toHaveLength(1)
  })

  it('standup_get adds sections, never forces a rebuild, and "me" for debt', async () => {
    const h = harness(path => ok({ success: true, data: { path } }))
    await h.call('standup_get', { id: ID, include: ['blockers', 'debt', 'carry_forward', 'sprint_close'], memberId: 'me' })
    const urls = h.calls.map(u => u.pathname + u.search).sort()
    expect(urls).toEqual([
      `/api/standups/${ID}`, `/api/standups/${ID}/blockers`, `/api/standups/${ID}/carry-forward`,
      `/api/standups/${ID}/debt?memberId=${ME}`, `/api/standups/${ID}/sprint-close`,
    ])
    expect(urls.some(u => u.includes('refresh'))).toBe(false)
  })

  it('standup_get: a section the user may not see (e.g. others\' debt) is reported, not fatal', async () => {
    const h = harness(path => (path.endsWith('/debt') ? { status: 403, body: { error: 'You can only view your own debt' } } : ok({ success: true, data: { _id: ID } })))
    const { json } = await h.call('standup_get', { id: ID, include: ['debt'], memberId: OTHER })
    expect(json).toEqual({ data: { _id: ID }, include: { debt: { error: 'You do not have permission to do this in Kanvaro. You can only view your own debt.' } } })
  })

  it('my_standup finds today\'s stand-up, then gets it with the suggested tasks', async () => {
    const h = harness(path => {
      if (path === '/api/my/standup') return ok({ success: true, data: { standupId: ID } })
      if (path === '/api/my/standup/candidates') return ok({ data: [{ taskId: 't1', title: 'Fix login' }] })
      return ok({ success: true, data: { _id: ID, members: [{ user: kanvaroUser }] } })
    })
    const { json } = await h.call('my_standup', {})
    expect(json).toEqual({ standupId: ID, standup: { _id: ID, members: [{ user: person }] }, candidates: [{ taskId: 't1', title: 'Fix login' }] })
    expect(h.calls.map(u => u.pathname).sort()).toEqual(['/api/my/standup', '/api/my/standup/candidates', `/api/standups/${ID}`])
  })

  it('my_standup with no stand-up today makes no third call', async () => {
    const h = harness(path => (path === '/api/my/standup' ? ok({ success: true, data: { standupId: null } }) : ok({ data: [] })))
    expect((await h.call('my_standup', {})).json).toEqual({ standupId: null, standup: null, candidates: [] })
    expect(h.calls).toHaveLength(2)
  })

  it('standup_health: health for a sprint, or the oversight view on its own', async () => {
    const h = harness(path => ok({ success: true, data: { path } }))
    await h.call('standup_health', { sprintId: ID, from: '2026-11-01', to: '2026-11-21' })
    expect(h.calls[0]?.pathname + (h.calls[0]?.search ?? '')).toBe(`/api/standup/health?sprintId=${ID}&from=2026-11-01&to=2026-11-21`)
    expect((await h.call('standup_health', { oversight: true })).json).toEqual({ path: '/api/organization/standup-oversight' })
    expect((await h.call('standup_health', { oversight: true, sprintId: ID })).text).toBe('The oversight view takes no sprint or dates.')
  })

  it('poker_get: open sessions, one session with results, and a task\'s reveal state', async () => {
    const h = harness(path => ok({ success: true, data: { path } }))
    expect((await h.call('poker_get', {})).json).toEqual({ data: { path: '/api/poker-sessions/open-for-me' } })
    await h.call('poker_get', { id: ID, include: ['results'], taskId: OTHER })
    expect(h.calls.slice(1).map(u => u.pathname).sort()).toEqual([
      `/api/poker-sessions/${ID}`, `/api/poker-sessions/${ID}/results`, `/api/poker-sessions/${ID}/tasks/${OTHER}/reveal-state`,
    ])
    expect((await h.call('poker_get', { taskId: OTHER })).text).toBe('results and taskId need a session id.')
  })
})
