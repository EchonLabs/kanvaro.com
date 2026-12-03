/**
 * Task 5b, C10: people_admin against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: what the user is told the person will be able to do,
 * the exact request (listed fields only, Kanvaro's names), deactivation instead of deletion (F31),
 * and never acting on your own account.
 */
import { describe, expect, it } from 'vitest'
import type { Reply, Sent } from './helpers/tools.js'
import { ME, harness, ok } from './helpers/tools.js'

const BO = '6650f1c2a9e4b3d2c1f00b02'
const ROLE = '6650f1c2a9e4b3d2c1f00f01'
const INV = '6650f1c2a9e4b3d2c1f00f02'
const GONE = '6650f1c2a9e4b3d2c1f00b07'

function kanvaro(extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (method === 'GET' && path === `/api/roles/${ROLE}`) return ok({ success: true, data: { _id: ROLE, name: 'QA lead', permissions: ['test_case:create', 'test_case:update', 'test_plan:manage'] } })
    if (method === 'GET' && path === '/api/members') {
      return ok({ success: true, data: {
        members: [
          { _id: BO, firstName: 'Bo', lastName: 'Lee', email: 'bo@x', role: 'team_member', isActive: true, memberId: 'E-7', hourlyRate: 50 },
          { _id: ME, firstName: 'Me', lastName: 'Myself', email: 'me@x', role: 'admin', isActive: true },
          { _id: GONE, firstName: 'Old', lastName: 'Hand', email: 'old@x', role: 'viewer', isActive: false },
        ],
        pendingInvitations: [{ _id: INV, email: 'ana@x', role: 'viewer' }],
      } })
    }
    return ok({ success: true, data: { id: BO, role: 'team_member', hourlyRate: 50 } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('people_admin (C10)', () => {
  it('invite: says what the role can do; a system role or a custom role, not both', async () => {
    const h = kanvaro()
    const r = await h.confirmed('people_admin', { action: 'invite', email: 'ana@example.com', role: 'project_manager', firstName: 'Ana', lastName: 'Silva' })
    expect(r.summary).toMatch(/^Invite Ana Silva <ana@example\.com> to the organisation as Project Manager: runs projects, sprints and stand-ups, and can see every project\. They get an email with a sign-up link, valid for 7 days\./)
    const c = await h.confirmed('people_admin', { action: 'invite', email: 'cy@example.com', customRoleId: ROLE })
    expect(c.summary).toMatch(/with the custom role "QA lead" \(3 permissions\)/)
    expect(writes(h)).toEqual([
      { method: 'POST', path: '/api/members/invite', body: { email: 'ana@example.com', role: 'project_manager', firstName: 'Ana', lastName: 'Silva' } },
      { method: 'POST', path: '/api/members/invite', body: { email: 'cy@example.com', role: ROLE } },
    ])
    expect((await h.confirmed('people_admin', { action: 'invite', email: 'x@example.com', role: 'viewer', customRoleId: ROLE })).text).toBe('Give either a role or a customRoleId.')
    expect((await h.confirmed('people_admin', { action: 'invite', email: 'not-an-email', role: 'viewer' })).result.isError).toBe(true)
  })

  it('cancel_invite: only a pending invitation; names the email', async () => {
    const h = kanvaro()
    expect((await h.confirmed('people_admin', { action: 'cancel_invite', invitationId: INV })).summary).toMatch(/^Cancel the invitation for ana@x; its sign-up link stops working\./)
    expect(writes(h)).toEqual([{ method: 'DELETE', path: '/api/members/cancel-invitation' }])
    expect(h.calls.at(-1)?.searchParams.get('invitationId')).toBe(INV)
    expect((await h.confirmed('people_admin', { action: 'cancel_invite', invitationId: BO })).text).toBe('That invitation is not pending (accepted, expired or not found).')
  })

  it('update_member: only the listed fields, in Kanvaro\'s names; current → new; no rates', async () => {
    const h = kanvaro()
    const r = await h.confirmed('people_admin', { action: 'update_member', memberId: BO, role: 'project_manager', employeeCode: 'E-8' })
    expect(r.summary).toMatch(/^Change Bo Lee \(bo@x\): employee code E-7 → E-8; role team_member → project_manager\. As Project Manager:/)
    expect(writes(h)).toEqual([{ method: 'PUT', path: '/api/members', body: { memberId: BO, updates: { memberId: 'E-8', role: 'project_manager' } } }])
    expect(JSON.stringify(r.json)).not.toContain('hourlyRate')
    for (const extra of [{ hourlyRate: 90 }, { isActive: false }, { role: 'super_admin' }]) {
      expect((await h.confirmed('people_admin', { action: 'update_member', memberId: BO, ...extra })).result.isError, JSON.stringify(extra)).toBe(true)
    }
    expect((await h.confirmed('people_admin', { action: 'update_member', memberId: BO, employeeCode: 'E-7' })).text).toBe('Give at least one field to change.')
  })

  it('deactivate instead of delete (F31): ends sessions, reversible; reactivate', async () => {
    const h = kanvaro()
    expect((await h.confirmed('people_admin', { action: 'deactivate', memberId: BO })).summary).toMatch(/^Deactivate Bo Lee \(bo@x\): they can no longer sign in, and their sessions, including Claude, are ended\. Their work stays\./)
    expect(writes(h)).toEqual([{ method: 'PUT', path: '/api/members', body: { memberId: BO, updates: { isActive: false } } }])
    expect((await h.confirmed('people_admin', { action: 'reactivate', memberId: BO })).text).toBe('Bo Lee is already active.')
    // Someone deactivated can be found and reactivated (Kanvaro's single-user read shows active people only).
    expect((await h.confirmed('people_admin', { action: 'reactivate', memberId: GONE })).summary).toMatch(/^Reactivate Old Hand \(old@x\): they can sign in again with their role \(viewer\)\./)
    expect((await h.confirmed('people_admin', { action: 'remove_member', memberId: BO })).result.isError).toBe(true)
    expect(h.sent.filter(s => s.method === 'DELETE')).toHaveLength(0)
  })

  it('set_custom_role: names the role and its size; null takes it away', async () => {
    const h = kanvaro()
    expect((await h.confirmed('people_admin', { action: 'set_custom_role', memberId: BO, customRoleId: ROLE })).summary).toMatch(/^Give Bo Lee \(bo@x\) the custom role "QA lead": 3 permissions on top of their role \(team_member\)\./)
    expect((await h.confirmed('people_admin', { action: 'set_custom_role', memberId: BO, customRoleId: null })).summary).toMatch(/^Take away Bo Lee's custom role/)
    expect(writes(h)).toEqual([
      { method: 'PUT', path: `/api/users/${BO}/role`, body: { customRoleId: ROLE } },
      { method: 'PUT', path: `/api/users/${BO}/role`, body: { customRoleId: null } },
    ])
  })

  it('never on your own account: role, deactivation or custom role', async () => {
    const h = kanvaro()
    expect((await h.confirmed('people_admin', { action: 'deactivate', memberId: ME })).text).toBe('You cannot do this to your own account.')
    expect((await h.confirmed('people_admin', { action: 'set_custom_role', memberId: ME, customRoleId: ROLE })).text).toBe('You cannot do this to your own account.')
    expect((await h.confirmed('people_admin', { action: 'update_member', memberId: ME, role: 'viewer' })).text).toBe('You cannot change your own role.')
    expect(writes(h)).toHaveLength(0)
    // Your own name is fine.
    await h.confirmed('people_admin', { action: 'update_member', memberId: ME, firstName: 'Mia' })
    expect(writes(h)).toEqual([{ method: 'PUT', path: '/api/members', body: { memberId: ME, updates: { firstName: 'Mia' } } }])
  })
})
