import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'
import connectDB from '@/lib/db-config'
import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import { TimeEntry } from '@/models/TimeEntry'
import { User } from '@/models/User'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'

function formatDuration(minutes: number): string {
  const rounded = Math.round(minutes || 0)
  const h = Math.floor(rounded / 60)
  const m = rounded % 60
  if (h > 0 && m > 0) return `${h}h ${m}m`
  if (h > 0) return `${h}h`
  return `${m}m`
}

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
    const privilegedRoles = new Set(['admin', 'human_resource', 'project_manager'])
    const canViewAll = privilegedRoles.has(user.role)
    // Requirement: dashboard time tracking summary should always show ONLY the viewer's own totals
    // (even if the viewer can otherwise view organization-wide time logs).

    // Get date ranges
    const now = new Date()
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const startOfWeek = new Date(startOfDay)
    startOfWeek.setDate(startOfDay.getDate() - startOfDay.getDay())
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1)
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1)
    const endOfLastMonth = new Date(now.getFullYear(), now.getMonth(), 0)

    // Get all projects in organization (for organization-wide stats)
    const projectsQuery = {
      organization: organizationId,
      is_deleted: { $ne: true }
    }

    // Get projects based on role
    // Admin, Project Manager, HR can see all projects
    // Other roles only see projects where they are team members
    const userProjectsQuery = canViewAll ? projectsQuery : {
      organization: organizationId,
      is_deleted: { $ne: true },
      'teamMembers.memberId': userId
    }

    // Get all tasks in organization (for organization-wide stats)
    const tasksQuery = {
      organization: organizationId,
      is_deleted: { $ne: true }
    }

    // Get tasks based on role
    // Admin, Project Manager, HR can see all tasks
    // Other roles only see tasks where they are assigned
    const userTasksQuery = canViewAll ? tasksQuery : {
      organization: organizationId,
      is_deleted: { $ne: true },
      'assignedTo.user': userId
    }

    // Get all time entries in organization (for organization-wide stats)
    const timeEntriesQuery = {
      organization: organizationId
    }

    // Get time entries for the user (for user-specific views)
    const userTimeEntriesQuery = {
      user: userId,
      organization: organizationId
    }

    // Recent projects (user-specific, last 4), with their task progress and
    // tracked time. The two aggregations need the project ids, so they are
    // chained onto this query alone instead of waiting for every query below.
    const recentProjectsWithStats = Project.find(userProjectsQuery)
      .populate('createdBy', 'firstName lastName email')
      .populate('teamMembers', 'firstName lastName email')
      .populate('client', 'firstName lastName email')
      .sort({ updatedAt: -1 })
      .limit(4)
      .then(async (recentProjects: any[]) => {
        const recentProjectIds = recentProjects.map(p => p._id)
        if (recentProjectIds.length === 0) {
          return { recentProjects, projectHoursAgg: [] as any[], recentTaskStats: [] as any[] }
        }
        const [projectHoursAgg, recentTaskStats] = await Promise.all([
          TimeEntry.aggregate([
            {
              $match: {
                organization: new Types.ObjectId(String(organizationId)),
                project: { $in: recentProjectIds },
                status: 'completed'
              }
            },
            {
              $group: {
                _id: '$project',
                totalDuration: { $sum: '$duration' }
              }
            }
          ]),
          Task.aggregate([
            {
              $match: {
                project: { $in: recentProjectIds }
              }
            },
            {
              $group: {
                _id: '$project',
                totalTasks: { $sum: 1 },
                completedTasks: {
                  $sum: {
                    $cond: [{ $eq: ['$status', 'done'] }, 1, 0]
                  }
                }
              }
            }
          ])
        ])
        return { recentProjects, projectHoursAgg, recentTaskStats }
      })

    // Everything else is independent: fetch it all at once.
    const [
      projectsCount,
      tasksCount,
      timeEntriesCount,
      teamMembers,
      activeProjects,
      completedTasks,
      { recentProjects, projectHoursAgg, recentTaskStats },
      recentTasks,
      teamActivity,
      timeStats,
      lastMonthStats
    ] = await Promise.all([
      // Get all projects count for stats (organization-wide)
      Project.countDocuments(projectsQuery),

      // Get all tasks count for stats (role-based)
      Task.countDocuments(canViewAll ? tasksQuery : userTasksQuery),

      // Get all time entries count for stats (organization-wide)
      TimeEntry.countDocuments(timeEntriesQuery),

      // Get active team members count (only active users)
      User.countDocuments({ 
        organization: organizationId,
        isActive: true
      }),

      // Get active projects count (role-based)
      Project.countDocuments({
        ...(canViewAll ? projectsQuery : userProjectsQuery),
        status: 'active'
      }),

      // Get completed tasks this month (role-based)
      Task.countDocuments({
        ...(canViewAll ? tasksQuery : userTasksQuery),
        status: 'done',
        $or: [
          { completedAt: { $gte: startOfMonth } },
          { completedAt: { $exists: false }, updatedAt: { $gte: startOfMonth } }
        ]
      }),

      // Recent projects + their per-project stats (see above)
      recentProjectsWithStats,

      // Get recent tasks (user-specific, last 5)
      Task.find(userTasksQuery)
        .populate('assignedTo', 'firstName lastName email')
        .populate('createdBy', 'firstName lastName email')
        .populate('project', 'name')
        .sort({ updatedAt: -1 })
        .limit(5),

      // Get team activity (last 10 activities)
      getTeamActivity(organizationId, userId, canViewAll, canViewAll),

      getTimeStats(
        organizationId,
        startOfDay,
        startOfWeek,
        startOfMonth,
        now,
        { userId }
      ),
      getLastMonthStats(
        organizationId,
        startOfLastMonth,
        endOfLastMonth,
        { userId }
      )
    ])

    const projectHoursMap = new Map(
      projectHoursAgg.map((r: any) => [r._id.toString(), r.totalDuration as number])
    )
    const taskStatsMap = new Map(
      recentTaskStats.map((r: any) => [r._id.toString(), r])
    )

    // Calculate project progress + attach hoursTracked
    const projectsWithProgress = recentProjects.map((project: any) => {
      const pStats = taskStatsMap.get(project._id.toString())
      const totalTasks = pStats?.totalTasks || 0
      const completedTasks = pStats?.completedTasks || 0
      const progress = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0
      const hoursTracked = projectHoursMap.get(project._id.toString()) ?? 0

      return {
        ...project.toObject(),
        progress,
        tasksCompleted: completedTasks,
        totalTasks,
        hoursTracked   // total minutes tracked against this project
      }
    })

    // Calculate statistics
    const stats = {
      activeProjects,
      completedTasks,
      teamMembers,
      hoursTracked: timeStats.totalDuration,
      projectsCount,
      tasksCount,
      timeEntriesCount
    }

    console.log('Dashboard total hours tracked:', stats.hoursTracked)

    // Calculate changes from last month
    const changes = {
      activeProjects: activeProjects - lastMonthStats.activeProjects,
      completedTasks: completedTasks - lastMonthStats.completedTasks,
      teamMembers: teamMembers - lastMonthStats.teamMembers,
      hoursTracked: timeStats.totalDuration - lastMonthStats.hoursTracked
    }

    return NextResponse.json({
      success: true,
      data: {
        stats,
        changes,
        recentProjects: projectsWithProgress,
        recentTasks,
        teamActivity,
        timeStats
      }
    })

  } catch (error) {
    console.error('Dashboard API error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

function getProjectScopeIds(projects: any[], userId: string): Types.ObjectId[] {
  const normalizedUserId = userId?.toString()
  if (!normalizedUserId) {
    return []
  }

  const scopedProjects = new Map<string, Types.ObjectId>()

  projects.forEach((project: any) => {
    const projectId = project?._id as Types.ObjectId | undefined
    const projectIdString = projectId?.toString?.()
    if (!projectId || !projectIdString) {
      return
    }

    const createdBy = project?.createdBy?._id ?? project?.createdBy
    const isCreator = createdBy?.toString?.() === normalizedUserId

    const isTeamMember = Array.isArray(project?.teamMembers) && project.teamMembers.some((member: any) => {
      const memberId = member?.memberId?._id ?? member?.memberId ?? member
      return memberId?.toString?.() === normalizedUserId
    })

    const hasProjectRole = Array.isArray(project?.projectRoles) && project.projectRoles.some((role: any) => {
      const roleUser = role?.user?._id ?? role?.user
      return roleUser?.toString?.() === normalizedUserId
    })

    if (isCreator || isTeamMember || hasProjectRole) {
      scopedProjects.set(projectIdString, projectId)
    }
  })

  return Array.from(scopedProjects.values())
}

function createEmptyTimeStats() {
  return {
    today: { duration: 0, cost: 0 },
    week: { duration: 0, cost: 0 },
    month: { duration: 0, cost: 0 },
    totalDuration: 0,
    totalCost: 0
  }
}


async function getTimeStats(
  organizationId: string,
  startOfDay: Date,
  startOfWeek: Date,
  startOfMonth: Date,
  endDate: Date,
  options: { projectIds?: Types.ObjectId[]; userId?: string } = {}
) {
  if (options.projectIds && options.projectIds.length === 0) {
    return createEmptyTimeStats()
  }

  // Build match filter - either by project IDs or by user ID.
  // aggregate() does not cast strings to ObjectIds the way find() does, so
  // the ids must be ObjectIds here or nothing matches (hours always showed 0).
  let matchFilter: any = {
    organization: new Types.ObjectId(String(organizationId)),
    status: 'completed'
  }

  if (options.projectIds) {
    matchFilter.project = { $in: options.projectIds }
  } else if (options.userId) {
    matchFilter.user = new Types.ObjectId(String(options.userId))
  }

  // Determine the earliest date between startOfMonth and startOfWeek to properly handle month boundaries
  const earliestDate = startOfWeek < startOfMonth ? startOfWeek : startOfMonth

  const [statsResult] = await TimeEntry.aggregate([
    {
      $match: {
        ...matchFilter,
        startTime: { $gte: earliestDate, $lte: endDate }
      }
    },
    {
      $group: {
        _id: null,
        monthDuration: {
          $sum: {
            $cond: [
              { $gte: ['$startTime', startOfMonth] },
              '$duration',
              0
            ]
          }
        },
        monthCost: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $gte: ['$startTime', startOfMonth] },
                  '$hourlyRate',
                  '$duration',
                  { $eq: ['$isBillable', true] }
                ]
              },
              { $multiply: [{ $divide: ['$hourlyRate', 60] }, '$duration'] },
              0
            ]
          }
        },
        weekDuration: {
          $sum: {
            $cond: [
              { $gte: ['$startTime', startOfWeek] },
              '$duration',
              0
            ]
          }
        },
        weekCost: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $gte: ['$startTime', startOfWeek] },
                  '$hourlyRate',
                  '$duration',
                  { $eq: ['$isBillable', true] }
                ]
              },
              { $multiply: [{ $divide: ['$hourlyRate', 60] }, '$duration'] },
              0
            ]
          }
        },
        todayDuration: {
          $sum: {
            $cond: [
              { $gte: ['$startTime', startOfDay] },
              '$duration',
              0
            ]
          }
        },
        todayCost: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $gte: ['$startTime', startOfDay] },
                  '$hourlyRate',
                  '$duration',
                  { $eq: ['$isBillable', true] }
                ]
              },
              { $multiply: [{ $divide: ['$hourlyRate', 60] }, '$duration'] },
              0
            ]
          }
        }
      }
    }
  ])

  return {
    today: {
      duration: statsResult?.todayDuration || 0,
      cost: statsResult?.todayCost || 0
    },
    week: {
      duration: statsResult?.weekDuration || 0,
      cost: statsResult?.weekCost || 0
    },
    month: {
      duration: statsResult?.monthDuration || 0,
      cost: statsResult?.monthCost || 0
    },
    totalDuration: statsResult?.monthDuration || 0,
    totalCost: statsResult?.monthCost || 0
  }
}

