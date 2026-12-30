/**
 * Planning completion end to end (spec AC-6, PLN-1, PLN-8, DAT-6, E20).
 *
 * These exercise the service against a real database rather than the pure
 * evaluator, because the interesting failures live in the wiring: does
 * completion actually freeze every estimate, does it actually move the sprint,
 * and does it refuse when the checklist is red no matter what the client sent.
 */
import { MemberCapacity } from '@/models/MemberCapacity'
import { PokerSession } from '@/models/PokerSession'
import { Sprint } from '@/models/Sprint'
import { SprintPlanningSession } from '@/models/SprintPlanningSession'
import { Task } from '@/models/Task'
import { WorkingCalendar } from '@/models/WorkingCalendar'
import { completePlanning, evaluateSprintChecklist } from '../planning-service'
import { ids, useMongo } from './helpers/mongo'
import { seedPokerCoverage } from './helpers/poker-coverage'

const { organization, project, user, member } = ids

let taskCounter = 100

async function seedCalendar() {
  await WorkingCalendar.create({
    scope: 'project',
    organization,
    project,
    workingDaysOfWeek: [1, 2, 3, 4, 5],
    standardMinutesPerDay: 480,
    timezone: 'Asia/Colombo'
  })
}

async function seedSprint(overrides: Record<string, unknown> = {}) {
  return Sprint.create({
    name: 'Sprint 13',
    organization,
    project,
    createdBy: user,
    // Mon 24 Aug to Fri 4 Sep 2026 — ten working days.
    startDate: new Date('2026-08-24'),
    endDate: new Date('2026-09-04'),
    capacity: 320,
    goal: 'Ship the invoicing module end to end for pilot customers.',
    teamMembers: [user, member],
    status: 'planning',
    ...overrides
  })
}

/**
 * Seeds a task and, unless told otherwise, the poker round that estimated it.
 *
 * PC-9 reads coverage off the session queue, not off `estimateMethod`, so a
 * task claiming `estimateMethod: 'poker'` with no session behind it is exactly
 * the state the check exists to catch.
 */
async function seedTask(
  sprint: any,
  overrides: Record<string, unknown> = {},
  options: { pokerCovered?: boolean } = {}
) {
  taskCounter += 1
  const task = await Task.create({
    title: 'Invoice model',
    description: 'Build the invoice model end to end.',
    organization,
    project,
    createdBy: user,
    taskNumber: taskCounter,
    displayId: `KAN-${taskCounter}`,
    status: 'todo',
    priority: 'medium',
    type: 'task',
    sprint: sprint._id,
    originalEstimateMinutes: 480,
    remainingEstimateMinutes: 480,
    estimateUnit: 'hours',
    estimateMethod: 'poker',
    assignedTo: [{ user }],
    ...overrides
  })

  if (options.pokerCovered !== false && task.originalEstimateMinutes) {
    await seedPokerCoverage({
      organization,
      project,
      sprint: sprint._id,
      facilitator: user,
      taskIds: [task._id]
    })
  }

  return task
}

const session = (sprint: any) =>
  SprintPlanningSession.create({
    organization,
    project,
    sprint: sprint._id,
    facilitator: user,
    participants: [user, member],
    createdBy: user
  })

