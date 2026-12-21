/**
 * When a planning-poker round can still run, and ending the ones that cannot.
 *
 * Finalize closes a round when its last task is estimated, and that used to be
 * the only way a round ever closed. A sprint that was deleted, completed or
 * cancelled, or whose planning completed (which freezes every estimate the
 * round could have set), left its open rounds `open` forever, so their voters
 * were invited to them on every page load.
 *
 * `isPokerRoundLive` is the read-side rule; `open-for-me` applies it so rounds
 * already orphaned in a database stop being offered. `abandonOpenPokerSessions`
 * is the write side, called wherever a sprint stops being able to use a round.
 */
import { broadcastUserEvent } from '@/lib/notification-broadcaster'
import { broadcastPokerChange, closePokerSession } from '@/lib/poker-broadcaster'
import { PokerSession } from '@/models/PokerSession'
import { Task } from '@/models/Task'

import { isPastPlanning, isUnestimated } from './late-addition'
import { TERMINAL_SPRINT_STATES, type SprintState } from './sprint-states'

/**
 * Whether a round on a sprint in this state can still be voted to the end.
 *
 * - No sprint (deleted) or a finished one: nothing is left to estimate.
 * - A planning round needs the sprint still in planning. Once planning
 *   completes every estimate in the sprint is frozen, so finalize refuses all
 *   of its tasks.
 * - A late-addition round is opened on a sprint already past planning and is
 *   live only while it stays there.
 */
export function isPokerRoundLive(
  sprintStatus: string | null | undefined,
  lateAddition: boolean
): boolean {
  if (!sprintStatus) return false
  if (TERMINAL_SPRINT_STATES.includes(sprintStatus as SprintState)) return false
  return lateAddition ? isPastPlanning(sprintStatus) : !isPastPlanning(sprintStatus)
}

export interface AbandonPokerSessionsOptions {
  /** Leave late-addition rounds open (the legacy start needs only planning rounds closed). */
  planningRoundsOnly?: boolean
}

/**
 * Marks a sprint's open rounds `abandoned`, ends their live streams and takes
 * the invite popup and Join button away from their voters. Abandoned rather
 * than completed: the rounds did not finish. Estimates a round already
 * finalized stay on their tasks.
 *
 * Returns how many rounds were closed. Callers run it after their own write
 * and treat a failure as non-fatal: an unclosed round is already hidden by
 * `isPokerRoundLive`, so it must never undo the sprint change that triggered it.
 */
export async function abandonOpenPokerSessions(
  sprintId: string,
  options: AbandonPokerSessionsOptions = {}
): Promise<number> {
  const filter: Record<string, unknown> = { sprint: sprintId, status: 'open' }
  if (options.planningRoundsOnly) filter.lateAdditionReason = { $in: [null, ''] }

  const sessions = (await PokerSession.find(filter).select('_id participants').lean()) as any[]
  if (sessions.length === 0) return 0

  await PokerSession.updateMany(
    { _id: { $in: sessions.map((session) => session._id) }, status: 'open' },
    { $set: { status: 'abandoned' } }
  )

  for (const session of sessions) {
    const sessionId = session._id.toString()
    closePokerSession(sessionId)
    broadcastUserEvent(
      (session.participants ?? []).map((participant: any) => participant.toString()),
      'poker_closed',
      { sessionId, sprintId }
    )
  }

  return sessions.length
}

/**
 * {@link abandonOpenPokerSessions} for callers whose own write has already
 * happened: a failure is logged, never thrown, so it cannot fail a sprint
 * change the user asked for. `where` names the caller in the log.
 */
export async function abandonOpenPokerSessionsQuietly(
  sprintId: string,
  where: string,
  options: AbandonPokerSessionsOptions = {}
): Promise<void> {
  try {
    await abandonOpenPokerSessions(sprintId, options)
  } catch (error) {
    console.error(`[${where}] Failed to close open poker sessions`, { sprintId, error })
  }
}

/* -------------------------------------------------------------------------- */
/* Late-addition rounds whose tasks were estimated some other way             */
/* -------------------------------------------------------------------------- */

interface EstimateFields {
  originalEstimateMinutes?: number | null
  estimatedHours?: number | null
  estimateLockedAt?: Date | string | null
}

