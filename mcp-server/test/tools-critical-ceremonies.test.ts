/**
 * Task 5b, C3: sprint_lifecycle against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: what the user is shown, the exact request, and the
 * server's checks (project access and permission; on complete, the target sprint must be in the
 * same project, F26).
 */
import { describe, expect, it } from 'vitest'
import { criticalCeremonyTools } from '../src/tools/critical-ceremonies.js'
import type { Reply, Sent } from './helpers/tools.js'
import { ID, harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const BETA = '6650f1c2a9e4b3d2c1f00a98'
const NEXT = '6650f1c2a9e4b3d2c1f00b33'
const BETA_SPRINT = '6650f1c2a9e4b3d2c1f00b44'

type Perms = { globalPermissions?: string[]; projectPermissions?: Record<string, string[]>; accessibleProjects?: string[] }
const member = (...perms: string[]): Perms => ({ globalPermissions: [], projectPermissions: { [PROJECT]: perms }, accessibleProjects: [PROJECT] })

function kanvaro(perms: Perms, extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (method !== 'GET') return ok({ success: true, data: { _id: ID, status: 'changed' } })
    if (path === '/api/auth/permissions') return ok(perms)
    if (path === `/api/sprints/${ID}`) return ok({ success: true, data: { _id: ID, name: 'Sprint 14', status: 'active', startDate: '2026-12-01T00:00:00.000Z', endDate: '2026-12-14T00:00:00.000Z', project: { _id: PROJECT, name: 'Alpha' } } })
    if (path === `/api/sprints/${NEXT}`) return ok({ success: true, data: { _id: NEXT, name: 'Sprint 15', status: 'planning', project: { _id: PROJECT, name: 'Alpha' } } })
    if (path === `/api/sprints/${BETA_SPRINT}`) return ok({ success: true, data: { _id: BETA_SPRINT, name: 'Beta 3', status: 'planning', project: { _id: BETA, name: 'Beta' } } })
    if (path === '/api/tasks') return ok({ success: true, data: [{ status: 'done' }, { status: 'in_progress' }, { status: 'todo' }, { status: 'cancelled' }], pagination: { total: 4 } })
    if (path === `/api/sprints/${ID}/planning-session/checklist`) {
      return ok({ success: true, data: { checklist: { items: [{ checkId: 'PC-1', kind: 'mandatory', passed: true }, { checkId: 'PA-2', kind: 'advisory', passed: false, message: 'Scope is low.' }] } } })
    }
    return { status: 404, body: { error: 'nope' } }
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('sprint_lifecycle (C3)', () => {
  it('is a critical tool, destructive, confirmed by the user', () => {
    expect(criticalCeremonyTools.map(t => t.name)).toEqual(['sprint_lifecycle', 'poker_reveal', 'standup_lifecycle'])
    expect(criticalCeremonyTools[0]!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
  })

  it('start: needs sprint:start; says how many tasks start today', async () => {
    const no = kanvaro(member('sprint:update'))
    expect((await no.confirmed('sprint_lifecycle', { id: ID, action: 'start' })).text).toBe('You do not have permission to do this in Kanvaro.')
    expect(writes(no)).toHaveLength(0)
    const active = kanvaro(member('sprint:start'))
    expect((await active.confirmed('sprint_lifecycle', { id: ID, action: 'start' })).text).toBe('This sprint is active; only a planned sprint can be started.')
    const h = kanvaro(member('sprint:start'), (path, method) => (method === 'GET' && path === `/api/sprints/${ID}` ? ok({ success: true, data: { _id: ID, name: 'Sprint 14', status: 'planned', project: { _id: PROJECT, name: 'Alpha' } } }) : undefined))
    const r = await h.confirmed('sprint_lifecycle', { id: ID, action: 'start' })
    expect(r.summary).toMatch(/^Start sprint "Sprint 14" in Alpha now \(planned → active\), with 4 tasks; their start date is set to today\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/sprints/${ID}/start`, body: {} }])
    expect(writes(active)).toHaveLength(0)
  })

  it('complete: counts the unfinished tasks and where they go; the target sprint must be in the same project (F26)', async () => {
    const h = kanvaro(member('sprint:complete'))
    const toBacklog = await h.confirmed('sprint_lifecycle', { id: ID, action: 'complete' })
    expect(toBacklog.summary).toMatch(/^Complete sprint "Sprint 14" in Alpha \(active → completed\)\. Its 2 unfinished tasks move to the backlog\. This cannot be undone\./)
    const toNext = await h.confirmed('sprint_lifecycle', { id: ID, action: 'complete', moveToSprintId: NEXT })
    expect(toNext.summary).toMatch(/Its 2 unfinished tasks move to sprint "Sprint 15"\./)
    expect(writes(h)).toEqual([
      { method: 'POST', path: `/api/sprints/${ID}/complete`, body: {} },
      { method: 'POST', path: `/api/sprints/${ID}/complete`, body: { targetSprintId: NEXT } },
    ])
    const cross = await h.confirmed('sprint_lifecycle', { id: ID, action: 'complete', moveToSprintId: BETA_SPRINT })
    expect(cross.summary).toBeUndefined()
    expect(cross.text).toBe('moveToSprintId must be a sprint of the same project.')
    expect((await h.confirmed('sprint_lifecycle', { id: ID, action: 'complete', moveToSprintId: ID })).text).toBe('moveToSprintId must be another sprint.')
    expect(writes(h)).toHaveLength(2)
  })

  it('finish_planning: explains the freeze and the stand-ups; passes the accepted advisory checks', async () => {
    const h = kanvaro(member('sprint:update'))
    const r = await h.confirmed('sprint_lifecycle', { id: ID, action: 'finish_planning', acknowledgedCheckIds: ['PA-2'] })
    expect(r.summary).toMatch(/^Finish planning for sprint "Sprint 14" in Alpha: it becomes Planned, its task estimates are frozen, and its stand-up schedule is generated\. You accept the advisory checks PA-2\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/sprints/${ID}/planning-session/complete`, body: { acknowledgedCheckIds: ['PA-2'] } }])
  })

  it('finish_planning: says what blocks it before the user is asked (failing checks, unaccepted warnings)', async () => {
    const warn = kanvaro(member('sprint:update'))
    const r = await warn.confirmed('sprint_lifecycle', { id: ID, action: 'finish_planning' })
    expect(r.summary).toBeUndefined()
    expect(r.text).toBe('Accept these advisory warnings first (acknowledgedCheckIds): PA-2 Scope is low.')
    const blocked = kanvaro(member('sprint:update'), (path, method) => (method === 'GET' && path.endsWith('/planning-session/checklist')
      ? ok({ success: true, data: { checklist: { items: [{ checkId: 'PC-1', kind: 'mandatory', passed: false, message: 'Write a sprint goal before completing planning.' }] } } })
      : undefined))
    expect((await blocked.confirmed('sprint_lifecycle', { id: ID, action: 'finish_planning', acknowledgedCheckIds: ['PA-2'] })).text).toBe('Planning cannot finish yet: PC-1 Write a sprint goal before completing planning.')
    expect([...writes(warn), ...writes(blocked)]).toHaveLength(0)
  })

  it('waive_planning and remove_waiver: admin only; the justification is shown and sent', async () => {
    const pm = kanvaro(member('sprint:update', 'sprint:start'))
    expect((await pm.confirmed('sprint_lifecycle', { id: ID, action: 'waive_planning', waivedCheckIds: ['PC-3'], justification: 'Hotfix sprint: the payment outage cannot wait for planning' })).text).toBe('You do not have permission to do this in Kanvaro.')
    const h = kanvaro(member('standup:planning_waiver'))
    const r = await h.confirmed('sprint_lifecycle', { id: ID, action: 'waive_planning', waivedCheckIds: ['PC-3'], justification: 'Hotfix sprint: the payment outage cannot wait for planning', expiresOn: '2026-12-10' })
    expect(r.summary).toMatch(/^Waive the planning checks PC-3 for sprint "Sprint 14" in Alpha until 2026-12-10, because: "Hotfix sprint: the payment outage cannot wait for planning"\./)
    await h.confirmed('sprint_lifecycle', { id: ID, action: 'remove_waiver' })
    expect(writes(h)).toEqual([
      { method: 'POST', path: `/api/sprints/${ID}/planning-waiver`, body: { waivedCheckIds: ['PC-3'], justification: 'Hotfix sprint: the payment outage cannot wait for planning', expiresAt: '2026-12-10' } },
      { method: 'DELETE', path: `/api/sprints/${ID}/planning-waiver` },
    ])
  })

  it('generate_standups: plain generation only (no reconcile)', async () => {
    const h = kanvaro(member('standup:generate'))
    expect((await h.confirmed('sprint_lifecycle', { id: ID, action: 'generate_standups' })).summary).toMatch(/^Generate the stand-up schedule for sprint "Sprint 14" in Alpha \(active, 2026-12-01 to 2026-12-14\)\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/sprints/${ID}/standups/generate`, body: {} }])
    expect((await h.confirmed('sprint_lifecycle', { id: ID, action: 'generate_standups', reconcile: 'sprint_end_later' })).result.isError).toBe(true)
  })

  it('a sprint of a project the user cannot access: no form, nothing changed', async () => {
    const h = kanvaro({ globalPermissions: ['sprint:start', 'sprint:complete'], projectPermissions: {}, accessibleProjects: [BETA] })
    for (const action of ['start', 'complete'] as const) {
      const r = await h.confirmed('sprint_lifecycle', { id: ID, action })
      expect(r.summary).toBeUndefined()
      expect(r.text).toBe('Not found, or you do not have access to it.')
    }
    expect(writes(h)).toHaveLength(0)
  })

  it('each action takes only its own fields', async () => {
    const h = kanvaro(member('sprint:start', 'standup:planning_waiver'))
    expect((await h.confirmed('sprint_lifecycle', { id: ID, action: 'start', moveToSprintId: NEXT })).text).toBe('start does not take: moveToSprintId.')
    expect((await h.confirmed('sprint_lifecycle', { id: ID, action: 'waive_planning', waivedCheckIds: ['PC-3'] })).text).toBe('waive_planning needs: justification.')
    expect((await h.confirmed('sprint_lifecycle', { id: ID, action: 'waive_planning', waivedCheckIds: ['bad'], justification: 'x' })).result.isError).toBe(true)
    expect(writes(h)).toHaveLength(0)
  })
})
