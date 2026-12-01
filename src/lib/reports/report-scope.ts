import { Types } from 'mongoose'
import { Project } from '@/models/Project'
import { PermissionService, type UserPermissions } from '@/lib/permissions/permission-service'
import { projectScopeOf, type ProjectScope } from '@/lib/permissions/project-scope'

/**
 * The projects a caller may see in a report.
 *
 * `reporting:view` and `financial:read` are GLOBAL permissions held by every
 * role (viewer and client included), so checking them never says anything about
 * a particular project: `hasPermission(user, REPORTING_VIEW, projectId)` ignores
 * the project. Reports must therefore also be limited to the caller's projects:
 * admins and `project:view_all` see every project in their organisation, everyone
 * else only the projects they are on. Always limited to the caller's organisation.
 */
export interface ReportScope {
  permissions: UserPermissions
  scope: ProjectScope
  /** Non-deleted projects in the caller's organisation that the caller may see. */
  projectIds: Types.ObjectId[]
}

export async function resolveReportScope(user: { id: string; organization: string }): Promise<ReportScope> {
  const permissions = await PermissionService.getUserPermissions(user.id)
  const scope = projectScopeOf(permissions)

  const query: Record<string, unknown> = {
    organization: new Types.ObjectId(String(user.organization)),
    is_deleted: { $ne: true }
  }
  if (!scope.allProjects) {
    query._id = {
      $in: scope.projectIds
        .filter((id) => Types.ObjectId.isValid(id))
        .map((id) => new Types.ObjectId(id))
    }
  }

  const projectIds = (await Project.find(query).select('_id').lean()).map((p: any) => p._id as Types.ObjectId)
  return { permissions, scope, projectIds }
}

export function reportIncludesProject(reportScope: ReportScope, projectId: string): boolean {
  return reportScope.projectIds.some((id) => String(id) === String(projectId))
}
