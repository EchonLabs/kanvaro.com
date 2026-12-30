import { NextRequest, NextResponse } from 'next/server'
import { normalizeDeletedUsers } from '@/lib/users/deleted-user'
import connectDB from '@/lib/db-config'
import mongoose from 'mongoose'
import { ActiveTimer, IActiveTimer } from '@/models/ActiveTimer'
import { authenticateUser } from '@/lib/auth-utils'
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionService } from '@/lib/permissions/permission-service'

import { 
  calculateCurrentDurationMinutes, 
  enforceTimerLimitsInternal,
  stopTimerInternal
} from '@/lib/time-tracking-server'

export async function GET(request: NextRequest) {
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

    // Check permission
    const canViewAllTimers = await PermissionService.hasPermission(
      userId,
      Permission.TIME_TRACKING_VIEW_ALL_TIMER
    )

    if (!canViewAllTimers) {
      return NextResponse.json(
        { error: 'Insufficient permissions' },
        { status: 403 }
      )
    }

    const { searchParams } = new URL(request.url)
    const employeeId = searchParams.get('employeeId')
    const projectId = searchParams.get('projectId')

    // Build query
    const query: any = {
      organization: organizationId
    }

    if (employeeId) {
      query.user = employeeId
    }

    if (projectId) {
      query.project = projectId
    }

    // Get all active timers for the organization
    // Don't use .lean() because we need to pass them to enforceTimerLimitsInternal
    const activeTimers = await ActiveTimer.find(query)
      .populate('user', 'firstName lastName email')
      .populate('project', 'name settings')
      .populate('task', 'title')
      .sort({ startTime: -1 })

    const clientTimezone = searchParams.get('timezone') || request.headers.get('x-timezone') || undefined

    // Calculate current duration for each timer and perform real-time cleanup
    const timersWithDuration = []
    for (const timer of activeTimers) {
      // Check if timer should be auto-stopped
      const autoStopResult = await enforceTimerLimitsInternal(timer, clientTimezone)
      if (autoStopResult && autoStopResult.success) {
        // Timer was auto-stopped, skip it for the active timers list
        continue
      }

      const currentDuration = calculateCurrentDurationMinutes(timer)
      timersWithDuration.push({
        ...timer.toObject(),
        currentDuration,
        isPaused: !!timer.pausedAt
      })
    }

    // The timer owner may have been removed: never return a null user
    normalizeDeletedUsers(timersWithDuration, ['user'])

    return NextResponse.json({
      success: true,
      data: {
        timers: timersWithDuration,
        count: timersWithDuration.length
      }
    })
  } catch (error) {
    console.error('Error fetching all active timers:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function PUT(request: NextRequest) {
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

    // Check permission
    const canViewAllTimers = await PermissionService.hasPermission(
      userId,
      Permission.TIME_TRACKING_VIEW_ALL_TIMER
    )

    if (!canViewAllTimers) {
      return NextResponse.json(
        { error: 'Insufficient permissions' },
        { status: 403 }
      )
    }

    const { timerId } = await request.json()

    if (!timerId) {
      return NextResponse.json(
        { error: 'Timer ID is required' },
        { status: 400 }
      )
    }

    // Find the timer
    const activeTimer = mongoose.Types.ObjectId.isValid(String(timerId)) ? await ActiveTimer.findById(timerId) : null

    if (!activeTimer) {
      return NextResponse.json(
        { error: 'Timer not found' },
        { status: 404 }
      )
    }

    // Verify timer belongs to same organization
    const timerOrgId = activeTimer.organization.toString()
    const userOrgId = organizationId.toString()

    if (timerOrgId !== userOrgId) {
      return NextResponse.json(
        { error: 'Timer does not belong to your organization' },
        { status: 403 }
      )
    }

    // F30: this used to call /api/time-tracking/timer with the caller's own
    // cookie. That route acts on the signed-in user, so it stopped the
    // caller's timer, not this one (and built its address from the Host
    // header). Stop this timer directly, for its owner.
    const stopData = await stopTimerInternal(activeTimer, { reason: 'manual' })
    if (!stopData.success) {
      return NextResponse.json(stopData, { status: 400 })
    }

    return NextResponse.json({
      success: true,
      message: 'Timer stopped successfully',
      data: stopData
    })
  } catch (error) {
    console.error('Error stopping timer:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

