/**
 * POST /api/estimates/suggest, against a real database and the real
 * permission rules. Only sign-in, the database connection and the Redis cache
 * are replaced.
 *
 * The project history is the plan's bug example: 1, 1, 2, 2, 3, 4, 5, 8, 12
 * and 30 hours, which gives 3–8 hours for "I don't know".
 */
import { NextRequest } from 'next/server'
import mongoose from 'mongoose'

import { POST } from '@/app/api/estimates/suggest/route'
import { anyId, syncIndexes, useMongo } from '@/lib/standup/__tests__/helpers/mongo'
import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import { TaskActivity } from '@/models/TaskActivity'
import { TimeEntry } from '@/models/TimeEntry'
import { User } from '@/models/User'

jest.mock('@/lib/db-config', () => ({ __esModule: true, default: jest.fn() }))
jest.mock('@/lib/redis', () => ({
  cache: (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn()
}))

const mockAuth = jest.fn()
jest.mock('@/lib/auth-utils', () => ({
  authenticateUser: (...args: unknown[]) => mockAuth(...args)
}))

const BUG_HOURS = [1, 1, 2, 2, 3, 4, 5, 8, 12, 30]

const organization = anyId()
const otherOrganization = anyId()
const admin = anyId()
const member = anyId()
const viewer = anyId()
const outsider = anyId()
const project = anyId()
const newProject = anyId()
const foreignProject = anyId()

let taskNumber = 1
let bugIds: mongoose.Types.ObjectId[] = []

async function seedUser(_id: mongoose.Types.ObjectId, role: string) {
  await User.collection.insertOne({
    _id,
    organization,
    role,
    firstName: 'Test',
    lastName: 'User',
    email: `${String(_id)}@example.test`,
    password: 'x',
    isActive: true
  })
}

async function seedProject(
  _id: mongoose.Types.ObjectId,
  fields: Record<string, unknown> = {},
  owner = organization
) {
  await Project.collection.insertOne({
    _id,
    organization: owner,
    name: 'Project',
    projectNumber: taskNumber++,
    createdBy: admin,
    teamMembers: [{ memberId: member }, { memberId: viewer }],
    projectRoles: [{ user: viewer, role: 'project_viewer', assignedBy: admin, assignedAt: new Date() }],
    settings: {},
    ...fields
  })
}

async function seedTask(fields: Record<string, unknown>) {
  const _id = anyId()
  const number = taskNumber++
  await Task.collection.insertOne({
    _id,
    organization,
    project,
    taskNumber: number,
    displayId: `1.${number}`,
    title: `Bug ${number}`,
    type: 'bug',
    status: 'done',
    archived: true,
    createdBy: admin,
    assignedTo: [],
    ...fields
  })
  return _id
}

async function logHours(task: mongoose.Types.ObjectId, hours: number, projectId = project) {
  await TimeEntry.collection.insertOne({
    organization,
    project: projectId,
    task,
    user: admin,
    startTime: new Date('2026-10-01T08:00:00.000Z'),
    endTime: new Date('2026-10-01T09:00:00.000Z'),
    duration: hours * 60,
    status: 'completed'
  })
}

async function seedBugHistory() {
  bugIds = []
  for (let i = 0; i < BUG_HOURS.length; i++) {
    const title = i === 0 ? 'Fix CSV export crash' : i === 1 ? 'CSV export shows wrong dates' : undefined
    const id = await seedTask({ ...(title ? { title } : {}), ...(i === 0 ? { createdBy: member } : {}) })
    await logHours(id, BUG_HOURS[i])
    bugIds.push(id)
  }
}

const signIn = (id: mongoose.Types.ObjectId | null, org = organization) =>
  mockAuth.mockResolvedValue(
    id
      ? { user: { id: String(id), organization: String(org), email: 'x@example.test', role: 'admin' } }
      : { error: 'No authentication tokens', status: 401 }
  )

const suggest = async (body: unknown) => {
  const response = await POST(
    new NextRequest('http://localhost/api/estimates/suggest', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })
  )
  return { status: response.status, json: await response.json() }
}

const unknown = (extra: Record<string, unknown> = {}) => ({
  projectId: String(project),
  type: 'bug',
  answer: { kind: 'unknown' },
  ...extra
})

