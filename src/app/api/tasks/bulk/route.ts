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
import { syncSprintTeamFromTasks } from '@/lib/sprint-team-sync'
import { toIdString } from '@/lib/utils'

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

    // Check if user has access to all tasks
    const tasks = await Task.find({ _id: { $in: validTaskIds }, organization: organizationId })

    if (tasks.length !== validTaskIds.length) {
      return NextResponse.json(
        { success: false, error: 'One or more tasks not found or access denied' },
        { status: 404 }
      )
    }

    // Check if user has permission to update tasks
    const projectIds = Array.from(
      new Set(tasks.map((t) => t.project?.toString()).filter(Boolean))
    )
    
    for (const projectId of projectIds) {
      if (projectId) {
        const canUpdateTasks = await PermissionService.hasPermission(userId, Permission.TASK_UPDATE, projectId)
        if (!canUpdateTasks) {
          return NextResponse.json(
            { success: false, error: 'Access denied to update tasks in this project' },
            { status: 403 }
          )
        }
      }
    }

    let result

    switch (action) {
      case 'update': {
        if (!updates || typeof updates !== 'object') {
          return NextResponse.json(
            { success: false, error: 'Updates are required for update action and must be an object' },
            { status: 400 }
          )
        }

        // Validate status if being updated
        if (updates.status && typeof updates.status !== 'string') {
          return NextResponse.json(
            { success: false, error: 'Invalid status - must be a string' },
            { status: 400 }
          )
        }

        const hasSprintUpdate = Object.prototype.hasOwnProperty.call(updates, 'sprint')
        let targetSprintId: string | null = null

        if (hasSprintUpdate && updates.sprint !== null && updates.sprint !== undefined) {
          if (typeof updates.sprint !== 'string' || !mongoose.Types.ObjectId.isValid(updates.sprint)) {
            return NextResponse.json(
              { success: false, error: 'Invalid sprint ID' },
              { status: 400 }
            )
          }

          const targetSprint = (await Sprint.findOne({
            _id: updates.sprint,
            organization: organizationId
          })
            .select('_id project status')
            .lean()) as { _id: mongoose.Types.ObjectId; project?: mongoose.Types.ObjectId; status?: string } | null

          if (!targetSprint) {
            return NextResponse.json(
              { success: false, error: 'Target sprint not found' },
              { status: 400 }
            )
          }

          if (targetSprint.status === 'completed' || targetSprint.status === 'cancelled') {
            return NextResponse.json(
              { success: false, error: 'Cannot move tasks to a completed or cancelled sprint' },
              { status: 400 }
            )
          }

          const targetSprintProjectId = toIdString(targetSprint.project)
          const hasMismatchedProject = tasks.some((t) => toIdString(t.project) !== targetSprintProjectId)
          if (!targetSprintProjectId || hasMismatchedProject) {
            return NextResponse.json(
              { success: false, error: 'Target sprint does not belong to the selected tasks\' project' },
              { status: 400 }
            )
          }

          targetSprintId = toIdString(targetSprint._id)
        }

        // Capture previous sprints before $set
        const tasksByOldSprint = new Map<string, mongoose.Types.ObjectId[]>()
        if (hasSprintUpdate) {
          for (const task of tasks) {
            const oldSprintId = toIdString(task.sprint)
            if (!oldSprintId || oldSprintId === targetSprintId) continue
            const list = tasksByOldSprint.get(oldSprintId) ?? []
            list.push(task._id)
            tasksByOldSprint.set(oldSprintId, list)
          }
        }

        result = await Task.updateMany(
          { _id: { $in: validTaskIds }, organization: organizationId },
          { $set: updates }
        )

        for (const [oldSprintId, movedTaskIds] of Array.from(tasksByOldSprint.entries())) {
          await Sprint.updateOne(
            { _id: oldSprintId, organization: organizationId },
            { $pull: { tasks: { $in: movedTaskIds } } }
          ).catch(err => console.error('Failed to remove tasks from previous sprint in bulk update:', err))
        }

        if (targetSprintId || updates.assignedTo || updates.subtasks) {
          if (targetSprintId) {
            await Sprint.updateOne(
              { _id: targetSprintId, organization: organizationId, status: { $nin: ['completed', 'cancelled'] } },
              { $addToSet: { tasks: { $each: validTaskIds.map(id => new mongoose.Types.ObjectId(id)) } } }
            ).catch(err => console.error('Failed to add tasks to sprint in bulk update:', err))
          }
          await syncSprintTeamFromTasks(validTaskIds, organizationId).catch(err =>
            console.error('Failed to sync sprint team after bulk update:', err)
          )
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

        break
      }

      case 'delete':
        result = await Task.deleteMany({ _id: { $in: validTaskIds }, organization: organizationId })

        // Invalidate cache for affected projects (best-effort; do not block response)
        scheduleTaskCacheInvalidation(projectIds, organizationId)

        break

      default:
        return NextResponse.json(
          { success: false, error: 'Invalid action. Supported actions: update, delete' },
          { status: 400 }
        )
    }

    return NextResponse.json({
      success: true,
      data: result,
      message: `Bulk ${action} completed successfully for ${validTaskIds.length} tasks`
    })
  } catch (error) {
    console.error('Error performing bulk operation:', error)
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Failed to perform bulk operation' },
      { status: 500 }
    )
  }
}