async function getLastMonthStats(
  organizationId: string,
  startOfLastMonth: Date,
  endOfLastMonth: Date,
  options: { projectIds?: Types.ObjectId[]; userId?: string } = {}
) {
  // Build match filter - either by project IDs or by user ID.
  // Only used in aggregate(), which does not cast: ids must be ObjectIds.
  let matchFilter: any = {
    organization: new Types.ObjectId(String(organizationId)),
    startTime: { $gte: startOfLastMonth, $lte: endOfLastMonth },
    status: 'completed'
  }

  if (options.projectIds) {
    matchFilter.project = { $in: options.projectIds }
  } else if (options.userId) {
    matchFilter.user = new Types.ObjectId(String(options.userId))
  }

  const skipHoursAggregation = (options.projectIds && options.projectIds.length === 0) ||
                              (!options.projectIds && !options.userId)
  const hoursAggregationPromise = skipHoursAggregation
    ? Promise.resolve([{ totalDuration: 0 }])
    : TimeEntry.aggregate([
        {
          $match: matchFilter
        },
        {
          $group: {
            _id: null,
            totalDuration: { $sum: '$duration' }
          }
        }
      ])

  const [activeProjects, completedTasks, teamMembers, hoursTracked] = await Promise.all([
    Project.countDocuments({
      organization: organizationId,
      is_deleted: { $ne: true },
      status: 'active'
    }),
    Task.countDocuments({
      organization: organizationId,
      is_deleted: { $ne: true },
      status: 'done',
      $or: [
        { completedAt: { $gte: startOfLastMonth, $lte: endOfLastMonth } },
        { completedAt: { $exists: false }, updatedAt: { $gte: startOfLastMonth, $lte: endOfLastMonth } }
      ]
    }),
    User.countDocuments({ 
      organization: organizationId,
      isActive: true
    }),
    hoursAggregationPromise
  ])

  const scopedHours = skipHoursAggregation ? 0 : hoursTracked[0]?.totalDuration || 0

  return {
    activeProjects,
    completedTasks,
    teamMembers,
    hoursTracked: scopedHours
  }
}

