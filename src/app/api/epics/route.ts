import { NextRequest, NextResponse } from 'next/server'
import { normalizeDeletedUsers } from '@/lib/users/deleted-user'
import connectDB from '@/lib/db-config'
import { Epic } from '@/models/Epic'
import { Story } from '@/models/Story'
import { Project } from '@/models/Project'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import { escapeRegex } from '@/lib/text/escape-regex'
import { checkProjectAccess } from '@/lib/permissions/project-access'
import { hideDeletedProjects } from '@/lib/projects/deleted-projects'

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

    const hasEpicViewAll = await PermissionService.hasPermission(
      userId.toString(),
      Permission.EPIC_VIEW_ALL
    );

    const { searchParams } = new URL(request.url)
    const ids = searchParams.get('ids') // Comma-separated epic IDs
    const parsedPage = parseInt(searchParams.get('page') || '1')
    const parsedLimit = parseInt(searchParams.get('limit') || '10')
    const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 10
    // `all=true` is what a picker sends when it needs every option rather than a
    // page. Without it a project with more than ten epics silently hides the
    // rest, and the task cannot be filed against them at all.
    const wantsAll = searchParams.get('all') === 'true'
    const PAGE_SIZE = wantsAll ? 500 : Math.min(limit, 500)

    let accessibleProjectIds: string[] = []

    if (!hasEpicViewAll) {
      const memberProjects = await Project.distinct('_id', {
        organization: organizationId,
        'teamMembers.memberId': userId
      })

      accessibleProjectIds = memberProjects.map(projectId => projectId.toString())

      if (!accessibleProjectIds.length) {
        if (ids) {
          return NextResponse.json({})
        }

        return NextResponse.json({
          success: true,
          data: [],
          pagination: {
            page,
            limit: PAGE_SIZE,
            total: 0,
            totalPages: 0
          }
        })
      }
    }

    if (ids) {
      // Fetch specific epics by IDs
      const epicIds = ids.split(',').filter(id => id.trim())
      const epicFilter: any = {
        _id: { $in: epicIds },
        archived: false,
        is_deleted: { $ne: true }
      }

      if (!hasEpicViewAll) {
        epicFilter.project = { $in: accessibleProjectIds }
      }

      const epics = await Epic.find(epicFilter)
      .select('_id title')
      .lean()

      // Return as an object keyed by epic ID for easy lookup
      const epicMap: Record<string, any> = {}
      epics.forEach((epic: any) => {
        epicMap[epic._id.toString()] = epic
      })

      return NextResponse.json(epicMap)
    }

    const search = searchParams.get('search') || ''
    // Used as a regex below: escaped so the text is matched literally.
    const searchPattern = escapeRegex(search || '')
    const status = searchParams.get('status') || ''
    const priority = searchParams.get('priority') || ''
    const projectFilter = searchParams.get('project') || ''

    // Build filters (Epic schema has no 'organization' field)
    const filters: any = { archived: false, is_deleted: { $ne: true } }
    
    if (search) {
      filters.$or = [
        { title: { $regex: searchPattern, $options: 'i' } },
        { description: { $regex: searchPattern, $options: 'i' } }
      ]
    }
    
    if (status) filters.status = status
    if (priority) filters.priority = priority
    if (projectFilter) filters.project = projectFilter

    // Get epics - if user has EPIC_VIEW_ALL, show all epics; otherwise only their own
    const epicQuery: any = {
      ...filters,
    }

    if (!hasEpicViewAll) {
      if (projectFilter) {
        const canAccessProject = accessibleProjectIds.some(id => id === projectFilter)
        if (!canAccessProject) {
          return NextResponse.json({
            success: true,
            data: [],
            pagination: {
              page,
              limit: PAGE_SIZE,
              total: 0,
              totalPages: 0
            }
          })
        }
      } else {
        epicQuery.project = { $in: accessibleProjectIds }
      }
    }

    // F22: epics of soft-deleted projects stay stored but are not listed.
    await hideDeletedProjects(epicQuery, organizationId)

    const epics = await Epic.find(epicQuery)
      .populate('project', 'name')
      .populate('assignedTo', 'firstName lastName email')
      .populate('createdBy', 'firstName lastName email')
      .sort({ createdAt: -1 })
      .skip((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)
      .lean()

    const total = await Epic.countDocuments(epicQuery)

    const epicIds = epics.map(epic => epic._id?.toString()).filter(Boolean)

    const stories = await Story.find({
      epic: { $in: epicIds },
      archived: { $ne: true }
    })
      .select('epic status storyPoints')
      .lean()

    const storyStats = stories.reduce<Record<string, {
      totalStories: number
      storiesCompleted: number
      totalStoryPoints: number
      storyPointsCompleted: number
    }>>((acc, story) => {
      const epicId = story.epic?.toString()
      if (!epicId) return acc
      if (!acc[epicId]) {
        acc[epicId] = {
          totalStories: 0,
          storiesCompleted: 0,
          totalStoryPoints: 0,
          storyPointsCompleted: 0
        }
      }

      const stats = acc[epicId]
      stats.totalStories += 1
      const storyPoints = typeof story.storyPoints === 'number' ? story.storyPoints : 0
      stats.totalStoryPoints += storyPoints

      const isCompleted = ['done', 'completed'].includes(story.status)
      if (isCompleted) {
        stats.storiesCompleted += 1
        stats.storyPointsCompleted += storyPoints
      }

      return acc
    }, {})

    const epicsWithProgress = epics.map(epic => {
      const stats = storyStats[epic._id?.toString() || ''] || {
        totalStories: 0,
        storiesCompleted: 0,
        totalStoryPoints: 0,
        storyPointsCompleted: 0
      }

      const completionPercentage = stats.totalStories > 0
        ? Math.round((stats.storiesCompleted / stats.totalStories) * 100)
        : 0

      return {
        ...epic,
        progress: {
          completionPercentage,
          storiesCompleted: stats.storiesCompleted,
          totalStories: stats.totalStories,
          storyPointsCompleted: stats.storyPointsCompleted,
          totalStoryPoints: stats.totalStoryPoints
        }
      }
    })

    // The creator may have been removed: never return a null creator
    normalizeDeletedUsers(epicsWithProgress, ['createdBy'])

    return NextResponse.json({
      success: true,
      data: epicsWithProgress,
      pagination: {
        page,
        limit: PAGE_SIZE,
        total,
        totalPages: Math.ceil(total / PAGE_SIZE)
      }
    })

  } catch (error) {
    console.error('Get epics error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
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

    const {
      title,
      name,
      description,
      project,
      assignedTo,
      priority,
      dueDate,
      estimatedHours,
      storyPoints,
      labels
    } = await request.json()

    // Validate required fields
    const finalTitle = title || name
    if (!finalTitle || !project) {
      return NextResponse.json(
        { error: 'Title and project are required' },
        { status: 400 }
      )
    }

    // F17: this route checked nothing, so anyone signed in could create an
    // epic in any project, even in another organisation. Now needs
    // epic:create (as the epics and backlog pages already require) and access
    // to the project.
    const access = await checkProjectAccess({ user, projectId: project, permission: Permission.EPIC_CREATE })
    if (!access.ok) return access.response

    // Create epic
    const epic = new Epic({
      title: finalTitle,
      description,
      status: 'backlog',
      priority: priority || 'medium',
      project,
      createdBy: userId,
      assignedTo: assignedTo || undefined,
      dueDate: dueDate ? new Date(dueDate) : undefined,
      estimatedHours: estimatedHours || undefined,
      storyPoints: storyPoints || undefined,
      tags: labels || []
    })

    await epic.save()

    // Populate the created epic
    const populatedEpic = await Epic.findById(epic._id)
      .populate('project', 'name')
      .populate('assignedTo', 'firstName lastName email')
      .populate('createdBy', 'firstName lastName email')

    return NextResponse.json({
      success: true,
      message: 'Epic created successfully',
      data: populatedEpic
    })

  } catch (error) {
    console.error('Create epic error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}