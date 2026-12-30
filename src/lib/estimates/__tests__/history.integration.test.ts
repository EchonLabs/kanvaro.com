/**
 * Loading a project's finished tasks for the estimate assistant.
 *
 * Documents are written straight to the collections: the loader only reads,
 * and the Task model's save hooks and required fields are not what is being
 * tested here.
 */
import mongoose from 'mongoose'

import { cache } from '@/lib/redis'
import { ids, useMongo } from '@/lib/standup/__tests__/helpers/mongo'
import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import { TaskActivity } from '@/models/TaskActivity'
import { TimeEntry } from '@/models/TimeEntry'

import { buildProjectHistory, HISTORY_CACHE_SECONDS, loadProjectHistory } from '../history'

jest.mock('@/lib/redis', () => ({
  cache: jest.fn((_key: string, _ttl: number, fn: () => Promise<unknown>) => fn())
}))

const { organization, project, otherProject, user } = ids
const otherOrganization = new mongoose.Types.ObjectId()

const org = String(organization)
const proj = String(project)

let projectNumber = 1

async function seedProject(
  id: mongoose.Types.ObjectId,
  kanbanStatuses: Array<{ key: string; category?: string }> = [],
  owner = organization
) {
  await Project.collection.insertOne({ _id: id, name: 'Project', organization: owner, projectNumber: projectNumber++, settings: { kanbanStatuses } })
}

let taskNumber = 1

async function seedTask(fields: Record<string, unknown>) {
  const _id = new mongoose.Types.ObjectId()
  await Task.collection.insertOne({
    _id,
    organization,
    project,
    taskNumber: taskNumber++,
    title: 'Task',
    type: 'task',
    status: 'done',
    archived: false,
    ...fields
  })
  return _id
}

async function logTime(
  task: mongoose.Types.ObjectId,
  minutes: number,
  endTime: string,
  fields: Record<string, unknown> = {}
) {
  await TimeEntry.collection.insertOne({
    organization,
    project,
    task,
    user,
    startTime: new Date(new Date(endTime).getTime() - minutes * 60_000),
    endTime: new Date(endTime),
    duration: minutes,
    status: 'completed',
    ...fields
  })
}

async function estimateChange(task: mongoose.Types.ObjectId, createdAt: string, oldValue: string, newValue: string) {
  await TaskActivity.collection.insertOne({
    task,
    organization,
    user,
    action: 'estimated_hours_changed',
    field: 'Estimated Hours',
    oldValue,
    newValue,
    createdAt: new Date(createdAt)
  })
}

