/**
 * POST /api/estimates/suggest — the estimate assistant (F12).
 *
 * Given the answer to "Do you have a rough idea how long this will take?",
 * returns a suggested range from the project's finished tasks, how accurate
 * the project's past guesses were, and up to five similar finished tasks as
 * examples. The person still sets the estimate; this route only suggests.
 *
 * Read-only: it never writes to the database (NFR-1). The guess is saved by
 * the task routes when the task is saved.
 *
 * Who may call it: anyone who can create or edit tasks in the project. Who
 * sees what:
 *  - the range and the accuracy are project figures, never per person;
 *  - a similar task's title is shown only if the caller could open that task
 *    (same rule as GET /api/tasks); otherwise it is only counted;
 *  - hours per similar task are shown only with `time_tracking:view_all`
 *    (NFR-4), since they come from other people's time logs.
 */
import { NextRequest, NextResponse } from 'next/server'
import { Types } from 'mongoose'

import { authenticateUser } from '@/lib/auth-utils'
import connectDB from '@/lib/db-config'
import { loadProjectHistory } from '@/lib/estimates/history'
import { findSimilarTasks } from '@/lib/estimates/match'
import { SuggestBodySchema } from '@/lib/estimates/schema'
import {
  correctGuess,
  projectAccuracy,
  rangeAfterLogged,
  rangeWithoutGuess,
  toDisplayHours,
  type ProjectAccuracy,
  type Suggestion
} from '@/lib/estimates/suggest'
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionService, type UserPermissions } from '@/lib/permissions/permission-service'
import { loadTotalLoggedOnTasks } from '@/lib/standup/time-logs'
import { Project } from '@/models/Project'
import { Task } from '@/models/Task'

export const dynamic = 'force-dynamic'

/** Used when a project has no starting limit saved. */
const DEFAULT_STARTING_LIMIT_HOURS = 4

const EDIT_PERMISSIONS = [
  Permission.TASK_CREATE,
  Permission.TASK_UPDATE,
  Permission.TASK_EDIT_ALL,
  Permission.TASK_EDIT_ASSIGNED_PROJECTS
]

export type SuggestionResponse =
  | { kind: 'range'; lowHours: number; highHours: number; basis: 'type' | 'project'; sampleSize: number }
  /** A guess, but too little history to correct it: the guess comes back as it was. */
  | { kind: 'guess_unchanged'; hours: number; basis: 'none'; sampleSize: number }
  /** "I don't know" in a project with too little history: offer the starting limit. */
  | { kind: 'starting_limit'; limitHours: number; basis: 'starting_limit'; sampleSize: number }
  /** A task in progress with too few longer past tasks to say more. */
  | { kind: 'not_enough_history'; basis: 'none'; sampleSize: number }

export interface SuggestResponse {
  answer: 'guess' | 'unknown'
  suggestion: SuggestionResponse
  projectAccuracy: ProjectAccuracy | null
  similarTasks: Array<{ taskId: string; displayId: string; title: string; hours?: number }>
  /** Similar tasks the caller may not open: counted, not shown. */
  hiddenSimilarTasks: number
}

const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

function toRange(suggestion: Extract<Suggestion, { kind: 'range' }>): SuggestionResponse {
  return {
    kind: 'range',
    lowHours: toDisplayHours(suggestion.lowMinutes),
    highHours: toDisplayHours(suggestion.highMinutes),
    basis: suggestion.basis,
    sampleSize: suggestion.sampleSize
  }
}

/** Same rule as GET /api/tasks: everyone's tasks, or only tasks assigned to or created by the caller. */
function seesAllProjectTasks(perms: UserPermissions, projectId: string): boolean {
  return (
    PermissionService.hasPermissionIn(perms, Permission.PROJECT_VIEW_ALL) ||
    PermissionService.hasPermissionIn(perms, Permission.TASK_VIEW_ALL) ||
    (PermissionService.hasPermissionIn(perms, Permission.TASK_VIEW_ASSIGNED_PROJECTS) &&
      PermissionService.canAccessProjectIn(perms, projectId))
  )
}

