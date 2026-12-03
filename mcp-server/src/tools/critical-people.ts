/**
 * Critical write tools, group C (task 5b): who is in the organisation and what they may do.
 * Catalogue row C10, people_admin:
 *   invite, cancel_invite     invitations to join
 *   update_member             name, employee code, system role
 *   deactivate, reactivate    stop or restore someone's access (reversible)
 *   set_custom_role           give or take away a custom role
 *
 * Every call needs the user's confirmation in the client (decision D5, define.ts); the summary
 * says what the person will be able to do. Kanvaro's people routes (fixed in #927, F1/F11) check
 * the permission and that nobody grants more than they hold or changes someone above them; the
 * server reads the person first and adds:
 * - Deactivation instead of deletion: Kanvaro's member delete removes the account for good, leaves
 *   their work pointing at nobody, and doesn't revoke their sign-in (finding F31). Deactivating
 *   is reversible and ends their sessions, Claude's included. Account deletion is not offered.
 * - Never on yourself: no role change, deactivation or custom role for the signed-in user.
 * - No rates (finance_write) and no raw fields: only the listed ones, in Kanvaro's names.
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { actionFields, given, kanvaroId, unwrap } from './inputs.js'
import { KanvaroError, apiPath } from '../kanvaro/client.js'

type Item = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && '_id' in v ? String(v._id) : '')
const nameOf = (u: Item) => [str(u.firstName), str(u.lastName)].filter(Boolean).join(' ') || str(u.email) || 'this person'

const SYSTEM_ROLES = ['admin', 'human_resource', 'project_manager', 'team_member', 'client', 'viewer'] as const
type SystemRole = (typeof SYSTEM_ROLES)[number]
const ROLE_TEXT: Record<SystemRole, string> = {
  admin: 'Administrator: can do everything, including managing people, roles and settings',
  human_resource: 'Human Resource: manages people, time and finance',
  project_manager: 'Project Manager: runs projects, sprints and stand-ups, and can see every project',
  team_member: 'Team Member: works on the projects they are added to',
  client: 'Client: sees the projects they are the client of',
  viewer: 'Viewer: read-only access to their projects',
}

const ACTIONS = {
  invite: { fields: ['email', 'role', 'customRoleId', 'firstName', 'lastName'], required: ['email'] },
  cancel_invite: { fields: ['invitationId'], required: ['invitationId'] },
  update_member: { fields: ['memberId', 'firstName', 'lastName', 'employeeCode', 'role'], required: ['memberId'] },
  deactivate: { fields: ['memberId'], required: ['memberId'] },
  reactivate: { fields: ['memberId'], required: ['memberId'] },
  set_custom_role: { fields: ['memberId', 'customRoleId'], required: ['memberId', 'customRoleId'] },
} as const
type Action = keyof typeof ACTIONS

interface Input {
  action: Action
  email?: string
  role?: SystemRole
  customRoleId?: string | null
  firstName?: string
  lastName?: string
  invitationId?: string
  memberId?: string
  employeeCode?: string
}

type Request = { method: 'POST' | 'PUT' | 'DELETE'; path: string; query?: Record<string, string>; body?: Record<string, unknown> }

/**
 * A person in the organisation, read as the user from the members list: Kanvaro's single-user
 * read returns active people only, without their status or employee code, so someone deactivated
 * could not be found to reactivate.
 */
async function person(ctx: ToolContext, id: string): Promise<Item> {
  const r = unwrap(await ctx.kanvaro.get('/api/members')) as { members?: Item[] }
  const u = (r.members ?? []).find(m => idOf(m._id) === id)
  if (!u) throw new KanvaroError('not_found')
  return u
}

/** A custom role's name and how many permissions it holds, read as the user. */
async function customRole(ctx: ToolContext, id: string): Promise<{ name: string; count: number }> {
  const r = unwrap(await ctx.kanvaro.get(apiPath('roles', id))) as Item
  return { name: str(r.name) || 'custom role', count: Array.isArray(r.permissions) ? r.permissions.length : 0 }
}

