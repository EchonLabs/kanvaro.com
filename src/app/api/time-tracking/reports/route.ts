import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'
import connectDB from '@/lib/db-config'
import { authenticateUser } from '@/lib/auth-utils'
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionService } from '@/lib/permissions/permission-service'
import { resolveReportUserFilter } from '@/lib/time-tracking-report-scope'
import { TimeEntry } from '@/models/TimeEntry'
import { Project } from '@/models/Project'
import { User } from '@/models/User'
import { Organization } from '@/models/Organization'

function buildCsv(headers: string[], rows: (string | number | null | undefined)[][]): string {
  const escape = (val: any) => {
    if (val === null || val === undefined) return ''
    const s = String(val)
    if (s.includes('"') || s.includes(',') || s.includes('\n')) {
      return '"' + s.replace(/"/g, '""') + '"'
    }
    return s
  }
  const lines = [headers.map(escape).join(',')]
  for (const row of rows) {
    lines.push(row.map(escape).join(','))
  }
  return lines.join('\n') + '\n'
}

function csvResponse(csv: string, filename: string) {
  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store'
    }
  })
}

// Helper function to get projects that don't require approval
async function getProjectsWithoutApprovalRequirement(organizationId: string) {
  const projects = await Project.find({
    organization: organizationId,
    'settings.requireApproval': false,
    archived: false
  }).select('_id')

  return projects.map(p => p._id)
}