async function getTeamActivity(
  organizationId: string, 
  userId: string, 
  canViewAll: boolean = false,
  hasTaskViewAll: boolean = false
) {
  // Build queries based on role
  // Admin, Project Manager, HR can see all activities
  // Other roles only see their assigned tasks and team member projects
  const taskQuery: any = {
    organization: organizationId
  }
  if (!canViewAll) {
    taskQuery['assignedTo.user'] = userId
  }

  const projectQuery: any = {
    organization: organizationId,
    is_deleted: { $ne: true }
  }
  if (!canViewAll) {
    projectQuery['teamMembers.memberId'] = userId
  }

  // Get recent activities from tasks, projects, time entries, and the current user
  const [taskActivities, projectActivities, timeActivities, currentUser] = await Promise.all([
    Task.find(taskQuery)
      .populate('assignedTo.user', 'firstName lastName email avatar')
      .populate('createdBy', 'firstName lastName email avatar')
      .populate('project', 'name')
      .sort({ updatedAt: -1 })
      .limit(5),

    Project.find(projectQuery)
      .populate('createdBy', 'firstName lastName email avatar')
      .sort({ updatedAt: -1 })
      .limit(3),

    TimeEntry.find({
      organization: organizationId,
      user: userId
    })
      .populate('project', 'name')
      .populate('task', 'title')
      .sort({ startTime: -1 })
      .limit(3),

    User.findById(userId).select('firstName lastName email avatar')
  ])

  // Format activities
  const activities: any[] = []

  // Add task activities
  taskActivities.forEach(task => {
    const assignedUser = (task.assignedTo as any)?.[0]?.user || null
    activities.push({
      id: `task-${task._id}`,
      type: 'task',
      action: task.status === 'done' ? 'completed' : 'updated',
      target: task.title,
      project: task.project?.name || 'Unknown Project',
      user: assignedUser || task.createdBy,
      timestamp: task.updatedAt,
      status: task.status
    })
  })

  // Add project activities
  projectActivities.forEach(project => {
    activities.push({
      id: `project-${project._id}`,
      type: 'project',
      action: 'updated',
      target: project.name,
      project: project.name,
      user: project.createdBy,
      timestamp: project.updatedAt,
      status: project.status
    })
  })

  // Add time tracking activities
  timeActivities.forEach(entry => {
    activities.push({
      id: `time-${entry._id}`,
      type: 'time',
      action: 'logged',
      target: formatDuration(entry.duration),
      project: entry.project?.name || 'Unknown Project',
      user: currentUser,
      timestamp: entry.startTime,
      duration: entry.duration
    })
  })

  // Sort by timestamp and return top 10
  return activities
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, 10)
}
