'use server'

import { NextRequest, NextResponse } from 'next/server'
import connectDB from '@/lib/db-config'
import { authenticateUser } from '@/lib/auth-utils'
import { Task } from '@/models/Task'
import { notificationService } from '@/lib/notification-service'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import mongoose from 'mongoose'
import { logTaskActivity } from '@/lib/task-activity-logger'
import { canViewTask } from '@/lib/tasks/task-access'

const isValidObjectId = (val: unknown) =>
  typeof val === 'string' && mongoose.Types.ObjectId.isValid(val)

const buildMentionIds = (raw: unknown) =>
  Array.isArray(raw)
    ? raw.filter((id: any) => isValidObjectId(id)) as string[]
    : []

type CommentAttachmentInput = {
  name?: unknown
  url?: unknown
  size?: unknown
  type?: unknown
}

const sanitizeAttachments = (raw: unknown, userId: string) => {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item: CommentAttachmentInput) => {
      if (typeof item?.name !== 'string' || typeof item?.url !== 'string') return null
      const sizeValue =
        typeof item.size === 'number'
          ? item.size
          : typeof item.size === 'string'
            ? Number(item.size)
            : undefined
      return {
        name: item.name,
        url: item.url,
        size: Number.isFinite(sizeValue) ? sizeValue : undefined,
        type: typeof item.type === 'string' ? item.type : undefined,
        uploadedBy: new mongoose.Types.ObjectId(userId),
        uploadedAt: new Date()
      }
    })
    .filter(Boolean) as Array<{
      name: string
      url: string
      size?: number
      type?: string
      uploadedBy: mongoose.Types.ObjectId
      uploadedAt: Date
    }>
}

/**
 * Editing or deleting a comment: it must belong to the caller's organisation,
 * and the caller must be its author or hold task:update on the task's project.
 *
 * The old check only refused when the comment was in another organisation
 * ("not author AND no task:update AND different org"), so inside the
 * organisation anyone signed in could edit or delete anyone's comment. It also
 * passed the task id where the project id belongs (decision record F6).
 */