describe('buildProjectHistory', () => {
  useMongo()

  it('includes archived finished tasks, since completing a sprint archives them', async () => {
    await seedProject(project)
    const archived = await seedTask({ archived: true })
    await logTime(archived, 90, '2026-10-01T10:00:00.000Z')

    const history = await buildProjectHistory(org, proj)

    expect(history.map((task) => task.taskId)).toEqual([String(archived)])
  })

  it('keeps only finished tasks with completed time, and adds up that time', async () => {
    await seedProject(project)
    const finished = await seedTask({ type: 'bug' })
    await logTime(finished, 60, '2026-10-01T10:00:00.000Z')
    await logTime(finished, 45, '2026-10-02T10:00:00.000Z')
    await logTime(finished, 500, '2026-10-03T10:00:00.000Z', { status: 'running' })

    const open = await seedTask({ status: 'in_progress' })
    await logTime(open, 60, '2026-10-01T10:00:00.000Z')

    const cancelled = await seedTask({ status: 'cancelled' })
    await logTime(cancelled, 60, '2026-10-01T10:00:00.000Z')

    await seedTask({}) // finished, nothing logged

    const onlyRunning = await seedTask({})
    await logTime(onlyRunning, 60, '2026-10-01T10:00:00.000Z', { status: 'running' })

    const history = await buildProjectHistory(org, proj)

    expect(history).toEqual([
      {
        taskId: String(finished),
        type: 'bug',
        loggedMinutes: 105,
        firstGuessMinutes: null,
        loggedMinutesAtGuess: 0,
        finishedAt: '2026-10-02T10:00:00.000Z'
      }
    ])
  })

  it("uses the project's own column categories", async () => {
    await seedProject(project, [
      { key: 'shipped', category: 'done' },
      { key: 'done', category: 'in_progress' }
    ])
    const shipped = await seedTask({ status: 'shipped' })
    await logTime(shipped, 60, '2026-10-01T10:00:00.000Z')
    const notReallyDone = await seedTask({ status: 'done' })
    await logTime(notReallyDone, 60, '2026-10-01T10:00:00.000Z')

    const history = await buildProjectHistory(org, proj)

    expect(history.map((task) => task.taskId)).toEqual([String(shipped)])
  })

  it('finds the first guess: saved guess, then earliest estimate change, then current estimate', async () => {
    await seedProject(project)

    const saved = await seedTask({
      estimatedHours: 10,
      estimateGuesses: [
        { kind: 'unknown' },
        { kind: 'guess', guessMinutes: 240, loggedMinutesAtGuess: 30 }
      ]
    })
    await logTime(saved, 300, '2026-10-01T10:00:00.000Z')

    const changed = await seedTask({ estimatedHours: 8 })
    await logTime(changed, 300, '2026-10-02T10:00:00.000Z')
    await estimateChange(changed, '2026-09-20T10:00:00.000Z', '6', '8')
    await estimateChange(changed, '2026-09-10T10:00:00.000Z', '3', '6')

    const current = await seedTask({ estimatedHours: 1.5 })
    await logTime(current, 300, '2026-10-03T10:00:00.000Z')

    const zero = await seedTask({ estimatedHours: 0 })
    await logTime(zero, 300, '2026-10-04T10:00:00.000Z')

    const history = await buildProjectHistory(org, proj)

    expect(history.map((task) => [task.firstGuessMinutes, task.loggedMinutesAtGuess])).toEqual([
      [240, 30],
      [180, 0],
      [90, 0],
      [null, 0]
    ])
  })

  it('uses completedAt as the finish date when set, and sorts oldest first', async () => {
    await seedProject(project)
    const late = await seedTask({})
    await logTime(late, 60, '2026-10-05T10:00:00.000Z')
    const early = await seedTask({ completedAt: new Date('2026-09-01T08:00:00.000Z') })
    await logTime(early, 60, '2026-10-09T10:00:00.000Z')

    const history = await buildProjectHistory(org, proj)

    expect(history.map((task) => [task.taskId, task.finishedAt])).toEqual([
      [String(early), '2026-09-01T08:00:00.000Z'],
      [String(late), '2026-10-05T10:00:00.000Z']
    ])
  })

  it("never returns another project's or another organization's tasks", async () => {
    await seedProject(project)
    await seedProject(otherProject)
    const elsewhere = await seedTask({ project: otherProject })
    await logTime(elsewhere, 60, '2026-10-01T10:00:00.000Z', { project: otherProject })

    expect(await buildProjectHistory(org, proj)).toEqual([])
    expect(await buildProjectHistory(String(otherOrganization), String(otherProject))).toEqual([])
  })

  it('returns an empty history for a malformed id instead of throwing', async () => {
    await expect(buildProjectHistory('not-an-id', proj)).resolves.toEqual([])
    await expect(buildProjectHistory(org, 'not-an-id')).resolves.toEqual([])
  })
})

describe('loadProjectHistory', () => {
  useMongo()

  it('caches per organization and project', async () => {
    await seedProject(project)

    await loadProjectHistory(org, proj)

    expect(cache).toHaveBeenCalledWith(`f12:history:${org}:${proj}`, HISTORY_CACHE_SECONDS, expect.any(Function))
  })
})
