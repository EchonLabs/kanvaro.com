import { NextRequest, NextResponse } from 'next/server'
export const dynamic = 'force-dynamic'
import connectDB from '@/lib/db-config'
import { TimeEntry } from '@/models/TimeEntry'
import { TimeTrackingSettings } from '@/models/TimeTrackingSettings'
import { Project } from '@/models/Project'
import { User } from '@/models/User'
import { Organization } from '@/models/Organization'
import { Task } from '@/models/Task'
import { applyRoundingRules } from '@/lib/utils'
import { Permission, Role } from '@/lib/permissions/permission-definitions'
import { PermissionService } from '@/lib/permissions/permission-service'

import mongoose from 'mongoose'
import { logActivity } from '@/lib/activity-logger'
import { authenticateUserWithDocument } from '@/lib/auth-utils'
import { checkTimeEntryLimits } from '@/lib/time-tracking/entry-limits'


// Super Admin, Admin, and HR can log time for any org member, on any date, unrestricted
// by allowMembersToAddTimeLogs / pastTimeLimitDays. Everyone else may only log their own
// time, gated by allowMembersToAddTimeLogs and restricted by allowPastTime/pastTimeLimitDays.
const UNRESTRICTED_TIME_LOG_ROLES: string[] = [Role.SUPER_ADMIN, Role.ADMIN, Role.HUMAN_RESOURCE]