describe('POST /api/estimates/suggest', () => {
  useMongo()

  beforeEach(async () => {
    await syncIndexes(Task)
    await seedUser(admin, 'admin')
    await seedUser(member, 'team_member')
    await seedUser(viewer, 'team_member')
    await seedUser(outsider, 'team_member')
    await seedProject(project)
    await seedBugHistory()
    signIn(admin)
  })

  describe('who may ask', () => {
    it('needs a sign-in', async () => {
      signIn(null)
      expect((await suggest(unknown())).status).toBe(401)
    })

    it('rejects a body it cannot read', async () => {
      expect((await suggest('{not json')).status).toBe(400)
      expect((await suggest(unknown({ projectId: 'abc' }))).status).toBe(400)
      expect((await suggest(unknown({ answer: { kind: 'guess', hours: -1 } }))).status).toBe(400)
    })

    it("treats another organization's project as not found", async () => {
      await seedProject(foreignProject, {}, otherOrganization)
      expect((await suggest(unknown({ projectId: String(foreignProject) }))).status).toBe(404)
    })

    it('refuses someone who is not in the project', async () => {
      signIn(outsider)
      expect((await suggest(unknown())).status).toBe(403)
    })

    it('refuses someone who can only view the project', async () => {
      signIn(viewer)
      expect((await suggest(unknown())).status).toBe(403)
    })

    it('treats a task from another project as not found', async () => {
      await seedProject(newProject)
      const elsewhere = await seedTask({ project: newProject, status: 'in_progress' })
      expect((await suggest(unknown({ taskId: String(elsewhere) }))).status).toBe(404)
    })
  })

  describe('the suggestion', () => {
    it('gives 3–8 hours for "I don\'t know"', async () => {
      const { status, json } = await suggest(unknown())

      expect(status).toBe(200)
      expect(json.answer).toBe('unknown')
      expect(json.suggestion).toEqual({ kind: 'range', lowHours: 3, highHours: 8, basis: 'type', sampleSize: 10 })
    })

    it('gives 8–12 hours for a task with 3 hours already logged', async () => {
      const inProgress = await seedTask({ status: 'in_progress' })
      await logHours(inProgress, 3)

      const { json } = await suggest(unknown({ taskId: String(inProgress) }))

      expect(json.suggestion).toEqual({ kind: 'range', lowHours: 8, highHours: 12, basis: 'type', sampleSize: 5 })
    })

    it('says there is not enough history when too few tasks took longer', async () => {
      const inProgress = await seedTask({ status: 'in_progress' })
      await logHours(inProgress, 13)

      const { json } = await suggest(unknown({ taskId: String(inProgress) }))

      expect(json.suggestion).toEqual({ kind: 'not_enough_history', basis: 'none', sampleSize: 1 })
    })

    it('returns a guess unchanged while too few tasks had a guess', async () => {
      const { json } = await suggest(unknown({ answer: { kind: 'guess', hours: 4 } }))

      expect(json.suggestion).toEqual({ kind: 'guess_unchanged', hours: 4, basis: 'none', sampleSize: 0 })
      expect(json.projectAccuracy).toBeNull()
    })

    it('corrects a guess with how long guessed tasks really took', async () => {
      // Every past bug was guessed at half its real time.
      for (let i = 0; i < bugIds.length; i++) {
        await Task.collection.updateOne({ _id: bugIds[i] }, { $set: { estimatedHours: BUG_HOURS[i] / 2 } })
      }

      const { json } = await suggest(unknown({ answer: { kind: 'guess', hours: 4 } }))

      expect(json.suggestion).toEqual({ kind: 'range', lowHours: 8, highHours: 8, basis: 'type', sampleSize: 10 })
      expect(json.projectAccuracy).toEqual({ percent: 50, sampleSize: 10 })
    })

    it("offers the project's starting limit when it has too little history", async () => {
      await seedProject(newProject, { settings: { estimateStartingLimitHours: 6 } })

      const { json } = await suggest(unknown({ projectId: String(newProject) }))

      expect(json.suggestion).toEqual({ kind: 'starting_limit', limitHours: 6, basis: 'starting_limit', sampleSize: 0 })
    })

    it('uses 4 hours when the project has no starting limit saved', async () => {
      await seedProject(newProject)

      const { json } = await suggest(unknown({ projectId: String(newProject) }))

      expect(json.suggestion.limitHours).toBe(4)
    })
  })

  describe('similar tasks', () => {
    const withTitle = unknown({ title: 'CSV export for payments' })

    it('shows titles and hours to someone who can see all tasks and all time', async () => {
      const { json } = await suggest(withTitle)

      expect(json.similarTasks).toHaveLength(2)
      expect(json.similarTasks.map((task: any) => task.hours).sort()).toEqual([1, 1])
      expect(json.hiddenSimilarTasks).toBe(0)
    })

    it("counts but hides tasks a member cannot open, and never shows other people's hours", async () => {
      signIn(member)

      const { status, json } = await suggest(withTitle)

      expect(status).toBe(200)
      expect(json.similarTasks).toEqual([
        { taskId: String(bugIds[0]), displayId: expect.any(String), title: 'Fix CSV export crash' }
      ])
      expect(json.hiddenSimilarTasks).toBe(1)
      expect(json.suggestion.kind).toBe('range')
    })
  })

  it('never changes the database', async () => {
    const snapshot = async () =>
      JSON.stringify(
        await Promise.all(
          [Task, TimeEntry, TaskActivity, Project, User].map((model) =>
            model.collection.find({}).sort({ _id: 1 }).toArray()
          )
        )
      )
    const inProgress = await seedTask({ status: 'in_progress' })
    await logHours(inProgress, 3)
    const before = await snapshot()

    await suggest(unknown({ title: 'CSV export', taskId: String(inProgress) }))
    await suggest(unknown({ answer: { kind: 'guess', hours: 4 } }))

    expect(await snapshot()).toBe(before)
  })
})
