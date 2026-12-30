/**
 * F12: saving the answer to "Do you have a rough idea how long this will
 * take?" when a task is created (POST /api/tasks) or edited
 * (PUT /api/tasks/[id]).
 *
 * The answer is kept apart from the estimate. The hours the person picks
 * still go through the normal estimate handling, so a locked estimate stays
 * locked (NFR-2), and a client can never write the saved guesses directly.
 *
 * Runs the real handlers against the in-memory database; sign-in and
 * permissions are mocked because they are not what is tested here.
 */
import mongoose from 'mongoose'
import { NextRequest } from 'next/server'

import { POST as createTask } from '@/app/api/tasks/route'
import { PUT as editTask } from '@/app/api/tasks/[id]/route'
import { ids, useMongo } from '@/lib/standup/__tests__/helpers/mongo'
import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import { TimeEntry } from '@/models/TimeEntry'
import { User } from '@/models/User'
import '@/models/Sprint'
import '@/models/Story'
import '@/models/Epic'

jest.mock('@/lib/db-config', () => ({ __esModule: true, default: jest.fn().mockResolvedValue(undefined) }))
jest.mock('@/lib/redis', () => ({
  cache: (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn(),
  invalidateCache: jest.fn().mockResolvedValue(undefined)
}))
jest.mock('@/lib/auth-utils', () => ({
  authenticateUser: jest.fn(async () => ({
    user: { id: String(mockUserId), organization: String(mockOrgId), email: 'pat@example.test', role: 'admin' }
  }))
}))
jest.mock('@/lib/permissions/permission-service', () => ({
  PermissionService: {
    hasPermission: jest.fn().mockResolvedValue(true),
    getAccessibleProjects: jest.fn().mockResolvedValue([])
  }
}))

const { organization, project, user } = ids
const mockUserId = user
const mockOrgId = organization

const GUESS = {
  kind: 'guess',
  guessHours: 4,
  suggestedLowHours: 5,
  suggestedHighHours: 6,
  basis: 'project',
  sampleSize: 12
}

let taskNumber = 1

async function seedBasics() {
  await User.collection.insertOne({
    _id: user,
    organization,
    role: 'admin',
    firstName: 'Pat',
    lastName: 'Manager',
    email: 'pat@example.test',
    password: 'x',
    isActive: true
  })
  await Project.collection.insertOne({
    _id: project,
    organization,
    name: 'Project',
    projectNumber: 7,
    createdBy: user,
    teamMembers: [],
    settings: { taskCategories: [{ key: 'general', title: 'General', order: 0 }] }
  })
}

async function seedTask(fields: Record<string, unknown> = {}) {
  const number = taskNumber++
  const task = await Task.create({
    title: 'Add CSV export',
    organization,
    project,
    createdBy: user,
    taskNumber: number,
    displayId: `7.${number}`,
    status: 'in_progress',
    ...fields
  })
  return String(task._id)
}

const create = async (body: Record<string, unknown>) => {
  const response = await createTask(
    new NextRequest('http://localhost/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'Add CSV export', project: String(project), category: 'general', ...body })
    })
  )
  return { status: response.status, json: await response.json() }
}

const edit = async (taskId: string, body: Record<string, unknown>) => {
  const response = await editTask(
    new NextRequest(`http://localhost/api/tasks/${taskId}`, { method: 'PUT', body: JSON.stringify(body) }),
    { params: { id: taskId } }
  )
  return { status: response.status, json: await response.json() }
}

const stored = (taskId: string) => Task.collection.findOne({ _id: new mongoose.Types.ObjectId(taskId) }) as Promise<any>

