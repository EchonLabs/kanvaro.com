import { NextRequest, NextResponse } from 'next/server'
import { keepDeletedUserId, normalizeDeletedUsers } from '@/lib/users/deleted-user'
import mongoose from 'mongoose'
import connectDB from '@/lib/db-config'
import { Task, TASK_STATUS_VALUES, TaskStatus } from '@/models/Task'
import { Project } from '@/models/Project'
import { User } from '@/models/User'
import { Sprint } from '@/models/Sprint'
import { Story } from '@/models/Story'
import { Epic } from '@/models/Epic'
import { authenticateUser } from '@/lib/auth-utils'
import { CompletionService } from '@/lib/completion-service'
import { notificationService } from '@/lib/notification-service'
import { invalidateCache } from '@/lib/redis'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import { logTaskFieldChanges } from '@/lib/task-activity-logger'
import { logActivity } from '@/lib/activity-logger'
import { resolveBaseUrl } from '@/lib/request-base-url'
import { sanitizeTaskDescriptionHtml } from '@/lib/text/sanitize-task-description'
import { closeCarryForwardItemsForDeletedTask } from '@/lib/standup/carry-forward-service'
import { hoursToMinutes } from '@/lib/standup/minutes'
import { canViewTask } from '@/lib/tasks/task-access'
import {
  pickFields,
  refId,
  rejectLinksOutsideProject,
  rejectUnlessProjectMoveAllowed
} from '@/lib/api/update-fields'

/**
 * Task fields a client may change (F7). Everything else is server-owned:
 * organization, numbering, createdBy, the estimate/poker/stand-up bookkeeping
 * (originalEstimateMinutes, estimatedAt, standupOwner, descope fields…),
 * reminder state, comments (own route) and test-execution links.
 */
const TASK_EDITABLE_FIELDS = [
  'title', 'description', 'status', 'priority', 'type', 'category', 'isBillable',
  'project', 'module', 'story', 'epic', 'parentTask', 'assignedTo', 'storyPoints',
  'dueDate', 'startDate', 'estimatedHours', 'actualHours', 'position', 'sprint',
  'labels', 'dependencies', 'attachments', 'subtasks', 'archived',
  // Not stored: the client's last-seen updatedAt, for the concurrent-edit check.
  'expectedVersion'
] as const
import { syncSprintTeamFromTasks } from '@/lib/sprint-team-sync'
import { settleLateAdditionRoundsForTasks } from '@/lib/standup/poker-closure'
import { DEFAULT_TASK_STATUS_KEYS } from '@/constants/taskStatuses'

const TASK_STATUS_SET = new Set<TaskStatus>(TASK_STATUS_VALUES)

// Type definitions for lean query results
interface LeanTask {
  _id: any
  title: string
  description?: string
  status: string
  priority?: string
  type?: string
  project?: {
    _id?: any
    name?: string
  } | any
  assignedTo?: {
    _id?: any
    firstName?: string
    lastName?: string
    email?: string
  } | any
  createdBy?: {
    _id?: any
    firstName?: string
    lastName?: string
    email?: string
  } | any
  story?: {
    _id?: any
    title?: string
    status?: string
  } | any
  sprint?: {
    _id?: any
    name?: string
    status?: string
    startDate?: Date | string
    endDate?: Date | string
    teamMembers?: any[]
  } | any
  parentTask?: {
    _id?: any
    title?: string
  } | any
  taskNumber?: number
  displayId?: string
  storyPoints?: number
  dueDate?: Date | string
  estimatedHours?: number
  actualHours?: number
  labels?: string[]
  subtasks?: any[]
  position?: number
  createdAt?: Date | string
  updatedAt?: Date | string
  [key: string]: any
}

interface LeanSprint {
  _id?: any
  project?: {
    _id?: any
    name?: string
  } | any
  name?: string
  status?: string
  [key: string]: any
}

interface LeanProject {
  _id?: any
  name?: string
  [key: string]: any
}

function sanitizeLabels(input: any): string[] {
  if (Array.isArray(input)) {
    return input
      .filter((value): value is string => typeof value === 'string')
      .map(label => label.trim())
      .filter(label => label.length > 0)
  }

  if (typeof input === 'string') {
    return input
      .split(',')
      .map(part => part.trim())
      .filter(part => part.length > 0)
  }

  return []
}

type IncomingNestedSubtask = {
  _id?: string
  title?: unknown
  description?: unknown
  status?: unknown
  isCompleted?: unknown
}

type IncomingSubtask = {
  _id?: string
  title?: unknown
  description?: unknown
  status?: unknown
  isCompleted?: unknown
  assignedTo?: unknown
  story?: unknown
  dueDate?: unknown
  type?: unknown
  priority?: unknown
  estimatedHours?: unknown
  subtasks?: unknown
}

function sanitizeNestedSubtasks(input: any): Array<{
  _id?: string
  title: string
  description?: string
  status: TaskStatus
  isCompleted: boolean
}> {
  if (!Array.isArray(input)) {
    return []
  }

  return input
    .filter((item: IncomingNestedSubtask) => typeof item?.title === 'string' && item.title.trim().length > 0)
    .map((item: IncomingNestedSubtask) => {
      const rawStatus = typeof item.status === 'string' ? item.status : undefined
      const status = rawStatus && TASK_STATUS_SET.has(rawStatus as TaskStatus)
        ? rawStatus as TaskStatus
        : 'todo'

      const sanitized: {
        _id?: string
        title: string
        description?: string
        status: TaskStatus
        isCompleted: boolean
      } = {
        title: (item.title as string).trim(),
        status,
        isCompleted: typeof item.isCompleted === 'boolean'
          ? item.isCompleted
          : status === 'done'
      }

      if (item._id) {
        sanitized._id = typeof item._id === 'string' ? item._id : String(item._id)
      }

      if (typeof item.description === 'string') {
        const trimmed = item.description.trim()
        if (trimmed.length > 0) {
          sanitized.description = trimmed
        }
      }

      return sanitized
    })
}