async function plan(i: Input, ctx: ToolContext): Promise<{ summary: string; request: Request }> {
  const a = ACTIONS[i.action]
  actionFields(i as unknown as Record<string, unknown>, [...a.fields], [...a.required])
  if (i.memberId && i.memberId === ctx.userId && i.action !== 'update_member') throw new ToolInputError('You cannot do this to your own account.')
  switch (i.action) {
    case 'invite': {
      if ((i.role === undefined) === (i.customRoleId === undefined || i.customRoleId === null)) throw new ToolInputError('Give either a role or a customRoleId.')
      let as: string
      if (i.role) as = `as ${ROLE_TEXT[i.role]}`
      else {
        const r = await customRole(ctx, i.customRoleId!)
        as = `with the custom role "${r.name}" (${r.count} permissions)`
      }
      const name = [i.firstName, i.lastName].filter(Boolean).join(' ')
      return {
        summary: `Invite ${name ? `${name} <${i.email!}>` : i.email!} to the organisation ${as}. They get an email with a sign-up link, valid for 7 days.`,
        request: { method: 'POST', path: '/api/members/invite', body: given({ email: i.email, role: i.role ?? i.customRoleId, firstName: i.firstName, lastName: i.lastName }) },
      }
    }
    case 'cancel_invite': {
      const r = unwrap(await ctx.kanvaro.get('/api/members', { paging: { page: 1, limit: 1 } })) as { pendingInvitations?: Item[] }
      const inv = (r.pendingInvitations ?? []).find(x => idOf(x._id) === i.invitationId)
      if (!inv) throw new ToolInputError('That invitation is not pending (accepted, expired or not found).')
      return { summary: `Cancel the invitation for ${str(inv.email)}; its sign-up link stops working.`, request: { method: 'DELETE', path: '/api/members/cancel-invitation', query: { invitationId: i.invitationId! } } }
    }
    case 'update_member': {
      const u = await person(ctx, i.memberId!)
      if (i.memberId === ctx.userId && i.role !== undefined) throw new ToolInputError('You cannot change your own role.')
      const updates = given({ firstName: i.firstName, lastName: i.lastName, memberId: i.employeeCode, role: i.role })
      const labels: Record<string, string> = { firstName: 'first name', lastName: 'last name', memberId: 'employee code', role: 'role' }
      const changes = Object.entries(updates).filter(([k, v]) => str(u[k]) !== str(v)).map(([k, v]) => `${labels[k]} ${str(u[k]) || 'not set'} → ${str(v)}`)
      if (!changes.length) throw new ToolInputError('Give at least one field to change.')
      const roleNote = i.role && i.role !== u.role ? ` As ${ROLE_TEXT[i.role]}.` : ''
      return { summary: `Change ${nameOf(u)} (${str(u.email)}): ${changes.join('; ')}.${roleNote}`, request: { method: 'PUT', path: '/api/members', body: { memberId: i.memberId, updates } } }
    }
    case 'deactivate':
    case 'reactivate': {
      const u = await person(ctx, i.memberId!)
      const active = i.action === 'reactivate'
      if (u.isActive === active) throw new ToolInputError(`${nameOf(u)} is already ${active ? 'active' : 'deactivated'}.`)
      return {
        summary: active
          ? `Reactivate ${nameOf(u)} (${str(u.email)}): they can sign in again with their role (${str(u.role)}).`
          : `Deactivate ${nameOf(u)} (${str(u.email)}): they can no longer sign in, and their sessions, including Claude, are ended. Their work stays. They can be reactivated later.`,
        request: { method: 'PUT', path: '/api/members', body: { memberId: i.memberId, updates: { isActive: active } } },
      }
    }
    case 'set_custom_role': {
      const u = await person(ctx, i.memberId!)
      if (i.customRoleId === null) {
        return { summary: `Take away ${nameOf(u)}'s custom role; they keep only their role (${str(u.role)}).`, request: { method: 'PUT', path: apiPath('users', i.memberId!, 'role'), body: { customRoleId: null } } }
      }
      const r = await customRole(ctx, i.customRoleId!)
      return {
        summary: `Give ${nameOf(u)} (${str(u.email)}) the custom role "${r.name}": ${r.count} permissions on top of their role (${str(u.role)}).`,
        request: { method: 'PUT', path: apiPath('users', i.memberId!, 'role'), body: { customRoleId: i.customRoleId } },
      }
    }
  }
}

