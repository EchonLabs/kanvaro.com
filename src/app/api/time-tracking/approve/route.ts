import { NextRequest, NextResponse } from 'next/server'
import connectDB from '@/lib/db-config'
import { TimeEntry } from '@/models/TimeEntry'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission, ProjectRole } from '@/lib/permissions/permission-definitions'
import { User } from '@/models/User'
import mongoose from 'mongoose'

export async function POST(request: NextRequest) {
  try {
    await connectDB()
    
    // Authenticate user
    const authResult = await authenticateUser()
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      )
    }

    const { user } = authResult
    const userId = user.id

    // Parse body first to determine projects involved
    const body = await request.json()
    const { timeEntryIds, approvedBy, action } = body

    if (!timeEntryIds || !Array.isArray(timeEntryIds) || timeEntryIds.length === 0) {
      return NextResponse.json({ error: 'Time entry IDs are required' }, { status: 400 })
    }

    // Only check that the logged-in user has TIME_TRACKING_APPROVE permission globally
    const perms = await PermissionService.getUserPermissions(userId)
    const canApprove = perms.globalPermissions.includes(Permission.TIME_TRACKING_APPROVE)
    if (!canApprove) {
      return NextResponse.json(
        { error: 'You do not have permission to approve time entries' },
        { status: 403 }
      )
    }
    // The approver is always the caller; a body that names someone else is refused.
    if (approvedBy !== undefined && String(approvedBy) !== String(userId)) {
      return NextResponse.json({ error: 'Invalid approver' }, { status: 400 })
    }

    if (!action || !['approve', 'reject'].includes(action)) {
      return NextResponse.json({ error: 'Invalid action. Must be "approve" or "reject"' }, { status: 400 })
    }

    if (timeEntryIds.some((id: unknown) => typeof id !== 'string' || !mongoose.Types.ObjectId.isValid(id))) {
      return NextResponse.json({ error: 'Invalid time entry ID' }, { status: 400 })
    }

    // F30: any entry could be approved by id, in any organisation, including
    // your own. Now: own organisation only, never your own entries, and only
    // entries you can see: everyone's with time_tracking:view_all (admin, HR),
    // otherwise your reports' (you are their project manager or HR partner)
    // and entries in projects where you are the project manager.
    const entries = (await TimeEntry.find({ _id: { $in: timeEntryIds }, organization: user.organization })
      .select('user project')
      .lean()) as any[]

    const seesEveryone = PermissionService.hasPermissionIn(perms, Permission.TIME_TRACKING_VIEW_ALL)
    let reports = new Set<string>()
    if (!seesEveryone) {
      const ownerIds = Array.from(new Set(entries.map((e) => String(e.user))))
      const assigned = (await User.find({
        _id: { $in: ownerIds },
        organization: user.organization,
        $or: [{ projectManager: userId }, { humanResourcePartner: userId }]
      }).select('_id').lean()) as any[]
      reports = new Set(assigned.map((u) => String(u._id)))
    }

    const allowedIds = entries
      .filter((entry) => {
        const owner = String(entry.user)
        if (owner === String(userId)) return false
        if (seesEveryone || reports.has(owner)) return true
        return perms.projectRoles.get(String(entry.project)) === ProjectRole.PROJECT_MANAGER
      })
      .map((entry) => entry._id)
    const skipped = timeEntryIds.length - allowedIds.length

    if (allowedIds.length === 0) {
      return NextResponse.json(
        { error: 'None of these time entries can be approved by you (your own entries never can)' },
        { status: 403 }
      )
    }

    const updateData: any = {
      approvedBy: userId,
      approvedAt: new Date()
    }

    if (action === 'approve') {
      updateData.isApproved = true
      updateData.isReject = false
    } else if (action === 'reject') {
      updateData.isApproved = false
      updateData.isReject = true
    }

    const result = await TimeEntry.updateMany(
      { _id: { $in: allowedIds }, organization: user.organization },
      updateData
    )

    return NextResponse.json({
      message: `${action === 'approve' ? 'Approved' : 'Rejected'} ${result.modifiedCount} time entries`,
      modifiedCount: result.modifiedCount,
      skippedCount: skipped
    })
  } catch (error) {
    console.error('Error approving/rejecting time entries:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
