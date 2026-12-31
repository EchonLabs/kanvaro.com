import { NextRequest, NextResponse } from 'next/server'
import connectDB from '@/lib/db-config'
import { Sprint } from '@/models/Sprint'
import { Task } from '@/models/Task'
import { Project } from '@/models/Project'
import { Story } from '@/models/Story'
import { ProjectStandupSettings } from '@/models/ProjectStandupSettings'
import { isLegacySprintFlow } from '@/lib/standup/standup-enablement'
import '@/models/Epic'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { isoOfStoredDate } from '@/lib/standup/calendar-dates'
import { toErrorResponse } from '@/lib/standup/errors'
import {
  assertScheduleChangeAllowed,
  reconcileSprintSchedule,
  type ReconcileTrigger
} from '@/lib/standup/reconcile'
import { Permission } from '@/lib/permissions/permission-definitions'
import {
  assertTransition,
  TERMINAL_SPRINT_STATES,
  type SprintState
} from '@/lib/standup/sprint-states'
import { abandonOpenPokerSessionsQuietly } from '@/lib/standup/poker-closure'
import { standupStrings } from '@/lib/standup/strings'
import { logActivity } from '@/lib/activity-logger'
import {
  pickFields,
  refId,
  rejectLinksOutsideProject,
  rejectUnlessProjectMoveAllowed
} from '@/lib/api/update-fields'

/**
 * Sprint fields a client may change (F7). Lifecycle and planning fields
 * (actualStartDate, actualEndDate, activePlanningSession, plannedAt,
 * planningWaiver, health warnings…) are set only by their own endpoints.
 */
