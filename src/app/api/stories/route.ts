import { NextRequest, NextResponse } from 'next/server'
import { normalizeDeletedUsers } from '@/lib/users/deleted-user'
import connectDB from '@/lib/db-config'
import mongoose from 'mongoose'
import { Story } from '@/models/Story'
import { Project } from '@/models/Project'
import { Epic } from '@/models/Epic'
import { User } from '@/models/User'
import { Sprint } from '@/models/Sprint'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import { escapeRegex } from '@/lib/text/escape-regex'
import { rejectLinksOutsideProject } from '@/lib/api/update-fields'
import { hideDeletedProjects } from '@/lib/projects/deleted-projects'
import { checkProjectAccess } from '@/lib/permissions/project-access'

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

    const userPermissions = await PermissionService.getUserPermissions(userId)
    console.log('Stories API - user role:', userPermissions.userRole)
    console.log('Stories API - global permissions:', userPermissions.globalPermissions)

    // Check if user has permission to view all stories
    const hasStoryViewAll = await PermissionService.hasPermission(
      userId,
      Permission.STORY_VIEW_ALL
    );

    const { searchParams } = new URL(request.url)
    const page = parseInt(searchParams.get('page') || '1')
    const limit = parseInt(searchParams.get('limit') || '10')
    const search = searchParams.get('search') || ''
    // Used as a regex below: escaped so the text is matched literally.
    const searchPattern = escapeRegex(search || '')
    const projectId = searchParams.get('projectId')
    const epicId = searchParams.get('epicId')
    const status = searchParams.get('status')
    const priority = searchParams.get('priority')
    const sprintId = searchParams.get('sprintId')

    // Build filters
    const filters: any = {}
    let accessibleProjectIds: mongoose.Types.ObjectId[] = []

    if (!hasStoryViewAll) {
      accessibleProjectIds = await Project.distinct('_id', {
        organization: organizationId,
        'teamMembers.memberId': userId
      }) as mongoose.Types.ObjectId[]

      // No accessible projects means no visible stories
      if (!accessibleProjectIds.length) {
        const PAGE_SIZE = Math.min(limit, 100)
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

      filters.project = { $in: accessibleProjectIds }
    }

    if (projectId) {
      if (!hasStoryViewAll) {
        const canAccessProject = accessibleProjectIds.some((id) => id.toString() === projectId)
        if (!canAccessProject) {
          const PAGE_SIZE = Math.min(limit, 100)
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
      filters.project = projectId
    }

    if (epicId) {
      filters.epic = epicId
    }

    if (status) {
      filters.status = status
    }

    if (priority) {
      filters.priority = priority
    }

    if (sprintId) {
      filters.sprint = sprintId
    }

    // Full-text search across title and description
    if (search) {
      filters.$or = [
        { title: { $regex: searchPattern, $options: 'i' } },
        { description: { $regex: searchPattern, $options: 'i' } }
      ]
    }

    // Ensure Sprint model is registered
    // The import should register it, but in Next.js HMR we need to ensure it's available
    if (!mongoose.models.Sprint) {
      // Force import and registration
      const SprintModel = require('@/models/Sprint').Sprint
      // Access the model to ensure it's registered
      void SprintModel
    }

    const PAGE_SIZE = Math.min(limit, 100)

    // F22: stories of soft-deleted projects stay stored but are not listed.
    await hideDeletedProjects(filters, organizationId)

    const stories = await Story.find(filters)
      .populate('project', 'name')
      .populate('epic', 'title')
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedTo', 'firstName lastName email')
      .populate('sprint', 'name')
      .sort({ createdAt: -1 })
      .skip((page - 1) * PAGE_SIZE)
      .limit(PAGE_SIZE)

    const total = await Story.countDocuments(filters)

    // The creator may have been removed: never return a null creator
    const storyData = normalizeDeletedUsers(stories.map((story) => story.toObject()), ['createdBy'])

    return NextResponse.json({
      success: true,
      data: storyData,
      pagination: {
        page,
        limit: PAGE_SIZE,
        total,
        totalPages: Math.ceil(total / PAGE_SIZE)
      }
    })

  } catch (error) {
    console.error('Get stories error:', error);
    if (error instanceof Error && error.stack) {
      console.error('Stack:', error.stack);
    }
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
      description,
      acceptanceCriteria,
      project,
      epic,
      assignedTo,
      priority,
      storyPoints,
      estimatedHours,
      sprint,
      startDate,
      dueDate,
      tags
    } = await request.json()

    // Validate required fields
    if (!title || !project) {
      return NextResponse.json(
        { error: 'Title and project are required' },
        { status: 400 }
      )
    }

    // Validate story points - REQUIRED
    if (storyPoints === undefined || storyPoints === null || storyPoints === '') {
      return NextResponse.json(
        { error: 'Story points are required' },
        { status: 400 }
      )
    }

    const storyPointsNum = parseInt(storyPoints)
    if (isNaN(storyPointsNum) || storyPointsNum < 1) {
      return NextResponse.json(
        { error: 'Story points must be a positive number' },
        { status: 400 }
      )
    }
    // Same rule as epics and tasks (F17): story:create in the project plus
    // access to it. This checked team membership only, so viewers and clients
    // on a project could add stories (Q6), and admins not on the team could not.
    const access = await checkProjectAccess({ user, projectId: project, permission: Permission.STORY_CREATE })
    if (!access.ok) {
      return access.response.status === 404
        ? NextResponse.json({ error: 'Project not found or access denied' }, { status: 404 })
        : NextResponse.json({ error: 'You do not have permission to create stories in this project' }, { status: 403 })
    }
    const projectDoc = (await Project.findOne({ _id: project, organization: organizationId }))!

    // Verify epic exists if provided
    let epicDoc = null
    if (epic) {
      epicDoc = await Epic.findOne({
        _id: epic,
        project: project
      })

      if (!epicDoc) {
        return NextResponse.json(
          { error: 'Epic not found' },
          { status: 404 }
        )
      }

      // Validate story dueDate doesn't exceed epic dueDate
      if (dueDate && epicDoc.dueDate) {
        const storyDueDate = new Date(dueDate)
        const epicDueDate = new Date(epicDoc.dueDate)

        // Reset time to compare only dates
        storyDueDate.setHours(0, 0, 0, 0)
        epicDueDate.setHours(0, 0, 0, 0)
        
        if (storyDueDate > epicDueDate) {
          return NextResponse.json(
            { error: 'Story Due Date cannot be later than the selected Epic\'s Due Date.' },
            { status: 400 }
          )
        }
      }
    }

    // The sprint must be in the story's project, like the epic above.
    const linkDenied = await rejectLinksOutsideProject(String(projectDoc._id), [
      { label: 'sprint', model: Sprint, ids: [sprint] }
    ])
    if (linkDenied) return linkDenied

    // Create story
    const story = new Story({
      title,
      description,
      acceptanceCriteria: acceptanceCriteria || [],
      project,
      epic,
      createdBy: userId,
      assignedTo,
      priority: priority || 'medium',
      storyPoints,
      estimatedHours,
      sprint,
      startDate: startDate ? new Date(startDate) : undefined,
      dueDate: dueDate ? new Date(dueDate) : undefined,
      tags: tags || []
    })

    await story.save()

    // Ensure Sprint model is registered
    if (!mongoose.models.Sprint) {
      const SprintModel = require('@/models/Sprint').Sprint
      void SprintModel
    }

    // Populate the created story
    const populatedStory = await Story.findById(story._id)
      .populate('project', 'name')
      .populate('epic', 'title')
      .populate('createdBy', 'firstName lastName email')
      .populate('assignedTo', 'firstName lastName email')
      .populate('sprint', 'name')

    return NextResponse.json({
      success: true,
      message: 'Story created successfully',
      data: populatedStory
    })

  } catch (error) {
    console.error('Create story error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
