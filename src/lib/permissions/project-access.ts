import { NextResponse } from 'next/server'
import { Types } from 'mongoose'
import { Project } from '@/models/Project'
import { Permission } from './permission-definitions'
import { PermissionService, type UserPermissions } from './permission-service'

/**
 * Role permission PLUS access to this project, in the caller's organisation.
 *
 * Many routes checked only `PermissionService.hasPermission(user, perm, projectId)`.
 * That returns true for any permission the role holds organisation-wide without
 * looking at the project, so team members, QA engineers and testers could write
 * into projects they are not on, and routes that loaded the project with
 * `findById` reached other organisations too.
 *
 * Access follows the shared rule (`canAccessProjectIn`): admins and
 * `project:view_all` see every project in their organisation, everyone else
 * the projects they are on (team member, creator, client or project role).
 */
export type ProjectAccessResult =
  | { ok: true; permissions: UserPermissions }
  | { ok: false; response: NextResponse }

export async function checkProjectAccess(args: {
  user: { id: string; organization: string }
  projectId: unknown
  /** Also required, for this project (global grant or project-role grant). */
  permission?: Permission
  /** Pass permissions already loaded to avoid a second load. */
  permissions?: UserPermissions
}): Promise<ProjectAccessResult> {
  const { user, permission } = args
  const projectId = args.projectId == null ? '' : String(args.projectId)

  const notFound = () => ({
    ok: false as const,
    response: NextResponse.json({ success: false, error: 'Project not found' }, { status: 404 })
  })
  if (!Types.ObjectId.isValid(projectId)) return notFound()

  const exists = await Project.exists({
    _id: projectId,
    organization: user.organization,
    is_deleted: { $ne: true }
  })
  if (!exists) return notFound()

  const permissions = args.permissions ?? (await PermissionService.getUserPermissions(user.id))
  if (!PermissionService.canAccessProjectIn(permissions, projectId)) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: 'You do not have access to this project' },
        { status: 403 }
      )
    }
  }
  if (permission && !PermissionService.hasPermissionIn(permissions, permission, projectId)) {
    return {
      ok: false,
      response: NextResponse.json({ success: false, error: 'Insufficient permissions' }, { status: 403 })
    }
  }
  return { ok: true, permissions }
}
