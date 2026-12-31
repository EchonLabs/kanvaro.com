/**
 * Task 5b, C6: project_team against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: what the user is shown, the exact request (team
 * routes for members; never `teamMembers`, `budget` or rates on the project, F27), the server's
 * access checks, and refusals before anyone is asked.
 */
import { describe, expect, it } from 'vitest'
import { criticalProjectTools } from '../src/tools/critical-projects.js'
import type { Reply, Sent } from './helpers/tools.js'
import { ME, harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const ANA = '6650f1c2a9e4b3d2c1f00b01'
const BO = '6650f1c2a9e4b3d2c1f00b02'
const CREATOR = '6650f1c2a9e4b3d2c1f00b03'

type Perms = { globalPermissions?: string[]; projectPermissions?: Record<string, string[]>; accessibleProjects?: string[] }
const member = (...perms: string[]): Perms => ({ globalPermissions: [], projectPermissions: { [PROJECT]: perms }, accessibleProjects: [PROJECT] })
const names: Record<string, [string, string]> = { [ANA]: ['Ana', 'Silva'], [BO]: ['Bo', 'Lee'], [CREATOR]: ['Cy', 'Ray'], [ME]: ['Me', 'Myself'] }

function kanvaro(perms: Perms, extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (path === '/api/auth/permissions') return ok(perms)
    if (method === 'GET' && path === `/api/projects/${PROJECT}`) {
      return ok({ success: true, data: { _id: PROJECT, name: 'Alpha', createdBy: CREATOR, teamMembers: [{ memberId: BO, hourlyRate: 80 }, { memberId: CREATOR }, { memberId: ME }], budget: { total: 9000 } } })
    }
    const user = /^\/api\/users\/([0-9a-f]{24})$/.exec(path)?.[1]
    if (method === 'GET' && user) return names[user] ? ok({ success: true, data: { _id: user, firstName: names[user][0], lastName: names[user][1] } }) : { status: 404, body: { error: 'User not found' } }
    return ok({ success: true, data: { _id: PROJECT, name: 'Alpha', budget: { total: 9000 }, teamMembers: [{ memberId: BO, hourlyRate: 80 }] } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('project_team (C6)', () => {
  it('is a critical tool, destructive, confirmed by the user', () => {
    expect(criticalProjectTools.map(t => t.name)).toEqual(['project_team', 'project_config'])
    expect(criticalProjectTools[0]!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
  })

  it('add_member: through the team route, with the role and never a rate; the summary names the person', async () => {
    const h = kanvaro(member('project:manage_team'))
    const r = await h.confirmed('project_team', { id: PROJECT, action: 'add_member', memberId: ANA, role: 'project_manager' })
    expect(r.summary).toMatch(/^Add Ana Silva to project "Alpha"'s team as manager\. They can then see the project and its work\. As project manager they can then manage the team, its settings and sprints\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/projects/${PROJECT}/team`, body: { memberId: ANA, role: 'project_manager' } }])
    expect(JSON.stringify(r.json)).not.toMatch(/hourlyRate|budget/)
    expect((await h.confirmed('project_team', { id: PROJECT, action: 'add_member', memberId: BO })).text).toBe('That person is already on the project team.')
    expect((await h.confirmed('project_team', { id: PROJECT, action: 'add_member', memberId: ANA, hourlyRate: 50 })).result.isError).toBe(true)
  })

  it('remove_member: only someone on the team, never the creator; through the team route', async () => {
    const h = kanvaro(member('project:manage_team'))
    expect((await h.confirmed('project_team', { id: PROJECT, action: 'remove_member', memberId: CREATOR })).text).toBe('The project\'s creator cannot be removed from its team.')
    expect((await h.confirmed('project_team', { id: PROJECT, action: 'remove_member', memberId: ANA })).text).toBe('That person is not on the project team.')
    const r = await h.confirmed('project_team', { id: PROJECT, action: 'remove_member', memberId: BO })
    expect(r.summary).toMatch(/^Remove Bo Lee from project "Alpha"'s team, with their project role\. They lose access to the project; tasks assigned to them stay assigned\./)
    expect(writes(h)).toEqual([{ method: 'DELETE', path: `/api/projects/${PROJECT}/team` }])
    expect(h.calls.at(-1)?.searchParams.get('memberId')).toBe(BO)
  })

  it('needs project:manage_team for the team, project:update for client and settings, standup:configure for capacity', async () => {
    const h = kanvaro(member('project:update'))
    for (const args of [{ action: 'add_member', memberId: ANA }, { action: 'remove_member', memberId: BO }, { action: 'set_capacity', memberId: BO, dailyHours: 6 }]) {
      expect((await h.confirmed('project_team', { id: PROJECT, ...args })).text, args.action).toBe('You do not have permission to do this in Kanvaro.')
    }
    const elsewhere = kanvaro({ globalPermissions: ['project:manage_team'], projectPermissions: {}, accessibleProjects: [] })
    expect((await elsewhere.confirmed('project_team', { id: PROJECT, action: 'add_member', memberId: ANA })).text).toBe('Not found, or you do not have access to it.')
    expect([...writes(h), ...writes(elsewhere)]).toHaveLength(0)
  })

  it('set_client and set_settings: named fields only on the project (F27: never teamMembers or budget)', async () => {
    const h = kanvaro(member('project:update'))
    expect((await h.confirmed('project_team', { id: PROJECT, action: 'set_client', clientId: ANA })).summary).toMatch(/^Make Ana Silva the client of project "Alpha"\. A client can see the project\./)
    expect((await h.confirmed('project_team', { id: PROJECT, action: 'set_client', clientId: null })).summary).toMatch(/^Remove the client from project "Alpha"\./)
    const s = await h.confirmed('project_team', { id: PROJECT, action: 'set_settings', settings: { allowTimeTracking: false, requireApproval: true } })
    expect(s.summary).toMatch(/^For project "Alpha": stop time tracking \(nobody can log time on it\), require approval of logged time\./)
    expect(writes(h)).toEqual([
      { method: 'PUT', path: `/api/projects/${PROJECT}`, body: { clients: [ANA] } },
      { method: 'PUT', path: `/api/projects/${PROJECT}`, body: { clients: [] } },
      { method: 'PUT', path: `/api/projects/${PROJECT}`, body: { settings: { allowTimeTracking: false, requireApproval: true } } },
    ])
    for (const settings of [{ kanbanStatuses: [] }, { notifications: {} }, {}]) {
      expect((await h.confirmed('project_team', { id: PROJECT, action: 'set_settings', settings })).result.isError, JSON.stringify(settings)).toBe(true)
    }
    expect((await h.confirmed('project_team', { id: PROJECT, action: 'set_settings', settings: { allowTimeTracking: true }, budget: { total: 1 } })).result.isError).toBe(true)
    expect(writes(h)).toHaveLength(3)
  })

  it('set_capacity: only for someone on the team; "me" resolved', async () => {
    const h = kanvaro(member('standup:configure'))
    expect((await h.confirmed('project_team', { id: PROJECT, action: 'set_capacity', memberId: ANA, dailyHours: 6 })).text).toBe('That person is not on the project team.')
    const r = await h.confirmed('project_team', { id: PROJECT, action: 'set_capacity', memberId: 'me', dailyHours: 6, effectiveFrom: '2026-12-07' })
    expect(r.summary).toMatch(/^Set Me Myself's capacity on project "Alpha" to 6 hours a day from 2026-12-07\./)
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/projects/${PROJECT}/member-capacity`, body: { memberId: ME, dailyCapacityHours: 6, effectiveFrom: '2026-12-07' } }])
  })

  it('a person the user cannot see is "not found" before anyone is asked; rates never come back', async () => {
    const h = kanvaro(member('project:manage_team'))
    const unknown = '6650f1c2a9e4b3d2c1f00bff'
    expect((await h.confirmed('project_team', { id: PROJECT, action: 'add_member', memberId: unknown })).text).toBe('Not found, or you do not have access to it.')
    expect(writes(h)).toHaveLength(0)
    const r = await h.confirmed('project_team', { id: PROJECT, action: 'add_member', memberId: ANA })
    expect(JSON.stringify(r.json)).not.toMatch(/hourlyRate|budget/)
  })
})