describe('saving the estimate answer', () => {
  useMongo()

  beforeEach(seedBasics)

  describe('POST /api/tasks', () => {
    it('saves the guess apart from the hours the person picked', async () => {
      const { status, json } = await create({ estimatedHours: 6, estimateGuess: GUESS })

      expect(status).toBe(200)
      const task = await stored(json.data._id)
      expect(task.estimatedHours).toBe(6)
      expect(task.estimateGuesses).toEqual([
        {
          kind: 'guess',
          guessMinutes: 240,
          suggestedLowMinutes: 300,
          suggestedHighMinutes: 360,
          loggedMinutesAtGuess: 0,
          basis: 'project',
          sampleSize: 12,
          createdAt: expect.any(Date)
        }
      ])
    })

    it('saves an "I don\'t know" answer with its time limit', async () => {
      const { json } = await create({ estimateGuess: { kind: 'unknown', limitHours: 4, basis: 'starting_limit', sampleSize: 3 } })

      const task = await stored(json.data._id)
      expect(task.estimateGuesses).toEqual([
        expect.objectContaining({ kind: 'unknown', limitMinutes: 240, basis: 'starting_limit', sampleSize: 3 })
      ])
    })

    it('adds nothing when the person did not answer', async () => {
      const { json } = await create({ estimatedHours: 6 })

      expect(await stored(json.data._id)).not.toHaveProperty('estimateGuesses')
    })

    it('rejects an answer it cannot read and creates no task', async () => {
      const { status } = await create({ estimateGuess: { kind: 'guess', basis: 'project', sampleSize: 1 } })

      expect(status).toBe(400)
      expect(await Task.countDocuments({})).toBe(0)
    })

    it('ignores guesses sent directly and fields outside the answer', async () => {
      const { json } = await create({
        estimateGuesses: [{ kind: 'guess', guessMinutes: 1 }],
        estimateGuess: { ...GUESS, user: String(user), loggedMinutesAtGuess: 999 }
      })

      const task = await stored(json.data._id)
      expect(task.estimateGuesses).toHaveLength(1)
      expect(task.estimateGuesses[0].guessMinutes).toBe(240)
      expect(task.estimateGuesses[0].loggedMinutesAtGuess).toBe(0)
      expect(task.estimateGuesses[0]).not.toHaveProperty('user')
    })
  })

  describe('PUT /api/tasks/[id]', () => {
    it('adds the answer with the time already logged, after earlier answers', async () => {
      const taskId = await seedTask({ estimateGuesses: [{ kind: 'unknown', limitMinutes: 240, loggedMinutesAtGuess: 0 }] })
      await TimeEntry.collection.insertOne({
        organization,
        project,
        task: new mongoose.Types.ObjectId(taskId),
        user,
        startTime: new Date('2026-12-29T08:00:00.000Z'),
        endTime: new Date('2026-12-29T11:00:00.000Z'),
        duration: 180,
        status: 'completed'
      })

      const { status } = await edit(taskId, { estimatedHours: 8, estimateGuess: GUESS })

      expect(status).toBe(200)
      const task = await stored(taskId)
      expect(task.estimateGuesses.map((entry: any) => [entry.kind, entry.loggedMinutesAtGuess])).toEqual([
        ['unknown', 0],
        ['guess', 180]
      ])
      expect(task.estimatedHours).toBe(8)
    })

    it('saves the answer but leaves a locked estimate alone', async () => {
      const taskId = await seedTask({
        originalEstimateMinutes: 300,
        remainingEstimateMinutes: 300,
        estimateLockedAt: new Date('2026-12-20T00:00:00.000Z')
      })

      await edit(taskId, { estimatedHours: 9, estimateGuess: GUESS })

      const task = await stored(taskId)
      expect(task.originalEstimateMinutes).toBe(300)
      expect(task.estimateGuesses).toHaveLength(1)
    })

    it('rejects an answer it cannot read and changes nothing', async () => {
      const taskId = await seedTask()

      const { status } = await edit(taskId, { title: 'Renamed', estimateGuess: { ...GUESS, sampleSize: -1 } })

      expect(status).toBe(400)
      const task = await stored(taskId)
      expect(task.title).toBe('Add CSV export')
      expect(task).not.toHaveProperty('estimateGuesses')
    })

    it.each([
      ['the guesses field', { estimateGuesses: [{ kind: 'guess', guessMinutes: 1 }] }],
      ['one saved guess', { 'estimateGuesses.0.guessMinutes': 1 }],
      ['a $push', { $push: { estimateGuesses: { kind: 'guess', guessMinutes: 1 } } }],
      ['a $set', { $set: { estimateGuesses: [{ kind: 'guess', guessMinutes: 1 }] } }]
    ])('never lets the body write %s directly', async (_label, body) => {
      const taskId = await seedTask({ estimateGuesses: [{ kind: 'guess', guessMinutes: 240, loggedMinutesAtGuess: 0 }] })

      const { status } = await edit(taskId, { title: 'Renamed', ...body })

      expect(status).toBe(200)
      const task = await stored(taskId)
      expect(task.title).toBe('Renamed')
      expect(task.estimateGuesses).toHaveLength(1)
      expect(task.estimateGuesses[0].guessMinutes).toBe(240)
    })
  })
})