export async function GET(request: NextRequest) {
  try {
    await connectDB()

    // F2: this route had no sign-in and trusted ?organizationId= and ?userId=.
    const auth = await authenticateUser()
    if ('error' in auth) {
      return NextResponse.json({ error: auth.error }, { status: auth.status })
    }
    const viewerId = auth.user.id
    const organizationId = auth.user.organization

    // Same gate as the reports page; loaded once for the scoping below too.
    const permissions = await PermissionService.getUserPermissions(viewerId)
    if (!PermissionService.hasPermissionIn(permissions, Permission.TIME_LOG_REPORT_ACCESS)) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const projectId = searchParams.get('projectId')
    const userId = searchParams.get('userId')
    const assignedBy = searchParams.get('assignedBy')
    const taskId = searchParams.get('taskId')
    const startDate = searchParams.get('startDate')
    const endDate = searchParams.get('endDate')
    const reportType = searchParams.get('reportType') || 'summary'
    const format = (searchParams.get('format') || 'json').toLowerCase()

    const start = startDate ? new Date(startDate) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) // Default to last 30 days
    const end = endDate ? new Date(endDate) : new Date()

    // Set end date to end of day (23:59:59.999) to include all entries from that day
    if (endDate) {
      end.setHours(23, 59, 59, 999)
    }

    // Validate and cast query IDs to ObjectId for aggregate() $match stages.
    const idParams = { organizationId, projectId, userId, assignedBy, taskId }
    for (const [name, value] of Object.entries(idParams)) {
      if (value && !Types.ObjectId.isValid(value)) {
        return NextResponse.json({ error: `Invalid ${name}` }, { status: 400 })
      }
    }
    const oid = (value: string) => new Types.ObjectId(value)

    // Build base query - Reports should show only approved time entries (isApproved = true and isReject = false)
    const baseQuery: any = {
      organization: oid(organizationId),
      startTime: { $gte: start, $lte: end },
      status: 'completed',
      isApproved: true, // Only approved entries
      isReject: { $ne: true } // Exclude rejected entries (isReject should be false or null)
    }

    if (projectId) baseQuery.project = oid(projectId)
    const userFilter = await resolveReportUserFilter({
      permissions,
      viewerId,
      organizationId,
      requestedUserId: userId
    })
    if (userFilter === 'forbidden') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    // Cast to ObjectId: aggregate() $match does not cast strings.
    if (typeof userFilter === 'string') baseQuery.user = oid(userFilter)
    else if (userFilter) baseQuery.user = { $in: userFilter.$in.map(oid) }
    if (assignedBy) {
      // Only entries approved by assignedBy (excludes auto-approved).
      baseQuery.approvedBy = { $eq: oid(assignedBy) }
    }
    if (taskId) baseQuery.task = oid(taskId)

    switch (reportType) {
      case 'summary':
        return await getSummaryReport(baseQuery, format)
      case 'byUser':
        return await getUserReport(baseQuery, format)
      case 'byProject':
        return await getProjectReport(baseQuery, format)
      case 'byTask':
        return await getTaskReport(baseQuery, format)
      case 'billable':
        return await getBillableReport(baseQuery, format)
      case 'detailed':
        return await getDetailedEntriesReport(baseQuery, format)
      default:
        return NextResponse.json({ error: 'Invalid report type' }, { status: 400 })
    }
  } catch (error) {
    console.error('Error generating time tracking report:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

async function getSummaryReport(query: any, format: string) {
  // Summary report includes approved entries or entries from projects that don't require approval
  const approvedQuery = { ...query }

  const summary = await TimeEntry.aggregate([
    { $match: approvedQuery },
    {
      $group: {
        _id: null,
        totalEntries: { $sum: 1 },
        totalDuration: { $sum: '$duration' },
        totalCost: { $sum: { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] } },
        billableDuration: { $sum: { $cond: ['$isBillable', '$duration', 0] } },
        billableCost: { $sum: { $cond: ['$isBillable', { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] }, 0] } },
        approvedEntries: { $sum: 1 }, // All entries in this query are approved
        pendingEntries: { $sum: 0 } // No pending entries in approved-only query
      }
    }
  ])

  const dailyBreakdown = await TimeEntry.aggregate([
    { $match: approvedQuery },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$startTime' } },
        duration: { $sum: '$duration' },
        cost: { $sum: { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] } }
      }
    },
    { $sort: { _id: 1 } }
  ])

  const summaryData = summary[0] || {
    totalEntries: 0,
    totalDuration: 0,
    totalCost: 0,
    billableDuration: 0,
    billableCost: 0,
    approvedEntries: 0,
    pendingEntries: 0
  }

  if (format === 'csv') {
    const parts: string[] = []
    const summaryCsv = buildCsv(
      ['metric', 'value'],
      [
        ['totalEntries', summaryData.totalEntries],
        ['totalDuration', summaryData.totalDuration],
        ['totalCost', Number(summaryData.totalCost).toFixed(2)],
        ['billableDuration', summaryData.billableDuration],
        ['billableCost', Number(summaryData.billableCost).toFixed(2)],
        ['approvedEntries', summaryData.approvedEntries],
        ['pendingEntries', summaryData.pendingEntries],
      ]
    )
    parts.push('# Summary')
    parts.push(summaryCsv)
    parts.push('# Daily Breakdown')
    const breakdownCsv = buildCsv(
      ['date', 'duration', 'cost'],
      dailyBreakdown.map((d: any) => [d._id, d.duration, Number(d.cost).toFixed(2)])
    )
    parts.push(breakdownCsv)
    const csv = parts.join('\n')
    return csvResponse(csv, 'time-report-summary.csv')
  }

  return NextResponse.json({ summary: summaryData, dailyBreakdown })
}

async function getUserReport(query: any, format: string) {
  // User report includes approved entries or entries from projects that don't require approval
  const approvedQuery = { ...query }

  const userReport = await TimeEntry.aggregate([
    { $match: approvedQuery },
    {
      $group: {
        _id: '$user',
        totalDuration: { $sum: '$duration' },
        totalCost: { $sum: { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] } },
        billableDuration: { $sum: { $cond: ['$isBillable', '$duration', 0] } },
        billableCost: { $sum: { $cond: ['$isBillable', { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] }, 0] } },
        entryCount: { $sum: 1 }
      }
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user'
      }
    },
    // Keep rows for users that were removed (they get a placeholder name)
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
    {
      $project: {
        userId: '$_id',
        userName: { $ifNull: [{ $concat: ['$user.firstName', ' ', '$user.lastName'] }, 'Deleted user'] },
        userEmail: { $ifNull: ['$user.email', ''] },
        totalDuration: 1,
        totalCost: 1,
        billableDuration: 1,
        billableCost: 1,
        entryCount: 1
      }
    },
    { $sort: { totalDuration: -1 } }
  ])

  if (format === 'csv') {
    const csv = buildCsv(
      ['userId', 'userName', 'userEmail', 'totalDuration', 'totalCost', 'billableDuration', 'billableCost', 'entryCount'],
      userReport.map((u: any) => [
        u.userId,
        u.userName,
        u.userEmail,
        u.totalDuration,
        Number(u.totalCost).toFixed(2),
        u.billableDuration,
        Number(u.billableCost).toFixed(2),
        u.entryCount
      ])
    )
    return csvResponse(csv, 'time-report-by-user.csv')
  }

  return NextResponse.json({ userReport })
}

