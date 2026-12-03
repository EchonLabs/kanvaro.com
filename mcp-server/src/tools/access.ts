/**
 * The server's own permission check before a write (task 5a), for Kanvaro routes that check
 * too little (findings F17, F18): project statuses check nothing, project versions only
 * membership, and sprint events a "view" permission that the team member role holds for
 * every project.
 *
 * Kanvaro's `GET /api/auth/permissions` answers for the signed-in user: the projects they can
 * access and the permissions they hold, organisation-wide and per project. The check mirrors
 * Kanvaro's own `hasPermissionIn`, and adds the project-access condition its global grants skip.
 * It never widens access: Kanvaro still checks the write itself.
 */
import { KanvaroError, apiPath } from '../kanvaro/client.js'
import type { ToolContext } from './define.js'
import { unwrap } from './inputs.js'

interface UserPermissions {
  globalPermissions?: unknown
  projectPermissions?: unknown
  accessibleProjects?: unknown
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/**
 * Refuses unless the user can access `projectId` and holds every one of `permissions` there
 * (organisation-wide or for that project). A project they can't access is "not found", the
 * same answer as reading it.
 */
export async function requireAccess(ctx: ToolContext, projectId: string, ...permissions: string[]): Promise<void> {
  const p = await ctx.kanvaro.get<UserPermissions>('/api/auth/permissions')
  if (!strings(p.accessibleProjects).includes(projectId)) throw new KanvaroError('not_found')
  const global = strings(p.globalPermissions)
  const perProject = p.projectPermissions && typeof p.projectPermissions === 'object'
    ? strings((p.projectPermissions as Record<string, unknown>)[projectId])
    : []
  if (permissions.some(perm => !global.includes(perm) && !perProject.includes(perm))) throw new KanvaroError('forbidden')
}

/**
 * Refuses unless the user holds every one of `permissions` organisation-wide: for settings that
 * belong to no project, so Kanvaro's refusal comes before the confirmation form, not after it.
 */
export async function requireGlobal(ctx: ToolContext, ...permissions: string[]): Promise<void> {
  const p = await ctx.kanvaro.get<UserPermissions>('/api/auth/permissions')
  const global = strings(p.globalPermissions)
  if (permissions.some(perm => !global.includes(perm))) throw new KanvaroError('forbidden')
}

/** The project id of an item Kanvaro returned (`project` as an id or as `{ _id }`). */
export function projectOf(body: unknown): string {
  const item = unwrap(body) as { project?: unknown } | undefined
  const p = item?.project
  const id = typeof p === 'string' ? p : p && typeof p === 'object' && '_id' in p ? String(p._id) : ''
  if (!/^[0-9a-f]{24}$/i.test(id)) throw new KanvaroError('unexpected')
  return id
}

/** Reads a sprint as the user (so one they can't see is "not found") and returns its project. */
export async function sprintProject(ctx: ToolContext, sprintId: string): Promise<string> {
  return projectOf(await ctx.kanvaro.get(apiPath('sprints', sprintId)))
}
