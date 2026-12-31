/**
 * Task 5b, C11: roles_admin against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: every permission and the powerful ones are shown, how
 * many people a change reaches, updates sent back whole with only the change, and a role people
 * have is not offered for deletion.
 */
import { describe, expect, it } from 'vitest'
import type { Reply, Sent } from './helpers/tools.js'
import { harness, ok } from './helpers/tools.js'

const ROLE = '6650f1c2a9e4b3d2c1f00f01'
const UNUSED = '6650f1c2a9e4b3d2c1f00f03'

function kanvaro(extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (method === 'GET' && path === `/api/roles/${ROLE}`) return ok({ success: true, data: { _id: ROLE, name: 'QA lead', description: 'Leads testing', permissions: ['test_case:create', 'test_case:update'], userCount: 3 } })
    if (method === 'GET' && path === `/api/roles/${UNUSED}`) return ok({ success: true, data: { _id: UNUSED, name: 'Spare', description: 'x', permissions: ['task:read'], userCount: 0 } })
    return ok({ success: true, data: { _id: 'new', name: 'QA lead' } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('roles_admin (C11)', () => {
  it('create: every permission by area, and the powerful ones named', async () => {
    const h = kanvaro()
    const r = await h.confirmed('roles_admin', { action: 'create', name: 'Delivery lead', description: 'Runs delivery', permissions: ['task:create', 'task:update', 'user:manage_roles', 'financial:read', 'task:create'] })
    expect(r.summary).toMatch(/^Create the custom role "Delivery lead" with 4 permissions: financial: read; task: create, update; user: manage_roles\. It includes powerful permissions: financial:read, user:manage_roles\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: '/api/roles', body: { name: 'Delivery lead', description: 'Runs delivery', permissions: ['task:create', 'task:update', 'user:manage_roles', 'financial:read'] } }])
    expect((await h.confirmed('roles_admin', { action: 'create', name: 'Xy', description: 'x', permissions: ['Task Create'] })).result.isError).toBe(true)
    expect((await h.confirmed('roles_admin', { action: 'create', name: 'Xy', description: 'x' })).text).toBe('create needs: permissions.')
  })

  it('update: sends the whole role back with only the change; says how many people get it at once', async () => {
    const h = kanvaro()
    const r = await h.confirmed('roles_admin', { action: 'update', roleId: ROLE, addPermissions: ['test_plan:manage', 'organization:update'], removePermissions: ['test_case:update'] })
    expect(r.summary).toMatch(/^Change the custom role "QA lead" \(3 people have it\): add organization: update; test_plan: manage; remove test_case: update\. Everyone with it gets the change at once\. It includes powerful permissions: organization:update\./)
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/roles/${ROLE}`, body: { name: 'QA lead', description: 'Leads testing', permissions: ['test_case:create', 'test_plan:manage', 'organization:update'] } }])
    expect((await h.confirmed('roles_admin', { action: 'update', roleId: ROLE, addPermissions: ['test_case:create'] })).text).toMatch(/^Nothing to change/)
    expect((await h.confirmed('roles_admin', { action: 'update', roleId: ROLE, addPermissions: ['x:y'], removePermissions: ['x:y'] })).text).toBe('Both added and removed: x:y.')
    expect(writes(h)).toHaveLength(1)
  })

  it('delete: only a role nobody has', async () => {
    const h = kanvaro()
    expect((await h.confirmed('roles_admin', { action: 'delete', roleId: ROLE })).text).toBe('3 people have it; take it away from them first (people_admin set_custom_role).')
    expect((await h.confirmed('roles_admin', { action: 'delete', roleId: UNUSED })).summary).toMatch(/^Delete the custom role "Spare" \(1 permissions; nobody has it yet\)\./)
    expect(writes(h)).toEqual([{ method: 'DELETE', path: `/api/roles/${UNUSED}` }])
  })

  it('Kanvaro\'s refusal to grant beyond your own permissions is passed on plainly', async () => {
    const h = kanvaro((path, method) => (method === 'POST' ? { status: 403, body: { success: false, error: 'You cannot grant permissions you do not hold' } } : undefined))
    const r = await h.confirmed('roles_admin', { action: 'create', name: 'Boss', description: 'x', permissions: ['organization:delete'] })
    expect(r.text).toBe('You do not have permission to do this in Kanvaro. You cannot grant permissions you do not hold.')
  })
})