async function getProjectReport(query: any, format: string) {
  // Project report includes approved entries or entries from projects that don't require approval
  const approvedQuery = { ...query }

  const projectReport = await TimeEntry.aggregate([
    { $match: approvedQuery },
    {
      $group: {
        _id: '$project',
        totalDuration: { $sum: '$duration' },
        totalCost: { $sum: { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] } },
        billableDuration: { $sum: { $cond: ['$isBillable', '$duration', 0] } },
        billableCost: { $sum: { $cond: ['$isBillable', { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] }, 0] } },
        entryCount: { $sum: 1 }
      }
    },
    {
      $lookup: {
        from: 'projects',
        localField: '_id',
        foreignField: '_id',
        as: 'project'
      }
    },
    { $unwind: '$project' },
    {
      $project: {
        projectId: '$_id',
        projectName: '$project.name',
        totalDuration: 1,
        totalCost: 1,
        billableDuration: 1,
        billableCost: 1,
        entryCount: 1
      }
    },
    { $sort: { totalDuration: -1 } }
  ])

  if (format === 'csv') {
    const csv = buildCsv(
      ['projectId', 'projectName', 'totalDuration', 'totalCost', 'billableDuration', 'billableCost', 'entryCount'],
      projectReport.map((p: any) => [
        p.projectId,
        p.projectName,
        p.totalDuration,
        Number(p.totalCost).toFixed(2),
        p.billableDuration,
        Number(p.billableCost).toFixed(2),
        p.entryCount
      ])
    )
    return csvResponse(csv, 'time-report-by-project.csv')
  }

  return NextResponse.json({ projectReport })
}

async function getTaskReport(query: any, format: string) {
  // Task report includes approved entries or entries from projects that don't require approval
  const approvedQuery = { ...query, task: { $exists: true, $ne: null } }

  const taskReport = await TimeEntry.aggregate([
    { $match: approvedQuery },
    {
      $group: {
        _id: '$task',
        totalDuration: { $sum: '$duration' },
        totalCost: { $sum: { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] } },
        billableDuration: { $sum: { $cond: ['$isBillable', '$duration', 0] } },
        billableCost: { $sum: { $cond: ['$isBillable', { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] }, 0] } },
        entryCount: { $sum: 1 }
      }
    },
    {
      $lookup: {
        from: 'tasks',
        localField: '_id',
        foreignField: '_id',
        as: 'task'
      }
    },
    { $unwind: '$task' },
    {
      $project: {
        taskId: '$_id',
        taskTitle: '$task.title',
        totalDuration: 1,
        totalCost: 1,
        billableDuration: 1,
        billableCost: 1,
        entryCount: 1
      }
    },
    { $sort: { totalDuration: -1 } }
  ])

  if (format === 'csv') {
    const csv = buildCsv(
      ['taskId', 'taskTitle', 'totalDuration', 'totalCost', 'billableDuration', 'billableCost', 'entryCount'],
      taskReport.map((t: any) => [
        t.taskId,
        t.taskTitle,
        t.totalDuration,
        Number(t.totalCost).toFixed(2),
        t.billableDuration,
        Number(t.billableCost).toFixed(2),
        t.entryCount
      ])
    )
    return csvResponse(csv, 'time-report-by-task.csv')
  }

  return NextResponse.json({ taskReport })
}