export async function GET(request: NextRequest) {
  try {
    await connectDB()

    const { searchParams } = new URL(request.url)
    const userId = searchParams.get('userId')
    const projectId = searchParams.get('projectId')
    const taskId = searchParams.get('taskId')
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')
    const status = searchParams.get('status')
    const isBillable = searchParams.get('isBillable')
    const isApproved = searchParams.get('isApproved')
    const isRejected = searchParams.get('isRejected')
    const page = parseInt(searchParams.get('page') || '1')
    const limit = parseInt(searchParams.get('limit') || '50')

    // F3: the shared sign-in check (accepts a Bearer token as well as the
    // cookies; this route used to carry its own cookie-only copy).
    const auth = await authenticateUserWithDocument()
    if ('error' in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status })
    }
    const viewer: any = auth.document
    const viewerId: string = auth.user.id
    // F2/F3: the organisation comes from the sign-in, not ?organizationId=.
    const orgId = auth.user.organization

    // Build base query
    const query: any = {
      organization: orgId
    }

    // Determine user scoping based on permissions and partner assignments
    // Loaded once for both checks (each hasPermission call re-reads the user and projects).
    const viewerPermissions = await PermissionService.getUserPermissions(viewerId)
    const hasViewAll = PermissionService.hasPermissionIn(viewerPermissions, Permission.TIME_TRACKING_VIEW_ALL)
    const hasViewAssigned = PermissionService.hasPermissionIn(viewerPermissions, Permission.TIME_TRACKING_VIEW_ASSIGNED)

    if (userId) {
      // Targeting a specific user
      const isSelf = userId === viewerId
      if (!isSelf && !hasViewAll) {
        if (hasViewAssigned) {
          const target = await User.findById(userId).select('organization projectManager humanResourcePartner')
          const sameOrg = target && target.organization && target.organization.toString() === orgId
          const isAssigned = target && (
            (target.projectManager && target.projectManager.toString() === viewerId) ||
            (target.humanResourcePartner && target.humanResourcePartner.toString() === viewerId)
          )
          if (!sameOrg || !isAssigned) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
          }
        } else {
          return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }
      }
      query.user = userId
    } else {
      // No explicit user requested
      if (hasViewAll) {
        // no user filter
      } else if (hasViewAssigned) {
        const assignedUsers = await User.find({
          organization: orgId,
          $or: [
            { projectManager: viewer._id },
            { humanResourcePartner: viewer._id }
          ]
        }).select('_id')
        const ids = assignedUsers.map((u: any) => u._id.toString())

        // If no assigned users, return empty results immediately
        if (ids.length === 0) {
          return NextResponse.json({
            success: true,
            data: [],
            pagination: {
              page,
              limit,
              total: 0,
              totalPages: 0
            },
            totals: {
              totalDuration: 0,
              totalCost: 0
            }
          })
        }

        query.user = { $in: ids }
      } else {
        // Only own logs
        query.user = viewerId
      }
    }

    if (projectId) query.project = projectId
    if (taskId) query.task = taskId
    if (status) query.status = status
    if (isBillable !== null) query.isBillable = isBillable === 'true'

    // Handle approval status filtering
    if (isApproved !== null) {
      if (isApproved === 'true') {
        // Approved entries: isApproved = true AND isReject = false
        query.isApproved = true
        query.isReject = false
      } else if (isApproved === 'false') {
        // Pending entries: isApproved = false AND isReject = false
        query.isApproved = false
        query.isReject = false
      } else if (isApproved === 'rejected') {
        // Rejected entries: isApproved = false AND isReject = true
        query.isApproved = false
        query.isReject = true
      }
    }

    if (isRejected !== null) query.isReject = isRejected === 'true'

    if (startDate || endDate) {
      query.startTime = {}

      if (startDate) {
        const start = new Date(startDate)
        if (!Number.isNaN(start.getTime())) {
          start.setHours(0, 0, 0, 0)
          query.startTime.$gte = start
        }
      }

      if (endDate) {
        const end = new Date(endDate)
        if (!Number.isNaN(end.getTime())) {
          end.setHours(23, 59, 59, 999)
          query.startTime.$lte = end
        }
      }

      if (query.startTime && query.startTime.$gte && query.startTime.$lte && query.startTime.$gte > query.startTime.$lte) {
        const tmp = query.startTime.$gte
        query.startTime.$gte = query.startTime.$lte
        query.startTime.$lte = tmp
      }

      if (query.startTime && Object.keys(query.startTime).length === 0) {
        delete query.startTime
      }
    }

    // Get time entries with pagination (run find and count concurrently)
    const skip = (page - 1) * limit
    const [timeEntries, total] = await Promise.all([
      TimeEntry.find(query)
        .populate('project', 'name settings')
        .populate({ path: 'task', model: Task, select: 'title' })
        .populate('user', 'firstName lastName email')
        .populate('approvedBy', 'firstName lastName')
        .sort({ startTime: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      TimeEntry.countDocuments(query)
    ])

    // Normalize the response - ensure project and task are properly formatted
    // Handle cases where project/task might be deleted (populate returns null)
    const normalizedEntries = timeEntries.map((entry: any) => {
      // Check if project exists (populate returns null if document deleted)
      const project = entry.project && typeof entry.project === 'object' && entry.project.name
        ? {
          _id: entry.project._id || entry.project,
          name: entry.project.name,
          settings: entry.project.settings || {}
        }
        : null

      // Check if task exists (populate returns null if document deleted)
      // Only set task if task field exists in original entry (not null)
      const task = entry.task && typeof entry.task === 'object' && entry.task.title
        ? { _id: entry.task._id || entry.task, title: entry.task.title }
        : entry.task !== null && entry.task !== undefined
          ? { _id: entry.task._id || entry.task, title: null } // Task reference exists but document deleted
          : null

      // Populate user minimal fields for display
      const user = entry.user && typeof entry.user === 'object' && (entry.user.firstName !== undefined || entry.user.lastName !== undefined)
        ? { _id: entry.user._id || entry.user, firstName: entry.user.firstName || '', lastName: entry.user.lastName || '' }
        : { _id: (entry.user && entry.user._id) || entry.user, firstName: '', lastName: '' }

      return {
        ...entry,
        user,
        project,
        task
      }
    })

    // Calculate totals
    const searchParamsObj = Object.fromEntries(searchParams.entries());
    const isExplicitUserRequested = !!searchParamsObj.userId;
    const isOtherFilterApplied = !!(
      searchParamsObj.projectId || 
      searchParamsObj.taskId || 
      searchParamsObj.startDate || 
      searchParamsObj.endDate || 
      (searchParamsObj.status && searchParamsObj.status !== 'all') || 
      (searchParamsObj.isBillable && searchParamsObj.isBillable !== 'all') || 
      (searchParamsObj.isApproved && searchParamsObj.isApproved !== 'all')
    );
    
    let totalsQuery: any = { ...query };
    if ((hasViewAll || hasViewAssigned) && !isExplicitUserRequested && !isOtherFilterApplied) {
      totalsQuery.user = viewerId;
    }

    // Prepare aggregation match object explicitly to avoid any potential query pollution or type issues
    const match: any = {
      organization: new mongoose.Types.ObjectId(orgId)
    };

    if (totalsQuery.user) {
      if (typeof totalsQuery.user === 'string') {
        match.user = new mongoose.Types.ObjectId(totalsQuery.user);
      } else if (totalsQuery.user.$in) {
        match.user = { $in: totalsQuery.user.$in.map((id: any) => new mongoose.Types.ObjectId(id)) };
      } else {
        match.user = totalsQuery.user;
      }
    }

    if (query.project) match.project = new mongoose.Types.ObjectId(query.project);
    if (query.task) match.task = new mongoose.Types.ObjectId(query.task);
    if (query.status) match.status = query.status;
    if (query.isBillable !== undefined) match.isBillable = query.isBillable;
    if (query.isApproved !== undefined) match.isApproved = query.isApproved;
    if (query.isReject !== undefined) match.isReject = query.isReject;
    if (query.startTime) match.startTime = query.startTime;

    const totalsResult = await TimeEntry.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          totalDuration: { $sum: '$duration' },
          totalCost: {
            $sum: {
              $cond: [
                { $eq: ['$isBillable', true] },
                { $divide: [{ $multiply: ['$duration', { $ifNull: ['$hourlyRate', 0] }] }, 60] },
                0
              ]
            }
          }
        }
      }
    ]);

    const totals = {
      totalDuration: totalsResult[0]?.totalDuration || 0,
      totalCost: totalsResult[0]?.totalCost || 0
    };

    return NextResponse.json({
      timeEntries: normalizedEntries,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      },
      totals
    })
  } catch (error) {
    console.error('Error fetching time entries:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    await connectDB()

    const body = await request.json()
    const {
      userId,
      projectId,
      taskId,
      description,
      startTime,
      endTime,
      startDateOnly,
      duration,
      isBillable,
      category,
      tags,
      notes,
      timezone
    } = body
    const clientTimezone = timezone || request.headers.get('x-timezone') || undefined

    if (!userId || !projectId) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    // F3: the shared sign-in check (accepts a Bearer token as well as the
    // cookies; this route used to carry its own cookie-only copy).
    const auth = await authenticateUserWithDocument()
    if ('error' in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status })
    }
    const requester: any = auth.document
    const requesterId: string = auth.user.id
    // F2/F3: the organisation comes from the sign-in, not the request body.
    const organizationId = auth.user.organization

    // Verify the requester can create time entries for the specified user
    // Allow if: 1) Creating for themselves, OR 2) Is Super Admin/Admin/HR (unrestricted role)
    const isCreatingSelf = userId === requesterId
    const isUnrestrictedRole = UNRESTRICTED_TIME_LOG_ROLES.includes(requester.role)

    if (!isCreatingSelf && !isUnrestrictedRole) {
      return NextResponse.json({ error: 'You do not have permission to create time entries for other users' }, { status: 403 })
    }

    // Get project and check if time tracking is allowed
    // A deleted project is soft-deleted, so exclude it here: no new time on it.
    const project = mongoose.Types.ObjectId.isValid(projectId)
      ? await Project.findOne({ _id: projectId, is_deleted: { $ne: true } })
      : null
    if (!project || !project.settings?.allowTimeTracking) {
      return NextResponse.json({ error: 'Time tracking not allowed for this project' }, { status: 403 })
    }
    // The project must be in the caller's organisation, and anyone outside the
    // unrestricted roles must be able to see it.
    if (String(project.organization) !== organizationId) {
      return NextResponse.json({ error: 'Time tracking not allowed for this project' }, { status: 403 })
    }
    if (!isUnrestrictedRole) {
      const requesterPermissions = await PermissionService.getUserPermissions(requesterId)
      if (!PermissionService.canAccessProjectIn(requesterPermissions, String(project._id))) {
        return NextResponse.json({ error: 'Time tracking not allowed for this project' }, { status: 403 })
      }
    }

    // If taskId is provided it must be a task of this project (F19: any task
    // id was accepted, even another project's, so time was logged against a
    // task the entry's project doesn't have). Users without an unrestricted
    // role must also be assigned to it.
    if (taskId) {
      const task = mongoose.Types.ObjectId.isValid(taskId)
        ? await Task.findOne({ _id: taskId, project: project._id })
        : null

      if (!task) {
        return NextResponse.json({ error: 'Task not found in this project' }, { status: 404 })
      }
    }
    if (taskId && !isUnrestrictedRole) {
      const task = await Task.findById(taskId)

      if (!task) {
        return NextResponse.json({ error: 'Task not found' }, { status: 404 })
      }

      // Check if user is assigned to the task
      const isAssignedToTask = task.assignedTo?.some((assigned: any) => {
        const assignedUserId = typeof assigned === 'string' ? assigned : assigned?.user?.toString() || assigned?._id?.toString()
        return assignedUserId === userId
      })

      if (!isAssignedToTask) {
        return NextResponse.json({ error: 'Task is not assigned to you' }, { status: 403 })
      }
    }

    // Get time tracking settings - check project-specific first, then organization-wide
    let settings = await TimeTrackingSettings.findOne({
      organization: organizationId,
      project: projectId
    })

    if (!settings) {
      settings = await TimeTrackingSettings.findOne({
        organization: organizationId,
        project: null
      })
    }


    // If no TimeTrackingSettings exist, create default ones based on organization settings
    if (!settings) {
      if (!Organization) {
        console.error('Organization model is undefined')
        return NextResponse.json({ error: 'Internal server error: Organization model not loaded' }, { status: 500 })
      }

      const organization = await Organization.findById(organizationId)

      if (!organization || !organization.settings?.timeTracking?.allowTimeTracking) {
        return NextResponse.json({ error: 'Time tracking not enabled' }, { status: 403 })
      }

      // Check project.settings.requireApproval as fallback
      const projectRequireApproval = project?.settings?.requireApproval ?? undefined

      // Create default TimeTrackingSettings based on organization settings
      const orgTimeTracking = organization.settings?.timeTracking || {}
      settings = new TimeTrackingSettings({
        organization: organizationId,
        project: null,
        allowTimeTracking: orgTimeTracking.allowTimeTracking ?? true,
        allowManualTimeSubmission: orgTimeTracking.allowManualTimeSubmission ?? true,
        allowMembersToAddTimeLogs: orgTimeTracking.allowMembersToAddTimeLogs ?? false,
        requireApproval: projectRequireApproval !== undefined ? projectRequireApproval : (orgTimeTracking.requireApproval ?? false),
        allowBillableTime: orgTimeTracking.allowBillableTime ?? true,
        defaultHourlyRate: orgTimeTracking.defaultHourlyRate,
        maxDailyHours: orgTimeTracking.maxDailyHours ?? 24,
        maxWeeklyHours: orgTimeTracking.maxWeeklyHours ?? 168,
        maxSessionHours: orgTimeTracking.maxSessionHours ?? 12,
        allowOvertime: orgTimeTracking.allowOvertime ?? false,
        requireDescription: orgTimeTracking.requireDescription ?? false,
        requireCategory: orgTimeTracking.requireCategory ?? false,
        allowFutureTime: orgTimeTracking.allowFutureTime ?? false,
        allowPastTime: orgTimeTracking.allowPastTime ?? true,
        pastTimeLimitDays: orgTimeTracking.pastTimeLimitDays ?? 30,
        pastTimeLimitCutoffTime: orgTimeTracking.pastTimeLimitCutoffTime ?? '23:59',
        roundingRules: orgTimeTracking.roundingRules || { enabled: false, increment: 15, roundUp: false },
        notifications: orgTimeTracking.notifications || {
          onTimerStart: false,
          onTimerStop: false,
          onOvertime: false,
          onApprovalNeeded: false,
          onTimeSubmitted: false
        }
      })

      await settings.save()
    } else {
      // If settings exist but requireApproval is not set, check project.settings.requireApproval as fallback
      if ((settings.requireApproval === undefined || settings.requireApproval === null) && project?.settings?.requireApproval !== undefined) {
        settings.requireApproval = project.settings.requireApproval
      }
    }

    // Master kill switch — blocks everyone unconditionally, no exceptions (even unrestricted roles).
    if (!settings.allowManualTimeSubmission) {
      return NextResponse.json({ error: 'Manual time submission is disabled for this organization/project' }, { status: 403 })
    }

    // Restricted roles additionally need the member sub-setting explicitly enabled.
    // Super Admin/Admin/HR bypass this regardless of the sub-setting.
    if (!isUnrestrictedRole && !settings.allowMembersToAddTimeLogs) {
      return NextResponse.json({ error: 'Manual time submission is not enabled for your role' }, { status: 403 })
    }

    // Validate description - always required for manual time entries
    const hasDescription = description && typeof description === 'string' && description.trim().length > 0

    if (!hasDescription) {
      return NextResponse.json({ error: 'Description is required for time entries' }, { status: 400 })
    }

    const finalDescription = description.trim()

    // Validate time. F19: the duration always comes from start and end; a
    // `duration` sent with an end time used to be stored as sent, whatever the
    // times said. Without an end time, a duration sets the end (start +
    // duration) and everything below checks that end.
    const start = new Date(startTime)
    if (Number.isNaN(start.getTime())) {
      return NextResponse.json({ error: 'A valid start time is required' }, { status: 400 })
    }
    const bareDuration = !endTime && typeof duration === 'number' && Number.isFinite(duration) && duration > 0
    const end = endTime ? new Date(endTime) : bareDuration ? new Date(start.getTime() + duration * 60000) : new Date()
    if (Number.isNaN(end.getTime())) {
      return NextResponse.json({ error: 'A valid end time is required' }, { status: 400 })
    }
    const calculatedDuration = Math.round((end.getTime() - start.getTime()) / (1000 * 60))

    if (start > end) {
      return NextResponse.json({ error: 'Start time cannot be after end time' }, { status: 400 })
    }

    const orgForTimezone = await Organization.findById(organizationId).select('timezone').lean()
    const orgTimezone = (orgForTimezone as any)?.timezone || 'UTC'

    // The person the entry is for must be in the caller's organisation.
    const user = await User.findById(userId)
    if (!user || String(user.organization) !== organizationId) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }
    // hourlyRate is deliberately not read from the body: it comes from the
    // user's record or the org settings, never from the client.
    const finalHourlyRate = user.billingRate || settings.defaultHourlyRate

    const requestedDuration = calculatedDuration

    // Future/past window (skipped for super admin, admin and HR), session and
    // daily limits: shared with edit.
    const limitError = await checkTimeEntryLimits({
      settings,
      start,
      end,
      durationMinutes: requestedDuration,
      userId,
      organizationId,
      orgTimezone,
      clientTimezone,
      startDateOnly,
      isUnrestrictedRole
    })
    if (limitError) {
      return NextResponse.json({ error: limitError }, { status: 400 })
    }

    // Apply rounding rules if enabled
    let finalDuration = requestedDuration
    if (settings.roundingRules.enabled) {
      finalDuration = applyRoundingRules(finalDuration, settings.roundingRules)
    }

    // Create time entry
    // Check project settings for approval requirement
    let projectRequiresApproval = false
    if (projectId) {
      const projectForApproval = await Project.findById(projectId).select('settings.requireApproval')
      projectRequiresApproval = projectForApproval?.settings?.requireApproval === true
    }

    const timeEntry = new TimeEntry({
      user: userId,
      organization: organizationId,
      project: projectId,
      task: taskId,
      description: finalDescription,
      startTime: start,
      endTime: end,
      duration: finalDuration,
      isBillable: isBillable ?? true,
      hourlyRate: finalHourlyRate,
      status: 'completed',
      category,
      tags: tags || [],
      notes,
      isApproved: !projectRequiresApproval
    })

    await timeEntry.save()

    // Log activity: time entry saved (non-blocking)
    const projectForLog = await Project.findById(projectId).select('name').lean()
    const taskForLog = taskId ? await Task.findById(taskId).select('title').lean() : null
    logActivity({
      organizationId: String(organizationId),
      userId: String(userId),
      action: 'time_entry_saved',
      entityType: 'time_entry',
      entityId: String(timeEntry._id),
      entityName: (taskForLog as any)?.title || finalDescription || 'Time Entry',
      projectId: String(projectId),
      projectName: (projectForLog as any)?.name || 'Unknown Project',
      details: {
        duration: finalDuration,
        description: finalDescription,
        taskTitle: (taskForLog as any)?.title
      }
    }).catch(err => console.error('Failed to log time entry activity:', err))

    return NextResponse.json({
      message: 'Time entry created successfully',
      timeEntry: timeEntry.toObject()
    })
  } catch (error) {
    console.error('Error creating time entry:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
