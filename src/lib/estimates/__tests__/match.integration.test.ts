/**
 * Similar finished tasks, found by wording, and the new estimate fields on the
 * Task and Project models.
 */
import mongoose from 'mongoose'

import { ids, syncIndexes, useMongo } from '@/lib/standup/__tests__/helpers/mongo'
import { Project } from '@/models/Project'
import { Task } from '@/models/Task'

import { findSimilarTasks, SIMILAR_TASK_LIMIT } from '../match'

const { organization, project, otherProject, user } = ids

let taskNumber = 1

async function seedTask(title: string, fields: Record<string, unknown> = {}) {
  const number = taskNumber++
  const task = await Task.create({
    title,
    organization,
    project,
    createdBy: user,
    taskNumber: number,
    displayId: `KAN-${number}`,
    status: 'done',
    ...fields
  })
  return String(task._id)
}

const search = (title: string, historyTaskIds: string[], excludeTaskId?: string) =>
  findSimilarTasks({
    organizationId: String(organization),
    projectId: String(project),
    title,
    historyTaskIds,
    excludeTaskId
  })

describe('findSimilarTasks', () => {
  useMongo()

  beforeEach(async () => {
    await syncIndexes(Task)
  })

  it('finds finished tasks with similar wording, best match first', async () => {
    const csv = await seedTask('Add CSV export to the invoice list')
    const pdf = await seedTask('Add PDF export')
    const login = await seedTask('Fix login timeout')

    const similar = await search('CSV export for payments', [csv, pdf, login])

    expect(similar.map((task) => task.taskId)).toEqual([csv, pdf])
    expect(similar[0]).toEqual({ taskId: csv, displayId: expect.stringMatching(/^KAN-/), title: 'Add CSV export to the invoice list' })
  })

  it('only returns tasks from the history list, never the task being edited', async () => {
    const finished = await seedTask('CSV export for orders')
    const notInHistory = await seedTask('CSV export for refunds', { status: 'in_progress' })
    const editing = await seedTask('CSV export for payments')

    const similar = await search('CSV export for payments', [finished, editing], editing)

    expect(similar.map((task) => task.taskId)).toEqual([finished])
    expect(similar.map((task) => task.taskId)).not.toContain(notInHistory)
  })

  it(`returns at most ${SIMILAR_TASK_LIMIT}`, async () => {
    const all: string[] = []
    for (let i = 0; i < SIMILAR_TASK_LIMIT + 3; i++) all.push(await seedTask(`CSV export ${i}`))

    expect(await search('CSV export', all)).toHaveLength(SIMILAR_TASK_LIMIT)
  })

  it("never returns another project's tasks, even if their ids are passed", async () => {
    const elsewhere = await seedTask('CSV export', { project: otherProject })

    expect(await search('CSV export', [elsewhere])).toEqual([])
  })

  it('returns nothing for an empty title, an empty history or a malformed id', async () => {
    const csv = await seedTask('CSV export')

    expect(await search('   ', [csv])).toEqual([])
    expect(await search('CSV export', [])).toEqual([])
    expect(
      await findSimilarTasks({ organizationId: 'bad', projectId: String(project), title: 'CSV', historyTaskIds: [csv] })
    ).toEqual([])
  })
})

describe('estimate fields on the models', () => {
  useMongo()

  it('saves guesses on a task without touching its estimate lock', async () => {
    const id = await seedTask('CSV export', { status: 'in_progress', originalEstimateMinutes: 240, remainingEstimateMinutes: 240 })

    await Task.updateOne(
      { _id: id },
      { $push: { estimateGuesses: { kind: 'guess', guessMinutes: 240, loggedMinutesAtGuess: 0, basis: 'project', sampleSize: 12 } } }
    )
    const task = await Task.findById(id)
    task!.estimateGuesses!.push({ kind: 'unknown', limitMinutes: 240, loggedMinutesAtGuess: 60, createdAt: new Date() })
    await task!.save()

    const saved = await Task.findById(id).lean<any>()
    expect(saved.estimateGuesses.map((entry: any) => entry.kind)).toEqual(['guess', 'unknown'])
    expect(saved.estimateGuesses[0].createdAt).toBeInstanceOf(Date)
    expect(saved.originalEstimateMinutes).toBe(240)
  })

  it('does not add an empty guesses list to tasks that never used the assistant', async () => {
    const id = await seedTask('Plain task')

    const saved = await Task.collection.findOne({ _id: new mongoose.Types.ObjectId(id) })
    expect(saved).not.toHaveProperty('estimateGuesses')
  })

  it('rejects a guess kind it does not know', async () => {
    const task = await Task.findById(await seedTask('CSV export'))
    task!.estimateGuesses = [{ kind: 'maybe' as any, loggedMinutesAtGuess: 0, createdAt: new Date() }]

    await expect(task!.save()).rejects.toThrow(mongoose.Error.ValidationError)
  })

  it('gives projects a 4-hour starting limit and keeps it between 0.5 and 40', async () => {
    const created = await Project.create({
      name: 'Project',
      organization,
      createdBy: user,
      projectNumber: 1,
      startDate: new Date('2026-12-01T00:00:00.000Z')
    })
    expect(created.settings.estimateStartingLimitHours).toBe(4)

    created.settings.estimateStartingLimitHours = 41
    await expect(created.save()).rejects.toThrow(mongoose.Error.ValidationError)
  })
})