async function getBillableReport(query: any, format: string) {
  // Billable report includes approved entries or entries from projects that don't require approval
  const billableQuery = { ...query, isBillable: true }

  const billableReport = await TimeEntry.aggregate([
    { $match: billableQuery },
    {
      $group: {
        _id: {
          user: '$user',
          project: '$project'
        },
        totalDuration: { $sum: '$duration' },
        totalCost: { $sum: { $multiply: ['$duration', { $divide: ['$hourlyRate', 60] }] } },
        entryCount: { $sum: 1 }
      }
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id.user',
        foreignField: '_id',
        as: 'user'
      }
    },
    {
      $lookup: {
        from: 'projects',
        localField: '_id.project',
        foreignField: '_id',
        as: 'project'
      }
    },
    // Keep rows for users that were removed (they get a placeholder name)
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
    { $unwind: '$project' },
    {
      $project: {
        userId: '$_id.user',
        userName: { $ifNull: [{ $concat: ['$user.firstName', ' ', '$user.lastName'] }, 'Deleted user'] },
        userEmail: { $ifNull: ['$user.email', ''] },
        projectId: '$_id.project',
        projectName: '$project.name',
        totalDuration: 1,
        totalCost: 1,
        entryCount: 1
      }
    },
    { $sort: { totalCost: -1 } }
  ])

  if (format === 'csv') {
    const csv = buildCsv(
      ['userId', 'userName', 'userEmail', 'projectId', 'projectName', 'totalDuration', 'totalCost', 'entryCount'],
      billableReport.map((r: any) => [
        r.userId,
        r.userName,
        r.userEmail,
        r.projectId,
        r.projectName,
        r.totalDuration,
        Number(r.totalCost).toFixed(2),
        r.entryCount
      ])
    )
    return csvResponse(csv, 'time-report-billable.csv')
  }

  return NextResponse.json({ billableReport })
}

