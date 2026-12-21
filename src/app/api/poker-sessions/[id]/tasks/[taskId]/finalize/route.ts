/**
 * Setting the agreed estimate, or opening a revote (spec §17.4, PLN-11 to PLN-13).
 *
 *   POST /api/poker-sessions/:id/tasks/:taskId/finalize   { finalValue }
 *   POST /api/poker-sessions/:id/tasks/:taskId/finalize   { revote: true }
 *
 * A revote is the same endpoint because it is the same decision point: having
 * seen the spread, the facilitator either sets a number or sends it round
 * again. Splitting them would put the two halves of one choice in two places.
 */
import mongoose from 'mongoose'

import { PokerSession, PokerVote } from '@/models/PokerSession'
import { Task } from '@/models/Task'
import { Permission } from '@/lib/permissions/permission-definitions'
import { broadcastUserEvent } from '@/lib/notification-broadcaster'
import { broadcastPokerChange, closePokerSession } from '@/lib/poker-broadcaster'
import { recordAudit } from '@/lib/standup/audit'
import { StandupError } from '@/lib/standup/errors'
import { deriveEstimateMinutes } from '@/lib/standup/estimates'
import { isUnestimated } from '@/lib/standup/late-addition'
import { settleLateAdditionRound } from '@/lib/standup/poker-closure'
import { finalizeVote } from '@/lib/standup/poker'
import { ok, readJson, withPokerPermission } from '@/lib/standup/route-helpers'

interface FinalizeBody {
  finalValue?: number
  revote?: boolean
}