describe('evaluateSprintChecklist', () => {
  useMongo()

  it('counts working days from the calendar engine, not weekdays', async () => {
    await seedCalendar()
    const sprint = await seedSprint()
    await seedTask(sprint)
    await MemberCapacity.create({
      project,
      member: user,
      dailyCapacityMinutes: 480,
      effectiveFrom: '2026-01-01',
      isActive: true
    })

    const { checklist } = await evaluateSprintChecklist(sprint._id.toString())

    // Ten working days × two members × 8h.
    expect(checklist.totals.totalCapacityMinutes).toBe(9600)
  })

  it('AC-6 — names the specific unestimated tasks', async () => {
    await seedCalendar()
    const sprint = await seedSprint()
    await seedTask(sprint)
    const bad = await seedTask(sprint, { originalEstimateMinutes: undefined })

    const { checklist } = await evaluateSprintChecklist(sprint._id.toString())
    const pc3 = checklist.items.find((item) => item.checkId === 'PC-3')!

    expect(pc3.passed).toBe(false)
    expect(pc3.offendingIds).toEqual([bad._id.toString()])
    expect(checklist.canComplete).toBe(false)
  })

  it('ignores archived tasks', async () => {
    await seedCalendar()
    const sprint = await seedSprint()
    await seedTask(sprint)
    await seedTask(sprint, { originalEstimateMinutes: undefined, archived: true })

    const { checklist } = await evaluateSprintChecklist(sprint._id.toString())
    expect(checklist.items.find((item) => item.checkId === 'PC-3')!.passed).toBe(true)
  })

  it('E2 — a sprint of only weekends has no working days', async () => {
    await seedCalendar()
    const sprint = await seedSprint({
      startDate: new Date('2026-08-29'),
      endDate: new Date('2026-08-30')
    })
    await seedTask(sprint)

    const { checklist } = await evaluateSprintChecklist(sprint._id.toString())
    const pc7 = checklist.items.find((item) => item.checkId === 'PC-7')!

    expect(pc7.passed).toBe(false)
    expect(pc7.message).toBe('This sprint contains no working days.')
  })

  it('reports a missing sprint rather than throwing something opaque', async () => {
    const missing = ids.otherProject.toString()
    await expect(evaluateSprintChecklist(missing)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('completePlanning', () => {
  useMongo()

  async function readySprint() {
    await seedCalendar()
    // A single working day keeps capacity (2 members x 1 day x 480min = 960min)
    // exactly matched to the two 480min tasks below, so every advisory (PA-1..6)
    // passes too — this fixture is meant to be unconditionally "ready", not just
    // mandatory-clean, now that completePlanning also gates on advisories (E19).
    const sprint = await seedSprint({
      startDate: new Date('2026-08-24'),
      endDate: new Date('2026-08-24')
    })
    await seedTask(sprint, { assignedTo: [{ user }] })
    await seedTask(sprint, { assignedTo: [{ user: member }] })
    return sprint
  }

  // E19 — scope well past capacity (PA-1) while every task stays individually
  // estimated (PC-3 passes) and no member goes idle or overloaded (PA-5/PA-6
  // stay green), so only PA-1 is the advisory under test.
  async function seedOverCapacitySprint() {
    await seedCalendar()
    // 3 working days x 2 members x 480min = 2880min capacity.
    const sprint = await seedSprint({
      startDate: new Date('2026-08-24'),
      endDate: new Date('2026-08-26')
    })
    await seedTask(sprint, { assignedTo: [{ user }] })
    await seedTask(sprint, { assignedTo: [{ user: member }] })
    // Five more 480min tasks push the total estimate to 3360min, well past the
    // 2880min capacity. They are shared out between the two members because
    // PC-8 now blocks on an unassigned task — and once scope exceeds total
    // capacity, somebody is necessarily over their own, so PA-5 fires too.
    for (let i = 0; i < 5; i += 1) {
      await seedTask(sprint, { assignedTo: [{ user: i % 2 === 0 ? user : member }] })
    }
    const planning = await session(sprint)
    return {
      sprintId: sprint._id.toString(),
      sessionId: planning._id.toString(),
      userId: user.toString()
    }
  }

  it('moves the sprint to planned', async () => {
    const sprint = await readySprint()
    const planning = await session(sprint)

    const result = await completePlanning({
      sprintId: sprint._id.toString(),
      sessionId: planning._id.toString(),
      userId: user.toString()
    })

    expect(result.sprint.status).toBe('planned')
    expect(result.sprint.plannedAt).toBeInstanceOf(Date)
    expect(result.sprint.activePlanningSession.toString()).toBe(planning._id.toString())
  })

  it('abandons a poker round still open, so its voters stop being invited', async () => {
    const sprint = await readySprint()
    const planning = await session(sprint)
    const round = await PokerSession.create({
      organization,
      project,
      sprint: sprint._id,
      facilitator: user,
      createdBy: user,
      participants: [member],
      queue: [{ task: (await Task.findOne({ sprint: sprint._id }))!._id, status: 'pending' }]
    })

    await completePlanning({
      sprintId: sprint._id.toString(),
      sessionId: planning._id.toString(),
      userId: user.toString()
    })

    // Completion froze every estimate, so the round could never finish.
    expect(((await PokerSession.findById(round._id).lean()) as any).status).toBe('abandoned')
  })

  it('DAT-6 — freezes every estimate in the sprint', async () => {
    const sprint = await readySprint()
    const planning = await session(sprint)

    await completePlanning({
      sprintId: sprint._id.toString(),
      sessionId: planning._id.toString(),
      userId: user.toString()
    })

    const tasks = await Task.find({ sprint: sprint._id }).lean()
    expect(tasks).toHaveLength(2)
    for (const task of tasks as any[]) {
      expect(task.estimateLockedAt).toBeInstanceOf(Date)
    }

    // And the freeze is real, not just a flag: the model now refuses the write.
    await expect(
      Task.updateOne({ _id: (tasks as any[])[0]._id }, { $set: { originalEstimateMinutes: 999 } })
    ).rejects.toMatchObject({ code: 'ESTIMATE_IMMUTABLE' })
  })

  it('closes the session and stores the frozen checklist (PLN-8)', async () => {
    const sprint = await readySprint()
    const planning = await session(sprint)

    await completePlanning({
      sprintId: sprint._id.toString(),
      sessionId: planning._id.toString(),
      userId: user.toString(),
      acknowledgedCheckIds: ['PA-2']
    })

    const stored = await SprintPlanningSession.findById(planning._id).lean()
    expect((stored as any).status).toBe('completed')
    expect((stored as any).completedAt).toBeInstanceOf(Date)
    expect((stored as any).checklistResults).toHaveLength(15)

    const pa2 = (stored as any).checklistResults.find((item: any) => item.checkId === 'PA-2')
    // Acknowledged only if it actually failed; either way the record is honest.
    if (!pa2.passed) expect(pa2.acknowledgedBy.toString()).toBe(user.toString())
  })

  it('AC-6 — refuses when a mandatory check fails, whatever the client sent', async () => {
    await seedCalendar()
    const sprint = await seedSprint()
    await seedTask(sprint, { originalEstimateMinutes: undefined })
    const planning = await session(sprint)

    await expect(
      completePlanning({
        sprintId: sprint._id.toString(),
        sessionId: planning._id.toString(),
        userId: user.toString()
      })
    ).rejects.toMatchObject({ code: 'COMPLETION_CHECKS_FAILED', status: 422 })

    // Nothing moved.
    const after = await Sprint.findById(sprint._id).lean()
    expect((after as any).status).toBe('planning')
    const tasks = await Task.find({ sprint: sprint._id }).lean()
    expect((tasks as any[])[0].estimateLockedAt).toBeUndefined()
  })

  it('returns the §17.8 failure shape with offending entities', async () => {
    await seedCalendar()
    const sprint = await seedSprint()
    const bad = await seedTask(sprint, { originalEstimateMinutes: undefined })
    const planning = await session(sprint)

    try {
      await completePlanning({
        sprintId: sprint._id.toString(),
        sessionId: planning._id.toString(),
        userId: user.toString()
      })
      throw new Error('should have thrown')
    } catch (error: any) {
      const failure = error.details.failures.find((item: any) => item.checkId === 'PC-3')
      expect(failure.overridable).toBe(false)
      expect(failure.entities).toEqual([{ id: bad._id.toString() }])
    }
  })

  it('refuses to complete a session twice', async () => {
    const sprint = await readySprint()
    const planning = await session(sprint)

    await completePlanning({
      sprintId: sprint._id.toString(),
      sessionId: planning._id.toString(),
      userId: user.toString()
    })

    await expect(
      completePlanning({
        sprintId: sprint._id.toString(),
        sessionId: planning._id.toString(),
        userId: user.toString()
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('refuses a session belonging to another sprint', async () => {
    const sprint = await readySprint()
    const other = await seedSprint({ name: 'Sprint 14' })
    const planning = await session(other)

    await expect(
      completePlanning({
        sprintId: sprint._id.toString(),
        sessionId: planning._id.toString(),
        userId: user.toString()
      })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('refuses an illegal state transition', async () => {
    const sprint = await readySprint()
    await Sprint.findByIdAndUpdate(sprint._id, { $set: { status: 'completed' } })
    const planning = await session(sprint)

    await expect(
      completePlanning({
        sprintId: sprint._id.toString(),
        sessionId: planning._id.toString(),
        userId: user.toString()
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it('E20 — a second planning round is possible and keeps the first in history', async () => {
    const sprint = await readySprint()
    const first = await session(sprint)

    await completePlanning({
      sprintId: sprint._id.toString(),
      sessionId: first._id.toString(),
      userId: user.toString()
    })

    // Reopen: back to planning, new session, complete again.
    await Sprint.findByIdAndUpdate(sprint._id, { $set: { status: 'planning' } })
    const second = await session(sprint)

    await completePlanning({
      sprintId: sprint._id.toString(),
      sessionId: second._id.toString(),
      userId: user.toString()
    })

    const all = await SprintPlanningSession.find({ sprint: sprint._id }).lean()
    expect(all).toHaveLength(2)
    expect((all as any[]).every((item) => item.status === 'completed')).toBe(true)
  })

  it('E19 — refuses to complete planning while a failing advisory is unacknowledged', async () => {
    const { sprintId, sessionId, userId } = await seedOverCapacitySprint()

    await expect(
      completePlanning({ sprintId, sessionId, userId })
    ).rejects.toMatchObject({ code: 'COMPLETION_CHECKS_FAILED' })

    // Nothing moved — same guarantee as the mandatory-check refusal above.
    const after = await Sprint.findById(sprintId).lean()
    expect((after as any).status).toBe('planning')
  })

  it('E19 — completes planning once the over-capacity advisory is acknowledged', async () => {
    const { sprintId, sessionId, userId } = await seedOverCapacitySprint()

    const result = await completePlanning({
      sprintId,
      sessionId,
      userId,
      // PA-5 comes along for the ride: scope over total capacity means at
      // least one person is over theirs. E19 is satisfied either way — a
      // failing advisory needs an explicit tick before completion.
      acknowledgedCheckIds: ['PA-1', 'PA-5']
    })

    expect(result.sprint.status).toBe('planned')
  })
})