function sanitizeSubtasks(input: any): Array<{
  _id?: string
  title: string
  description?: string
  status: TaskStatus
  isCompleted: boolean
  assignedTo?: mongoose.Types.ObjectId
  story?: mongoose.Types.ObjectId
  dueDate?: Date
  type?: 'bug' | 'feature' | 'improvement' | 'task' | 'subtask'
  priority?: 'low' | 'medium' | 'high' | 'critical'
  estimatedHours?: number
  subtasks?: Array<{
    _id?: string
    title: string
    description?: string
    status: TaskStatus
    isCompleted: boolean
  }>
}> {
  if (!Array.isArray(input)) {
    return []
  }

  const VALID_TYPES = new Set(['task', 'bug', 'feature', 'improvement', 'subtask'])
  const VALID_PRIORITIES = new Set(['low', 'medium', 'high', 'critical'])

  return input
    .filter((item: IncomingSubtask) => typeof item?.title === 'string' && item.title.trim().length > 0)
    .map((item: IncomingSubtask) => {
      const rawStatus = typeof item.status === 'string' ? item.status : undefined
      const status = rawStatus && TASK_STATUS_SET.has(rawStatus as TaskStatus)
        ? rawStatus as TaskStatus
        : 'todo'

      const sanitized: {
        _id?: string
        title: string
        description?: string
        status: TaskStatus
        isCompleted: boolean
        assignedTo?: mongoose.Types.ObjectId
        story?: mongoose.Types.ObjectId
        dueDate?: Date
        type?: 'bug' | 'feature' | 'improvement' | 'task' | 'subtask'
        priority?: 'low' | 'medium' | 'high' | 'critical'
        estimatedHours?: number
        subtasks?: Array<{
          _id?: string
          title: string
          description?: string
          status: TaskStatus
          isCompleted: boolean
        }>
      } = {
        title: (item.title as string).trim(),
        status,
        isCompleted: typeof item.isCompleted === 'boolean'
          ? item.isCompleted
          : status === 'done',
        type: typeof item.type === 'string' && VALID_TYPES.has(item.type) ? (item.type as any) : 'subtask',
        priority: typeof item.priority === 'string' && VALID_PRIORITIES.has(item.priority) ? (item.priority as any) : 'medium',
        subtasks: sanitizeNestedSubtasks(item.subtasks)
      }

      if (sanitized.subtasks && sanitized.subtasks.length > 0) {
        const hasIncompleteNested = sanitized.subtasks.some(
          (nst: any) => !(nst.isCompleted || nst.status === 'done' || nst.status === 'completed')
        )
        if (hasIncompleteNested && (sanitized.status === 'done' || (sanitized.status as any) === 'completed' || sanitized.isCompleted)) {
          sanitized.status = 'in_progress'
          sanitized.isCompleted = false
        }
      }

      if (item._id) {
        sanitized._id = typeof item._id === 'string' ? item._id : String(item._id)
      }

      if (typeof item.description === 'string') {
        const trimmed = item.description.trim()
        if (trimmed.length > 0) {
          sanitized.description = trimmed
        }
      }

      if (item.assignedTo) {
        const rawId = typeof item.assignedTo === 'string'
          ? item.assignedTo.trim()
          : (typeof item.assignedTo === 'object' && item.assignedTo !== null && '_id' in item.assignedTo)
            ? String((item.assignedTo as any)._id).trim()
            : undefined

        if (rawId && mongoose.Types.ObjectId.isValid(rawId)) {
          sanitized.assignedTo = new mongoose.Types.ObjectId(rawId)
        }
      }

      if (item.story) {
        const rawId = typeof item.story === 'string'
          ? item.story.trim()
          : (typeof item.story === 'object' && item.story !== null && '_id' in item.story)
            ? String((item.story as any)._id).trim()
            : undefined

        if (rawId && mongoose.Types.ObjectId.isValid(rawId)) {
          sanitized.story = new mongoose.Types.ObjectId(rawId)
        }
      }

      if (item.dueDate) {
        const d = new Date(item.dueDate as any)
        if (!Number.isNaN(d.getTime())) {
          sanitized.dueDate = d
        }
      }

      if (item.estimatedHours !== undefined && item.estimatedHours !== null && item.estimatedHours !== '') {
        const val = typeof item.estimatedHours === 'number' ? item.estimatedHours : Number(item.estimatedHours)
        if (!Number.isNaN(val) && val >= 0) {
          sanitized.estimatedHours = val
        }
      }

      return sanitized
    })
}

function areAllSubtasksCompleted(subtasks: any[]): boolean {
  if (!subtasks || subtasks.length === 0) return true
  return subtasks.every(st => {
    const isStDone = st.isCompleted === true || st.status === 'done'
    if (!isStDone) return false
    if (st.subtasks && Array.isArray(st.subtasks) && st.subtasks.length > 0) {
      return st.subtasks.every((nested: any) => nested.isCompleted === true || nested.status === 'done')
    }
    return true
  })
}

function hasAnyIncompleteSubtasks(subtasks: any[]): boolean {
  if (!subtasks || subtasks.length === 0) return false
  return !areAllSubtasksCompleted(subtasks)
}

function sanitizeAttachments(
  input: any,
  defaultUserId: string
): Array<{
  name: string
  url: string
  size: number
  type: string
  uploadedBy: mongoose.Types.ObjectId
  uploadedAt: Date
}> {
  if (!Array.isArray(input)) {
    return []
  }

  const fallbackUserObjectId = defaultUserId ? new mongoose.Types.ObjectId(defaultUserId) : undefined

  return input
    .filter((item: any) => typeof item?.name === 'string' && item.name.trim().length > 0 && typeof item?.url === 'string' && item.url.trim().length > 0)
    .map((item: any) => {
      const uploadedByIdRaw =
        typeof item.uploadedBy === 'string'
          ? item.uploadedBy
          : typeof item.uploadedBy?._id === 'string'
            ? item.uploadedBy._id
            : undefined

      const uploadedBy = uploadedByIdRaw
        ? new mongoose.Types.ObjectId(uploadedByIdRaw)
        : fallbackUserObjectId

      return {
        name: item.name.trim(),
        url: item.url.trim(),
        size: typeof item.size === 'number' ? item.size : 0,
        type: typeof item.type === 'string' ? item.type.trim() : 'application/octet-stream',
        uploadedBy: uploadedBy || fallbackUserObjectId || new mongoose.Types.ObjectId(defaultUserId),
        uploadedAt: item.uploadedAt ? new Date(item.uploadedAt) : new Date()
      }
    })
}

/**
 * Automatically adjust dependent task dates when a blocking task's schedule changes (delayed)
 */
async function adjustDependentTasksSchedule(
  blockingTaskId: string | mongoose.Types.ObjectId,
  delayMs: number,
  organizationId: any,
  visited: Set<string> = new Set()
): Promise<string[]> {
  const blockingIdStr = blockingTaskId.toString()
  if (visited.has(blockingIdStr) || delayMs <= 0) return []
  visited.add(blockingIdStr)

  const adjustedTaskIds: string[] = []

  // Find all tasks that depend directly on this blocking task
  const dependentTasks = await Task.find({
    dependencies: new mongoose.Types.ObjectId(blockingIdStr),
    organization: organizationId
  }).select('_id startDate dueDate dependencies title displayId')

  for (const depTask of dependentTasks) {
    const depIdStr = depTask._id.toString()
    if (visited.has(depIdStr)) continue

    const updates: Record<string, any> = { updatedAt: new Date() }

    if (depTask.startDate) {
      const oldStart = new Date(depTask.startDate).getTime()
      updates.startDate = new Date(oldStart + delayMs)
    }

    if (depTask.dueDate) {
      const oldDue = new Date(depTask.dueDate).getTime()
      updates.dueDate = new Date(oldDue + delayMs)
    }

    if (updates.startDate || updates.dueDate) {
      await Task.updateOne({ _id: depTask._id }, { $set: updates })
      adjustedTaskIds.push(depIdStr)

      // Recursively cascade to downstream tasks dependent on depTask
      const downstreamIds = await adjustDependentTasksSchedule(
        depTask._id,
        delayMs,
        organizationId,
        visited
      )
      adjustedTaskIds.push(...downstreamIds)
    }
  }

  return adjustedTaskIds
}