async function getDetailedEntriesReport(query: any, format: string) {
  // Detailed entries report includes approved entries or entries from projects that don't require approval
  const approvedQuery = { ...query }

  // Fetch organization to get currency and default rate
  const organization = await Organization.findById(query.organization).lean()
  const currency = (organization as any)?.currency || 'USD'
  const orgDefaultRate = (organization as any)?.settings?.timeTracking?.defaultHourlyRate || 0

  const entries = await TimeEntry.find(approvedQuery)
    .populate('user', 'firstName lastName email hourlyRate')
    .populate({
      path: 'project',
      select: 'name budget memberRates teamMembers'
    })
    .populate('task', 'title displayId')
    .populate('approvedBy', 'firstName lastName email')
    .sort({ startTime: -1 })
    .lean()

  const formattedEntries = entries.map((entry: any) => {
    const userName = entry.user
      ? `${entry.user.firstName || ''} ${entry.user.lastName || ''}`.trim() || entry.user.email
      : 'Unknown User'
    const projectName = entry.project?.name || 'Unknown Project'
    const projectCurrency = entry.project?.budget?.currency || currency // Use project currency, fallback to org currency
    const taskTitle = entry.task?.title || ''
    const displayId = entry.task?.displayId || ''
    const date = entry.startTime ? new Date(entry.startTime).toISOString().split('T')[0] : ''
    const startTime = entry.startTime || null
    const endTime = entry.endTime || null
    const duration = entry.duration || 0

    // Calculate effective hourly rate
    let effectiveHourlyRate = 0
    let rateSource = 'organization' // Default fallback
    const userId = entry.user?._id || entry.user

    // 1. Check teamMembers specific rate (primary storage)
    const teamMember = entry.project?.teamMembers?.find(
      (tm: any) => (tm.memberId || tm)?.toString() === userId?.toString()
    )

    if (teamMember?.hourlyRate !== undefined && teamMember?.hourlyRate !== null) {
      effectiveHourlyRate = teamMember.hourlyRate
      rateSource = 'project-member'
    }
    // 2. Check memberRates specific rate (legacy)
    else {
      const projectMemberRate = entry.project?.memberRates?.find(
        (rate: any) => rate.user?.toString() === userId?.toString()
      )

      if (projectMemberRate && projectMemberRate.hourlyRate !== undefined && projectMemberRate.hourlyRate !== null) {
        effectiveHourlyRate = projectMemberRate.hourlyRate
        rateSource = 'project-member'
      }
      // 3. Check project default hourly rate
      else if (entry.project?.budget?.defaultHourlyRate !== undefined && entry.project?.budget?.defaultHourlyRate !== null) {
        effectiveHourlyRate = entry.project.budget.defaultHourlyRate
        rateSource = 'project'
      }
      // 4. Check user's default hourly rate
      else if (entry.user?.hourlyRate !== undefined && entry.user?.hourlyRate !== null) {
        effectiveHourlyRate = entry.user.hourlyRate
        rateSource = 'user'
      }
      // 5. Fallback to organization default rate
      else {
        effectiveHourlyRate = orgDefaultRate
        rateSource = 'organization'
      }
    }

    const hourlyRate = effectiveHourlyRate
    const cost = (duration / 60) * hourlyRate
    const notes = entry.notes || entry.description || ''
    const isBillable = entry.isBillable || false

    return {
      _id: entry._id,
      userId: entry.user?._id || entry.user,
      userName,
      userEmail: entry.user?.email || '',
      projectId: entry.project?._id || entry.project,
      projectName,
      projectCurrency, // Add project currency
      taskId: entry.task?._id || entry.task,
      taskTitle,
      displayId,
      date,
      startTime,
      endTime,
      duration,
      hourlyRate,
      rateSource,
      cost,
      notes,
      isBillable,
      isApproved: entry.isApproved || false,
      isReject: entry.isReject || false,
      approvedBy: entry.approvedBy?._id || entry.approvedBy,
      approvedByName: entry.approvedBy
        ? `${entry.approvedBy.firstName || ''} ${entry.approvedBy.lastName || ''}`.trim() || entry.approvedBy.email
        : ''
    }
  })

  if (format === 'csv') {
    // Format: Id (sequential), Task ID, Task, Employee, Start Time, End Time, Total Hours, Earnings, Status
    const rows = formattedEntries.map((e: any, index: number) => {
      // Format duration as "X hrs Y m" or "X hrs" or "Y m"
      const hours = Math.floor(e.duration / 60)
      const minutes = e.duration % 60
      let durationStr = ''
      if (hours > 0 && minutes > 0) {
        durationStr = `${hours} hrs ${minutes} m`
      } else if (hours > 0) {
        durationStr = `${hours} hrs`
      } else if (minutes > 0) {
        durationStr = `${minutes} m`
      } else {
        durationStr = '0 m'
      }

      // Format start and end times as date-time strings (MM/DD/YYYY HH:MM AM/PM format)
      const formatDateTime = (dateValue: any) => {
        if (!dateValue) return ''
        try {
          const date = new Date(dateValue)
          if (isNaN(date.getTime())) return '' // Return empty if invalid

          const month = String(date.getMonth() + 1).padStart(2, '0')
          const day = String(date.getDate()).padStart(2, '0')
          const year = date.getFullYear()
          let hours = date.getHours()
          const minutes = String(date.getMinutes()).padStart(2, '0')
          const ampm = hours >= 12 ? 'PM' : 'AM'
          hours = hours % 12
          hours = hours ? hours : 12 // the hour '0' should be '12'
          const hoursStr = String(hours).padStart(2, '0')
          return `${month}/${day}/${year} ${hoursStr}:${minutes} ${ampm}`
        } catch (error) {
          console.error('Error formatting date:', dateValue, error)
          return ''
        }
      }

      const startTimeStr = formatDateTime(e.startTime)
      const endTimeStr = formatDateTime(e.endTime)

      // Determine status based on isApproved and isReject fields
      let status = 'Pending'
      if (e.isReject) {
        status = 'Rejected'
      } else if (e.isApproved) {
        status = 'Approved'
      }

      return [
        (index + 1).toString(), // Id (sequential: 1, 2, 3...)
        e.displayId || e.taskId || '', // Task ID (use displayId if available)
        e.taskTitle || '', // Task
        e.userName, // Employee
        startTimeStr, // Start Time
        endTimeStr, // End Time
        durationStr, // Total Hours
        e.cost > 0 ? `${e.projectCurrency}${Math.round(e.cost)}` : `${e.projectCurrency}0`, // Earnings (using project currency)
        status // Status (based on isApproved and isReject)
      ]
    })

    const csv = buildCsv(
      ['Id', 'Task ID', 'Task', 'Employee', 'Start Time', 'End Time', 'Total Hours', 'Earnings', 'Status'],
      rows
    )

    // Add BOM for UTF-8 encoding (Excel compatibility)
    const bom = '\uFEFF'
    const csvWithBom = bom + csv

    const timestamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, -5)
    return new NextResponse(csvWithBom, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="All_time_log_${timestamp}.csv"`,
        'Cache-Control': 'no-store'
      }
    })
  }

  return NextResponse.json({
    detailedEntries: formattedEntries,
    organizationCurrency: currency // Include organization currency in response
  })
}
