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
import { cookies } from 'next/headers'
import jwt from 'jsonwebtoken'
import { Permission, Role } from '@/lib/permissions/permission-definitions'
import { PermissionService } from '@/lib/permissions/permission-service'
import { getOrgLocalDateString, getOrgLocalTimeString, calendarDayDiff, computeEffectivePastTimeLimitDays } from '@/lib/timeTrackingCutoff'

import mongoose from 'mongoose'
import { zonedTimeToUtc } from 'date-fns-tz'
import { logActivity } from '@/lib/activity-logger'
import { getJwtRefreshSecret, getJwtSecret } from '@/lib/jwt-secrets'

// Super Admin, Admin, and HR can log time for any org member, on any date, unrestricted
// by allowMembersToAddTimeLogs / pastTimeLimitDays. Everyone else may only log their own
// time, gated by allowMembersToAddTimeLogs and restricted by allowPastTime/pastTimeLimitDays.
const UNRESTRICTED_TIME_LOG_ROLES: string[] = [Role.SUPER_ADMIN, Role.ADMIN, Role.HUMAN_RESOURCE]

export async function GET(request: NextRequest) {
  try {
    await connectDB()

    const { searchParams } = new URL(request.url)
    const userId = searchParams.get('userId')
    const organizationId = searchParams.get('organizationId')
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

    if (!organizationId) {
      return NextResponse.json({ error: 'Missing required parameters' }, { status: 400 })
    }
    const orgId = organizationId as string

    // Authenticate viewer from cookies
    const cookieStore = cookies()
    const accessToken = cookieStore.get('accessToken')?.value
    const refreshToken = cookieStore.get('refreshToken')?.value

    if (!accessToken && !refreshToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    let viewer: any = null
    let viewerId: string = ''
    const JWT_SECRET = getJwtSecret()
    const JWT_REFRESH_SECRET = getJwtRefreshSecret()
    try {
      if (accessToken) {
        const decoded: any = jwt.verify(accessToken, JWT_SECRET)
        viewer = await User.findById(decoded.userId)
      }
    } catch { }
    if (!viewer && refreshToken) {
      try {
        const decoded: any = jwt.verify(refreshToken, JWT_REFRESH_SECRET)
        viewer = await User.findById(decoded.userId)
      } catch { }
    }
    if (!viewer || !viewer.isActive) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    viewerId = viewer._id.toString()

    // Build base query
    const query: any = {
      organization: orgId
    }

    // Determine user scoping based on permissions and partner assignments
    const hasViewAll = await PermissionService.hasPermission(viewerId, Permission.TIME_TRACKING_VIEW_ALL)
    const hasViewAssigned = await PermissionService.hasPermission(viewerId, Permission.TIME_TRACKING_VIEW_ASSIGNED)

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
      organizationId,
      projectId,
      taskId,
      description,
      startTime,
      endTime,
      startDateOnly,
      duration,
      isBillable,
      hourlyRate,
      category,
      tags,
      notes,
      timezone
    } = body
    const clientTimezone = timezone || request.headers.get('x-timezone') || undefined

    if (!userId || !organizationId || !projectId) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    // Authenticate requester from cookies
    const cookieStore = cookies()
    const accessToken = cookieStore.get('accessToken')?.value
    const refreshToken = cookieStore.get('refreshToken')?.value

    if (!accessToken && !refreshToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    let requester: any = null
    let requesterId: string = ''
    const JWT_SECRET = getJwtSecret()
    const JWT_REFRESH_SECRET = getJwtRefreshSecret()
    try {
      if (accessToken) {
        const decoded: any = jwt.verify(accessToken, JWT_SECRET)
        requester = await User.findById(decoded.userId)
      }
    } catch { }
    if (!requester && refreshToken) {
      try {
        const decoded: any = jwt.verify(refreshToken, JWT_REFRESH_SECRET)
        requester = await User.findById(decoded.userId)
      } catch { }
    }
    if (!requester || !requester.isActive) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    requesterId = requester._id.toString()

    // Verify the requester can create time entries for the specified user
    // Allow if: 1) Creating for themselves, OR 2) Is Super Admin/Admin/HR (unrestricted role)
    const isCreatingSelf = userId === requesterId
    const isUnrestrictedRole = UNRESTRICTED_TIME_LOG_ROLES.includes(requester.role)

    if (!isCreatingSelf && !isUnrestrictedRole) {
      return NextResponse.json({ error: 'You do not have permission to create time entries for other users' }, { status: 403 })
    }

    // Get project and check if time tracking is allowed
    const project = await Project.findById(projectId)
    if (!project || !project.settings.allowTimeTracking) {
      return NextResponse.json({ error: 'Time tracking not allowed for this project' }, { status: 403 })
    }

    // If taskId is provided, verify task assignment for users without an unrestricted role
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

    // Validate time
    const start = new Date(startTime)
    const end = endTime ? new Date(endTime) : new Date()
    const calculatedDuration = Math.round((end.getTime() - start.getTime()) / (1000 * 60))

    if (start > end) {
      return NextResponse.json({ error: 'Start time cannot be after end time' }, { status: 400 })
    }

    const orgForTimezone = await Organization.findById(organizationId).select('timezone').lean()
    const orgTimezone = (orgForTimezone as any)?.timezone || 'UTC'
    const isValidDateOnly = typeof startDateOnly === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(startDateOnly)

    // Super Admin/Admin/HR can log any date, past or future — skip these checks entirely for them.
    if (!isUnrestrictedRole) {
      const now = new Date()
      if (start > now) {
        if (!settings.allowFutureTime) {
          return NextResponse.json({ error: 'Future time logging not allowed' }, { status: 400 })
        }
      } else {
        // Prefer the exact calendar date the client picked (unambiguous) over re-deriving one
        // from the converted instant, which can land on the wrong day if the browser's timezone
        // differs from the organization's configured timezone. Fall back for older callers that
        // don't send it.
        const todayStr = getOrgLocalDateString(now, orgTimezone)
        const startDateStr = isValidDateOnly ? startDateOnly : getOrgLocalDateString(start, orgTimezone)
        const daysDiff = calendarDayDiff(startDateStr, todayStr)

        if (daysDiff > 0) {
          const nowTimeStr = getOrgLocalTimeString(now, orgTimezone)
          const effectiveLimit = computeEffectivePastTimeLimitDays(settings.pastTimeLimitDays, settings.pastTimeLimitCutoffTime, nowTimeStr)
          if (daysDiff > effectiveLimit) {
            return NextResponse.json({ error: `Time entries older than ${effectiveLimit} day(s) are not allowed` }, { status: 400 })
          }
        }
      }

      // The start check above doesn't catch a start in the allowed window with an end pushed
      // into the future - check end separately.
      if (end > now && !settings.allowFutureTime) {
        return NextResponse.json({ error: 'Future time logging not allowed' }, { status: 400 })
      }
    }

    // Get user's hourly rate if not provided
    const user = await User.findById(userId)
    const finalHourlyRate = hourlyRate || user?.billingRate || settings.defaultHourlyRate

    const requestedDuration = duration || calculatedDuration

    // Check max session hours (when overtime is NOT allowed)
    if (
      settings.allowOvertime === false &&
      settings.maxSessionHours &&
      requestedDuration > settings.maxSessionHours * 60
    ) {
      return NextResponse.json(
        {
          error: `Session duration exceeds the maximum of ${settings.maxSessionHours} ${settings.maxSessionHours === 1 ? 'hour' : 'hours'
            }.`
        },
        { status: 400 }
      )
    }

    // Check daily hours limit (when overtime is NOT allowed)
    if (settings.allowOvertime === false && settings.maxDailyHours) {
      const getLoggedHoursForDay = async (tz: string) => {
        const entryDateStr = isValidDateOnly ? startDateOnly : getOrgLocalDateString(start, tz)
        const [ey, em, ed] = entryDateStr.split('-').map(Number)
        const nextEntryDateStr = new Date(Date.UTC(ey, em - 1, ed + 1)).toISOString().slice(0, 10)

        const entryDay = zonedTimeToUtc(`${entryDateStr} 00:00:00`, tz)
        const nextDay = zonedTimeToUtc(`${nextEntryDateStr} 00:00:00`, tz)

        const dailyResult = await TimeEntry.aggregate([
          {
            $match: {
              user: new mongoose.Types.ObjectId(userId),
              organization: new mongoose.Types.ObjectId(organizationId),
              startTime: { $gte: entryDay, $lt: nextDay }
            }
          },
          {
            $group: {
              _id: null,
              totalDuration: { $sum: '$duration' }
            }
          }
        ])

        const dailyMinutes = dailyResult.length > 0 ? dailyResult[0].totalDuration : 0
        return dailyMinutes / 60
      }

      let dailyHoursLogged = await getLoggedHoursForDay(orgTimezone)
      if (clientTimezone && clientTimezone !== orgTimezone) {
        try {
          Intl.DateTimeFormat('en-US', { timeZone: clientTimezone }).format()
          const deviceHours = await getLoggedHoursForDay(clientTimezone)
          dailyHoursLogged = Math.min(dailyHoursLogged, deviceHours)
        } catch { }
      }

      const requestedHours = requestedDuration / 60

      if (dailyHoursLogged >= settings.maxDailyHours) {
        return NextResponse.json(
          {
            error: `Daily time limit reached. You have already logged ${dailyHoursLogged.toFixed(1)} hours on this day (maximum: ${settings.maxDailyHours} hours). No more time entries can be added for this day.`
          },
          { status: 400 }
        )
      }

      if (dailyHoursLogged + requestedHours > settings.maxDailyHours) {
        const remainingHours = (settings.maxDailyHours - dailyHoursLogged).toFixed(1)
        return NextResponse.json(
          {
            error: `This time entry would exceed the daily limit of ${settings.maxDailyHours} hours. You have ${remainingHours} hours remaining for this day. Please reduce the duration.`
          },
          { status: 400 }
        )
      }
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
