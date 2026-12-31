/**
 * Panel 2 — yesterday's review (spec §10.2 step 2, §15.8.4, RUN-9..RUN-13).
 *
 *   GET   /api/standups/:id/yesterday   — the four buckets
 *   PATCH /api/standups/:id/yesterday   — act on a row without leaving the screen
 *
 * RUN-10 requires the PM to change a task's status, adjust logged hours, or add
 * a note from inside the stand-up. RUN-11 adds the rule that matters: a change
 * made *on somebody else's behalf* records who really made it and notifies the
 * person it was made for. Editing another person's record silently is how a
 * stand-up screen becomes something people stop trusting.
 */
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionService } from '@/lib/permissions/permission-service'
import { recordAudit } from '@/lib/standup/audit'
import { StandupError } from '@/lib/standup/errors'
import { notifyStatusChangedOnBehalf } from '@/lib/standup/notifications'
import {
  ok,
  readJson,
  requireStandupVersion,
  withStandupIdPermission
} from '@/lib/standup/route-helpers'
import { resolveStandupOwner } from '@/lib/standup/task-ownership'
import { adjustLoggedMinutes, loadYesterdayPanel } from '@/lib/standup/yesterday-service'
import { Standup } from '@/models/Standup'
import { Task } from '@/models/Task'
import { allowedTaskStatuses } from '@/lib/tasks/project-statuses'

export const dynamic = 'force-dynamic'

export const GET = withStandupIdPermission(
  { permission: Permission.STANDUP_VIEW },
  async (_request, { standupId }) => ok(await loadYesterdayPanel(standupId))
)

interface PatchBody {
  /** One task, or several for RUN-13's bulk confirm. */
  taskIds: string[]
  status?: string
  note?: string
  /**
   * RUN-10's logged-hours adjustment, in minutes. Only meaningful for a
   * single row — bulk-confirm never carries this field.
   */
  loggedMinutes?: number
  /** The member the change is being made for, when it is not the actor. */
  onBehalfOf?: string
}

export const PATCH = withStandupIdPermission(
  { permission: Permission.STANDUP_RUN_OWN },
  async (request, { standupId, standup, userId, organizationId, projectId }) => {
    const body = await readJson<PatchBody>(request)
    const expectedVersion = requireStandupVersion(request)

    const current = (standup as any).version ?? 0
    if (current !== expectedVersion) {
      throw new StandupError(
        'STALE_STANDUP',
        'Somebody else changed this stand-up while you were working.',
        { currentVersion: current, standupId, status: (standup as any).status }
      )
    }

    const taskIds = (body.taskIds ?? []).map(String).filter(Boolean)
    if (taskIds.length === 0) {
      throw new StandupError('VALIDATION_FAILED', 'Name at least one task to change.', {
        field: 'taskIds'
      })
    }

    if (body.loggedMinutes !== undefined && taskIds.length !== 1) {
      throw new StandupError(
        'VALIDATION_FAILED',
        'A logged-hours adjustment applies to exactly one row.',
        { field: 'loggedMinutes' }
      )
    }

    const tasks = (await Task.find({ _id: { $in: taskIds }, project: projectId })
      .select('displayId status assignedTo standupOwner')
      .lean()) as any[]

    if (tasks.length !== taskIds.length) {
      throw new StandupError('NOT_FOUND', 'One of those tasks no longer exists.', { taskIds })
    }

    // F18: the status was saved as any text. It must be one of the project's
    // statuses, as on the task itself.
    if (body.status !== undefined) {
      const allowed = await allowedTaskStatuses(projectId, organizationId)
      if (typeof body.status !== 'string' || !allowed.has(body.status)) {
        throw new StandupError(
          'VALIDATION_FAILED',
          `"${String(body.status)}" is not a status in this project.`,
          { field: 'status' }
        )
      }
    }

    const canRunForOthers = await PermissionService.hasPermission(
      userId,
      Permission.STANDUP_RUN,
      projectId
    )

    if (!canRunForOthers) {
      // A caller with only STANDUP_RUN_OWN may edit their own row's status
      // and logged hours, only while the stand-up is Ready (mirrors RUN-26's
      // own-row lock — a PM keeps writing through In_Progress; a member does
      // not), and never a note (design §2's explicit scope decision — notes
      // stay a PM-only capability on this route, same as carry-forward notes).
      if (body.note !== undefined) {
        throw new StandupError(
          'VALIDATION_FAILED',
          'Only a project manager can add a note here.',
          { field: 'note' }
        )
      }
      if (standup.status !== 'Ready') {
        throw new StandupError(
          'VALIDATION_FAILED',
          'Your own row can only be edited while the stand-up is Ready.',
          { status: standup.status }
        )
      }
      for (const task of tasks) {
        const ownerId = resolveStandupOwner({
          standupOwner: task.standupOwner ? String(task.standupOwner) : undefined,
          assignedTo: (task.assignedTo ?? []).map((entry: any) => String(entry.user))
        })
        if (ownerId !== userId) {
          throw new StandupError(
            'VALIDATION_FAILED',
            'You can only update your own tasks here.',
            { taskId: String(task._id) }
          )
        }
      }
    }

    if (body.loggedMinutes !== undefined) {
      await adjustLoggedMinutes({
        standupId,
        taskId: taskIds[0],
        memberId: body.onBehalfOf ?? userId,
        requestedMinutes: Number(body.loggedMinutes),
        actor: { userId }
      })
    }

    for (const task of tasks) {
      const before = { status: task.status }

      if (body.status !== undefined) {
        await Task.updateOne({ _id: task._id }, { $set: { status: String(body.status) } })
      }

      await recordAudit({
        actor: { type: 'user', userId },
        organizationId,
        projectId,
        action: 'standup_attendance_set',
        entityType: 'task',
        entityId: String(task._id),
        entityName: task.displayId,
        before,
        after: { status: body.status ?? task.status, note: body.note },
        context: {
          standupId,
          // RUN-11: whose record this really was.
          ...(body.onBehalfOf ? { changedOnBehalfOf: String(body.onBehalfOf) } : {})
        }
      })

      // RUN-11's N11. Never blocks the change: the status is already saved, and
      // a downed transport must not report a failure that did not happen.
      //
      // Dedup key is `standupId:taskId:newStatus` rather than a timestamp: this
      // PATCH carries no request id or client nonce of its own, so a retried,
      // identical submission is indistinguishable from the original except by
      // its effect — same task, same resulting status. Keying on that effect
      // lets a genuine retry dedupe through `sendStandupNotificationOnce`'s
      // ledger while still letting a *different* status change to the same task
      // later in the pass send its own N11, which RUN-11 requires.
      if (body.onBehalfOf && String(body.onBehalfOf) !== userId) {
        await notifyStatusChangedOnBehalf({
          standupId,
          projectId: String(projectId),
          organizationId,
          assigneeId: String(body.onBehalfOf),
          taskId: String(task._id),
          newStatus: String(body.status ?? task.status),
          taskKey: task.displayId
        }).catch(() => undefined)
      }
    }

    const updated = await Standup.findOneAndUpdate(
      { _id: standupId },
      { $inc: { version: 1 } },
      { new: true, projection: { version: 1 } }
    ).lean()

    return ok({
      standupId,
      standupVersion: (updated as any)?.version ?? current,
      panel: await loadYesterdayPanel(standupId)
    })
  }
)