export async function GET(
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

    // A path like /api/tasks/create is not a task id; answer 404, not a cast error 500.
    if (!mongoose.Types.ObjectId.isValid(taskId)) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }

    // Check if user has permission to view all tasks
    const [hasTaskViewAll, hasProjectViewAll, canViewAssignedProjects] = await Promise.all([
      PermissionService.hasPermission(userId, Permission.TASK_VIEW_ALL),
      PermissionService.hasPermission(userId, Permission.PROJECT_VIEW_ALL),
      PermissionService.hasPermission(userId, Permission.TASK_VIEW_ASSIGNED_PROJECTS)
    ]);

    // Build query - if user has TASK_VIEW_ALL or PROJECT_VIEW_ALL, they can view any task
    const taskQuery: any = {
      _id: taskId,
      organization: organizationId
    };

    if (!hasTaskViewAll && !hasProjectViewAll) {
      const userFilters: any[] = [
        { 'assignedTo.user': userId },
        { createdBy: userId }
      ];

      if (canViewAssignedProjects) {
        const accessibleProjects = await PermissionService.getAccessibleProjects(userId);
        if (accessibleProjects && accessibleProjects.length > 0) {
          userFilters.push({ project: { $in: accessibleProjects } });
        }
      }

      taskQuery.$or = userFilters;
    }

    const task = await Task.findOne(taskQuery)
      .populate([
        { path: 'project', select: '_id name' },
        { path: 'assignedTo.user', select: '_id firstName lastName email avatar', transform: keepDeletedUserId },
        { path: 'subtasks.assignedTo', select: '_id firstName lastName email avatar' },
        { path: 'subtasks.story', select: '_id title' },
        { path: 'createdBy', select: 'firstName lastName email' },
        { path: 'assignedBy', select: 'firstName lastName email' },
        { path: 'comments.author', select: 'firstName lastName email' },
        { path: 'comments.linkedIssues', select: 'displayId title', options: { strictPopulate: false } },
        {
          path: 'story',
          select: 'title status epic',
          populate: {
            path: 'epic',
            select: 'title status'
          }
        },
        { path: 'sprint', select: 'name status startDate endDate' },
        { path: 'parentTask', select: 'title' },
        { path: 'attachments.uploadedBy', select: 'firstName lastName email' },
        {
          path: 'dependencies',
          select: '_id displayId taskNumber title status priority type project assignedTo dueDate',
          populate: { path: 'assignedTo.user', select: '_id firstName lastName email avatar', transform: keepDeletedUserId }
        }
      ])

    if (!task) {
      return NextResponse.json(
        { error: 'Task not found' },
        { status: 404 }
      )
    }

    const blockingTasks = await Task.find({
      dependencies: task._id,
      organization: organizationId
    })
      .select('_id displayId taskNumber title status priority type project assignedTo dueDate')
      .populate({ path: 'assignedTo.user', select: '_id firstName lastName email avatar', transform: keepDeletedUserId })
      .lean()

    const taskData = task.toObject()
    taskData.blockingTasks = blockingTasks || []
    normalizeDeletedUsers(taskData, ['createdBy', 'assignedTo.user'])

    return NextResponse.json({
      success: true,
      data: taskData
    })

  } catch (error) {
    console.error('Get task error:', error)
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
    console.log('[Task PUT] Connected to DB', { taskId: params?.id })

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

    // A path like /api/tasks/create is not a task id; answer 404, not a cast error 500.
    if (!mongoose.Types.ObjectId.isValid(taskId)) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }

    const rawUpdate = await request.json()
    // F7: only fields a client may edit; the body used to be spread straight in.
    const updateData: Record<string, any> = pickFields(rawUpdate, TASK_EDITABLE_FIELDS)
    console.log('[Task PUT] Incoming payload', {
      taskId,
      receivedKeys: Object.keys(updateData)
    })

    if (Object.prototype.hasOwnProperty.call(updateData, 'description')) {
      const rawDescription = updateData.description
      if (rawDescription === null || typeof rawDescription === 'undefined' || rawDescription === '') {
        updateData.description = ''
      } else {
        updateData.description = sanitizeTaskDescriptionHtml(rawDescription) || ''
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'status')) {
      // Allow any string status to support custom kanban statuses per project
      // Validation should be done at the application level based on project settings
      if (typeof updateData.status !== 'string' || updateData.status.trim().length === 0) {
        delete updateData.status
      } else {
        updateData.status = updateData.status.trim()
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'labels')) {
      updateData.labels = sanitizeLabels(updateData.labels)
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'subtasks')) {
      updateData.subtasks = sanitizeSubtasks(updateData.subtasks)
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'attachments')) {
      updateData.attachments = sanitizeAttachments(updateData.attachments, userId)
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'isBillable')) {
      updateData.isBillable = !!updateData.isBillable
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'storyPoints')) {
      const value = updateData.storyPoints
      if (value === '' || value === null || typeof value === 'undefined') {
        updateData.storyPoints = undefined
      } else {
        const numeric = typeof value === 'number' ? value : Number(value)
        updateData.storyPoints = Number.isFinite(numeric) ? numeric : undefined
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'estimatedHours')) {
      const value = updateData.estimatedHours
      if (value === '' || value === null || typeof value === 'undefined') {
        updateData.estimatedHours = undefined
      } else {
        const numeric = typeof value === 'number' ? value : Number(value)
        updateData.estimatedHours = Number.isFinite(numeric) ? numeric : undefined
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'startDate')) {
      const value = updateData.startDate
      if (!value) {
        updateData.startDate = undefined
      } else {
        updateData.startDate = new Date(value)
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'dueDate')) {
      const value = updateData.dueDate
      if (!value) {
        updateData.dueDate = undefined
      } else {
        updateData.dueDate = new Date(value)
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'assignedTo')) {
      if (Array.isArray(updateData.assignedTo)) {
        // Handle new format: array of objects with user and hourlyRate
        updateData.assignedTo = updateData.assignedTo
          .filter((item: any) => {
            if (typeof item === 'object' && item !== null && item.user) {
              return true
            }
            // Handle legacy format: array of strings
            return typeof item === 'string' && item.trim().length > 0
          })
          .map((item: any) => {
            if (typeof item === 'object' && item.user) {
              // New format with user object and additional details
              return {
                user: typeof item.user === 'string' ? item.user.trim() : String(item.user),
                firstName: typeof item.firstName === 'string' ? item.firstName.trim() : undefined,
                lastName: typeof item.lastName === 'string' ? item.lastName.trim() : undefined,
                email: typeof item.email === 'string' ? item.email.trim() : undefined,
                hourlyRate: typeof item.hourlyRate === 'number' && item.hourlyRate >= 0 ? item.hourlyRate : undefined
              }
            } else {
              // Legacy format: direct string ID
              return {
                user: typeof item === 'string' ? item.trim() : String(item),
                hourlyRate: undefined
              }
            }
          })
      } else if (typeof updateData.assignedTo === 'string') {
        // Handle legacy single string input
        const trimmed = updateData.assignedTo.trim()
        updateData.assignedTo = trimmed.length > 0 ? [{ user: trimmed, hourlyRate: undefined }] : []
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'parentTask')) {
      if (typeof updateData.parentTask === 'string') {
        const trimmed = updateData.parentTask.trim()
        updateData.parentTask = trimmed.length > 0 ? trimmed : undefined
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'story')) {
      if (typeof updateData.story === 'string') {
        const trimmed = updateData.story.trim()
        updateData.story = trimmed.length > 0 ? trimmed : undefined
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'epic')) {
      if (typeof updateData.epic === 'string') {
        const trimmed = updateData.epic.trim()
        updateData.epic = trimmed.length > 0 ? trimmed : undefined
      }
    }

    if (Object.prototype.hasOwnProperty.call(updateData, 'module')) {
      if (typeof updateData.module === 'string') {
        updateData.module = updateData.module.trim()
      }
    }

    // Normalize sprint field - handle null, undefined, empty string
    if (Object.prototype.hasOwnProperty.call(updateData, 'sprint')) {
      if (updateData.sprint === null || updateData.sprint === undefined || updateData.sprint === '') {
        updateData.sprint = null
      } else if (typeof updateData.sprint === 'string') {
        const trimmed = updateData.sprint.trim()
        updateData.sprint = trimmed.length > 0 ? trimmed : null
      }
    }

    // Check if user has permission to edit all tasks
    // Loaded once (each hasPermission call re-reads the user and their projects;
    // this route runs on every kanban drag).
    const permissions = await PermissionService.getUserPermissions(userId)
    const hasTaskEditAll = PermissionService.hasPermissionIn(permissions, Permission.TASK_EDIT_ALL)
    const hasProjectViewAll = PermissionService.hasPermissionIn(permissions, Permission.PROJECT_VIEW_ALL)
    const canEditAssignedProjects = PermissionService.hasPermissionIn(permissions, Permission.TASK_EDIT_ASSIGNED_PROJECTS)

    // Build query - if user has TASK_EDIT_ALL or PROJECT_VIEW_ALL, they can edit any task
    const taskQuery: any = {
      _id: taskId,
      organization: organizationId
    };

    if (!hasTaskEditAll && !hasProjectViewAll) {
      const userFilters: any[] = [
        { 'assignedTo.user': userId },
        { createdBy: userId }
      ];

      if (canEditAssignedProjects) {
        const accessibleProjects = await PermissionService.getAccessibleProjects(userId);
        if (accessibleProjects && accessibleProjects.length > 0) {
          userFilters.push({ project: { $in: accessibleProjects } });
        }
      }

      taskQuery.$or = userFilters;
    }

    const currentTask = await Task.findOne(taskQuery)
    if (!currentTask) {
      console.warn('[Task PUT] Task not found or unauthorized', { taskId, userId })
      return NextResponse.json(
        { error: 'Task not found or unauthorized' },
        { status: 404 }
      )
    }

    // Moving the task to another project: the target must be one the caller can
    // access (Kanvaro never checked the target project; decision record §2.3).
    const moveDenied = await rejectUnlessProjectMoveAllowed({
      requestedProjectId: updateData.project,
      currentProjectId: (currentTask.project as any)?._id?.toString() || currentTask.project?.toString(),
      organizationId,
      permissions
    })
    if (moveDenied) return moveDenied

    // Links must stay inside the task's project. Only links this request adds
    // or changes are checked (all submitted ones when the task moves project),
    // so a task with older links can still be saved.
    const currentProjectId = refId(currentTask.project)
    const effectiveProjectId = refId(updateData.project) || currentProjectId
    const projectChanges = effectiveProjectId !== currentProjectId
    const changedLink = (field: 'story' | 'epic' | 'parentTask' | 'sprint') => {
      if (!Object.prototype.hasOwnProperty.call(updateData, field)) return []
      const next = refId(updateData[field])
      return next && (projectChanges || next !== refId((currentTask as any)[field])) ? [next] : []
    }
    const currentDependencies = new Set(
      (Array.isArray(currentTask.dependencies) ? currentTask.dependencies : []).map(refId)
    )
    const addedDependencies = Array.isArray(updateData.dependencies)
      ? updateData.dependencies.map(refId).filter((id: string) => projectChanges || !currentDependencies.has(id))
      : []
    const linkDenied = await rejectLinksOutsideProject(effectiveProjectId, [
      { label: 'story', model: Story, ids: changedLink('story') },
      { label: 'epic', model: Epic, ids: changedLink('epic') },
      { label: 'parent task', model: Task, ids: changedLink('parentTask') },
      { label: 'sprint', model: Sprint, ids: changedLink('sprint') },
      { label: 'dependency', model: Task, ids: addedDependencies }
    ])
    if (linkDenied) return linkDenied

    // Reject a status the task's project does not have (e.g. a drag from the
    // "All Projects" board into another project's custom column). 'backlog' is
    // a system status used by the sprint/backlog flows, so it is always allowed.
    if (typeof updateData.status === 'string' && updateData.status !== currentTask.status) {
      const statusProjectId = updateData.project || (currentTask.project as any)?._id?.toString() || currentTask.project?.toString()
      const statusProject = await Project.findOne({ _id: statusProjectId, organization: organizationId })
        .select('settings.kanbanStatuses')
        .lean()
      const customStatuses = (statusProject as any)?.settings?.kanbanStatuses
      const allowedStatuses: string[] = Array.isArray(customStatuses) && customStatuses.length > 0
        ? customStatuses.map((s: any) => s.key)
        : [...DEFAULT_TASK_STATUS_KEYS]
      if (updateData.status !== 'backlog' && !allowedStatuses.includes(updateData.status)) {
        return NextResponse.json(
          { success: false, error: `Status "${updateData.status}" is not available for this task's project` },
          { status: 400 }
        )
      }
    }

    let scheduleDelayMs = 0
    if (Object.prototype.hasOwnProperty.call(updateData, 'dueDate')) {
      const oldTime = currentTask.dueDate ? new Date(currentTask.dueDate).getTime() : null
      const newTime = updateData.dueDate ? new Date(updateData.dueDate).getTime() : null
      if (oldTime !== newTime) {
        updateData.remindersSent = {
          dueSoon24h: false,
          overdue: false
        }
      }
      if (oldTime && newTime && newTime > oldTime) {
        scheduleDelayMs = newTime - oldTime
      }
    }

    const hasCategoryUpdate = Object.prototype.hasOwnProperty.call(updateData, 'category')
    if (hasCategoryUpdate) {
      const categoryInput = typeof updateData.category === 'string'
        ? updateData.category.trim()
        : ''
      if (!categoryInput) {
        return NextResponse.json({ error: 'Category is required' }, { status: 400 })
      }

      const categoryProjectId = updateData.project || currentTask.project.toString()
      const categoryProject = await Project.findOne({ _id: categoryProjectId, organization: organizationId })
        .select('settings.taskCategories')
        .lean()
      const categoryProjectData = Array.isArray(categoryProject) ? categoryProject[0] : categoryProject
      const category = ((categoryProjectData as any)?.settings?.taskCategories || []).find((item: any) =>
        item.key === categoryInput || item.title === categoryInput
      )
      if (!category) {
        return NextResponse.json({ error: 'Select a valid task category for this project' }, { status: 400 })
      }
      updateData.category = category.key
    }

    console.log('[Task PUT] Current task loaded', {
      taskId,
      currentStatus: currentTask.status,
      currentSprint: currentTask.sprint
    })

    // `estimatedHours` is only a mirror of `originalEstimateMinutes`, so an edit
    // that wrote it alone changed nothing planning reads — the checklist's Fix
    // led here and its warning never cleared. A changed value is a manual
    // estimate in hours, the same as the planning screen's inline entry
    // (PLN-15). A frozen original (DAT-6) is left to the revise flow.
    if (
      typeof updateData.estimatedHours === 'number' &&
      updateData.estimatedHours > 0 &&
      updateData.estimatedHours !== currentTask.estimatedHours &&
      !currentTask.estimateLockedAt
    ) {
      const minutes = hoursToMinutes(updateData.estimatedHours)
      updateData.originalEstimateMinutes = minutes
      updateData.remainingEstimateMinutes = minutes
      updateData.estimateUnit = 'hours'
      updateData.estimateValue = updateData.estimatedHours
      updateData.estimateMethod = 'manual'
      updateData.estimatedAt = new Date()
      updateData.estimatedBy = userId
    }

    // Auto-sync subtask assignees: ensure anyone assigned to a subtask is also in assignedTo
    if (Object.prototype.hasOwnProperty.call(updateData, 'subtasks') && Array.isArray(updateData.subtasks)) {
      const subtaskAssigneeIds = new Set<string>()
      for (const st of updateData.subtasks) {
        if (st.assignedTo) {
          subtaskAssigneeIds.add(st.assignedTo.toString())
        }
      }
      if (subtaskAssigneeIds.size > 0) {
        let currentAssignedTo: any[] = []
        let hasAssignedToInPayload = false
        if (Object.prototype.hasOwnProperty.call(updateData, 'assignedTo') && Array.isArray(updateData.assignedTo)) {
          currentAssignedTo = [...updateData.assignedTo]
          hasAssignedToInPayload = true
        } else if (Array.isArray(currentTask.assignedTo)) {
          currentAssignedTo = currentTask.assignedTo.map((item: any) => ({
            user: item?.user?._id ? item.user._id.toString() : (item?.user ? item.user.toString() : item.toString()),
            firstName: item?.firstName,
            lastName: item?.lastName,
            email: item?.email,
            hourlyRate: item?.hourlyRate
          }))
        }

        let addedAny = false
        for (const subAssigneeId of Array.from(subtaskAssigneeIds)) {
          const alreadyInTask = currentAssignedTo.some((item: any) => {
            const uid = item?.user?._id ? item.user._id.toString() : (item?.user ? item.user.toString() : item.toString())
            return uid === subAssigneeId
          })
          if (!alreadyInTask) {
            currentAssignedTo.push({ user: subAssigneeId })
            addedAny = true
          }
        }
        if (hasAssignedToInPayload || addedAny) {
          updateData.assignedTo = currentAssignedTo
        }
      }
    }

    // Handle project changes - regenerate taskNumber and displayId for new project
    if (updateData.project && updateData.project !== currentTask.project.toString()) {
      console.log('[Task PUT] Project change detected', {
        oldProject: currentTask.project,
        newProject: updateData.project
      })

      // Import Counter model
      const { Counter } = await import('@/models/Counter')

      // Get the new project details
      const Project = (await import('@/models/Project')).Project
      const newProject = await Project.findById(updateData.project)
      if (!newProject) {
        return NextResponse.json(
          { error: 'New project not found' },
          { status: 400 }
        )
      }

      // Generate new task number for the new project
      // Counter will be rolled back if update fails later
      const taskCounter = await Counter.findOneAndUpdate(
        { scope: 'task', project: newProject._id },
        { $inc: { seq: 1 }, $setOnInsert: { updatedAt: new Date() } },
        { new: true, upsert: true }
      )

      const newTaskNumber = taskCounter.seq
      const newDisplayId = `${newProject.projectNumber}.${newTaskNumber}`

      updateData.taskNumber = newTaskNumber
      updateData.displayId = newDisplayId
      // Store project ref for potential counter rollback if update fails
      updateData._counterRollbackProject = newProject._id

      console.log('[Task PUT] Generated new identifiers for project change', {
        newTaskNumber,
        newDisplayId
      })
    }

    // If status is changing, set position to end of target column
    if (updateData.status && updateData.status !== currentTask.status) {
      const maxPosition = await Task.findOne(
        { project: currentTask.project, status: updateData.status },
        { position: 1 }
      ).sort({ position: -1 })
      updateData.position = maxPosition ? maxPosition.position + 1 : 0
    }

    // When changing status to 'backlog', remove task from any sprint, unarchive, and move to backlog
    // Tasks added to a sprint keep status 'backlog', so an edit that merely re-sends
    // that unchanged status (e.g. the Edit Task form) must not evict the task.
    // Evict only on a real transition to backlog or an explicit `sprint: null`.
    const explicitlyClearsSprint =
      Object.prototype.hasOwnProperty.call(updateData, 'sprint') && !updateData.sprint
    if (
      updateData.status === 'backlog' &&
      (currentTask.status !== 'backlog' || explicitlyClearsSprint)
    ) {
      updateData.sprint = null
      updateData.archived = false
      updateData.completedAt = null
      if (currentTask.sprint) {
        const oldSprintId = (typeof currentTask.sprint === 'object' && currentTask.sprint !== null && '_id' in currentTask.sprint)
          ? currentTask.sprint._id
          : currentTask.sprint
        updateData.movedFromSprint = oldSprintId

        // Remove task immediately from the sprint's tasks array
        await Sprint.findByIdAndUpdate(
          oldSprintId,
          { $pull: { tasks: taskId } }
        ).exec().catch(err => console.error('Failed to pull backlog task from sprint:', err))
      }
    }

    // When adding/moving an archived task to a sprint, unarchive and reset it to 'todo'
    // When adding task to sprint, only change status to 'todo' if currently 'backlog'
    if (Object.prototype.hasOwnProperty.call(updateData, 'sprint') && updateData.sprint) {
      if (currentTask.archived) {
        updateData.archived = false
        updateData.completedAt = null
        if (!updateData.status || currentTask.status === 'done' || currentTask.status === 'completed') {
          updateData.status = updateData.status || 'todo'
        }
      } else if (Object.prototype.hasOwnProperty.call(updateData, 'status')) {
        // Only apply status change if current status is 'backlog'
        if (currentTask.status !== 'backlog' && updateData.status === 'todo') {
          delete updateData.status // Don't change status if not backlog
        }
      }
    }

    // If task status is changing to 'todo', update all sub-tasks and nested sub-tasks to 'todo'
    if (updateData.status === 'todo' && currentTask.status !== 'todo') {
      // Use existing subtasks from currentTask if subtasks are not being updated in this request
      const subtasksToUpdate = Object.prototype.hasOwnProperty.call(updateData, 'subtasks')
        ? sanitizeSubtasks(updateData.subtasks)
        : (currentTask.subtasks && Array.isArray(currentTask.subtasks) ? currentTask.subtasks : [])

      if (subtasksToUpdate.length > 0) {
        const updatedSubtasks = subtasksToUpdate.map((subtask: any) => ({
          ...subtask,
          status: 'todo' as TaskStatus,
          isCompleted: false,
          subtasks: Array.isArray(subtask.subtasks)
            ? subtask.subtasks.map((nested: any) => ({
                ...nested,
                status: 'todo' as TaskStatus,
                isCompleted: false
              }))
            : []
        }))
        updateData.subtasks = updatedSubtasks
      }
    }

    // Sanitize dependencies if provided
    if (Object.prototype.hasOwnProperty.call(updateData, 'dependencies')) {
      if (Array.isArray(updateData.dependencies)) {
        updateData.dependencies = updateData.dependencies
          .map((d: any) => (typeof d === 'object' && d !== null && '_id' in d ? d._id : d))
          .filter((id: any) => mongoose.Types.ObjectId.isValid(id))
          .map((id: any) => new mongoose.Types.ObjectId(id))
      } else {
        delete updateData.dependencies
      }
    }

    // Subtask and Dependency completion rules:
    // 1. Task cannot be marked done if any subtask or nested subtask is incomplete
    // 2. Task cannot be marked done if any prerequisite blocking dependency is incomplete (Option B Guard)
    // 3. If all subtasks are completed, automatically mark the main task as complete (provided no blockers exist)
    // 4. If a done task has subtasks updated to incomplete, revert task to in_progress
    const effectiveSubtasks = Object.prototype.hasOwnProperty.call(updateData, 'subtasks')
      ? updateData.subtasks
      : (currentTask.subtasks && Array.isArray(currentTask.subtasks) ? currentTask.subtasks : [])

    const effectiveDependencies = Object.prototype.hasOwnProperty.call(updateData, 'dependencies')
      ? updateData.dependencies
      : currentTask.dependencies

    if (updateData.status === 'done') {
      if (hasAnyIncompleteSubtasks(effectiveSubtasks)) {
        return NextResponse.json(
          { error: 'Cannot mark task as complete: all subtasks and nested subtasks must be completed first.' },
          { status: 400 }
        )
      }

      // Check for incomplete blocking dependencies
      if (effectiveDependencies && Array.isArray(effectiveDependencies) && effectiveDependencies.length > 0) {
        const depIds = effectiveDependencies.map((d: any) =>
          typeof d === 'object' && d !== null && '_id' in d ? d._id : d
        ).filter(Boolean)

        if (depIds.length > 0) {
          const incompleteBlockers = await Task.find({
            _id: { $in: depIds },
            status: { $nin: ['done', 'cancelled'] }
          }).select('displayId taskNumber title').lean()

          if (incompleteBlockers.length > 0) {
            const blockerNames = incompleteBlockers
              .map((b: any) => b.displayId || `#${b.taskNumber || ''}`)
              .join(', ')
            return NextResponse.json(
              { error: `Cannot mark task as complete: blocked by incomplete task(s): ${blockerNames}.` },
              { status: 400 }
            )
          }
        }
      }

      updateData.completedAt = new Date()
    } else if (Object.prototype.hasOwnProperty.call(updateData, 'subtasks')) {
      if (effectiveSubtasks.length > 0 && areAllSubtasksCompleted(effectiveSubtasks)) {
        // Only auto-mark 'done' if there are no incomplete blockers
        const depIds = (effectiveDependencies || []).map((d: any) =>
          typeof d === 'object' && d !== null && '_id' in d ? d._id : d
        ).filter(Boolean)

        let isBlocked = false
        if (depIds.length > 0) {
          const incompleteCount = await Task.countDocuments({
            _id: { $in: depIds },
            status: { $nin: ['done', 'cancelled'] }
          })
          if (incompleteCount > 0) isBlocked = true
        }

        if (!isBlocked) {
          updateData.status = 'done'
          updateData.completedAt = new Date()
        }
      } else if (hasAnyIncompleteSubtasks(effectiveSubtasks)) {
        if (currentTask.status === 'done' || updateData.status === 'done') {
          updateData.status = 'in_progress'
          updateData.completedAt = null
        }
      }
    }

    // Check for concurrent modifications
    if (updateData.expectedVersion && currentTask.updatedAt.getTime() !== new Date(updateData.expectedVersion).getTime()) {
      return NextResponse.json(
        {
          error: 'Task was modified by another user. Please refresh and try again.',
          conflict: true,
          currentVersion: currentTask.updatedAt.toISOString()
        },
        { status: 409 }
      )
    }

    // Find and update task with concurrency protection
    // Use lean() for faster query - returns plain object instead of Mongoose document
    const updateQuery: any = {
      _id: taskId,
      organization: organizationId
    };

    if (!hasTaskEditAll && !hasProjectViewAll) {
      const userFilters: any[] = [
        { 'assignedTo.user': userId },
        { createdBy: userId }
      ];

      if (canEditAssignedProjects) {
        const accessibleProjects = await PermissionService.getAccessibleProjects(userId);
        if (accessibleProjects && accessibleProjects.length > 0) {
          userFilters.push({ project: { $in: accessibleProjects } });
        }
      }

      updateQuery.$or = userFilters;
    }

    // Extract and remove internal rollback tracking field before saving
    const counterRollbackProject = updateData._counterRollbackProject
    delete updateData._counterRollbackProject

    const taskResult = await Task.findOneAndUpdate(
      updateQuery,
      { ...updateData, updatedAt: new Date() },
      { new: true }
    )
      .populate([
        { path: 'project', select: '_id name' },
        { path: 'assignedTo.user', select: '_id firstName lastName email avatar', transform: keepDeletedUserId },
        { path: 'subtasks.assignedTo', select: '_id firstName lastName email avatar' },
        { path: 'subtasks.story', select: '_id title' },
        { path: 'createdBy', select: 'firstName lastName email' },
        { path: 'assignedBy', select: 'firstName lastName email' },
        {
          path: 'story',
          select: 'title status epic',
          populate: {
            path: 'epic',
            select: 'title status'
          }
        },
        { path: 'sprint', select: 'name status startDate endDate teamMembers' },
        { path: 'parentTask', select: 'title' },
        { path: 'attachments.uploadedBy', select: 'firstName lastName email' },
        {
          path: 'dependencies',
          select: '_id displayId taskNumber title status priority type project assignedTo dueDate',
          populate: { path: 'assignedTo.user', select: '_id firstName lastName email avatar', transform: keepDeletedUserId }
        }
      ])
      .lean()

    if (!taskResult) {
      // If update failed and we incremented a counter for a project change, roll it back
      if (counterRollbackProject) {
        const { Counter } = await import('@/models/Counter')
        await Counter.findOneAndUpdate(
          { scope: 'task', project: counterRollbackProject },
          { $inc: { seq: -1 } }
        ).catch(rollbackErr => {
          console.error('[Task PUT] Failed to rollback counter:', rollbackErr)
        })
      }
      return NextResponse.json(
        { error: 'Task not found or unauthorized' },
        { status: 404 }
      )
    }

    // Type assertion: findOneAndUpdate always returns a single document or null, never an array
    const taskResultTyped = Array.isArray(taskResult) ? taskResult[0] : taskResult
    if (!taskResultTyped) {
      return NextResponse.json(
        { error: 'Task not found or unauthorized' },
        { status: 404 }
      )
    }

    // Cast to LeanTask type for type safety (using unknown first to avoid type errors)
    const task: LeanTask = taskResultTyped as unknown as LeanTask

    // An estimate typed in here makes the task unfinalizable in any open
    // late-addition poker round, which would otherwise stay open (and keep
    // inviting its voters) for the rest of the sprint.
    if (typeof updateData.originalEstimateMinutes === 'number') {
      await settleLateAdditionRoundsForTasks([taskId], 'Task PUT')
    }

    // Automatically adjust dependent tasks' schedule if blocking task was delayed
    if (scheduleDelayMs > 0) {
      try {
        const adjustedIds = await adjustDependentTasksSchedule(taskId, scheduleDelayMs, organizationId)
        if (adjustedIds.length > 0) {
          console.log(`[Task Schedule Auto-Adjust] Shifted ${adjustedIds.length} dependent task(s) by ${Math.round(scheduleDelayMs / 86400000)} days due to blocking task ${taskId} delay`)
          invalidateCache(`tasks:*:org:${organizationId}:*`).catch(() => {})
        }
      } catch (err) {
        console.error('Failed to auto-adjust dependent tasks schedule:', err)
      }
    }

    // Sync sprint team if sprint or assignees changed
    if (
      task.sprint &&
      ['sprint', 'assignedTo', 'subtasks'].some((key) => Object.prototype.hasOwnProperty.call(updateData, key))
    ) {
      await syncSprintTeamFromTasks([taskId], organizationId).catch(err =>
        console.error('Failed to sync sprint team from task assignees:', err)
      )
    }

    // Prepare response immediately
    const responseData = {
      success: true,
      message: 'Task updated successfully',
      data: task
    }

    // Log field-level activity changes (non-blocking)
    logTaskFieldChanges(
      taskId,
      organizationId,
      userId,
      currentTask,
      updateData
    ).catch(err => console.error('Failed to log task update activities:', err))

    // Log organization-wide activity (non-blocking)
    const taskProjectName = (typeof task.project === 'object' && task.project !== null && 'name' in task.project)
      ? task.project.name
      : 'Unknown Project'
    const taskProjectIdForLog = (typeof task.project === 'object' && task.project !== null && '_id' in task.project)
      ? String(task.project._id)
      : task.project ? String(task.project) : undefined

    // Determine the most specific action
    if (updateData.status && updateData.status !== currentTask.status) {
      logActivity({
        organizationId,
        userId,
        action: 'task_status_changed',
        entityType: 'task',
        entityId: taskId,
        entityName: task.title,
        projectId: taskProjectIdForLog,
        projectName: taskProjectName,
        details: {
          oldStatus: currentTask.status,
          newStatus: updateData.status,
          displayId: task.displayId
        }
      }).catch(err => console.error('Failed to log task status change activity:', err))
    } else {
      logActivity({
        organizationId,
        userId,
        action: 'task_updated',
        entityType: 'task',
        entityId: taskId,
        entityName: task.title,
        projectId: taskProjectIdForLog,
        projectName: taskProjectName,
        details: {
          changedFields: Object.keys(updateData).filter(k => !k.startsWith('_')),
          displayId: task.displayId
        }
      }).catch(err => console.error('Failed to log task update activity:', err))
    }

    // Log new assignments if assignedTo changed
    if (Object.prototype.hasOwnProperty.call(updateData, 'assignedTo') && Array.isArray(updateData.assignedTo)) {
      const oldAssigneeIds = Array.isArray(currentTask.assignedTo)
        ? currentTask.assignedTo.map((a: any) => {
          const uid = typeof a === 'object' && a.user
            ? (typeof a.user === 'object' ? a.user._id?.toString() : a.user.toString())
            : a.toString()
          return uid
        })
        : []
      const newAssignees = updateData.assignedTo.filter((a: any) => {
        const uid = typeof a === 'object' && a.user ? a.user.toString() : a.toString()
        return !oldAssigneeIds.includes(uid)
      })
      newAssignees.forEach((assignee: any) => {
        logActivity({
          organizationId,
          userId,
          action: 'task_assigned',
          entityType: 'task',
          entityId: taskId,
          entityName: task.title,
          projectId: taskProjectIdForLog,
          projectName: taskProjectName,
          details: {
            assigneeId: typeof assignee === 'object' && assignee.user ? assignee.user : assignee,
            assigneeName: assignee.firstName && assignee.lastName
              ? `${assignee.firstName} ${assignee.lastName}`.trim()
              : undefined,
            displayId: task.displayId
          }
        }).catch(err => console.error('Failed to log task assignment activity:', err))
      })
    }

    // Run async operations in background without blocking response
    const taskIdStr = String(task._id || taskId)
    const taskProjectId = (typeof task.project === 'object' && task.project !== null && '_id' in task.project)
      ? task.project._id
      : task.project

    setImmediate(async () => {
      try {
        // Synchronize sprint tasks array if sprint changed
        if (Object.prototype.hasOwnProperty.call(updateData, 'sprint')) {
          // Normalize newSprintId - null/undefined/empty means moving to backlog
          const newSprintId = (updateData.sprint === null || updateData.sprint === undefined || updateData.sprint === '')
            ? null
            : updateData.sprint
          const oldSprintId = currentTask.sprint

          const updates: Promise<unknown>[] = []

          // Get old sprint ID as string for comparison
          const oldSprintIdStr = oldSprintId
            ? (typeof oldSprintId === 'object' && oldSprintId !== null && '_id' in oldSprintId
              ? String(oldSprintId._id)
              : String(oldSprintId))
            : null

          // Get new sprint ID as string for comparison
          const newSprintIdStr = newSprintId ? String(newSprintId) : null

          // Remove task from old sprint if it exists and is different from new sprint
          if (oldSprintIdStr && oldSprintIdStr !== newSprintIdStr) {
            updates.push(
              Sprint.findByIdAndUpdate(
                oldSprintIdStr,
                { $pull: { tasks: taskIdStr } },
                { new: false }
              ).exec().catch(error => {
                console.error('Failed to remove task from previous sprint:', error)
              })
            )
          }

          // Add task to new sprint if provided (not null/undefined/empty)
          if (newSprintIdStr) {
            const sprintDocResult = await Sprint.findById(newSprintIdStr).select('_id project').lean()
            const sprintDocResultTyped = Array.isArray(sprintDocResult) ? sprintDocResult[0] : sprintDocResult
            if (sprintDocResultTyped) {
              const sprintDoc: LeanSprint = sprintDocResultTyped as LeanSprint
              const sprintProjectId = (typeof sprintDoc.project === 'object' && sprintDoc.project !== null && '_id' in sprintDoc.project)
                ? sprintDoc.project._id
                : sprintDoc.project
              if (sprintProjectId && sprintProjectId.toString() !== taskProjectId?.toString()) {
                console.warn(
                  `Task ${taskId} assigned to different project sprint. Task project: ${taskProjectId}, Sprint project: ${sprintProjectId}`
                )
              }
              updates.push(
                Sprint.findByIdAndUpdate(
                  newSprintIdStr,
                  { $addToSet: { tasks: taskIdStr } },
                  { new: false }
                ).exec().catch(error => {
                  console.error('Failed to add task to sprint:', error)
                })
              )
            } else {
              console.warn(`Sprint ${newSprintIdStr} not found when updating task ${taskId}`)
            }
          }

          if (updates.length > 0) {
            await Promise.allSettled(updates)
          }
        }

        // Invalidate tasks cache for this organization (non-blocking)
        invalidateCache(`tasks:*:org:${organizationId}:*`).catch(error => {
          console.error('Failed to invalidate cache:', error)
        })

        // Check if task status changed to 'done' and trigger completion logic
        if (updateData.status === 'done' && currentTask.status !== 'done') {
          CompletionService.handleTaskStatusChange(taskId).catch(error => {
            console.error('Error in completion service:', error)
          })
        }

        // Check if task with epic is being added to sprint - update epic to in_progress
        if (Object.prototype.hasOwnProperty.call(updateData, 'sprint') && updateData.sprint && task.epic) {
          CompletionService.updateEpicStatusOnTaskAddedToSprint(taskId).catch(error => {
            console.error('Error updating epic status on sprint assignment:', error)
          })
        }

        // Send notifications for important changes (non-blocking)
        const notificationPromises: Promise<unknown>[] = []

        // Check if assignedTo was explicitly included in the update payload
        const hasAssignedToUpdate = Object.prototype.hasOwnProperty.call(updateData, 'assignedTo')

        // Notify if task was assigned to someone new
        const currentAssignedToIds: string[] = Array.isArray(currentTask.assignedTo)
          ? currentTask.assignedTo.map((item: any) => {
            if (typeof item === 'object' && item.user) {
              return typeof item.user === 'object' ? item.user._id?.toString() : item.user.toString()
            }
            return item.toString()
          })
          : currentTask.assignedTo ? [currentTask.assignedTo.toString()] : []
        const newAssignedToIds: string[] = hasAssignedToUpdate ? (Array.isArray(updateData.assignedTo)
          ? updateData.assignedTo.map((item: any) => {
            if (typeof item === 'object' && item.user) {
              return typeof item.user === 'object' ? item.user._id?.toString() : item.user.toString()
            }
            return item.toString()
          })
          : [])
          : currentAssignedToIds

        const assignedUsersChanged = hasAssignedToUpdate && (JSON.stringify(currentAssignedToIds.sort()) !== JSON.stringify(newAssignedToIds.sort()))

        const baseUrl = resolveBaseUrl(request)

        // Find newly assigned users (users in newAssignedToIds but not in currentAssignedToIds)
        const newlyAssignedUsers = assignedUsersChanged
          ? newAssignedToIds.filter(id => !currentAssignedToIds.includes(id))
          : []

        if (assignedUsersChanged) {
          newlyAssignedUsers.forEach(newUserId => {
            console.log('Using baseUrl for assignment notification:', baseUrl)
            notificationPromises.push(
              Project.findById(taskProjectId).select('name').lean().then(projectResult => {
                const projectResultTyped = Array.isArray(projectResult) ? projectResult[0] : projectResult
                const project: LeanProject = projectResultTyped as LeanProject
                return notificationService.notifyTaskUpdate(
                  taskIdStr,
                  'assigned',
                  newUserId,
                  organizationId,
                  task.title,
                  project?.name,
                  baseUrl
                )
              }).catch(error => {
                console.error('Failed to send assignment notification:', error)
              })
            )
          })

          // Find removed users (users in currentAssignedToIds but not in newAssignedToIds)
          const removedUsers = currentAssignedToIds.filter((id: string) => !newAssignedToIds.includes(id))

          removedUsers.forEach((removedUserId: string) => {
            if (removedUserId !== userId) {
              console.log('Using baseUrl for unassignment notification:', baseUrl)
              notificationPromises.push(
                Project.findById(taskProjectId).select('name').lean().then(projectResult => {
                  const projectResultTyped = Array.isArray(projectResult) ? projectResult[0] : projectResult
                  const project: LeanProject = projectResultTyped as LeanProject
                  return notificationService.notifyTaskUpdate(
                    taskIdStr,
                    'unassigned',
                    removedUserId,
                    organizationId,
                    task.title,
                    project?.name,
                    baseUrl
                  )
                }).catch(error => {
                  console.error('Failed to send unassignment notification:', error)
                })
              )
            }
          })
        }

        // Notify if task was completed
        if (updateData.status === 'done' && currentTask.status !== 'done') {
          console.log('Using baseUrl for completion notification:', baseUrl)
          notificationPromises.push(
            Project.findById(taskProjectId).select('name').lean().then(projectResult => {
              const projectResultTyped = Array.isArray(projectResult) ? projectResult[0] : projectResult
              const project: LeanProject = projectResultTyped as LeanProject
              // Notify the task creator if different from the one who completed it
              const createdBy = task.createdBy
              const createdById = (typeof createdBy === 'object' && createdBy !== null && '_id' in createdBy)
                ? createdBy._id
                : createdBy
              if (createdById && String(createdById) !== userId) {
                return notificationService.notifyTaskUpdate(
                  taskIdStr,
                  'completed',
                  String(createdById),
                  organizationId,
                  task.title,
                  project?.name,
                  baseUrl
                )
              }
            }).catch(error => {
              console.error('Failed to send completion notification:', error)
            })
          )
        }

        // Notify remaining existing assignees if task was updated (exclude newly assigned users and the editor)
        const currentAssignees = Object.prototype.hasOwnProperty.call(updateData, 'assignedTo') ? newAssignedToIds : currentAssignedToIds
        const isStatusChanged = updateData.status && updateData.status !== currentTask.status
        const formatStatus = (s?: string) => (s || '').replace(/_/g, ' ').replace(/\b\w/g, (c: string) => c.toUpperCase())
        const oldStatusLabel = isStatusChanged ? formatStatus(currentTask.status) : ''
        const newStatusLabel = isStatusChanged ? formatStatus(updateData.status) : ''

        currentAssignees.forEach((assigneeId: string) => {
          if (assigneeId !== userId && !newlyAssignedUsers.includes(assigneeId)) {
            console.log('Using baseUrl for update notification:', baseUrl)
            notificationPromises.push(
              Project.findById(taskProjectId).select('name').lean().then(projectResult => {
                const projectResultTyped = Array.isArray(projectResult) ? projectResult[0] : projectResult
                const project: LeanProject = projectResultTyped as LeanProject
                const projectName = project?.name
                const title = isStatusChanged ? 'Task Status Changed' : 'Task Updated'
                const message = isStatusChanged
                  ? `Task "${task.title}"\n${oldStatusLabel} -> ${newStatusLabel}${projectName ? ` in project "${projectName}"` : ''}`
                  : `Task "${task.title}" has been updated${projectName ? ` in project "${projectName}"` : ''}`

                return notificationService.createNotification(assigneeId, organizationId, {
                  type: 'task',
                  title,
                  message,
                  data: {
                    entityType: 'task',
                    entityId: taskIdStr,
                    action: 'updated',
                    priority: 'medium',
                    url: `${baseUrl}/tasks/${taskIdStr}`,
                    projectName
                  },
                  sendEmail: true,
                  sendPush: true
                })
              }).catch(error => {
                console.error('Failed to send update notification:', error)
              })
            )
          }
        })

        // Wait for all notifications to complete (but don't block response)
        await Promise.allSettled(notificationPromises)
      } catch (error) {
        console.error('Error in background task update operations:', error)
      }
    })

    console.log('[Task PUT] Task updated successfully', {
      taskId,
      newStatus: task.status,
      sprint: (typeof task.sprint === 'object' && task.sprint !== null && '_id' in task.sprint)
        ? task.sprint._id
        : task.sprint
    })

    return NextResponse.json(responseData)

  } catch (error) {
    console.error('Update task error:', error)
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
    const organizationId = user.organization
    const taskId = params.id

    // A path like /api/tasks/create is not a task id; answer 404, not a cast error 500.
    if (!mongoose.Types.ObjectId.isValid(taskId)) {
      return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    }

    // F22: task:delete was checked for the whole organisation, so a QA
    // engineer deleted a task in a project they could not even open. Load the
    // task first, answer 404 unless the caller can open it, then need
    // task:delete in the task's own project.
    const target = await Task.findOne({ _id: taskId, organization: organizationId })
      .select('project createdBy assignedTo')
      .lean() as any
    const permissions = await PermissionService.getUserPermissions(userId)
    if (!target || !canViewTask(permissions, target, userId)) {
      return NextResponse.json({ error: 'Task not found or unauthorized' }, { status: 404 })
    }
    const projectId = String(target.project ?? '')
    if (
      !PermissionService.hasPermissionIn(permissions, Permission.TASK_DELETE, projectId) ||
      !PermissionService.canAccessProjectIn(permissions, projectId)
    ) {
      return NextResponse.json(
        { error: 'You do not have permission to delete tasks' },
        { status: 403 }
      )
    }

    const deleteQuery: any = {
      _id: taskId,
      organization: organizationId
    };

    const task = await Task.findOneAndDelete(deleteQuery)

    if (!task) {
      return NextResponse.json(
        { error: 'Task not found or unauthorized' },
        { status: 404 }
      )
    }

    // E64: close any carry-forward register items still pointing at this
    // task before they're left dangling forever, referencing a task that no
    // longer exists. findOneAndDelete already returned the task's identity
    // (title/displayId) atomically, so this reads it from the returned
    // document rather than needing a lookup before the delete. Awaited
    // (unlike the cache invalidation below) because this is the correctness
    // fix itself, not a best-effort side effect. The task is already
    // irreversibly deleted by this point, so a failure here must not fail
    // the request or change its status — but it must not be silently
    // swallowed either, since it leaves the carry-forward register
    // inconsistent (the exact bug E64 exists to prevent). Surfaced as a
    // non-fatal warning on the success response instead.
    const warnings: string[] = []
    try {
      await closeCarryForwardItemsForDeletedTask({
        taskId,
        deletedBy: userId,
        taskLabel: (task as any).displayId || (task as any).title
      })
    } catch (error) {
      console.error('Failed to auto-close carry-forward items for deleted task:', error)
      warnings.push('Failed to auto-close related carry-forward items')
    }

    // A deleted task can never be finalized, so a late-addition round that
    // queued it would never finish. Never throws.
    await settleLateAdditionRoundsForTasks([taskId], 'Task DELETE')

    // Invalidate tasks cache for this organization (non-blocking)
    // Don't await to avoid blocking the response
    invalidateCache(`tasks:*:org:${organizationId}:*`).catch(error => {
      console.error('Cache invalidation error:', error)
      // Silently fail - cache will expire naturally
    })

    return NextResponse.json({
      success: true,
      message: 'Task deleted successfully',
      ...(warnings.length > 0 ? { warnings } : {})
    })

  } catch (error) {
    console.error('Delete task error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