export const POST = withPokerPermission(
  { permission: Permission.SPRINT_UPDATE },
  async (request, { pokerSession, params, organizationId, projectId, userId }) => {
    const taskId = params.taskId
    const body = await readJson<FinalizeBody>(request)

    if (pokerSession.facilitator.toString() !== userId) {
      throw new StandupError(
        'FORBIDDEN',
        'Only the facilitator can set the final estimate.'
      )
    }

    const entry = pokerSession.queue.find((item: any) => item.task.toString() === taskId)
    if (!entry) {
      throw new StandupError('NOT_FOUND', 'That task is not in this poker session.', { taskId })
    }

    const round = Math.max(1, entry.roundCount || 1)

    // --- Revote: a new round, leaving the previous one intact (PLN-12) -------
    if (body.revote) {
      if (!pokerSession.allowRevote) {
        throw new StandupError('VALIDATION_FAILED', 'This session does not allow revotes.')
      }
      entry.roundCount = round + 1
      entry.status = 'voting'
      entry.revealedAt = undefined
      await pokerSession.save()

      broadcastPokerChange(pokerSession._id.toString(), {
        reason: 'revote',
        taskId,
        round: entry.roundCount
      })

      return ok({ round: entry.roundCount, status: 'voting' })
    }

    // --- Finalize -----------------------------------------------------------
    const lateAdditionReason: string | undefined = pokerSession.lateAdditionReason || undefined

    const task = await Task.findById(taskId)
    if (!task) {
      // A late-addition round would otherwise wait for this task forever.
      if (lateAdditionReason) await dropFromLateAdditionRound(pokerSession, taskId, null)
      throw new StandupError('NOT_FOUND', 'That task no longer exists.', { taskId })
    }

    // DAT-6 — a frozen estimate is never overwritten, even by the facilitator.
    if (task.estimateLockedAt) {
      throw new StandupError(
        'ESTIMATE_IMMUTABLE',
        'The original estimate cannot be changed after planning. Revise the remaining estimate instead.',
        { taskId }
      )
    }

    // A late-addition round only ever estimates tasks nobody has estimated. A
    // manual estimate may have landed since the session opened; poker must not
    // overwrite it — that task goes through the revision path. The task also
    // leaves the round, which closes once nothing is left to vote on; refusing
    // alone left it open, inviting its voters, for the rest of the sprint.
    if (lateAdditionReason && !isUnestimated(task)) {
      await dropFromLateAdditionRound(pokerSession, taskId, task)
      throw new StandupError(
        'ESTIMATE_IMMUTABLE',
        'This task has been estimated since the round opened. Revise the remaining estimate instead.',
        { taskId }
      )
    }

    const votes = await PokerVote.find({ pokerSession: pokerSession._id, task: taskId, round })
      .select('voter card')
      .lean()

    const result = finalizeVote({
      deckType: pokerSession.deckType,
      rule: pokerSession.consensusRule,
      votes: (votes as any[]).map((vote) => ({
        voterId: vote.voter.toString(),
        card: vote.card
      })),
      finalValue: body.finalValue as number,
      roundCount: round
    })

    const minutes = deriveEstimateMinutes({
      value: result.finalValue,
      unit: pokerSession.estimationUnit,
      pointsToHours: pokerSession.pointsToHours
    })

    const before = {
      originalEstimateMinutes: task.originalEstimateMinutes,
      estimateMethod: task.estimateMethod
    }

    task.originalEstimateMinutes = minutes
    task.remainingEstimateMinutes = minutes
    task.estimateUnit = pokerSession.estimationUnit
    task.estimateValue = result.finalValue
    task.estimateMethod = 'poker'
    task.pokerSession = pokerSession._id
    task.consensusReached = result.consensusReached
    task.estimatedAt = new Date()
    task.estimatedBy = new mongoose.Types.ObjectId(userId)
    // The sprint is already past the point where DAT-6 applies, so a late
    // addition is frozen in the same write as its estimate.
    if (lateAdditionReason) task.estimateLockedAt = new Date()
    await task.save()

    entry.status = 'estimated'
    entry.finalValue = result.finalValue
    entry.consensusReached = result.consensusReached
    entry.voteSpread = result.voteSpread ?? undefined
    entry.estimatedAt = new Date()
    entry.estimatedBy = new mongoose.Types.ObjectId(userId)

    // Move to the next unestimated task so the facilitator is not clicking
    // through the queue by hand.
    const next = pokerSession.queue.find((item: any) => item.status !== 'estimated')
    pokerSession.currentTask = next?.task
    if (!next) {
      pokerSession.status = 'completed'
      pokerSession.completedAt = new Date()
    }
    await pokerSession.save()

    await recordAudit({
      actor: { type: 'user', userId },
      organizationId,
      projectId,
      action: 'task_estimated',
      entityType: 'task',
      entityId: taskId,
      entityName: task.displayId,
      before,
      after: {
        originalEstimateMinutes: minutes,
        estimateMethod: 'poker',
        consensusReached: result.consensusReached
      },
      context: {
        voteSpread: result.voteSpread,
        roundCount: round,
        ...(lateAdditionReason ? { lateAddition: true, reason: lateAdditionReason } : {})
      }
    })

    const sessionId = pokerSession._id.toString()
    broadcastPokerChange(sessionId, { reason: 'estimated', taskId, round })

    if (pokerSession.status === 'completed') {
      // Planning is over: end the session streams and take the invite popup /
      // Join button away from everyone who was sent them.
      closePokerSession(sessionId)
      broadcastUserEvent(
        (pokerSession.participants ?? []).map((participant: any) => participant.toString()),
        'poker_closed',
        { sessionId, sprintId: pokerSession.sprint?.toString() }
      )
    }

    return ok({
      taskId,
      finalValue: result.finalValue,
      originalEstimateMinutes: minutes,
      consensusReached: result.consensusReached,
      voteSpread: result.voteSpread,
      nextTaskId: next?.task?.toString() ?? null,
      sessionStatus: pokerSession.status
    })
  }
)

/**
 * Settles this round as if only `taskId` had changed: entries for other tasks
 * are treated as still votable, so this never reads the rest of the queue.
 */
async function dropFromLateAdditionRound(pokerSession: any, taskId: string, task: any) {
  const tasksById = new Map<string, any>()
  for (const entry of pokerSession.queue ?? []) tasksById.set(String(entry.task), {})
  if (task) tasksById.set(taskId, task)
  else tasksById.delete(taskId)
  await settleLateAdditionRound(pokerSession, tasksById)
}
