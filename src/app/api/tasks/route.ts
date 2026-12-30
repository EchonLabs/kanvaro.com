import { NextRequest, NextResponse } from 'next/server'
import { keepDeletedUserId, normalizeDeletedUsers } from '@/lib/users/deleted-user'
import connectDB from '@/lib/db-config'
import mongoose from 'mongoose'
import { Task, TASK_STATUS_VALUES, TaskStatus } from '@/models/Task'
import { Project } from '@/models/Project'
import { User } from '@/models/User'
import '@/models/Sprint'
import { Story } from '@/models/Story'
import { Epic } from '@/models/Epic'
import { authenticateUser } from '@/lib/auth-utils'
import { rejectLinksOutsideProject } from '@/lib/api/update-fields'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission } from '@/lib/permissions/permission-definitions'
import { notificationService } from '@/lib/notification-service'
import { cache, invalidateCache } from '@/lib/redis'
import crypto from 'crypto'
import { Counter } from '@/models/Counter'
import { logTaskActivity } from '@/lib/task-activity-logger'
import { logActivity } from '@/lib/activity-logger'
import { countWords, TASK_TITLE_MAX_WORDS } from '@/lib/text/word-limit'
import { sanitizeTaskDescriptionHtml } from '@/lib/text/sanitize-task-description'
import { CompletionService } from '@/lib/completion-service'
import { checkProjectAccess } from '@/lib/permissions/project-access'
import { hideDeletedProjects } from '@/lib/projects/deleted-projects'

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const TASK_STATUS_SET = new Set<TaskStatus>(TASK_STATUS_VALUES)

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