const SPRINT_EDITABLE_FIELDS = [
  'name', 'description', 'status', 'startDate', 'endDate', 'goal', 'capacity',
  'velocity', 'plannedVelocity', 'project', 'teamMembers', 'tasks', 'stories', 'archived'
] as const

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {

    await connectDB()

    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const userId = user.id
    const organizationId = user.organization
    const sprintId = params.id

    const canViewSprint = await PermissionService.hasAnyPermission(
      userId.toString(),
      [Permission.SPRINT_VIEW, Permission.SPRINT_READ]
    )

    if (!canViewSprint) {
      return NextResponse.json(
        { error: 'You do not have permission to view this sprint' },
        { status: 403 }
      )
    }

    // Check if user has permission to view all sprints
    const hasSprintViewAll = await PermissionService.hasPermission(
      userId,
      Permission.SPRINT_VIEW_ALL
    );

    const sprint = await Sprint.findOne({ _id: sprintId })
      .populate('project', 'name settings')
      .populate('createdBy', 'firstName lastName email avatar')
      .populate('teamMembers', 'firstName lastName email avatar')

    if (!sprint) {
      return NextResponse.json(
        { error: 'Sprint not found' },
        { status: 404 }
      )
    }

    if (!hasSprintViewAll) {
      const projectId = typeof sprint.project === 'object' && sprint.project !== null
        ? (sprint.project as any)._id?.toString()
        : sprint.project?.toString?.()

      if (!projectId) {
        return NextResponse.json(
          { error: 'You do not have permission to view this sprint' },
          { status: 403 }
        )
      }

      const hasProjectAccess = await Project.exists({
        _id: projectId,
        organization: organizationId,
        'teamMembers.memberId': userId
      })

      if (!hasProjectAccess) {
        return NextResponse.json(
          { error: 'You do not have permission to view this sprint' },
          { status: 403 }
        )
      }
    }

    // Fetch all tasks that were ever in this sprint (from sprint's tasks array)
    // This includes tasks that may have been moved to another sprint
    const sprintTaskIds = sprint.tasks || []
    

    // A task's status says nothing about whether it left the sprint. Planning
    // commits tasks without touching status, and starting a sprint leaves it
    // alone too so work carried over from the previous sprint keeps its status,
    // which means a freshly planned task is still `backlog` when the sprint goes
    // active. Moving a task back to the backlog clears `sprint` itself (the task
    // PUT handler does it), so `sprint` is the only signal to clean up on.
    // Clean up any tasks in sprint.tasks that no longer point at a sprint
    const backlogTasksInSprint = await Task.find({
      _id: { $in: sprintTaskIds },
      organization: organizationId,
      $or: [
        { sprint: null },
        { sprint: { $exists: false } }
      ]
    }).select('_id')

    if (backlogTasksInSprint.length > 0) {
      const backlogIds = backlogTasksInSprint.map(t => t._id)
      await Sprint.updateOne(
        { _id: sprint._id },
        { $pull: { tasks: { $in: backlogIds } } }
      )
      await Task.updateMany(
        { _id: { $in: backlogIds }, status: 'backlog' },
        { $set: { sprint: null } }
      )
    }

    const validSprintTaskIds = sprintTaskIds.filter((id: any) =>
      !backlogTasksInSprint.some((t: any) => t._id.toString() === id.toString())
    )

    const taskDocs = await Task.find({
      _id: { $in: validSprintTaskIds },
      organization: organizationId
    })
      .sort({ createdAt: -1, _id: -1 })
      .select('title displayId status storyPoints estimatedHours actualHours priority type assignedTo createdBy archived subtasks sprint movedFromSprint story epic module startDate dueDate createdAt')
      .populate([
        { path: 'assignedTo.user', select: '_id firstName lastName email avatar' },
        { path: 'subtasks.assignedTo', select: '_id firstName lastName email avatar' },
        { path: 'sprint', select: 'name _id' },
        { path: 'story', select: 'title' },
        { path: 'epic', select: 'title' }
      ])


    // Get current sprint tasks (tasks still assigned to this sprint)
    const currentSprintTaskIds = taskDocs
      .filter(task => task.sprint && task.sprint._id.toString() === sprintId)
      .map(task => task._id.toString())

    const tasks = taskDocs.map(task => {
      const taskObj = task.toObject()
      
      const isInCurrentSprint = taskObj.sprint && taskObj.sprint._id.toString() === sprintId
      const movedToSprint = !isInCurrentSprint && taskObj.sprint ? {
        _id: taskObj.sprint._id.toString(),
        name: taskObj.sprint.name
      } : null

      const processedTask = {
        _id: taskObj._id,
        title: taskObj.title,
        displayId: taskObj.displayId,
        status: taskObj.status,
        storyPoints: taskObj.storyPoints ?? 0,
        estimatedHours: taskObj.estimatedHours ?? 0,
        actualHours: taskObj.actualHours ?? 0,
        priority: taskObj.priority,
        type: taskObj.type,
        archived: taskObj.archived ?? false,
        subtasks: Array.isArray(taskObj.subtasks)
          ? taskObj.subtasks.map((st: any) => {
              const mappedNested = Array.isArray(st.subtasks)
                ? st.subtasks.map((nst: any) => ({
                    ...nst,
                    _id: nst._id ? nst._id.toString() : undefined
                  }))
                : []
              const hasIncompleteNested = mappedNested.length > 0 &&
                mappedNested.some((nst: any) => !(nst.isCompleted || nst.status === 'done' || nst.status === 'completed'))
              const isCompleted = hasIncompleteNested ? false : (st.isCompleted ?? (st.status === 'done' || st.status === 'completed'))
              const status = hasIncompleteNested && (st.status === 'done' || st.status === 'completed') ? 'in_progress' : st.status

              return {
                ...st,
                status,
                isCompleted,
                _id: st._id ? st._id.toString() : undefined,
                subtasks: mappedNested
              }
            })
          : [],
        assignedTo: taskObj.assignedTo,
        movedToSprint, // Indicates if task was moved to another sprint
        movedToBacklog: !taskObj.sprint && taskObj.movedFromSprint && taskObj.movedFromSprint.toString() === sprintId,
        story: taskObj.story ? { _id: taskObj.story._id, title: taskObj.story.title } : undefined,
        epic: taskObj.epic ? { _id: taskObj.epic._id, title: taskObj.epic.title } : undefined,
        module: taskObj.module || taskObj.story?.title || taskObj.epic?.title || '',
        startDate: taskObj.startDate,
        dueDate: taskObj.dueDate,
        createdAt: taskObj.createdAt
      }

      return processedTask
    })

   

    // Calculate progress from ALL tasks that were in this sprint (including moved ones)
    const totalTasks = tasks.length
    const completedTasks = tasks.filter(task => task.status === 'done' || task.status === 'completed').length
    const inProgressTasks = tasks.filter(task =>
      ['in_progress', 'review', 'testing'].includes(task.status)
    ).length
    const todoTasks = tasks.filter(task =>
      ['todo', 'backlog'].includes(task.status)
    ).length
    const blockedTasks = tasks.filter(task => task.status === 'blocked').length
    const cancelledTasks = tasks.filter(task => task.status === 'cancelled').length

    const totalStoryPoints = tasks.reduce((sum, task) => sum + (task.storyPoints || 0), 0)
    const storyPointsCompleted = tasks
      .filter(task => task.status === 'done' || task.status === 'completed')
      .reduce((sum, task) => sum + (task.storyPoints || 0), 0)

    const estimatedHours = tasks.reduce((sum, task) => sum + (task.estimatedHours || 0), 0)
    const actualHours = tasks.reduce((sum, task) => sum + (task.actualHours || 0), 0)

    const completionPercentage =
      totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0

    const sprintData = sprint.toObject()

    // The page needs the project's legacy-flow switch to decide whether Start
    // is available before planning and whether to offer "Plan Sprint".
    const settingsProjectId =
      typeof sprint.project === 'object' && sprint.project !== null
        ? (sprint.project as any)._id?.toString()
        : (sprint.project as any)?.toString?.()
    const projectStandupSettings = settingsProjectId
      ? await ProjectStandupSettings.findOne({ project: settingsProjectId })
          .select('legacySprintFlow')
          .lean<{ legacySprintFlow?: boolean } | null>()
      : null

    return NextResponse.json({
      success: true,
      data: {
        ...sprintData,
        legacySprintFlow: isLegacySprintFlow(projectStandupSettings),
        progress: {
          completionPercentage,
          tasksCompleted: completedTasks,
          totalTasks,
          storyPointsCompleted,
          totalStoryPoints,
          estimatedHours,
          actualHours
        },
        taskSummary: {
          total: totalTasks,
          completed: completedTasks,
          inProgress: inProgressTasks,
          todo: todoTasks,
          blocked: blockedTasks,
          cancelled: cancelledTasks
        },
        tasks
      }
    })

   
  } catch (error) {
    console.error('Get sprint error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB()

    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const userId = user.id
    const organizationId = user.organization
    const sprintId = params.id

    // F7: only fields a client may edit (the body used to be spread straight into the update).
    const updateData: Record<string, any> = pickFields(await request.json(), SPRINT_EDITABLE_FIELDS)

    // Update sprint by id only (visibility/auth policy relaxed for PUT by id)
    const existingSprint = await Sprint.findById(sprintId)

    if (!existingSprint) {
      return NextResponse.json(
        { error: 'Sprint not found or unauthorized' },
        { status: 404 }
      )
    }

    if (existingSprint.organization?.toString() !== organizationId.toString()) {
      return NextResponse.json(
        { error: 'Unauthorized to update this sprint' },
        { status: 403 }
      )
    }

    const sprintProjectId = existingSprint.project?.toString?.()
    const hasEditPermission = await PermissionService.hasAnyPermission(
      userId,
      [Permission.SPRINT_EDIT, Permission.SPRINT_UPDATE, Permission.SPRINT_MANAGE],
      sprintProjectId
    )
    const hasCreatePermission = await PermissionService.hasPermission(
      userId.toString(),
      Permission.SPRINT_CREATE,
      sprintProjectId
    )

    if (!hasEditPermission || !hasCreatePermission) {
      return NextResponse.json(
        { error: 'You do not have permission to edit this sprint' },
        { status: 403 }
      )
    }

    // Moving the sprint to another project: the target must be one the caller can access.
    if (updateData.project !== undefined && String(updateData.project) !== sprintProjectId) {
      const moveDenied = await rejectUnlessProjectMoveAllowed({
        requestedProjectId: updateData.project,
        currentProjectId: sprintProjectId,
        organizationId,
        permissions: await PermissionService.getUserPermissions(userId)
      })
      if (moveDenied) return moveDenied
    }

    // The sprint's tasks and stories must be in the sprint's project. Without
    // this a sprint could list another project's tasks, and reopening a
    // completed sprint (below) would then unarchive them. Only ids this request
    // adds are checked (all submitted ones when the sprint moves project), so a
    // sprint with older links can still be saved.
    const effectiveProjectId = refId(updateData.project) || sprintProjectId || ''
    const projectChanges = effectiveProjectId !== sprintProjectId
    const addedIds = (field: 'tasks' | 'stories') => {
      if (!Array.isArray(updateData[field])) return []
      const current = new Set(((existingSprint as any)[field] || []).map(refId))
      return updateData[field].map(refId).filter((id: string) => projectChanges || !current.has(id))
    }
    const linkDenied = await rejectLinksOutsideProject(effectiveProjectId, [
      { label: 'task', model: Task, ids: addedIds('tasks') },
      { label: 'story', model: Story, ids: addedIds('stories') }
    ])
    if (linkDenied) return linkDenied

    const updatePayload: any = { ...updateData }
    if (Object.prototype.hasOwnProperty.call(updateData, 'teamMembers')) {
      updatePayload.teamMembers = Array.isArray(updateData.teamMembers)
        ? updateData.teamMembers
        : []
    }

    // --- SCH-6: the schedule follows the sprint ------------------------------
    // Moving a sprint's dates changes which days have stand-ups, and cancelling
    // it cancels them. The check runs *before* the write: SCH-7 refuses a move
    // that would strand a completed or in-progress stand-up, and a refusal that
    // had already moved the dates would leave exactly the state the rule exists
    // to prevent.
    const previousFrom = isoOfStoredDate(existingSprint.startDate)
    const previousTo = isoOfStoredDate(existingSprint.endDate)
    const nextFrom = updateData.startDate
      ? isoOfStoredDate(new Date(updateData.startDate))
      : previousFrom
    const nextTo = updateData.endDate
      ? isoOfStoredDate(new Date(updateData.endDate))
      : previousTo

    const datesMoved = nextFrom !== previousFrom || nextTo !== previousTo
    const beingCancelled =
      updateData.status === 'cancelled' && existingSprint.status !== 'cancelled'

    if (datesMoved) {
      try {
        await assertScheduleChangeAllowed(sprintId, { from: nextFrom, to: nextTo })
      } catch (error) {
        const { status, body } = toErrorResponse(error)
        return NextResponse.json(body, { status })
      }
    }

    // A generic PUT used to write `status` straight through, which made this
    // route a way around every gate the sprint lifecycle has: the start
    // endpoint's planned-only rule, its task-count check, and `actualStartDate`
    // being stamped at all. Two guards close it.
    if (updateData.status && updateData.status !== existingSprint.status) {
      // `planned -> active` is a legal transition, so `assertTransition` alone
      // would still let an edit form start a sprint by the back door.
      if (updateData.status === 'active') {
        return NextResponse.json(
          { error: standupStrings.planning.startUseStartSprint() },
          { status: 400 }
        )
      }

      try {
        assertTransition(
          existingSprint.status as SprintState,
          updateData.status as SprintState
        )
      } catch (error) {
        const { status, body } = toErrorResponse(error)
        return NextResponse.json(body, { status })
      }
    }

    const reconcileTrigger: ReconcileTrigger | null = beingCancelled
      ? 'sprint_cancelled'
      : nextFrom < previousFrom
        ? 'sprint_start_earlier'
        : nextFrom > previousFrom
          ? 'sprint_start_later'
          : nextTo > previousTo
            ? 'sprint_end_later'
            : nextTo < previousTo
              ? 'sprint_end_earlier'
              : null

    // When changing a completed sprint back to any other status (active, planning, etc.),
    // unarchive all tasks and stories associated with this sprint and reset actualEndDate
    if (existingSprint.status === 'completed' && updateData.status && updateData.status !== 'completed') {
      if (!Object.prototype.hasOwnProperty.call(updatePayload, 'actualEndDate')) {
        updatePayload.actualEndDate = null
      }

      // Only items in the sprint's own project: a cross-project link made
      // before the same-project rule must not let a reopen touch another
      // project's tasks or stories.
      await Promise.all([
        Task.updateMany(
          {
            $or: [
              { sprint: sprintId },
              { _id: { $in: existingSprint.tasks || [] } }
            ],
            project: sprintProjectId,
            archived: true
          },
          { archived: false }
        ),
        Story.updateMany(
          { sprint: sprintId, project: sprintProjectId, archived: true },
          { archived: false }
        )
      ])
    }

    const sprint = await Sprint.findByIdAndUpdate(
      sprintId,
      updatePayload,
      { new: true }
    )
      .populate('project', 'name')
      .populate('createdBy', 'firstName lastName email avatar')
      .populate('teamMembers', 'firstName lastName email avatar')

    if (!sprint) {
      return NextResponse.json(
        { error: 'Sprint not found or unauthorized' },
        { status: 404 }
      )
    }

    // A sprint completed or cancelled here can no longer use its poker rounds.
    if (
      updateData.status &&
      updateData.status !== existingSprint.status &&
      TERMINAL_SPRINT_STATES.includes(updateData.status as SprintState)
    ) {
      await abandonOpenPokerSessionsQuietly(sprintId, 'Sprint Update')
    }

    if (reconcileTrigger) {
      // The schedule is repaired even if this throws — `generation-audit` finds
      // the drift within a tick — so a reconcile failure must not fail the
      // sprint update the user actually asked for.
      try {
        await reconcileSprintSchedule(sprintId, reconcileTrigger, { actorId: String(userId) })
      } catch (error) {
        console.error('[standup] reconcile after sprint update failed:', error)
      }
    }

    // Log activity: sprint updated (non-blocking)
    const sprintProjectName = (typeof sprint.project === 'object' && sprint.project !== null && 'name' in sprint.project)
      ? (sprint.project as any).name
      : 'Unknown Project'
    const logProjectId = (typeof sprint.project === 'object' && sprint.project !== null && '_id' in sprint.project)
      ? String((sprint.project as any)._id)
      : sprint.project ? String(sprint.project) : undefined

    // Determine specific action based on status changes
    let sprintAction: 'sprint_updated' | 'sprint_started' | 'sprint_completed' = 'sprint_updated'
    if (updateData.status) {
      if (updateData.status === 'active' && existingSprint.status !== 'active') {
        sprintAction = 'sprint_started'
      } else if (updateData.status === 'completed' && existingSprint.status !== 'completed') {
        sprintAction = 'sprint_completed'
      }
    }

    logActivity({
      organizationId: String(organizationId),
      userId: String(userId),
      action: sprintAction,
      entityType: 'sprint',
      entityId: String(sprintId),
      entityName: sprint.name,
      projectId: logProjectId,
      projectName: sprintProjectName,
      details: {
        changedFields: Object.keys(updateData),
        oldStatus: existingSprint.status,
        newStatus: updateData.status || existingSprint.status
      }
    }).catch(err => console.error('Failed to log sprint update activity:', err))

    // Log task additions/removals if tasks array changed
    if (updateData.tasks && Array.isArray(updateData.tasks)) {
      const oldTaskIds = (existingSprint.tasks || []).map((t: any) => String(t))
      const newTaskIds = updateData.tasks.map((t: any) => String(t))
      const addedTasks = newTaskIds.filter((id: string) => !oldTaskIds.includes(id))
      const removedTasks = oldTaskIds.filter((id: string) => !newTaskIds.includes(id))

      addedTasks.forEach((taskId: string) => {
        logActivity({
          organizationId: String(organizationId),
          userId: String(userId),
          action: 'sprint_task_added',
          entityType: 'sprint',
          entityId: String(sprintId),
          entityName: sprint.name,
          projectId: logProjectId,
          projectName: sprintProjectName,
          details: { taskId }
        }).catch(err => console.error('Failed to log sprint task add activity:', err))
      })

      removedTasks.forEach((taskId: string) => {
        logActivity({
          organizationId: String(organizationId),
          userId: String(userId),
          action: 'sprint_task_removed',
          entityType: 'sprint',
          entityId: String(sprintId),
          entityName: sprint.name,
          projectId: logProjectId,
          projectName: sprintProjectName,
          details: { taskId }
        }).catch(err => console.error('Failed to log sprint task remove activity:', err))
      })
    }

    return NextResponse.json({
      success: true,
      message: 'Sprint updated successfully',
      data: sprint
    })

  } catch (error) {
    console.error('Update sprint error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB()

    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const userId = user.id
    const organizationId = user.organization
    const sprintId = params.id

    const sprint = await Sprint.findById(sprintId)

    if (!sprint) {
      return NextResponse.json(
        { error: 'Sprint not found or unauthorized' },
        { status: 404 }
      )
    }

    if (sprint.organization?.toString() !== organizationId.toString()) {
      return NextResponse.json(
        { error: 'Unauthorized to delete this sprint' },
        { status: 403 }
      )
    }

    const sprintProjectId = sprint.project?.toString?.()
    const canDeleteSprint = await PermissionService.hasPermission(
      userId.toString(),
      Permission.SPRINT_DELETE,
      sprintProjectId
    )

    if (!canDeleteSprint) {
      return NextResponse.json(
        { error: 'You do not have permission to delete this sprint' },
        { status: 403 }
      )
    }

    await Sprint.findByIdAndDelete(sprintId)

    // A round on a deleted sprint can never finish; left open, its voters are
    // invited to estimate a sprint that no longer exists.
    await abandonOpenPokerSessionsQuietly(sprintId, 'Sprint Delete')

    return NextResponse.json({
      success: true,
      message: 'Sprint deleted successfully'
    })

  } catch (error) {
    console.error('Delete sprint error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