async function rejectUnlessCanModifyComment(
  userId: string,
  organizationId: string,
  task: { organization?: any; project?: any; assignedTo?: any; createdBy?: any },
  comment: { author?: any }
): Promise<NextResponse | null> {
  if (task.organization && organizationId && task.organization.toString() !== organizationId.toString()) {
    return NextResponse.json({ error: 'Access denied to task' }, { status: 403 })
  }
  if (comment.author?.toString() === userId.toString()) return null

  // F23: moderating someone else's comment also needs the task to be one the
  // caller can open. task:update is held organisation-wide by QA and testers,
  // so on its own it reached comments in projects they cannot see.
  const permissions = await PermissionService.getUserPermissions(userId)
  if (!canViewTask(permissions, task as any, userId)) {
    return NextResponse.json({ error: 'You can only change your own comments' }, { status: 403 })
  }
  const projectId = task.project ? String(task.project) : undefined
  if (PermissionService.hasPermissionIn(permissions, Permission.TASK_UPDATE, projectId)) return null

  return NextResponse.json({ error: 'You can only change your own comments' }, { status: 403 })
}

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
    const userId = user.id.toString()
    const organizationId = user.organization.toString()
    const taskId = params.id

    const payload = await request.json()
    const content = typeof payload.content === 'string' ? payload.content.trim() : ''
    const parentCommentId = isValidObjectId(payload.parentCommentId) ? payload.parentCommentId : null
    if (!content) {
      return NextResponse.json(
        { error: 'Comment content is required' },
        { status: 400 }
      )
    }

    const mentions = buildMentionIds(payload.mentions)
    const linkedIssues = buildMentionIds(payload.linkedIssues)
    const attachments = sanitizeAttachments(payload.attachments, userId)

    // Fetch minimal task data for permissions/notifications (lean for speed)
    type LeanTask = {
      _id: any
      organization?: any
      project?: any
      assignedTo?: any
      createdBy?: any
      title?: string
      displayId?: string
      comments?: Array<{
        _id?: any
        author?: any
        parentCommentId?: any
        mentions?: any[]
      }>
    }

    const task = await Task.findById(taskId)
      .select('organization project assignedTo createdBy title displayId comments._id comments.author comments.mentions')
      .lean<LeanTask>()
      .exec()

    if (!task) {
      return NextResponse.json(
        { error: 'Task not found' },
        { status: 404 }
      )
    }

    // If organization is present on both, ensure they match; otherwise allow
    if (task.organization && organizationId && task.organization.toString() !== organizationId.toString()) {
      return NextResponse.json(
        { error: 'Access denied to task' },
        { status: 403 }
      )
    }

    // F6: project-scoped checks must receive the task's PROJECT id. They used to
    // receive the task id, so project members could never pass them and only
    // the assignee or creator could comment. Permissions are loaded once.
    const projectId = task.project ? String(task.project) : undefined
    const permissions = await PermissionService.getUserPermissions(userId)
    // F23: team members, viewers and clients commented on tasks in their
    // project that they cannot open. Same rule as reading the task.
    if (!canViewTask(permissions, task, userId)) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }
    const canTaskViewAll = PermissionService.hasPermissionIn(permissions, Permission.TASK_VIEW_ALL)
    const canProjectViewAll = PermissionService.hasPermissionIn(permissions, Permission.PROJECT_VIEW_ALL)
    const canTaskUpdate = PermissionService.hasPermissionIn(permissions, Permission.TASK_UPDATE, projectId)
    // task:manage_comments is the comment permission. Team members hold it
    // organisation-wide, so it only counts on a project the caller can access;
    // otherwise anyone could comment on tasks in projects they cannot see.
    const canManageComments =
      !!projectId &&
      PermissionService.hasPermissionIn(permissions, Permission.TASK_MANAGE_COMMENTS, projectId) &&
      PermissionService.canAccessProjectIn(permissions, projectId)
    const isAssignee = Array.isArray(task.assignedTo) && task.assignedTo.some(assignee => assignee.user?.toString() === userId.toString())
    const isCreator = task.createdBy && task.createdBy.toString() === userId

    if (!canTaskViewAll && !canProjectViewAll && !canTaskUpdate && !canManageComments && !isAssignee && !isCreator) {
      return NextResponse.json(
        { error: 'Insufficient permissions to comment on this task' },
        { status: 403 }
      )
    }

    // Validate parent comment if provided
    let parentAuthorId: string | null = null
    let parentHasMentions = false
    if (parentCommentId) {
      const parent = task.comments?.find((c: any) => c._id?.toString() === parentCommentId)
      if (!parent) {
        return NextResponse.json(
          { error: 'Parent comment not found' },
          { status: 404 }
        )
      }
      parentAuthorId = parent.author?.toString() || null
      parentHasMentions = Array.isArray(parent.mentions) && parent.mentions.length > 0
    }

    const commentId = new mongoose.Types.ObjectId()
    const now = new Date()
    const comment = {
      _id: commentId,
      content,
      author: new mongoose.Types.ObjectId(userId),
      parentCommentId: parentCommentId ? new mongoose.Types.ObjectId(parentCommentId) : null,
      mentions: mentions.map(id => new mongoose.Types.ObjectId(id)),
      linkedIssues: linkedIssues.map(id => new mongoose.Types.ObjectId(id)),
      attachments,
      createdAt: now,
      updatedAt: now
    }

    // Push comment without loading entire comments array
    await Task.updateOne(
      { _id: taskId },
      { $push: { comments: comment } }
    )

    // Prepare notification recipients: mentioned users + assignees + parent author (if replying)
    const mentionedUserIds = new Set<string>()
    mentions.forEach(id => {
      if (id !== userId) mentionedUserIds.add(id)
    })

    const parentNotifyUserId = (parentAuthorId && parentAuthorId !== userId && !mentionedUserIds.has(parentAuthorId))
      ? parentAuthorId
      : null

    const assigneeNotifyUserIds = new Set<string>()
    if (Array.isArray(task.assignedTo)) {
      task.assignedTo.forEach(assignee => {
        const aId = assignee.user?.toString()
        if (aId && aId !== userId && !mentionedUserIds.has(aId) && aId !== parentNotifyUserId) {
          assigneeNotifyUserIds.add(aId)
        }
      })
    }

    const hasMentions = mentionedUserIds.size > 0
    const isTargetedMentionThread = hasMentions || parentHasMentions
    const shouldEmailAssignees = !isTargetedMentionThread

    if (mentionedUserIds.size > 0 || parentNotifyUserId || assigneeNotifyUserIds.size > 0) {
      // Build absolute URL for email notifications
      let baseUrl = ''
      if (process.env.NEXT_PUBLIC_APP_URL) {
        baseUrl = process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '')
      } else {
        const origin = request.headers.get('origin')
        const referer = request.headers.get('referer')
        const host = request.headers.get('host')
        const proto = request.headers.get('x-forwarded-proto') || 'https'
        if (origin) {
          baseUrl = origin
        } else if (referer) {
          try { baseUrl = new URL(referer).origin } catch {}
        } else if (host) {
          baseUrl = `${proto}://${host}`
        }
      }
      const url = `${baseUrl}/tasks/${taskId}`
      // Fire-and-forget notification to reduce request latency
      void (async () => {
        try {
          const promises: Promise<any>[] = []

          // 1. Send mention notification (In-app + Email)
          if (mentionedUserIds.size > 0) {
            promises.push(
              notificationService.createBulkNotifications(
                Array.from(mentionedUserIds),
                organizationId,
                {
                  type: 'task',
                  title: 'Mentioned in a comment',
                  message: `You were mentioned in a comment on task "${task.title || task.displayId || 'task'}"`,
                  data: {
                    entityType: 'task',
                    entityId: taskId,
                    action: 'updated',
                    url
                  },
                  sendEmail: true,
                  sendPush: false
                }
              )
            )
          }

          // 2. Send reply notification to parent comment author (In-app + Email)
          if (parentNotifyUserId) {
            promises.push(
              notificationService.createNotification(
                parentNotifyUserId,
                organizationId,
                {
                  type: 'task',
                  title: 'New reply on task comment',
                  message: `New reply on your comment on task "${task.title || task.displayId || 'task'}"`,
                  data: {
                    entityType: 'task',
                    entityId: taskId,
                    action: 'updated',
                    url
                  },
                  sendEmail: true,
                  sendPush: false
                }
              )
            )
          }

          // Send comment notification to other task assignees (In-app + Email for normal comments; In-app ONLY if mentions/reply exist)
          if (assigneeNotifyUserIds.size > 0) {
            promises.push(
              notificationService.createBulkNotifications(
                Array.from(assigneeNotifyUserIds),
                organizationId,
                {
                  type: 'task',
                  title: parentCommentId ? 'New reply on task comment' : 'New task comment',
                  message: `${parentCommentId ? 'New reply' : 'New comment'} on task "${task.title || task.displayId || 'task'}"`,
                  data: {
                    entityType: 'task',
                    entityId: taskId,
                    action: 'updated',
                    url
                  },
                  sendEmail: shouldEmailAssignees,
                  sendPush: false
                }
              )
            )
          }

          await Promise.allSettled(promises)
        } catch (err) {
          console.error('Notification error (comment post):', err)
        }
      })()
    }

    // Log comment activity (non-blocking)
    logTaskActivity({
      taskId,
      organizationId,
      userId,
      action: 'comment_added',
      newValue: content.length > 100 ? content.substring(0, 100) + '...' : content
    }).catch(err => console.error('Failed to log comment activity:', err))

    return NextResponse.json({
      success: true,
      data: {
        _id: commentId.toString(),
        content: comment.content,
        author: userId,
        parentCommentId,
        mentions,
        linkedIssues,
        attachments: attachments.map(a => ({
          name: a.name,
          url: a.url,
          size: a.size,
          type: a.type,
          uploadedAt: a.uploadedAt
        })),
        createdAt: now,
        updatedAt: now
      }
    })
  } catch (error) {
    console.error('Create comment error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}

export async function PATCH(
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
    const organizationId = user.organization
    const taskId = params.id

    const payload = await request.json()
    const content = typeof payload.content === 'string' ? payload.content.trim() : ''
    const commentId = isValidObjectId(payload.commentId) ? payload.commentId : ''
    if (!commentId) {
      return NextResponse.json({ error: 'Valid commentId is required' }, { status: 400 })
    }
    if (!content) {
      return NextResponse.json({ error: 'Comment content is required' }, { status: 400 })
    }

    const task = await Task.findById(taskId)
      .select('organization project assignedTo createdBy comments._id comments.author comments.parentCommentId')
      .lean<{
        organization?: any
        project?: any
        comments?: Array<{ _id?: any; author?: any; parentCommentId?: any }>
      }>()
      .exec()
    if (!task) return NextResponse.json({ error: 'Task not found' }, { status: 404 })

    const comment = task.comments?.find((c: any) => c._id?.toString() === commentId)
    if (!comment) {
      return NextResponse.json({ error: 'Comment not found' }, { status: 404 })
    }

    const denied = await rejectUnlessCanModifyComment(userId, organizationId, task, comment)
    if (denied) return denied

    const now = new Date()
    const result = await Task.updateOne(
      { _id: taskId, 'comments._id': commentId },
      {
        $set: {
          'comments.$.content': content,
          'comments.$.updatedAt': now
        }
      }
    )

    if (result.modifiedCount === 0) {
      return NextResponse.json({ error: 'Failed to update comment' }, { status: 500 })
    }

    // Log comment update activity (non-blocking)
    logTaskActivity({
      taskId,
      organizationId,
      userId,
      action: 'comment_updated',
      newValue: content.length > 100 ? content.substring(0, 100) + '...' : content
    }).catch(err => console.error('Failed to log comment update activity:', err))

    return NextResponse.json({
      success: true,
      data: {
        _id: commentId,
        content,
        updatedAt: now
      }
    })
  } catch (error) {
    console.error('Update comment error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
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
    const organizationId = user.organization
    const taskId = params.id

    const payload = await request.json()
    const commentId = isValidObjectId(payload.commentId) ? payload.commentId : ''
    if (!commentId) {
      return NextResponse.json({ error: 'Valid commentId is required' }, { status: 400 })
    }

    const task = await Task.findById(taskId)
      .select('organization project assignedTo createdBy comments._id comments.author')
      .lean<{
        organization?: any
        project?: any
        comments?: Array<{ _id?: any; author?: any }>
      }>()
      .exec()
    if (!task) return NextResponse.json({ error: 'Task not found' }, { status: 404 })

    const comment = task.comments?.find((c: any) => c._id?.toString() === commentId)
    if (!comment) {
      return NextResponse.json({ error: 'Comment not found' }, { status: 404 })
    }

    const denied = await rejectUnlessCanModifyComment(userId, organizationId, task, comment)
    if (denied) return denied

    const result = await Task.updateOne(
      { _id: taskId },
      { $pull: { comments: { _id: new mongoose.Types.ObjectId(commentId) } } }
    )

    if (result.modifiedCount === 0) {
      return NextResponse.json({ error: 'Failed to delete comment' }, { status: 500 })
    }

    // Log comment deletion activity (non-blocking)
    logTaskActivity({
      taskId,
      organizationId,
      userId,
      action: 'comment_deleted'
    }).catch(err => console.error('Failed to log comment delete activity:', err))

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Delete comment error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
