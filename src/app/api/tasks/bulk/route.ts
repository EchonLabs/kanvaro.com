import { NextRequest, NextResponse } from 'next/server'
import connectDB from '@/lib/db-config'
import { Task } from '@/models/Task'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import { invalidateCache } from '@/lib/redis'
import { CompletionService } from '@/lib/completion-service'
import mongoose from 'mongoose'
import { Sprint } from '@/models/Sprint'
import { Project } from '@/models/Project'
import { canViewTask } from '@/lib/tasks/task-access'
import { allowedTaskStatuses } from '@/lib/tasks/project-statuses'
import { logActivity } from '@/lib/activity-logger'
import { syncSprintTeamFromTasks } from '@/lib/sprint-team-sync'

function scheduleTaskCacheInvalidation(projectIds: string[], organizationId: string) {
  // Best-effort cache invalidation: do not block the API response.
  // In environments where the process is short-lived (serverless), this may not always complete,
  // but cache entries will still expire naturally.
  setImmediate(() => {
    const invalidations: Promise<unknown>[] = []

    for (const projectId of projectIds) {
      if (projectId) {
        invalidations.push(invalidateCache(`tasks:*project:${projectId}*`))
      }
    }

    invalidations.push(invalidateCache(`tasks:*org:${organizationId}*`))

    void Promise.allSettled(invalidations)
  })
}

const BULK_EDITABLE_FIELDS = new Set(['status', 'priority', 'sprint', 'movedFromSprint', 'archived', 'completedAt'])

/** Values check for a bulk update. Returns an error message, or null when fine. */
async function checkBulkUpdates(
  updates: Record<string, any>,
  projectIds: string[],
  organizationId: string
): Promise<string | null> {
  if ('status' in updates) {
    if (typeof updates.status !== 'string' || !updates.status.trim()) return 'Invalid status - must be a string'
    for (const projectId of projectIds) {
      const allowed = await allowedTaskStatuses(projectId, organizationId)
      if (!allowed.has(updates.status)) return `Status "${updates.status}" is not available in every selected task's project`
    }
  }
  if ('priority' in updates) {
    const priorities = ((Task.schema.path('priority') as any)?.enumValues ?? []) as string[]
    if (typeof updates.priority !== 'string' || (priorities.length > 0 && !priorities.includes(updates.priority))) {
      return 'Invalid priority'
    }
  }
  if ('archived' in updates && typeof updates.archived !== 'boolean') return 'archived must be true or false'
  if ('completedAt' in updates && updates.completedAt !== null && Number.isNaN(new Date(updates.completedAt).getTime())) {
    return 'completedAt must be a date or null'
  }
  // A sprint belongs to one project: every task must be in that project.
  for (const field of ['sprint', 'movedFromSprint']) {
    if (!(field in updates) || updates[field] === null) continue
    const id = updates[field]
    if (typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id)) return `Invalid ${field}`
    // Looked up by _id: older sprints may have no organization field (see
    // sprints/[id]/complete, which backfills it). Their organisation is then
    // the one their project belongs to.
    const sprint = await Sprint.findById(id).select('project organization status').lean() as any
    if (!sprint) return 'Sprint not found'
    const inOrganization = sprint.organization
      ? String(sprint.organization) === String(organizationId)
      : !!(await Project.exists({ _id: sprint.project, organization: organizationId }))
    if (!inOrganization) return 'Sprint not found'
    if (projectIds.some((projectId) => projectId !== String(sprint.project))) {
      return 'Tasks can only be moved into a sprint of their own project'
    }
    if (field === 'sprint' && (sprint.status === 'completed' || sprint.status === 'cancelled')) {
      return 'Cannot move tasks to a completed or cancelled sprint'
    }
  }
  return null
}

