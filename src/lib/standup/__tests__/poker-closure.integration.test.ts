/**
 * Ending the poker rounds of a sprint that can no longer use them.
 *
 * Only finalize used to close a round, and only when its last task was
 * estimated. Deleting, completing or cancelling the sprint, or completing
 * planning, left every open round `open` forever, so `open-for-me` kept
 * inviting voters to estimate a sprint that was gone or finished.
 */
import mongoose from 'mongoose'

import { PokerSession } from '@/models/PokerSession'
import { Task } from '@/models/Task'

import {
  abandonOpenPokerSessions,
  abandonOpenPokerSessionsQuietly,
  isPokerRoundLive,
  settleLateAdditionRoundsForTasks
} from '../poker-closure'
import { anyId, ids, useMongo } from './helpers/mongo'

const closePokerSession = jest.fn()
const broadcastPokerChange = jest.fn()
const broadcastUserEvent = jest.fn()

jest.mock('@/lib/poker-broadcaster', () => ({
  closePokerSession: (...args: unknown[]) => closePokerSession(...args),
  broadcastPokerChange: (...args: unknown[]) => broadcastPokerChange(...args)
}))
jest.mock('@/lib/notification-broadcaster', () => ({
  broadcastUserEvent: (...args: unknown[]) => broadcastUserEvent(...args)
}))

function seedSession(overrides: Record<string, unknown> = {}) {
  return PokerSession.create({
    organization: ids.organization,
    project: ids.project,
    sprint: ids.sprint,
    facilitator: ids.user,
    createdBy: ids.user,
    participants: [ids.member, ids.otherMember],
    queue: [{ task: anyId(), status: 'pending' }],
    ...overrides
  })
}

const statusOf = async (id: mongoose.Types.ObjectId) =>
  ((await PokerSession.findById(id).lean()) as any).status

describe('isPokerRoundLive', () => {
  it('is false once the sprint no longer exists', () => {
    expect(isPokerRoundLive(null, false)).toBe(false)
    expect(isPokerRoundLive(undefined, true)).toBe(false)
  })

  it.each(['completed', 'cancelled'])('is false for any round on a %s sprint', (status) => {
    expect(isPokerRoundLive(status, false)).toBe(false)
    expect(isPokerRoundLive(status, true)).toBe(false)
  })

  it('keeps a planning round live only while the sprint is still being planned', () => {
    expect(isPokerRoundLive('draft', false)).toBe(true)
    expect(isPokerRoundLive('planning', false)).toBe(true)
    // Completing planning froze every estimate, so the round can never finish.
    expect(isPokerRoundLive('planned', false)).toBe(false)
    expect(isPokerRoundLive('active', false)).toBe(false)
  })

  it('keeps a late-addition round live only while the sprint is past planning', () => {
    expect(isPokerRoundLive('planned', true)).toBe(true)
    expect(isPokerRoundLive('active', true)).toBe(true)
    expect(isPokerRoundLive('planning', true)).toBe(false)
  })
})

describe('abandonOpenPokerSessions', () => {
  useMongo()

  beforeEach(() => {
    closePokerSession.mockClear()
    broadcastUserEvent.mockClear()
  })

  it("abandons the sprint's open rounds and tells their voters", async () => {
    const planningRound = await seedSession()
    const lateRound = await seedSession({ lateAdditionReason: 'Added after planning' })

    const closed = await abandonOpenPokerSessions(String(ids.sprint))

    expect(closed).toBe(2)
    expect(await statusOf(planningRound._id)).toBe('abandoned')
    expect(await statusOf(lateRound._id)).toBe('abandoned')
    expect(closePokerSession).toHaveBeenCalledWith(String(planningRound._id))
    expect(closePokerSession).toHaveBeenCalledWith(String(lateRound._id))
    expect(broadcastUserEvent).toHaveBeenCalledWith(
      [String(ids.member), String(ids.otherMember)],
      'poker_closed',
      { sessionId: String(planningRound._id), sprintId: String(ids.sprint) }
    )
  })

  it('leaves finished rounds and other sprints alone', async () => {
    const finished = await seedSession({ status: 'completed' })
    const otherSprint = await seedSession({ sprint: ids.otherSprint })

    expect(await abandonOpenPokerSessions(String(ids.sprint))).toBe(0)

    expect(await statusOf(finished._id)).toBe('completed')
    expect(await statusOf(otherSprint._id)).toBe('open')
    expect(broadcastUserEvent).not.toHaveBeenCalled()
  })

  it('the quiet form logs a failure instead of throwing', async () => {
    const find = jest.spyOn(PokerSession, 'find').mockImplementationOnce(() => {
      throw new Error('connection reset')
    })
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)

    await expect(
      abandonOpenPokerSessionsQuietly(String(ids.sprint), 'Sprint Delete')
    ).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledWith(
      '[Sprint Delete] Failed to close open poker sessions',
      expect.objectContaining({ sprintId: String(ids.sprint) })
    )

    find.mockRestore()
    error.mockRestore()
  })

  it('can spare late-addition rounds', async () => {
    const planningRound = await seedSession()
    const lateRound = await seedSession({ lateAdditionReason: 'Added after planning' })

    expect(await abandonOpenPokerSessions(String(ids.sprint), { planningRoundsOnly: true })).toBe(1)

    expect(await statusOf(planningRound._id)).toBe('abandoned')
    expect(await statusOf(lateRound._id)).toBe('open')
  })
})

