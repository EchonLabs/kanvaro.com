import { NextRequest, NextResponse } from 'next/server'
import { normalizeDeletedUsers } from '@/lib/users/deleted-user'
import connectDB from '@/lib/db-config'
import { Story } from '@/models/Story'
import { Project } from '@/models/Project'
import { authenticateUser } from '@/lib/auth-utils'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import { Sprint } from '@/models/Sprint'
import { isSprintInOrgProject, syncSprintTeamMembers } from '@/lib/sprint-team-sync'
import { User } from '@/models/User'
import { toIdString } from '@/lib/utils'
import mongoose from 'mongoose'

/** Validates changed sprint (org + project) and assignee (org) before writing. */
async function validateStorySprintScope(
  updateData: any,
  existingStory: any,
  organizationId: string | mongoose.Types.ObjectId
): Promise<string | null> {
  if (updateData.sprint && toIdString(updateData.sprint) !== toIdString(existingStory.sprint)) {
    const sprintProjectId = toIdString(updateData.project) || toIdString(existingStory.project)
    if (!(await isSprintInOrgProject(toIdString(updateData.sprint), organizationId, sprintProjectId))) {
      return 'Sprint not found in this story\'s project'
    }
  }

  if (updateData.assignedTo && toIdString(updateData.assignedTo) !== toIdString(existingStory.assignedTo)) {
    const assigneeId = toIdString(updateData.assignedTo)
    const assigneeInOrg = mongoose.Types.ObjectId.isValid(assigneeId) &&
      await User.exists({ _id: assigneeId, organization: organizationId })
    if (!assigneeInOrg) {
      return 'Assignee not found in this organization'
    }
  }

  return null
}

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    console.log('inside story get');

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
    const storyId = params.id

    // Check if user has permission to view all stories
    const hasStoryViewAll = await PermissionService.hasPermission(
      userId,
      Permission.STORY_VIEW_ALL
    );

    // Optimize population to only fetch what's needed for the UI
    const story = await Story.findOne({ _id: storyId })
      .populate('project', '_id name') // Include _id for permission checks
      .populate({
        path: 'epic',
        select: '_id title description status priority dueDate tags project createdBy',
        populate: [
          { path: 'project', select: '_id name' },
          { path: 'createdBy', select: '_id firstName lastName email' }
        ]
      })
      .populate('assignedTo', '_id firstName lastName email') // Include _id for permission checks
      .populate('createdBy', '_id firstName lastName email') // Include _id for permission checks
      .populate({
        path: 'sprint',
        select: '_id name description status startDate endDate goal project',
        populate: [
          { path: 'project', select: '_id name' }
        ]
      })
      .lean() // Use lean for better performance

    if (!story) {
      return NextResponse.json(
        { error: 'Story not found' },
        { status: 404 }
      )
    }

    if (!hasStoryViewAll) {
      const projectId = (story.project as any)?._id?.toString() || story.project?.toString()

      if (!projectId) {
        return NextResponse.json(
          { error: 'You do not have permission to view this story' },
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
          { error: 'You do not have permission to view this story' },
          { status: 403 }
        )
      }
    }

    // The creator (of the story or its epic) may have been removed
    normalizeDeletedUsers(story, ['createdBy', 'epic.createdBy'])

    return NextResponse.json({
      success: true,
      data: story
    })

  } catch (error) {
    console.error('Get story error:', error)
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
    const storyId = params.id

    const updateData = await request.json()

    // Only fetch essential data for permission check and update validation
    const existingStory = await Story.findById(storyId)
      .populate('project', '_id')
      .populate('createdBy', '_id')

    if (!existingStory) {
      return NextResponse.json(
        { error: 'Story not found or unauthorized' },
        { status: 404 }
      )
    }

    const isCreator = existingStory.createdBy?._id?.toString?.() === userId.toString()
    const canEditStory = isCreator || await PermissionService.hasPermission(
      userId.toString(),
      Permission.STORY_UPDATE
    )

    if (!canEditStory) {
      return NextResponse.json(
        { error: 'You do not have permission to edit this story' },
        { status: 403 }
      )
    }

    const organizationId = user.organization

    const scopeError = await validateStorySprintScope(updateData, existingStory, organizationId)
    if (scopeError) {
      return NextResponse.json({ error: scopeError }, { status: 400 })
    }

    const story: any = await Story.findByIdAndUpdate(
      storyId,
      updateData,
      { new: true }
    )
      .populate('project', '_id name')
      .populate({
        path: 'epic',
        select: '_id title description status priority dueDate tags project createdBy',
        populate: [
          { path: 'project', select: '_id name' },
          { path: 'createdBy', select: '_id firstName lastName email' }
        ]
      })
      .populate('assignedTo', '_id firstName lastName email')
      .populate('createdBy', '_id firstName lastName email')
      .populate({
        path: 'sprint',
        select: '_id name description status startDate endDate goal project',
        populate: [
          { path: 'project', select: '_id name' }
        ]
      })
      .lean()

    // If this story belongs to an epic, check if epic should be completed
    // Use the completion service to ensure consistent logic
    if (story?.epic) {
      const { CompletionService } = await import('@/lib/completion-service')
      CompletionService.checkEpicCompletion(story?.epic.toString()).catch(error => {
        console.error('Error checking epic completion:', error)
      })
    }

    // Sync sprint stories and assignee when sprint or assignedTo changed
    const hasSprintUpdate = Object.prototype.hasOwnProperty.call(updateData, 'sprint')
    const hasAssigneeUpdate = Object.prototype.hasOwnProperty.call(updateData, 'assignedTo')

    if (hasSprintUpdate || hasAssigneeUpdate) {
      const previousSprintId = toIdString(existingStory.sprint)
      const nextSprintId = toIdString(story?.sprint)

      if (hasSprintUpdate && previousSprintId !== nextSprintId && mongoose.Types.ObjectId.isValid(storyId)) {
        const storyObjectId = new mongoose.Types.ObjectId(storyId)

        if (previousSprintId && mongoose.Types.ObjectId.isValid(previousSprintId)) {
          await Sprint.updateOne(
            { _id: previousSprintId, organization: organizationId },
            { $pull: { stories: storyObjectId } }
          ).catch(err => console.error('Failed to remove story from previous sprint:', err))
        }

        if (nextSprintId && mongoose.Types.ObjectId.isValid(nextSprintId)) {
          await Sprint.updateOne(
            { _id: nextSprintId, organization: organizationId, status: { $nin: ['completed', 'cancelled'] } },
            { $addToSet: { stories: storyObjectId } }
          ).catch(err => console.error('Failed to add story to sprint:', err))
        }
      }

      if (nextSprintId && story?.assignedTo) {
        const assigneeId = toIdString(story.assignedTo)
        if (assigneeId) {
          await syncSprintTeamMembers(nextSprintId, [assigneeId], organizationId).catch(err =>
            console.error('Failed to sync story assignee to sprint:', err)
          )
        }
      }
    }

    return NextResponse.json({
      success: true,
      message: 'Story updated successfully',
      data: story
    })

  } catch (error) {
    console.error('Update story error:', error)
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
    const storyId = params.id

    const story = await Story.findById(storyId)

    if (!story) {
      return NextResponse.json(
        { error: 'Story not found or unauthorized' },
        { status: 404 }
      )
    }

    const isCreator = story.createdBy?.toString?.() === userId.toString()
    const canDeleteStory = isCreator || await PermissionService.hasPermission(
      userId,
      Permission.STORY_DELETE
    )

    if (!canDeleteStory) {
      return NextResponse.json(
        { error: 'You do not have permission to delete this story' },
        { status: 403 }
      )
    }

    await Story.findByIdAndDelete(storyId)

    return NextResponse.json({
      success: true,
      message: 'Story deleted successfully'
    })

  } catch (error) {
    console.error('Delete story error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