export async function POST(request: NextRequest) {
  const auth = await authenticateUser()
  if ('error' in auth) return fail(auth.error, auth.status)
  const { user } = auth

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return fail('Invalid JSON body', 400)
  }
  const parsed = SuggestBodySchema.safeParse(raw)
  if (!parsed.success) return fail(parsed.error.issues[0]?.message || 'Invalid request', 400)
  const body = parsed.data

  try {
    await connectDB()

    const organization = new Types.ObjectId(user.organization)
    const project = await Project.findOne({ _id: body.projectId, organization })
      .select('settings.estimateStartingLimitHours')
      .lean<{ settings?: { estimateStartingLimitHours?: number } }>()
    if (!project) return fail('Project not found', 404)

    const perms = await PermissionService.getUserPermissions(user.id)
    const canEdit =
      PermissionService.canAccessProjectIn(perms, body.projectId) &&
      EDIT_PERMISSIONS.some((permission) => PermissionService.hasPermissionIn(perms, permission, body.projectId))
    if (!canEdit) return fail('You do not have permission to estimate tasks in this project', 403)
    const canSeeHours = PermissionService.hasPermissionIn(perms, Permission.TIME_TRACKING_VIEW_ALL)

    let loggedOnTask = 0
    if (body.taskId) {
      const task = await Task.exists({ _id: body.taskId, organization, project: body.projectId })
      if (!task) return fail('Task not found', 404)
      loggedOnTask = (await loadTotalLoggedOnTasks([body.taskId])).get(body.taskId) ?? 0
    }

    const history = await loadProjectHistory(user.organization, body.projectId)

    let suggestion: SuggestionResponse
    if (body.answer.kind === 'guess') {
      const guessMinutes = Math.round(body.answer.hours * 60)
      const corrected = correctGuess(history, body.type, guessMinutes)
      suggestion =
        corrected.kind === 'range'
          ? toRange(corrected)
          : { kind: 'guess_unchanged', hours: body.answer.hours, basis: 'none', sampleSize: corrected.sampleSize }
    } else if (loggedOnTask > 0) {
      const range = rangeAfterLogged(history, body.type, loggedOnTask)
      suggestion =
        range.kind === 'range'
          ? toRange(range)
          : { kind: 'not_enough_history', basis: 'none', sampleSize: range.sampleSize }
    } else {
      const range = rangeWithoutGuess(history, body.type)
      suggestion =
        range.kind === 'range'
          ? toRange(range)
          : {
              kind: 'starting_limit',
              limitHours: project.settings?.estimateStartingLimitHours || DEFAULT_STARTING_LIMIT_HOURS,
              basis: 'starting_limit',
              sampleSize: range.sampleSize
            }
    }

    const similar = body.title
      ? await findSimilarTasks({
          organizationId: user.organization,
          projectId: body.projectId,
          title: body.title,
          historyTaskIds: history.map((task) => task.taskId),
          excludeTaskId: body.taskId
        })
      : []

    let visible = similar
    if (similar.length > 0 && !seesAllProjectTasks(perms, body.projectId)) {
      const own = await Task.find({
        _id: { $in: similar.map((task) => new Types.ObjectId(task.taskId)) },
        organization,
        $or: [{ 'assignedTo.user': new Types.ObjectId(user.id) }, { createdBy: new Types.ObjectId(user.id) }]
      })
        .select('_id')
        .lean<Array<{ _id: Types.ObjectId }>>()
      const ownIds = own.map((task) => String(task._id))
      visible = similar.filter((task) => ownIds.indexOf(task.taskId) !== -1)
    }

    const loggedById: Record<string, number> = {}
    history.forEach((task) => {
      loggedById[task.taskId] = task.loggedMinutes
    })

    const response: SuggestResponse = {
      answer: body.answer.kind,
      suggestion,
      projectAccuracy: projectAccuracy(history),
      similarTasks: visible.map((task) =>
        canSeeHours ? { ...task, hours: toDisplayHours(loggedById[task.taskId] ?? 0) } : task
      ),
      hiddenSimilarTasks: similar.length - visible.length
    }
    return NextResponse.json(response)
  } catch (error) {
    console.error('[estimates/suggest] failed', error)
    return fail('Could not work out a suggestion', 500)
  }
}