export async function POST(request: NextRequest) {
  try {
    await connectDB()

    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { success: false, error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const userId = user.id
    const organizationId = user.organization

    let body
    try {
      body = await request.json()
    } catch (parseError) {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON in request body' },
        { status: 400 }
      )
    }

    const { action, taskIds, updates } = body

    if (!action || !taskIds || !Array.isArray(taskIds) || taskIds.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Action and taskIds are required' },
        { status: 400 }
      )
    }

    // Validate taskIds are valid ObjectIds
    const validTaskIds = taskIds.filter(id => {
      try {
        return id && typeof id === 'string' && id.length === 24
      } catch {
        return false
      }
    })

    if (validTaskIds.length !== taskIds.length) {
      return NextResponse.json(
        { success: false, error: 'All taskIds must be valid ObjectIds' },
        { status: 400 }
      )
    }

    // F25: only `update` remains. `delete` removed tasks with task:update and
    // no membership check, and nothing in the app used it.
    if (action !== 'update') {
      return NextResponse.json(
        { success: false, error: 'Invalid action. Supported actions: update' },
        { status: 400 }
      )
    }

    const tasks = await Task.find({ _id: { $in: validTaskIds }, organization: organizationId })
      .select('project createdBy assignedTo sprint')
      .lean() as any[]

    // F25: every task must be one the caller can open (404 otherwise, as on
    // GET), and the caller needs task:update in each task's own project.
    const permissions = await PermissionService.getUserPermissions(userId)
    if (tasks.length !== validTaskIds.length || tasks.some((t) => !canViewTask(permissions, t, userId))) {
      return NextResponse.json(
        { success: false, error: 'One or more tasks not found or access denied' },
        { status: 404 }
      )
    }

    const projectIds = Array.from(
      new Set(tasks.map((t) => t.project?.toString()).filter(Boolean))
    ) as string[]

    for (const projectId of projectIds) {
      if (
        !PermissionService.hasPermissionIn(permissions, Permission.TASK_UPDATE, projectId) ||
        !PermissionService.canAccessProjectIn(permissions, projectId)
      ) {
        return NextResponse.json(
          { success: false, error: 'Access denied to update tasks in this project' },
          { status: 403 }
        )
      }
    }

    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      return NextResponse.json(
        { success: false, error: 'Updates are required for update action and must be an object' },
        { status: 400 }
      )
    }

    // F25: the request object was `$set` on every task as sent (project,
    // creator, assignees with rates, comments...). Only these fields, which
    // are what the sprint and board screens send, may change here.
    const unknown = Object.keys(updates).filter((key) => !BULK_EDITABLE_FIELDS.has(key))
    if (unknown.length > 0) {
      return NextResponse.json(
        { success: false, error: `These fields cannot be changed in bulk: ${unknown.join(', ')}` },
        { status: 400 }
      )
    }
    const fieldError = await checkBulkUpdates(updates, projectIds, organizationId)
    if (fieldError) {
      return NextResponse.json({ success: false, error: fieldError }, { status: 400 })
    }

    const result = await Task.updateMany(
      { _id: { $in: validTaskIds }, organization: organizationId },
      { $set: updates }
    )

    // A sprint lists its tasks from its own `tasks` array (GET /api/sprints/{id}),
    // so moving tasks must update both sprints, as editing one task does.
    // Setting only task.sprint left the target sprint showing no tasks.
    if ('sprint' in updates) {
      const newSprintId = updates.sprint ? String(updates.sprint) : null
      const byOldSprint = new Map<string, string[]>()
      for (const task of tasks) {
        const oldSprintId = task.sprint ? String(task.sprint) : null
        if (oldSprintId && oldSprintId !== newSprintId) {
          byOldSprint.set(oldSprintId, [...(byOldSprint.get(oldSprintId) ?? []), String(task._id)])
        }
      }
      await Promise.allSettled([
        ...Array.from(byOldSprint, ([sprintId, ids]) =>
          // _id only: older sprints may have no organization field; the
          // task ids are already limited to the caller's organisation.
          Sprint.updateOne({ _id: sprintId }, { $pull: { tasks: { $in: ids } } })
        ),
        ...(newSprintId
          // _id only, for the same reason: checkBulkUpdates has already
          // checked this sprint belongs to the caller's organisation.
          ? [Sprint.updateOne(
              { _id: newSprintId },
              { $addToSet: { tasks: { $each: validTaskIds } } }
            )]
          : [])
      ])

      // The moved tasks' assignees join the target sprint's team and stand-ups.
      if (newSprintId) {
        await syncSprintTeamFromTasks(validTaskIds, organizationId).catch((err) =>
          console.error('Failed to sync sprint team after bulk update:', err)
        )
      }

      // The sprint page used to write these entries through PUT /api/sprints/{id};
      // now that this route moves the tasks, it records the move (best-effort,
      // like the sprint route: it never blocks or fails the response).
      void (async () => {
        try {
          const added = newSprintId
            ? tasks.filter((t) => String(t.sprint ?? '') !== newSprintId).map((t) => String(t._id))
            : []
          const sprintIds = [...Array.from(byOldSprint.keys()), ...(newSprintId && added.length > 0 ? [newSprintId] : [])]
          if (sprintIds.length === 0) return
          const sprints = (await Sprint.find({ _id: { $in: sprintIds } })
            .select('name project')
            .populate('project', 'name')
            .lean()) as any[]
          const sprintById = new Map(sprints.map((sprint) => [String(sprint._id), sprint]))
          const record = (sprintId: string, action: 'sprint_task_added' | 'sprint_task_removed', taskIds: string[]) => {
            const sprint = sprintById.get(sprintId)
            if (!sprint) return
            for (const taskId of taskIds) {
              void logActivity({
                organizationId: String(organizationId),
                userId: String(userId),
                action,
                entityType: 'sprint',
                entityId: sprintId,
                entityName: sprint.name,
                projectId: sprint.project?._id ? String(sprint.project._id) : undefined,
                projectName: sprint.project?.name,
                details: { taskId }
              })
            }
          }
          if (newSprintId) record(newSprintId, 'sprint_task_added', added)
          byOldSprint.forEach((ids, sprintId) => record(sprintId, 'sprint_task_removed', ids))
        } catch (error) {
          console.error('Failed to log sprint task move activity:', error)
        }
      })()
    }

    // Check for story completion if status was updated to 'done' or 'completed'
    if (updates.status === 'done' || updates.status === 'completed') {
      // Run completion checks for each updated task in background
      setImmediate(async () => {
        try {
          for (const taskId of validTaskIds) {
            await CompletionService.handleTaskStatusChange(taskId)
          }
        } catch (error) {
          console.error('Error in bulk task completion service:', error)
        }
      })
    }

    // Invalidate cache for affected projects (best-effort; do not block response)
    scheduleTaskCacheInvalidation(projectIds, organizationId)

    return NextResponse.json({
      success: true,
      data: result,
      message: `Bulk update completed successfully for ${validTaskIds.length} tasks`
    })
  } catch (error) {
    console.error('Error performing bulk operation:', error)
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Failed to perform bulk operation' },
      { status: 500 }
    )
  }
}


