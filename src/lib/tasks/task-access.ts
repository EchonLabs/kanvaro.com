import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionService, type UserPermissions } from '@/lib/permissions/permission-service'

/** The task fields `canViewTask` needs (lean or hydrated). */
export interface TaskAccessShape {
  project?: unknown
  createdBy?: unknown
  assignedTo?: Array<{ user?: unknown } | null> | null
}

const idOf = (value: any): string => String(value?._id ?? value ?? '')

/**
 * Can this caller open this task? The rule of `GET /api/tasks/{id}`:
 * task:view_all or project:view_all; otherwise the assignee, the creator, or
 * task:view_assigned_projects on a project the caller can access. Also
 * anyone whose project role grants task:update on the task's project.
 *
 * F22/F23/F25: delete, bulk and comment routes checked a role permission held
 * organisation-wide, so people changed tasks they cannot even open. Check this
 * first, and answer 404 (not 403) when it fails, as GET does.
 */
export function canViewTask(permissions: UserPermissions, task: TaskAccessShape, userId: string): boolean {
  if (
    PermissionService.hasPermissionIn(permissions, Permission.TASK_VIEW_ALL) ||
    PermissionService.hasPermissionIn(permissions, Permission.PROJECT_VIEW_ALL)
  ) {
    return true
  }
  if (idOf(task.createdBy) === String(userId)) return true
  if (Array.isArray(task.assignedTo) && task.assignedTo.some((a) => a && idOf(a.user) === String(userId))) {
    return true
  }
  const projectId = idOf(task.project)
  if (!projectId) return false
  // Someone whose role ON THIS PROJECT lets them edit its tasks (project
  // manager, QA lead, tester) works on all of them. Only the project grant
  // counts: task:update held organisation-wide (QA, testers) says nothing
  // about a particular project.
  if (permissions.projectPermissions.get(projectId)?.includes(Permission.TASK_UPDATE)) return true
  return (
    PermissionService.hasPermissionIn(permissions, Permission.TASK_VIEW_ASSIGNED_PROJECTS, projectId) &&
    PermissionService.canAccessProjectIn(permissions, projectId)
  )
}