/**
 * Whether a late-addition queue entry can still be voted to the end.
 *
 * Finalize refuses a late-addition task that is no longer unestimated, so an
 * entry whose task was estimated by hand (or deleted) after the round opened
 * can never become `estimated`. Left in the queue it held the round open for
 * the rest of the sprint, and its voters were invited on every page load.
 */
export function isLateAdditionEntryVotable(
  entry: { status?: string },
  task: EstimateFields | null | undefined
): boolean {
  return entry.status !== 'estimated' && !!task && isUnestimated(task)
}

/**
 * Whether an open late-addition round still has a task left to vote on.
 * `tasksById` must hold every task the queue names that still exists.
 */
export function lateAdditionRoundHasWork(
  queue: Array<{ task?: unknown; status?: string }> | undefined,
  tasksById: Map<string, EstimateFields>
): boolean {
  return (queue ?? []).some((entry) =>
    isLateAdditionEntryVotable(entry, tasksById.get(String(entry.task)))
  )
}

/**
 * Takes entries that can no longer be voted on out of one open late-addition
 * round, and closes the round when none are left: `completed` when it
 * estimated something, `abandoned` when it estimated nothing. Saves the round
 * and tells whoever is watching. Returns whether anything changed.
 *
 * Entries already `estimated` stay: they are the round's record of what it
 * did. A planning round is never touched; during planning a task estimated by
 * hand can still be finalized over.
 */
export async function settleLateAdditionRound(
  session: any,
  tasksById: Map<string, EstimateFields>
): Promise<boolean> {
  if (!session?.lateAdditionReason || session.status !== 'open') return false

  const queue: any[] = session.queue ?? []
  const keep = queue.filter(
    (entry) =>
      entry.status === 'estimated' ||
      isLateAdditionEntryVotable(entry, tasksById.get(String(entry.task)))
  )
  if (keep.length === queue.length) return false

  session.queue = keep
  const next = keep.find((entry) => entry.status !== 'estimated')
  if (
    !session.currentTask ||
    !keep.some(
      (entry) => entry.status !== 'estimated' && String(entry.task) === String(session.currentTask)
    )
  ) {
    session.currentTask = next?.task
  }

  if (!next) {
    const estimatedAny = keep.length > 0
    session.status = estimatedAny ? 'completed' : 'abandoned'
    if (estimatedAny) session.completedAt = new Date()
  }

  await session.save()

  const sessionId = session._id.toString()
  if (session.status === 'open') {
    broadcastPokerChange(sessionId, { reason: 'removed' })
  } else {
    closePokerSession(sessionId)
    broadcastUserEvent(
      (session.participants ?? []).map((participant: any) => participant.toString()),
      'poker_closed',
      { sessionId, sprintId: session.sprint?.toString() }
    )
  }
  return true
}

/**
 * Runs {@link settleLateAdditionRound} on every open late-addition round that
 * queues one of these tasks. Called after a task is estimated outside poker or
 * deleted. Never throws: the estimate the user asked for has already been
 * saved, and a round left behind is still hidden from the invite list by
 * {@link lateAdditionRoundHasWork}.
 */
export async function settleLateAdditionRoundsForTasks(
  taskIds: string[],
  where: string
): Promise<void> {
  if (taskIds.length === 0) return
  try {
    const sessions = (await PokerSession.find({
      status: 'open',
      lateAdditionReason: { $nin: [null, ''] },
      'queue.task': { $in: taskIds }
    })) as any[]
    if (sessions.length === 0) return

    const queuedIds = new Set<string>()
    for (const session of sessions) {
      for (const entry of session.queue ?? []) queuedIds.add(String(entry.task))
    }
    const tasks = (await Task.find({ _id: { $in: Array.from(queuedIds) } })
      .select('originalEstimateMinutes estimatedHours estimateLockedAt')
      .lean()) as any[]
    const tasksById = new Map(tasks.map((task) => [task._id.toString(), task]))

    for (const session of sessions) {
      await settleLateAdditionRound(session, tasksById)
    }
  } catch (error) {
    console.error(`[${where}] Failed to settle late-addition poker rounds`, { taskIds, error })
  }
}