type IncomingAttachment = {
  name?: unknown
  url?: unknown
  size?: unknown
  type?: unknown
  uploadedBy?: unknown
  uploadedAt?: unknown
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

      if (item._id && typeof item._id === 'string') {
        sanitized._id = item._id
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

      if (item._id && typeof item._id === 'string') {
        sanitized._id = item._id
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

function sanitizeAttachments(input: any, defaultUserId: string) {
  if (!Array.isArray(input)) {
    return []
  }

  return input
    .map((item: IncomingAttachment) => {
      if (typeof item?.name !== 'string' || typeof item?.url !== 'string') {
        return null
      }

      const sizeValue = typeof item.size === 'number'
        ? item.size
        : typeof item.size === 'string'
          ? Number(item.size)
          : undefined

      if (typeof sizeValue !== 'number' || Number.isNaN(sizeValue)) {
        return null
      }

      const typeValue = typeof item.type === 'string' ? item.type : 'application/octet-stream'
      const uploadedByValue =
        typeof item.uploadedBy === 'string' && item.uploadedBy.trim().length > 0
          ? item.uploadedBy.trim()
          : defaultUserId

      const uploadedAtValue =
        typeof item.uploadedAt === 'string'
          ? new Date(item.uploadedAt)
          : new Date()

      return {
        name: item.name,
        url: item.url,
        size: sizeValue,
        type: typeValue,
        uploadedBy: uploadedByValue,
        uploadedAt: uploadedAtValue
      }
    })
    .filter((attachment): attachment is NonNullable<typeof attachment> => attachment !== null)
}

export async function GET(request: NextRequest) {
  const startTime = Date.now();
  console.log('[Tasks GET] Starting request processing');

  try {
    console.log('[Tasks GET] Connecting to database');
    await connectDB();
    console.log('[Tasks GET] Database connected successfully');

    console.log('[Tasks GET] Authenticating user');
    const authResult = await authenticateUser();
    if ('error' in authResult) {
      console.error('[Tasks GET] Authentication failed:', authResult.error);
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      );
    }
    console.log('[Tasks GET] User authenticated successfully');

    const { user } = authResult;
    const userId = user.id;
    const organizationId = user.organization;
    console.log('[Tasks GET] User ID:', userId, 'Organization ID:', organizationId);

    console.log('[Tasks GET] Parsing search parameters');
    const { searchParams } = new URL(request.url);

    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '20');
    const after = searchParams.get('after');
    const search = searchParams.get('search') || '';
    const status = searchParams.get('status') || '';
    const excludeStatus = searchParams.get('excludeStatus') || '';
    const priority = searchParams.get('priority') || '';
    const type = searchParams.get('type') || '';
    const project = searchParams.get('project') || '';
    // Tasks in no sprint at all — what a sprint-planning backlog picker means
    // by "backlog". Without it the picker offers tasks already committed to
    // another sprint.
    const noSprint = searchParams.get('noSprint') === 'true';
    // Tasks already committed to a specific sprint — the Planning Workspace's
    // "sprint scope" pane. Symmetric to noSprint above.
    const sprint = searchParams.get('sprint') || '';
    const story = searchParams.get('story') || '';
    const assignedTo = searchParams.get('assignedTo') || '';
    const createdBy = searchParams.get('createdBy') || '';
    const dueDateFrom = searchParams.get('dueDateFrom') || '';
    const dueDateTo = searchParams.get('dueDateTo') || '';
    const createdAtFrom = searchParams.get('createdAtFrom') || '';
    const createdAtTo = searchParams.get('createdAtTo') || '';
    const minimal = searchParams.get('minimal') === 'true';
    const category = searchParams.get('category') || ''

    console.log('[Tasks GET] Parameters parsed:', {
      page, limit, after, search, status, priority, type, project, story,
      assignedTo, createdBy, dueDateFrom, dueDateTo, createdAtFrom, createdAtTo, minimal, category
    });

    const useCursorPagination = !!after;
    const PAGE_SIZE = Math.min(limit, 1000);
    const sort = { createdAt: -1 as const };

    console.log('[Tasks GET] Checking user permissions');
    const [canViewAllTasks, hasTaskViewAll, canViewAssignedProjects] = await Promise.all([
      PermissionService.hasPermission(userId, Permission.PROJECT_VIEW_ALL),
      PermissionService.hasPermission(userId, Permission.TASK_VIEW_ALL),
      PermissionService.hasPermission(userId, Permission.TASK_VIEW_ASSIGNED_PROJECTS)
    ]);
    console.log('[Tasks GET] User permissions - canViewAllTasks:', canViewAllTasks, 'hasTaskViewAll:', hasTaskViewAll, 'canViewAssignedProjects:', canViewAssignedProjects);

    const filters: any = {
      organization: organizationId,
      archived: false,
    };

    // Build the base filter for user permissions
    // If user has TASK_VIEW_ALL or PROJECT_VIEW_ALL, they can view all tasks
    // Otherwise, restrict to tasks assigned to or created by the user
    if (!canViewAllTasks && !hasTaskViewAll) {
      const userFilters: any[] = [{ 'assignedTo.user': { $in: [userId] } }, { createdBy: userId }];

      if (canViewAssignedProjects) {
        const accessibleProjects = await PermissionService.getAccessibleProjects(userId);
        if (accessibleProjects && accessibleProjects.length > 0) {
          userFilters.push({ project: { $in: accessibleProjects } });
        }
      }

      // If assignedTo filter is provided and it's the current user, use it
      // Otherwise, ignore the filter and use default user restriction
      if (assignedTo && assignedTo === userId) {
        filters['assignedTo.user'] = { $in: [userId] };
      } else if (createdBy && createdBy === userId) {
        filters.createdBy = userId;
      } else if (canViewAssignedProjects && (assignedTo || createdBy)) {
        // Allow using assignedTo/createdBy filters freely if they can view assigned projects
        if (assignedTo) filters['assignedTo.user'] = { $in: [assignedTo] };
        if (createdBy) filters.createdBy = createdBy;
        
        // Still restrict the overall query to their accessible projects or own tasks
        filters.$and = filters.$and || [];
        filters.$and.push({ $or: userFilters });
      } else {
        filters.$or = userFilters;
      }
    } else {
      // User can view all tasks, so apply filters as requested
      if (assignedTo) filters['assignedTo.user'] = { $in: [assignedTo] };
      if (createdBy) filters.createdBy = createdBy;
    }

    console.log('[Tasks GET] Building search filters');
    if (search) {
      try {
        const trimmedSearch = search.trim()
        // Normalize search by removing trailing dots for number matching
        const normalizedSearch = trimmedSearch.replace(/\.+$/, '')
        const escapedSearch = escapeRegex(trimmedSearch)
        const escapedNormalized = escapeRegex(normalizedSearch)
        const fuzzyRegex = new RegExp(escapedSearch, 'i')
        const fuzzyRegexNormalized = new RegExp(escapedNormalized, 'i')

        const orFilters: any[] = [
          { title: fuzzyRegex },
          { description: fuzzyRegex },
          // For displayId, use fuzzy matching that handles dots properly
          // Match both with and without trailing dots
          { displayId: { $regex: `${escapedSearch}|${escapedNormalized}`, $options: 'i' } }
        ]

        // Try parsing as number - both original and normalized
        const numericValue = Number(trimmedSearch)
        const numericValueNormalized = Number(normalizedSearch)

        if (!Number.isNaN(numericValue) && numericValue !== 0) {
          orFilters.push({ taskNumber: numericValue })
        }

        // If normalized differs from original, also try the normalized number
        if (!Number.isNaN(numericValueNormalized) && numericValueNormalized !== numericValue && numericValueNormalized !== 0) {
          orFilters.push({ taskNumber: numericValueNormalized })
        }

        filters.$and = filters.$and || []
        filters.$and.push({ $or: orFilters })
      } catch (searchError) {
        console.error('[Tasks GET] Error building search filters:', searchError);
        return NextResponse.json(
          { error: 'Invalid search parameter' },
          { status: 400 }
        );
      }
    }

    // Apply simple filters
    if (status) filters.status = status;
    if (excludeStatus) {
      const excluded = excludeStatus.split(',').map((s) => s.trim()).filter(Boolean);
      if (excluded.length > 0) filters.status = { ...(filters.status || {}), $nin: excluded };
    }
    if (priority) filters.priority = priority;
    if (type) filters.type = type;
    if (project) filters.project = project;
    if (story) filters.story = story;
    // `null` matches both an explicit null and a missing field in Mongo, which
    // is what an unassigned task looks like either way.
    if (noSprint) filters.sprint = null;
    if (sprint) filters.sprint = sprint;
    if (category) filters.category = category

    console.log('[Tasks GET] Building date filters');
    // Date range filters
    if (dueDateFrom || dueDateTo) {
      try {
        filters.dueDate = {};
        if (dueDateFrom) {
          const fromDate = new Date(dueDateFrom);
          if (isNaN(fromDate.getTime())) {
            throw new Error('Invalid dueDateFrom format');
          }
          fromDate.setHours(0, 0, 0, 0);
          filters.dueDate.$gte = fromDate;
        }
        if (dueDateTo) {
          const toDate = new Date(dueDateTo);
          if (isNaN(toDate.getTime())) {
            throw new Error('Invalid dueDateTo format');
          }
          toDate.setHours(23, 59, 59, 999);
          filters.dueDate.$lte = toDate;
        }
      } catch (dateError) {
        console.error('[Tasks GET] Error parsing due date filters:', dateError);
        return NextResponse.json(
          { error: 'Invalid due date format. Use ISO date strings.' },
          { status: 400 }
        );
      }
    }

    // Created date range filters (combine with cursor pagination if needed)
    const createdAtFilters: any = {};
    if (createdAtFrom || createdAtTo) {
      try {
        if (createdAtFrom) {
          const fromDate = new Date(createdAtFrom);
          if (isNaN(fromDate.getTime())) {
            throw new Error('Invalid createdAtFrom format');
          }
          fromDate.setHours(0, 0, 0, 0);
          createdAtFilters.$gte = fromDate;
        }
        if (createdAtTo) {
          const toDate = new Date(createdAtTo);
          if (isNaN(toDate.getTime())) {
            throw new Error('Invalid createdAtTo format');
          }
          toDate.setHours(23, 59, 59, 999);
          createdAtFilters.$lte = toDate;
        }
      } catch (dateError) {
        console.error('[Tasks GET] Error parsing created date filters:', dateError);
        return NextResponse.json(
          { error: 'Invalid created date format. Use ISO date strings.' },
          { status: 400 }
        );
      }
    }

    if (useCursorPagination && after) {
      try {
        createdAtFilters.$lt = new Date(after);
        if (isNaN(createdAtFilters.$lt.getTime())) {
          throw new Error('Invalid after cursor format');
        }
      } catch (cursorError) {
        console.error('[Tasks GET] Error parsing cursor:', cursorError);
        return NextResponse.json(
          { error: 'Invalid cursor format. Use ISO date string.' },
          { status: 400 }
        );
      }
    }

    if (Object.keys(createdAtFilters).length > 0) {
      filters.createdAt = createdAtFilters;
    } else if (useCursorPagination && after) {
      try {
        filters.createdAt = { $lt: new Date(after) };
        if (isNaN(filters.createdAt.$lt.getTime())) {
          throw new Error('Invalid after cursor format');
        }
      } catch (cursorError) {
        console.error('[Tasks GET] Error parsing cursor for createdAt:', cursorError);
        return NextResponse.json(
          { error: 'Invalid cursor format. Use ISO date string.' },
          { status: 400 }
        );
      }
    }

    const taskQueryFilters: any = { ...filters };

    // Use minimal population for story detail view to improve performance
    const populatePaths = minimal ? [] : [
      { path: 'project', select: '_id name' },
      { path: 'assignedTo.user', select: '_id firstName lastName email avatar', transform: keepDeletedUserId },
      { path: 'subtasks.assignedTo', select: '_id firstName lastName email avatar' },
      { path: 'subtasks.story', select: '_id title' },
      { path: 'createdBy', select: 'firstName lastName email' },
      { path: 'movedFromSprint', select: '_id name' }
    ];

    // F22: tasks of soft-deleted projects stay stored but are not listed.
    await hideDeletedProjects(taskQueryFilters, organizationId);

    console.log('[Tasks GET] Executing database query');
    console.log('[Tasks GET] Query filters:', JSON.stringify(taskQueryFilters, null, 2));
    console.log('[Tasks GET] Minimal mode:', minimal, 'Page size:', PAGE_SIZE);

    // Add performance logging for task queries
    const queryStartTime = Date.now();

    let items: any[], total: number;
    try {
      [items, total] = await Promise.all([
        Task.find(taskQueryFilters)
          .select('-comments -estimateRevisions')
          .populate(populatePaths)
          .sort(sort)
          .skip((page - 1) * PAGE_SIZE)
          .limit(PAGE_SIZE)
          .lean(),
        Task.countDocuments(taskQueryFilters)
      ]);
    } catch (queryError) {
      console.error('[Tasks GET] Database query error:', queryError);
      return NextResponse.json(
        { error: 'Database query failed' },
        { status: 500 }
      );
    }

    const queryTime = Date.now() - queryStartTime;
    console.log(`[Tasks GET] Query completed in ${queryTime}ms, found ${items.length} items, total: ${total}`);

    console.log('[Tasks GET] Filtering results');
    // Exclude tasks whose project no longer exists (or is outside scope)
    const filteredItems = items.filter((t: any) => !!t.project)
    // Creators/assignees may have been removed: never return a null user
    normalizeDeletedUsers(filteredItems, ['createdBy', 'assignedTo.user'])
    console.log(`[Tasks GET] Filtered ${items.length - filteredItems.length} items without projects`);

    const totalTime = Date.now() - startTime;
    console.log(`[Tasks GET] Request completed successfully in ${totalTime}ms`);

    return NextResponse.json({
      success: true,
      data: filteredItems,
      pagination: {
        page,
        limit: PAGE_SIZE,
        total,
        totalPages: Math.ceil(total / PAGE_SIZE),
      },
    });
  } catch (error) {
    const totalTime = Date.now() - startTime;
    console.error(`[Tasks GET] Unexpected error after ${totalTime}ms:`, error);

    // Provide more specific error messages based on error type
    if (error instanceof Error) {
      if (error.message.includes('connect')) {
        return NextResponse.json(
          { error: 'Database connection failed' },
          { status: 503 }
        );
      }
      if (error.message.includes('auth')) {
        return NextResponse.json(
          { error: 'Authentication service unavailable' },
          { status: 503 }
        );
      }
    }

    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}


export async function POST(request: NextRequest) {
  const startTime = Date.now()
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

    const payload = await request.json()
    console.log('[Task POST] Starting task creation', { userId, project: payload.project })
    const {
      title,
      description,
      status,
      priority,
      type,
      category: rawCategory,
      project,
      story,
      epic,
      parentTask,
      assignedTo,
      storyPoints,
      dueDate,
      estimatedHours,
      labels,
      subtasks,
      attachments,
      isBillable
    } = payload

    const sanitizedDescription = sanitizeTaskDescriptionHtml(description)

    const normalizedTitle = typeof title === 'string' ? title.trim() : ''

    // Validate required fields first (fail fast)
    if (!normalizedTitle || !project || typeof rawCategory !== 'string' || !rawCategory.trim()) {
      return NextResponse.json(
        { error: 'Title, project, and category are required' },
        { status: 400 }
      )
    }

    if (countWords(normalizedTitle) > TASK_TITLE_MAX_WORDS) {
      return NextResponse.json(
        { error: `Title must be ${TASK_TITLE_MAX_WORDS} words or fewer` },
        { status: 400 }
      )
    }

    // F17: task:create is held organisation-wide by admins, HR, PMs, QA
    // engineers and testers, and checking it never looked at the project, so
    // they could create tasks in projects they are not on (and the project was
    // loaded without an organisation filter). The membership fallback never
    // matched either: it compared team member subdocuments to the user id.
    // Now: task:create (global or from a project role) AND access to the project.
    const access = await checkProjectAccess({ user, projectId: project, permission: Permission.TASK_CREATE })
    if (!access.ok) {
      return access.response.status === 404
        ? NextResponse.json({ error: 'Project not found' }, { status: 400 })
        : NextResponse.json({ error: 'Insufficient permissions to create tasks' }, { status: 403 })
    }

    const projectDoc = await Project.findOne({ _id: project, organization: user.organization })
      .select('projectNumber organization name teamMembers createdBy isBillableByDefault settings.taskCategories')

    if (!projectDoc) {
      return NextResponse.json(
        { error: 'Project not found' },
        { status: 400 }
      )
    }

    const sanitizedSubtasks = sanitizeSubtasks(subtasks)

    // Handle assignedTo as an array of objects with user, user details, and hourlyRate
    let normalizedAssignedTo: Array<{ user: string; firstName?: string; lastName?: string; email?: string; hourlyRate?: number }> = []
    if (Array.isArray(assignedTo)) {
      normalizedAssignedTo = assignedTo
        .filter(item => typeof item === 'object' && item !== null && item.user)
        .map(item => ({
          user: typeof item.user === 'string' ? item.user.trim() : String(item.user),
          firstName: typeof item.firstName === 'string' ? item.firstName.trim() : undefined,
          lastName: typeof item.lastName === 'string' ? item.lastName.trim() : undefined,
          email: typeof item.email === 'string' ? item.email.trim() : undefined,
          hourlyRate: typeof item.hourlyRate === 'number' && item.hourlyRate >= 0 ? item.hourlyRate : undefined
        }))
    } else if (typeof assignedTo === 'string' && assignedTo.trim() !== '') {
      // Legacy support for single string
      normalizedAssignedTo = [{ user: assignedTo.trim() }]
    }

    // Auto-sync subtask assignees: ensure anyone assigned to a subtask is also in task assignedTo
    const subtaskAssigneeIds = new Set<string>()
    for (const st of sanitizedSubtasks) {
      if (st.assignedTo) {
        subtaskAssigneeIds.add(st.assignedTo.toString())
      }
    }
    for (const subAssigneeId of Array.from(subtaskAssigneeIds)) {
      const alreadyInTask = normalizedAssignedTo.some(item => item.user === subAssigneeId)
      if (!alreadyInTask) {
        normalizedAssignedTo.push({ user: subAssigneeId })
      }
    }

    const categoryInput = rawCategory.trim()
    const category = (projectDoc.settings?.taskCategories || []).find((item: any) =>
      item.key === categoryInput || item.title === categoryInput
    )
    if (!category) {
      return NextResponse.json({ error: 'Select a valid task category for this project' }, { status: 400 })
    }

    // Get the next position for this project/status combination
    // Allow any string status to support custom kanban statuses per project
    // Default to 'backlog' if no status provided
    let taskStatus: string = typeof status === 'string' && status.trim().length > 0
      ? status.trim()
      : 'backlog'

    let completedAt: Date | undefined = undefined

    // Completion rules:
    // 1. Task cannot be marked done if any subtask is incomplete
    // 2. If all subtasks are complete, auto mark task as done
    if (taskStatus === 'done') {
      if (hasAnyIncompleteSubtasks(sanitizedSubtasks)) {
        return NextResponse.json(
          { error: 'Cannot mark task as complete: all subtasks and nested subtasks must be completed first.' },
          { status: 400 }
        )
      }
      completedAt = new Date()
    } else if (sanitizedSubtasks.length > 0 && areAllSubtasksCompleted(sanitizedSubtasks)) {
      taskStatus = 'done'
      completedAt = new Date()
    }

    // Get the next position for this project/status combination
    const maxPosition = await Task.findOne(
      { project, status: taskStatus },
      { position: 1 }
    ).sort({ position: -1 }).lean()

    // TypeScript type narrowing: findOne returns a single document or null
    // Access position property safely after verifying it exists
    const maxPositionValue = maxPosition && typeof maxPosition === 'object' && !Array.isArray(maxPosition) && 'position' in maxPosition
      ? (maxPosition as any).position
      : undefined
    const nextPosition = typeof maxPositionValue === 'number' ? maxPositionValue + 1 : 0

    // Create task
    const normalizedStory = typeof story === 'string' && story.trim() !== '' ? story.trim() : undefined
    const normalizedEpic = typeof epic === 'string' && epic.trim() !== '' ? epic.trim() : undefined
    const normalizedParentTask = typeof parentTask === 'string' && parentTask.trim() !== '' ? parentTask.trim() : undefined

    // Story, epic and parent task must be in the new task's own project.
    const linkDenied = await rejectLinksOutsideProject(String(projectDoc._id), [
      { label: 'story', model: Story, ids: [normalizedStory] },
      { label: 'epic', model: Epic, ids: [normalizedEpic] },
      { label: 'parent task', model: Task, ids: [normalizedParentTask] }
    ])
    if (linkDenied) return linkDenied

    // Increment counter to get next task number
    // If task save fails later, we'll decrement it back to prevent gaps
    const taskCounter = await Counter.findOneAndUpdate(
      { scope: 'task', project: projectDoc._id },
      { $inc: { seq: 1 }, $setOnInsert: { updatedAt: new Date() } },
      { new: true, upsert: true }
    )
    const taskNumber = taskCounter.seq
    const displayId = `${projectDoc.projectNumber}.${taskNumber}`

    let task: any
    try {
      task = new Task({
        title: normalizedTitle,
        description: sanitizedDescription,
        status: taskStatus,
        priority: priority || 'medium',
        type: type || 'task',
        category: category.key,
        organization: user.organization,
        project,
        taskNumber,
        displayId,
        story: normalizedStory,
        epic: normalizedEpic,
        parentTask: normalizedParentTask,
        assignedTo: normalizedAssignedTo.map(item => ({
          user: item.user,
          firstName: item.firstName,
          lastName: item.lastName,
          email: item.email,
          hourlyRate: item.hourlyRate
        })),
        createdBy: userId,
        storyPoints: typeof storyPoints === 'number'
          ? storyPoints
          : (typeof storyPoints === 'string' && storyPoints.trim() !== '' ? Number(storyPoints) : undefined),
        dueDate: dueDate ? new Date(dueDate) : undefined,
        estimatedHours: typeof estimatedHours === 'number'
          ? estimatedHours
          : (typeof estimatedHours === 'string' && estimatedHours.trim() !== '' ? Number(estimatedHours) : undefined),
        labels: sanitizeLabels(labels),
        subtasks: sanitizedSubtasks,
        attachments: sanitizeAttachments(attachments, userId),
        position: nextPosition,
        completedAt,
        isBillable: typeof isBillable === 'boolean'
          ? isBillable
          : (projectDoc as any)?.isBillableByDefault ?? true
      })

      await task.save()

      if (task.status === 'done') {
        CompletionService.handleTaskStatusChange(task._id.toString()).catch(err => {
          console.error('[Task POST] Error in CompletionService:', err)
        })
      }
    } catch (saveError) {
      // Task save failed — roll back the counter to prevent number gaps
      await Counter.findOneAndUpdate(
        { scope: 'task', project: projectDoc._id },
        { $inc: { seq: -1 } }
      ).catch(rollbackErr => {
        console.error('[Task POST] Failed to rollback counter after save error:', rollbackErr)
      })
      throw saveError
    }

    // Build minimal populate paths for faster response
    // Only populate essential fields that are likely to be used immediately
    const populatePaths: any[] = [
      { path: 'project', select: '_id name' },
      { path: 'assignedTo.user', select: '_id firstName lastName email avatar' },
      { path: 'subtasks.assignedTo', select: '_id firstName lastName email avatar' },
      { path: 'subtasks.story', select: '_id title' },
      { path: 'createdBy', select: 'firstName lastName email' }
    ]

    // Only populate story/epic if they exist (avoid unnecessary queries)
    if (normalizedStory) {
      populatePaths.push({ path: 'story', select: 'title status' })
    }
    if (normalizedEpic) {
      populatePaths.push({ path: 'epic', select: 'title' })
    }
    if (normalizedParentTask) {
      populatePaths.push({ path: 'parentTask', select: 'title' })
    }

    // Only add sprint if model is registered and task has sprint
    if (mongoose.models.Sprint && task.sprint) {
      populatePaths.push({ path: 'sprint', select: 'name status' })
    }

    // Populate attachments.uploadedBy only if there are attachments
    if (task.attachments && Array.isArray(task.attachments) && task.attachments.length > 0) {
      populatePaths.push({ path: 'attachments.uploadedBy', select: 'firstName lastName email' })
    }

    // Use lean() for faster queries - returns plain JS objects instead of Mongoose documents
    const populatedTask = await Task.findById(task._id)
      .populate(populatePaths)
      .lean()
      .exec()

    // Return response immediately to avoid blocking on slow operations
    const responseData = {
      success: true,
      message: 'Task created successfully',
      data: populatedTask
    }

    // Log task creation activity (non-blocking)
    logTaskActivity({
      taskId: String(task._id),
      organizationId: String(user.organization),
      userId,
      action: 'created',
      newValue: task.status
    }).catch(err => console.error('Failed to log task creation activity:', err))

    // Log activity to the organization-wide activity log (non-blocking)
    logActivity({
      organizationId: String(user.organization),
      userId,
      action: 'task_created',
      entityType: 'task',
      entityId: String(task._id),
      entityName: normalizedTitle,
      projectId: String(project),
      projectName: projectDoc?.name || 'Unknown Project',
      details: {
        status: taskStatus,
        priority: priority || 'medium',
        type: type || 'task',
        displayId
      }
    }).catch(err => console.error('Failed to log task created activity:', err))

    // Log task assignments if any (non-blocking)
    if (normalizedAssignedTo && normalizedAssignedTo.length > 0) {
      normalizedAssignedTo.forEach(assignee => {
        logActivity({
          organizationId: String(user.organization),
          userId,
          action: 'task_assigned',
          entityType: 'task',
          entityId: String(task._id),
          entityName: normalizedTitle,
          projectId: String(project),
          projectName: projectDoc?.name || 'Unknown Project',
          details: {
            assigneeId: assignee.user,
            assigneeName: [assignee.firstName, assignee.lastName].filter(Boolean).join(' ') || undefined,
            displayId
          }
        }).catch(err => console.error('Failed to log task assignment activity:', err))
      })
    }

    // Invalidate tasks cache for this organization (non-blocking)
    invalidateCache(`tasks:*:org:${user.organization}:*`).catch(err => {
      console.error('Failed to invalidate cache:', err)
    })

    // Determine base URL for notifications
    let baseUrl: string

    // First, check if NEXT_PUBLIC_APP_URL is explicitly set (recommended for all environments)
    if (process.env.NEXT_PUBLIC_APP_URL) {
      baseUrl = process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, '') // Remove trailing slash
    } else {
      // Fall back to detecting from request headers
      // When behind a proxy/load balancer, check x-forwarded-* headers first
      const forwardedHost = request.headers.get('x-forwarded-host')
      const forwardedProto = request.headers.get('x-forwarded-proto')

      // Get the host from various sources, prioritizing origin/referer headers for external URLs
      const originHeader = request.headers.get('origin')
      const refererHeader = request.headers.get('referer')
      const hostHeader = request.headers.get('host')

      // Extract host from origin or referer (these usually have the correct external domain)
      let extractedHost: string | null = null
      let extractedProtocol: string | null = null

      if (originHeader) {
        try {
          const originUrl = new URL(originHeader)
          extractedHost = originUrl.host
          extractedProtocol = originUrl.protocol.replace(':', '')
        } catch (e) {
          // Invalid origin, continue
        }
      }

      if (!extractedHost && refererHeader) {
        try {
          const refererUrl = new URL(refererHeader)
          extractedHost = refererUrl.host
          extractedProtocol = refererUrl.protocol.replace(':', '')
        } catch (e) {
          // Invalid referer, continue
        }
      }

      // Determine protocol
      let protocol: string
      if (extractedProtocol) {
        protocol = extractedProtocol
      } else if (forwardedProto) {
        protocol = forwardedProto.split(',')[0].trim() // Use first proto if multiple
      } else if (hostHeader?.includes('localhost') || hostHeader?.includes('127.0.0.1')) {
        protocol = 'http'
      } else {
        protocol = 'https' // Default to https for production domains
      }

      // Determine host - prefer extracted host from origin/referer, then forwarded host, then host header
      let host: string
      if (extractedHost && !extractedHost.includes('localhost') && !extractedHost.includes('127.0.0.1')) {
        // Use extracted host if it's a valid external domain
        host = extractedHost
      } else if (forwardedHost) {
        host = forwardedHost.split(',')[0].trim() // Use first host if multiple
      } else if (hostHeader) {
        host = hostHeader.replace(/^https?:\/\//, '') // Remove protocol if present
      } else {
        host = 'localhost:3000' // Fallback
        protocol = 'http'
      }

      // Clean up host (remove any protocol prefix, remove trailing slash, remove port if default)
      host = host.replace(/^https?:\/\//, '').replace(/\/$/, '')
      // Remove default ports
      host = host.replace(/^(.+):80$/, '$1')
      host = host.replace(/^(.+):443$/, '$1')

      baseUrl = `${protocol}://${host}`
      console.log('baseUrl from fallback logic:', baseUrl)
    }

    // Send notifications to all assignees except the creator (non-blocking - fire and forget)
    if (normalizedAssignedTo && normalizedAssignedTo.length > 0) {
      const assigneesToNotify = normalizedAssignedTo.filter(id => id.user !== userId)
      assigneesToNotify.forEach(assigneeId => {
        notificationService.notifyTaskUpdate(
          task._id.toString(),
          'assigned',
          assigneeId.user.toString(),
          user.organization,
          normalizedTitle,
          projectDoc?.name,
          baseUrl
        ).catch(notificationError => {
          console.error('Failed to send task assignment notification:', notificationError)
          // Don't fail the task creation if notification fails
        })
      })
    }

    const duration = Date.now() - startTime
    console.log('[Task POST] Task created successfully', { taskId: task._id, duration: `${duration}ms` })

    return NextResponse.json(responseData)

  } catch (error) {
    console.error('Create task error:', error)

    if (error instanceof mongoose.Error.ValidationError) {
      const firstMessage = Object.values(error.errors)?.[0]?.message
      return NextResponse.json(
        { error: firstMessage || 'Validation error' },
        { status: 400 }
      )
    }

    if (error instanceof mongoose.Error.CastError) {
      return NextResponse.json(
        { error: 'Invalid request data' },
        { status: 400 }
      )
    }

    // Duplicate key error (e.g., unique constraints)
    if (typeof (error as any)?.code === 'number' && (error as any).code === 11000) {
      return NextResponse.json(
        { error: 'A record with these details already exists' },
        { status: 409 }
      )
    }

    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}