/**
 * A late-addition poker round must not outlive a task estimated some other way.
 *
 * Finalize refuses a late-addition task that is no longer unestimated, and a
 * round only closed when every queued task was finalized. So a task estimated
 * by hand (or deleted) while its round was open held that round open for the
 * rest of the sprint, and its voters were invited to it on every page load.
 *
 * Drives the real handlers against the in-memory database; only auth, the
 * permission service and the live broadcasters are mocked.
 */
import mongoose from 'mongoose'
import { NextRequest } from 'next/server'

import { PokerSession } from '@/models/PokerSession'
import { Project } from '@/models/Project'
import { Sprint } from '@/models/Sprint'
import { Task } from '@/models/Task'
import { User } from '@/models/User'

import { ids, useMongo } from './helpers/mongo'

jest.mock('@/lib/db-config', () => ({
  __esModule: true,
  default: jest.fn().mockResolvedValue(undefined)
}))
jest.mock('@/lib/auth-utils', () => ({
  authenticateUser: jest.fn(async () => ({
    user: { id: String(mockUserId), organization: String(mockOrgId) }
  }))
}))
jest.mock('@/lib/permissions/permission-service', () => ({
  PermissionService: {
    hasPermission: jest.fn().mockResolvedValue(true),
    // The task edit and delete routes load permissions once and check against them.
    getUserPermissions: jest.fn().mockResolvedValue({
      globalPermissions: [],
      projectPermissions: new Map(),
      projectRoles: new Map(),
      userRole: 'admin'
    }),
    hasPermissionIn: jest.fn().mockReturnValue(true),
    canAccessProjectIn: jest.fn().mockReturnValue(true),
    getAccessibleProjects: jest.fn().mockResolvedValue([])
  }
}))
jest.mock('@/lib/standup/carry-forward-service', () => ({
  closeCarryForwardItemsForDeletedTask: jest.fn(async () => undefined)
}))
jest.mock('@/lib/poker-broadcaster', () => ({
  broadcastPokerChange: jest.fn(),
  closePokerSession: jest.fn()
}))
jest.mock('@/lib/notification-broadcaster', () => ({
  broadcastUserEvent: (...args: unknown[]) => mockBroadcastUserEvent(...args)
}))

const mockBroadcastUserEvent = jest.fn()
let mockUserId: mongoose.Types.ObjectId
let mockOrgId: mongoose.Types.ObjectId

// eslint-disable-next-line import/first
import { POST as estimate } from '@/app/api/tasks/[id]/estimate/route'
// eslint-disable-next-line import/first
import { DELETE as deleteTask, PUT as updateTask } from '@/app/api/tasks/[id]/route'

const { organization, project, user, member } = ids
const reason = 'Customer escalation pulled this in'

let taskNumber = 700

async function seedSprint() {
  await User.create({
    _id: user,
    firstName: 'Pat',
    lastName: 'Manager',
    email: 'pat.manager@example.test',
    password: 'hashed',
    role: 'admin',
    organization
  })
  await Project.create({
    _id: project,
    name: 'Kanvaro Redesign',
    organization,
    createdBy: user,
    projectNumber: 1,
    startDate: new Date('2026-08-01T00:00:00.000Z')
  })
  return Sprint.create({
    name: 'Sprint 33',
    organization,
    project,
    createdBy: user,
    status: 'active',
    startDate: new Date('2026-08-24T00:00:00.000Z'),
    endDate: new Date('2026-09-04T00:00:00.000Z'),
    capacity: 0
  })
}

async function lateTask(sprint: any) {
  taskNumber += 1
  return Task.create({
    title: 'Urgent hotfix',
    organization,
    project,
    sprint: sprint._id,
    createdBy: user,
    taskNumber,
    displayId: `KAN-${taskNumber}`,
    status: 'todo'
  })
}

async function lateRound(sprint: any, tasks: any[]) {
  return PokerSession.create({
    organization,
    project,
    sprint: sprint._id,
    facilitator: user,
    createdBy: user,
    participants: [member],
    lateAdditionReason: reason,
    currentTask: tasks[0]._id,
    queue: tasks.map((task) => ({ task: task._id, status: 'pending' }))
  })
}

const roundOf = async (id: mongoose.Types.ObjectId) =>
  (await PokerSession.findById(id).lean()) as any

const params = (task: any) => ({ params: { id: String(task._id) } })
const url = (task: any, suffix = '') => `http://localhost/api/tasks/${String(task._id)}${suffix}`

describe('a late-addition round when its task is estimated some other way', () => {
  useMongo()

  beforeAll(() => {
    mockUserId = user
    mockOrgId = organization
  })

  beforeEach(() => mockBroadcastUserEvent.mockClear())

  it('closes the round when its only task is estimated inline', async () => {
    const sprint = await seedSprint()
    const task = await lateTask(sprint)
    const round = await lateRound(sprint, [task])

    const response = await estimate(
      new NextRequest(url(task, '/estimate'), {
        method: 'POST',
        body: JSON.stringify({ value: 3, unit: 'hours', reason })
      }),
      params(task)
    )

    expect(response.status).toBe(200)
    expect((await roundOf(round._id)).status).toBe('abandoned')
    expect(mockBroadcastUserEvent).toHaveBeenCalledWith(
      [String(member)],
      'poker_closed',
      expect.objectContaining({ sessionId: String(round._id) })
    )
  })

  it('keeps the round going for the tasks still unestimated', async () => {
    const sprint = await seedSprint()
    const edited = await lateTask(sprint)
    const other = await lateTask(sprint)
    const round = await lateRound(sprint, [edited, other])

    const response = await updateTask(
      new NextRequest(url(edited), {
        method: 'PUT',
        body: JSON.stringify({ title: 'Urgent hotfix', estimatedHours: 5 })
      }),
      params(edited)
    )

    expect(response.status).toBe(200)
    const after = await roundOf(round._id)
    expect(after.status).toBe('open')
    expect(after.queue.map((entry: any) => String(entry.task))).toEqual([String(other._id)])
    expect(String(after.currentTask)).toBe(String(other._id))
  })

  it('closes the round when its only task is deleted', async () => {
    const sprint = await seedSprint()
    const task = await lateTask(sprint)
    const round = await lateRound(sprint, [task])

    const response = await deleteTask(new NextRequest(url(task), { method: 'DELETE' }), params(task))

    expect(response.status).toBe(200)
    expect((await roundOf(round._id)).status).toBe('abandoned')
  })
})