const name_ = () => z.string().trim().min(2).max(60)

const peopleAdmin = defineTool({
  name: 'people_admin',
  title: 'Manage people',
  description: descriptionOf('people_admin'),
  kind: 'critical',
  input: {
    action: z.enum(Object.keys(ACTIONS) as [Action, ...Action[]]),
    email: z.string().email().max(200).optional().describe('invite.'),
    role: z.enum(SYSTEM_ROLES).optional().describe('invite, update_member: a system role.'),
    customRoleId: kanvaroId().nullable().optional().describe('invite, set_custom_role: a custom role (organization_get roles); null takes it away.'),
    firstName: name_().optional(),
    lastName: name_().optional(),
    invitationId: kanvaroId().optional().describe('cancel_invite (people_list shows pending invitations).'),
    memberId: kanvaroId().optional().describe('The person.'),
    employeeCode: z.string().trim().min(1).max(40).optional().describe('update_member: their employee number.'),
  },
  filter: { data: true },
  target: i => (i.memberId ? `user:${i.memberId}` : i.invitationId ? `invitation:${i.invitationId}` : 'invitation'),
  preview: async (i, ctx) => (await plan(i, ctx)).summary,
  run: async (i, ctx) => {
    const { request: r } = await plan(i, ctx) // again, just before changing anything
    const res = r.method === 'POST' ? await ctx.kanvaro.post(r.path, { body: r.body })
      : r.method === 'PUT' ? await ctx.kanvaro.put(r.path, { body: r.body })
      : await ctx.kanvaro.delete(r.path, { query: r.query })
    return { data: unwrap(res) }
  },
})

// --- C11 roles_admin --------------------------------------------------------------------------

/**
 * Catalogue row C11: the organisation's custom roles. Kanvaro's role routes (fixed in #927, F11)
 * check the manage-roles permission, that every permission exists, and that nobody puts in (or
 * takes out) a permission they don't hold themselves; a role that people have can't be deleted.
 * The server adds: the summary lists the permissions by area and names the powerful ones, and says
 * how many people a change reaches at once; updates read the role and send it back whole with
 * only the change (Kanvaro replaces name, description and permissions together).
 */
const PERMISSION = /^[a-z_]+:[a-z_]+$/
/** Permissions that change who can do what, or touch money and approvals. */
const POWERFUL = /^(user:(manage_roles|delete|create|update|deactivate|invite|activate)|organization:|financial:|team:(remove|edit|invite)|time_tracking:(approve|delete|update|bulk_upload_all)|project:delete|documentation:delete)/

/** "test_case: create, update; test_plan: manage" */
function byArea(perms: readonly string[]): string {
  const areas = new Map<string, string[]>()
  for (const p of [...perms].sort()) {
    const [area = p, action = ''] = p.split(':')
    areas.set(area, [...(areas.get(area) ?? []), action])
  }
  return [...areas].map(([area, actions]) => `${area}: ${actions.join(', ')}`).join('; ')
}
const powerfulNote = (perms: readonly string[]) => {
  const p = perms.filter(x => POWERFUL.test(x)).sort()
  return p.length ? ` It includes powerful permissions: ${p.join(', ')}.` : ''
}

const ROLE_ACTIONS = {
  create: { fields: ['name', 'description', 'permissions'], required: ['name', 'description', 'permissions'] },
  update: { fields: ['roleId', 'name', 'description', 'addPermissions', 'removePermissions'], required: ['roleId'] },
  delete: { fields: ['roleId'], required: ['roleId'] },
} as const
type RoleAction = keyof typeof ROLE_ACTIONS

interface RoleInput {
  action: RoleAction
  roleId?: string
  name?: string
  description?: string
  permissions?: string[]
  addPermissions?: string[]
  removePermissions?: string[]
}

