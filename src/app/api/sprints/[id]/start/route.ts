import { NextRequest, NextResponse } from 'next/server'
import connectDB from '@/lib/db-config'
import { Sprint } from '@/models/Sprint'
import { Task } from '@/models/Task'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import { logActivity } from '@/lib/activity-logger'
import { ProjectStandupSettings } from '@/models/ProjectStandupSettings'
import { PokerSession } from '@/models/PokerSession'
import { SprintPlanningSession } from '@/models/SprintPlanningSession'
import { isLegacySprintFlow } from '@/lib/standup/standup-enablement'
import { startableSprintStates, type SprintState } from '@/lib/standup/sprint-states'
import { standupStrings } from '@/lib/standup/strings'

export async function POST(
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
    const organizationId = user.organization
    const userId = user.id
    const sprintId = params.id

    if (!sprintId) {
      return NextResponse.json(
        { error: 'Sprint ID is required' },
        { status: 400 }
      )
    }

    const sprint = await Sprint.findById(sprintId)
    if (!sprint) {
      return NextResponse.json(
        { error: 'Sprint not found' },
        { status: 404 }
      )
    }

    const previousStatus = sprint.status
    if (!sprint.organization) {
      console.warn('[Sprint Start] Sprint missing organization, assigning current org', { sprintId })
      sprint.organization = organizationId
      await sprint.save()
    } else if (sprint.organization.toString() !== organizationId.toString()) {
      return NextResponse.json(
        { error: 'Unauthorized to start this sprint' },
        { status: 403 }
      )
    }

    // Permission first, so a caller without rights gets 403 rather than a
    // state-dependent 400 that leaks the sprint's status.
    const sprintProjectId = sprint.project?.toString?.()
    const canStartSprint = await PermissionService.hasPermission(
      userId.toString(),
      Permission.SPRINT_START,
      sprintProjectId
    )

    if (!canStartSprint) {
      return NextResponse.json(
        { error: 'You do not have permission to start this sprint' },
        { status: 403 }
      )
    }

    if (sprint.status === 'active') {
      return NextResponse.json(
        { error: 'This sprint has already been started' },
        { status: 400 }
      )
    }

    // `planned` only. A sprint still in `planning` has not run the completion
    // checklist, has no frozen estimates and — because generation happens
    // inside `completePlanning` — has no stand-ups at all, so starting it
    // produced an Active sprint that could never remind anybody of anything.
    // The legacy sprint flow (per-project switch) skips planning, so a sprint
    // may also start from `draft`/`planning`. Read only here, after the cheaper
    // permission and already-active checks.
    const projectSettings = sprintProjectId
      ? await ProjectStandupSettings.findOne({ project: sprintProjectId })
          .select('legacySprintFlow')
          .lean<{ legacySprintFlow?: boolean } | null>()
      : null
    const legacyFlow = isLegacySprintFlow(projectSettings)

    if (!startableSprintStates(legacyFlow).includes(sprint.status as SprintState)) {
      return NextResponse.json(
        { error: standupStrings.planning.startBlockedNotPlanned() },
        { status: 400 }
      )
    }

    const activeTaskCount = await Task.countDocuments({
      sprint: sprintId,
      archived: { $ne: true }
    })

    if (activeTaskCount === 0) {
      return NextResponse.json(
        { error: 'Add tasks to this sprint before starting it' },
        { status: 400 }
      )
    }

    const now = new Date()
    sprint.status = 'active'
    sprint.actualStartDate = now
    await sprint.save()

    await Task.updateMany(
      { sprint: sprintId, archived: { $ne: true } },
      { startDate: now }
    )

    // A legacy start from `draft`/`planning` skips `completePlanning`, so
    // nothing else closes a planning session or poker round the PM opened
    // before turning the legacy flow on. Left open, the poker invite popup
    // keeps asking members to plan a sprint that is already running, and the
    // sprint page offers to join that round. Both are abandoned, not
    // completed: planning did not finish. Estimates already finalized in the
    // round stay on their tasks; tasks with no frozen estimate read as zero
    // in completion, analytics and debt, as they do for any unestimated task.
    // Runs after the sprint is saved, so a failure here never leaves a
    // not-started sprint with its planning thrown away.
    if (previousStatus !== 'planned') {
      try {
        await Promise.all([
          PokerSession.updateMany(
            { sprint: sprintId, status: 'open', lateAdditionReason: { $in: [null, ''] } },
            { $set: { status: 'abandoned' } }
          ),
          SprintPlanningSession.updateMany(
            { sprint: sprintId, status: 'open' },
            { $set: { status: 'abandoned' } }
          )
        ])
      } catch (error) {
        console.error('[Sprint Start] Failed to close planning and poker sessions', { sprintId, error })
      }
    }

    const updatedSprint = await Sprint.findById(sprintId)
      .populate('project', 'name')
      .populate('createdBy', 'firstName lastName email')
      .populate('teamMembers', 'firstName lastName email')

    // Log activity: sprint started (non-blocking)
    const sprintProjectName = (updatedSprint?.project as any)?.name || (sprint.project as any)?.name || 'Unknown Project'
    const sprintProjectIdForLog = (updatedSprint?.project as any)?._id?.toString?.() || sprint.project?.toString?.() || sprintProjectId
    logActivity({
      organizationId: String(organizationId),
      userId: String(userId),
      action: 'sprint_started',
      entityType: 'sprint',
      entityId: String(sprintId),
      entityName: updatedSprint?.name || sprint.name,
      projectId: sprintProjectIdForLog,
      projectName: sprintProjectName,
      details: {
        oldStatus: previousStatus,
        newStatus: 'active',
        taskCount: activeTaskCount
      }
    }).catch(err => console.error('Failed to log sprint start activity:', err))

    return NextResponse.json({
      success: true,
      message: 'Sprint started successfully',
      data: updatedSprint
    })
  } catch (error) {
    console.error('Start sprint error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

