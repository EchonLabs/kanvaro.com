/**
 * PUT /api/members input checks ported from feat/mcp-server (PR #929): a
 * malformed `updates` payload is refused, a non-string first name is a 400
 * rather than a crash, and deactivating a member revokes their OAuth tokens.
 */
import { NextRequest } from 'next/server'
import { Role, ROLE_PERMISSIONS } from '@/lib/permissions/permission-definitions'

const perms = (role: Role) => ({
  globalPermissions: [...ROLE_PERMISSIONS[role]],
  projectPermissions: new Map(),
  projectRoles: new Map(),
  userRole: role
})

afterEach(() => jest.resetModules())

function load(opts: { revokeFails?: boolean } = {}) {
  const save = jest.fn()
  const member = { _id: 'm1', role: Role.TEAM_MEMBER, isActive: true, firstName: 'Ann', lastName: 'Lee', save }
  const revokeAllForUser = opts.revokeFails
    ? jest.fn().mockRejectedValue(new Error('redis down'))
    : jest.fn().mockResolvedValue(undefined)

  jest.doMock('@/lib/db-config', () => ({ __esModule: true, default: jest.fn() }))
  jest.doMock('@/lib/auth-utils', () => ({
    authenticateUser: jest.fn().mockResolvedValue({ user: { id: 'admin1', organization: 'org1', role: Role.ADMIN } })
  }))
  jest.doMock('@/lib/permissions/permission-service', () => {
    const real = jest.requireActual('@/lib/permissions/permission-service')
    return {
      PermissionService: {
        getUserPermissions: jest.fn().mockResolvedValue(perms(Role.ADMIN)),
        hasPermissionIn: real.PermissionService.hasPermissionIn,
        isGrantedIn: real.PermissionService.isGrantedIn,
        hasPermission: jest.fn().mockResolvedValue(true)
      }
    }
  })
  jest.doMock('@/models/User', () => ({ User: { findOne: jest.fn().mockResolvedValue(member) } }))
  jest.doMock('@/models/UserInvitation', () => ({ UserInvitation: {} }))
  jest.doMock('@/models/Project', () => ({ Project: { updateMany: jest.fn() } }))
  jest.doMock('@/lib/standup/carry-forward-service', () => ({ convertOpenAllocationsToCarryForward: jest.fn() }))
  jest.doMock('@/lib/oauth', () => ({ revokeAllForUser }))

  return { route: require('@/app/api/members/route'), save, revokeAllForUser }
}

const put = (updates: unknown) =>
  new NextRequest('http://localhost/x', { method: 'PUT', body: JSON.stringify({ memberId: 'm1', updates }) })

describe('PUT /api/members input checks', () => {
  it.each([[[]], ['x'], [null]])('returns 400 for updates = %p and saves nothing', async (updates) => {
    const { route, save } = load()
    const res = await route.PUT(put(updates))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('Invalid updates payload')
    expect(save).not.toHaveBeenCalled()
  })

  it('returns 400 for a non-string firstName instead of crashing', async () => {
    const { route, save } = load()
    const res = await route.PUT(put({ firstName: 1 }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('First name must be at least 2 characters')
    expect(save).not.toHaveBeenCalled()
  })
})

describe('PUT /api/members OAuth revocation', () => {
  it('revokes OAuth tokens when a member is deactivated', async () => {
    const { route, revokeAllForUser } = load()
    expect((await route.PUT(put({ isActive: false }))).status).toBe(200)
    expect(revokeAllForUser).toHaveBeenCalledWith('m1')
  })

  it('still succeeds when revoking OAuth tokens throws', async () => {
    const { route, save } = load({ revokeFails: true })
    expect((await route.PUT(put({ isActive: false }))).status).toBe(200)
    expect(save).toHaveBeenCalled()
  })

  it('does not revoke when the member stays active', async () => {
    const { route, revokeAllForUser } = load()
    expect((await route.PUT(put({ firstName: 'Anna' }))).status).toBe(200)
    expect(revokeAllForUser).not.toHaveBeenCalled()
  })
})