async function rolePlan(i: RoleInput, ctx: ToolContext): Promise<{ summary: string; request: Request }> {
  const a = ROLE_ACTIONS[i.action]
  actionFields(i as unknown as Record<string, unknown>, [...a.fields], [...a.required])
  if (i.action === 'create') {
    const perms = [...new Set(i.permissions)]
    return {
      summary: `Create the custom role "${i.name!}" with ${perms.length} permissions: ${byArea(perms)}.${powerfulNote(perms)}`,
      request: { method: 'POST', path: '/api/roles', body: { name: i.name, description: i.description, permissions: perms } },
    }
  }
  const role = unwrap(await ctx.kanvaro.get(apiPath('roles', i.roleId!))) as Item
  const current = Array.isArray(role.permissions) ? (role.permissions as unknown[]).map(str) : []
  const people = typeof role.userCount === 'number' ? role.userCount : 0
  const who = people ? `${people} ${people === 1 ? 'person has' : 'people have'} it` : 'nobody has it yet'
  if (i.action === 'delete') {
    if (people) throw new ToolInputError(`${who}; take it away from them first (people_admin set_custom_role).`)
    return { summary: `Delete the custom role "${str(role.name)}" (${current.length} permissions; ${who}).`, request: { method: 'DELETE', path: apiPath('roles', i.roleId!) } }
  }
  const add = (i.addPermissions ?? []).filter(p => !current.includes(p))
  const remove = (i.removePermissions ?? []).filter(p => current.includes(p))
  const overlap = (i.addPermissions ?? []).filter(p => (i.removePermissions ?? []).includes(p))
  if (overlap.length) throw new ToolInputError(`Both added and removed: ${overlap.join(', ')}.`)
  const permissions = [...current.filter(p => !remove.includes(p)), ...add]
  const name = i.name ?? str(role.name)
  const description = i.description ?? str(role.description)
  const changes = [
    name !== str(role.name) && `name "${str(role.name)}" → "${name}"`,
    description !== str(role.description) && 'new description',
    add.length && `add ${byArea(add)}`,
    remove.length && `remove ${byArea(remove)}`,
  ].filter(Boolean)
  if (!changes.length) throw new ToolInputError('Nothing to change: give a new name or description, or permissions to add or remove that differ from the role\'s.')
  return {
    summary: `Change the custom role "${str(role.name)}" (${who}): ${changes.join('; ')}. Everyone with it gets the change at once.${powerfulNote(add)}`,
    request: { method: 'PUT', path: apiPath('roles', i.roleId!), body: { name, description, permissions } },
  }
}

const permissionList = () => z.array(z.string().regex(PERMISSION, 'must be a permission like task:create')).max(200)

const rolesAdmin = defineTool({
  name: 'roles_admin',
  title: 'Manage custom roles',
  description: descriptionOf('roles_admin'),
  kind: 'critical',
  input: {
    action: z.enum(['create', 'update', 'delete']),
    roleId: kanvaroId().optional().describe('update, delete: the custom role (organization_get roles).'),
    name: z.string().trim().min(2).max(60).optional(),
    description: z.string().trim().min(1).max(500).optional(),
    permissions: permissionList().min(1).optional().describe('create: the permissions, e.g. ["task:create", "task:update"].'),
    addPermissions: permissionList().optional().describe('update.'),
    removePermissions: permissionList().optional().describe('update.'),
  },
  filter: { data: true },
  target: i => (i.roleId ? `role:${i.roleId}` : 'role'),
  preview: async (i, ctx) => (await rolePlan(i, ctx)).summary,
  run: async (i, ctx) => {
    const { request: r } = await rolePlan(i, ctx) // again, just before changing anything
    const res = r.method === 'POST' ? await ctx.kanvaro.post(r.path, { body: r.body })
      : r.method === 'PUT' ? await ctx.kanvaro.put(r.path, { body: r.body })
      : await ctx.kanvaro.delete(r.path)
    return { data: unwrap(res) }
  },
})

export const criticalPeopleTools: readonly Tool[] = [peopleAdmin, rolesAdmin]
