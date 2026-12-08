import { NextResponse } from 'next/server'
import { Permission, ProjectRole, Role } from '@/lib/permissions/permission-definitions'
import { PermissionService, READ_ONLY_ORG_ROLES } from '@/lib/permissions/permission-service'
import { hasTestPermission } from '@/lib/permissions/test-permission-helper'
import { Types } from 'mongoose'
import { Project } from '@/models/Project'

/**
 * Project roles that may see a project's test management data without a
 * global test read permission. Matches the single-item test routes: the
 * project's creator/manager, team members, QA lead and testers. Project viewers
 * and clients are not included.
 */
const TEST_PROJECT_ROLES: string[] = [
  ProjectRole.PROJECT_MANAGER,
  ProjectRole.PROJECT_MEMBER,
  ProjectRole.PROJECT_QA_LEAD,
  ProjectRole.PROJECT_TESTER
]

/**
 * The `project` filter for a test management list (decision record F8).
 *
 * The list endpoints (test cases, plans, suites) checked no permission and
 * returned everything in the organisation, so team members, clients and
 * viewers, who hold no test read permission, could read every project's test
 * data. Now:
 * - with the read permission (role or custom role) → every project, as before;
 * - otherwise → only projects where the caller holds one of TEST_PROJECT_ROLES.
 *
 * Returns the value for `query.project` (undefined = no restriction), or an
 * error response when `requestedProjectId` is outside what the caller may see.
 */
export async function resolveTestListProjectFilter(args: {
  user: { id: string; role: string }
  readPermission: Permission
  requestedProjectId?: string | null
}): Promise<{ filter: string | { $in: string[] } | undefined } | { error: NextResponse }> {
  const { user, readPermission, requestedProjectId } = args

  if (await hasTestPermission(user.id, user.role, readPermission)) {
    return { filter: requestedProjectId || undefined }
  }

  const permissions = await PermissionService.getUserPermissions(user.id)
  const allowed: string[] = []
  permissions.projectRoles.forEach((role, projectId) => {
    if (TEST_PROJECT_ROLES.includes(role)) allowed.push(projectId)
  })

  if (requestedProjectId) {
    return allowed.includes(requestedProjectId)
      ? { filter: requestedProjectId }
      : { error: NextResponse.json({ success: false, error: 'Access denied' }, { status: 403 }) }
  }
  return { filter: { $in: allowed } }
}

/**
 * Access to one project's test management data (F21).
 *
 * The item routes granted access from the role alone (`hasRolePerm || member`),
 * so QA engineers and testers created and edited suites, cases, plans and
 * results in projects they are not on, and, because the project was loaded
 * by id alone, in other organisations too.
 *
 * - The project must be in the caller's organisation (else 404).
 * - read: the read permission covers the organisation (the F8 rule, as for
 *   the lists); otherwise a TEST_PROJECT_ROLES role on the project.
 * - write: access to the project (on it, or admin / project:view_all) AND
 *   either the permission or a TEST_PROJECT_ROLES role on the project. An
 *   organisation viewer or client never gets write access from the project
 *   role: being on the team makes them a project member, but they only read.
 *
 * Returns null when allowed, or the error response.
 */
export async function checkTestItemAccess(args: {
  user: { id: string; role: string; organization: string }
  projectId: unknown
  permission: Permission
  mode: 'read' | 'write'
}): Promise<NextResponse | null> {
  const { user, permission, mode } = args
  const projectId = args.projectId == null ? '' : String(args.projectId)

  const notFound = NextResponse.json({ success: false, error: 'Project not found' }, { status: 404 })
  if (!Types.ObjectId.isValid(projectId)) return notFound
  if (!(await Project.exists({ _id: projectId, organization: user.organization, is_deleted: { $ne: true } }))) {
    return notFound
  }

  const hasRolePermission = await hasTestPermission(user.id, user.role, permission)
  const permissions = await PermissionService.getUserPermissions(user.id)
  const testRole = TEST_PROJECT_ROLES.includes(permissions.projectRoles.get(projectId) as string)
  const readOnlyOrgRole = READ_ONLY_ORG_ROLES.has(user.role as Role)
  const canAccess = PermissionService.canAccessProjectIn(permissions, projectId)

  const allowed = mode === 'read'
    ? hasRolePermission || (canAccess && testRole)
    : canAccess && (hasRolePermission || (testRole && !readOnlyOrgRole))

  return allowed ? null : NextResponse.json({ success: false, error: 'Access denied' }, { status: 403 })
}

export { escapeRegex } from '@/lib/text/escape-regex'