describe('settleLateAdditionRoundsForTasks', () => {
  useMongo()

  const reason = 'Pulled in mid-sprint'

  beforeEach(() => {
    closePokerSession.mockClear()
    broadcastPokerChange.mockClear()
    broadcastUserEvent.mockClear()
  })

  let nextTaskNumber = 1

  async function seedTask(fields: Record<string, unknown> = {}) {
    const { insertedId } = await Task.collection.insertOne({ title: 'Late task', taskNumber: nextTaskNumber++, ...fields })
    return insertedId
  }

  const estimateByHand = (id: mongoose.Types.ObjectId) =>
    Task.collection.updateOne(
      { _id: id },
      { $set: { originalEstimateMinutes: 180, estimateLockedAt: new Date() } }
    )

  const sessionOf = async (id: mongoose.Types.ObjectId) =>
    (await PokerSession.findById(id).lean()) as any

  it('takes a task estimated by hand out of the round and moves on to the next one', async () => {
    const first = await seedTask()
    const second = await seedTask()
    const round = await seedSession({
      lateAdditionReason: reason,
      currentTask: first,
      queue: [
        { task: first, status: 'voting' },
        { task: second, status: 'pending' }
      ]
    })

    await estimateByHand(first)
    await settleLateAdditionRoundsForTasks([first.toString()], 'test')

    const after = await sessionOf(round._id)
    expect(after.status).toBe('open')
    expect(after.queue.map((entry: any) => entry.task.toString())).toEqual([second.toString()])
    expect(after.currentTask.toString()).toBe(second.toString())
    expect(broadcastPokerChange).toHaveBeenCalledWith(round._id.toString(), { reason: 'removed' })
    expect(broadcastUserEvent).not.toHaveBeenCalled()
  })

  it('abandons a round that has nothing left and estimated nothing, and tells its voters', async () => {
    const only = await seedTask()
    const round = await seedSession({
      lateAdditionReason: reason,
      currentTask: only,
      queue: [{ task: only, status: 'revealed' }]
    })

    await estimateByHand(only)
    await settleLateAdditionRoundsForTasks([only.toString()], 'test')

    expect((await sessionOf(round._id)).status).toBe('abandoned')
    expect(closePokerSession).toHaveBeenCalledWith(round._id.toString())
    expect(broadcastUserEvent).toHaveBeenCalledWith(
      [ids.member.toString(), ids.otherMember.toString()],
      'poker_closed',
      { sessionId: round._id.toString(), sprintId: ids.sprint.toString() }
    )
  })

  it('completes a round whose other tasks were already estimated through poker', async () => {
    const voted = await seedTask({ originalEstimateMinutes: 240, estimateLockedAt: new Date() })
    const manual = await seedTask()
    const round = await seedSession({
      lateAdditionReason: reason,
      currentTask: manual,
      queue: [
        { task: voted, status: 'estimated', finalValue: 4 },
        { task: manual, status: 'pending' }
      ]
    })

    await estimateByHand(manual)
    await settleLateAdditionRoundsForTasks([manual.toString()], 'test')

    const after = await sessionOf(round._id)
    expect(after.status).toBe('completed')
    expect(after.completedAt).toBeInstanceOf(Date)
    expect(after.queue).toHaveLength(1)
  })

  it('closes a round whose only task was deleted', async () => {
    const gone = anyId()
    const round = await seedSession({
      lateAdditionReason: reason,
      queue: [{ task: gone, status: 'pending' }]
    })

    await settleLateAdditionRoundsForTasks([gone.toString()], 'test')

    expect((await sessionOf(round._id)).status).toBe('abandoned')
  })

  it('leaves a round alone while the task is still unestimated', async () => {
    const task = await seedTask()
    const round = await seedSession({
      lateAdditionReason: reason,
      queue: [{ task, status: 'pending' }]
    })

    await settleLateAdditionRoundsForTasks([task.toString()], 'test')

    expect((await sessionOf(round._id)).queue).toHaveLength(1)
    expect(broadcastPokerChange).not.toHaveBeenCalled()
  })

  it('never touches a planning round, where a hand estimate can still be finalized over', async () => {
    const task = await seedTask()
    const round = await seedSession({ queue: [{ task, status: 'pending' }] })

    await estimateByHand(task)
    await settleLateAdditionRoundsForTasks([task.toString()], 'test')

    const after = await sessionOf(round._id)
    expect(after.status).toBe('open')
    expect(after.queue).toHaveLength(1)
  })

  it('logs instead of throwing when the database fails', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    const find = jest.spyOn(PokerSession, 'find').mockImplementationOnce(() => {
      throw new Error('connection reset')
    })

    await expect(settleLateAdditionRoundsForTasks(['x'], 'Task Estimate')).resolves.toBeUndefined()
    expect(error).toHaveBeenCalledWith(
      '[Task Estimate] Failed to settle late-addition poker rounds',
      expect.anything()
    )
    find.mockRestore()
    error.mockRestore()
  })
})
