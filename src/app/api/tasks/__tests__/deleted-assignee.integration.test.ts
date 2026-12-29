/**
 * A removed member's User document is gone, but tasks keep their id under
 * `assignedTo.user`. The task APIs must keep that id on the placeholder, or
 * clients cannot tell assignees apart or save the task again.
 */
import { NextRequest } from 'next/server'
import mongoose from 'mongoose'
import { useMongo, anyId } from '@/lib/standup/__tests__/helpers/mongo'
import { User } from '@/models/User'
import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import '@/models/Sprint'
import '@/models/Story'
import '@/models/Epic'
import { GET as listTasks } from '@/app/api/tasks/route'
import { GET as getTask, PUT as putTask } from '@/app/api/tasks/[id]/route'
import { GET as getBacklog } from '@/app/api/backlog/route'

jest.mock('@/lib/db-config', () => ({ __esModule: true, default: jest.fn() }))

const mockAuth = jest.fn()
jest.mock('@/lib/auth-utils', () => ({
  authenticateUser: (...args: unknown[]) => mockAuth(...args),
  authenticateUserWithDocument: (...args: unknown[]) => mockAuth(...args)
}))

jest.mock('@/lib/permissions/permission-service', () => ({
  PermissionService: {
    hasPermission: jest.fn().mockResolvedValue(true),
    hasAnyPermission: jest.fn().mockResolvedValue(true),
    getAccessibleProjects: jest.fn().mockResolvedValue([]),
    canAccessProject: jest.fn().mockResolvedValue(true),
    getUserPermissions: jest.fn().mockResolvedValue({
      globalPermissions: [],
      projectPermissions: new Map(),
      projectRoles: new Map()
    }),
    hasPermissionIn: jest.fn(() => true),
    canAccessProjectIn: jest.fn(() => true)
  }
}))

const URL = 'http://localhost/api'

describe('task APIs with a removed assignee', () => {
  useMongo()

  const organization = anyId()
  const removedId = anyId()
  let memberId: mongoose.Types.ObjectId
  let taskId: string
  let projectId: mongoose.Types.ObjectId

  beforeEach(async () => {
    memberId = anyId()
    projectId = anyId()
    await User.collection.insertOne({
      _id: memberId,
      organization,
      firstName: 'Ann',
      lastName: 'Lee',
      email: 'ann@example.test'
    })
    await Project.collection.insertOne({ _id: projectId, organization, name: 'P' } as any)
    const id = anyId()
    taskId = String(id)
    await Task.collection.insertOne({
      _id: id,
      organization,
      project: projectId,
      title: 'Shared task',
      archived: false,
      status: 'todo',
      priority: 'medium',
      type: 'task',
      category: 'general',
      taskNumber: 1,
      displayId: '1.1',
      createdBy: memberId,
      assignedTo: [
        { _id: anyId(), user: memberId },
        { _id: anyId(), user: removedId }
      ],
      subtasks: [],
      attachments: [],
      comments: [],
      createdAt: new Date(),
      updatedAt: new Date()
    } as any)
    mockAuth.mockResolvedValue({
      user: { id: String(memberId), organization: String(organization), role: 'admin' }
    })
  })

  const removedEntry = (task: any) => task.assignedTo[1].user
  const expectPlaceholder = (user: any) =>
    expect(user).toMatchObject({ _id: String(removedId), firstName: 'Deleted', deleted: true })

  const read = async () => {
    const res = await getTask(new NextRequest(`${URL}/tasks/${taskId}`), { params: { id: taskId } })
    expect(res.status).toBe(200)
    return (await res.json()).data
  }

  const save = (assignedTo: unknown[]) =>
    putTask(
      new NextRequest(`${URL}/tasks/${taskId}`, {
        method: 'PUT',
        body: JSON.stringify({ title: 'Renamed', assignedTo })
      }),
      { params: { id: taskId } }
    )

  const storedAssignees = async () => {
    const doc: any = await Task.collection.findOne({ _id: new mongoose.Types.ObjectId(taskId) })
    return doc.assignedTo.map((a: any) => String(a.user))
  }

  it('task detail keeps the stored id on the placeholder', async () => {
    expectPlaceholder(removedEntry(await read()))
  })

  it('task list keeps the stored id on the placeholder', async () => {
    const res = await listTasks(new NextRequest(`${URL}/tasks`))
    expect(res.status).toBe(200)
    expectPlaceholder(removedEntry((await res.json()).data[0]))
  })

  it('backlog keeps the stored id on the placeholder', async () => {
    const res = await getBacklog(new NextRequest(`${URL}/backlog?type=task`))
    expect(res.status).toBe(200)
    const body = await res.json()
    const items = body.data.items ?? body.data
    expectPlaceholder(removedEntry(items[0]))
  })

  it('saving the loaded assignees back succeeds and the response stays a placeholder', async () => {
    const loaded = await read()
    const res = await save(loaded.assignedTo.map((a: any) => ({ user: a.user._id })))

    expect(res.status).toBe(200)
    expectPlaceholder(removedEntry((await res.json()).data))
    expect(await storedAssignees()).toEqual([String(memberId), String(removedId)])
  })
})
