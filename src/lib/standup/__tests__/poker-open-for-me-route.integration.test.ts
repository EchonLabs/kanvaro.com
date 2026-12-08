/**
 * `GET /api/poker-sessions/open-for-me` — the poker invite popup's source.
 *
 * It used to trust `PokerSession.status` alone, so a round left open on a
 * sprint that was later deleted, completed or cancelled, or whose planning had
 * completed, was offered to its voters on every page load, forever.
 */
import { PokerSession } from '@/models/PokerSession'
import { Project } from '@/models/Project'
import { Sprint } from '@/models/Sprint'
import { Task } from '@/models/Task'

import { anyId, ids, useMongo } from './helpers/mongo'

jest.mock('@/lib/db-config', () => ({
  __esModule: true,
  default: jest.fn().mockResolvedValue(undefined)
}))
jest.mock('@/lib/auth-utils', () => ({
  authenticateUser: jest.fn(async () => ({
    user: { id: String(mockVoterId), organization: String(mockOrgId) }
  }))
}))
jest.mock('@/lib/permissions/permission-service', () => ({
  PermissionService: { hasPermission: jest.fn(async () => true) }
}))

// Jest only lets a mock factory read variables whose names start with `mock`.
const mockVoterId = ids.member
const mockOrgId = ids.organization

// eslint-disable-next-line import/first
import { GET } from '@/app/api/poker-sessions/open-for-me/route'

async function seedSprint(status: string) {
  const sprint = await Sprint.collection.insertOne({
    name: `Sprint ${status}`,
    status,
    project: ids.project,
    organization: ids.organization
  })
  return sprint.insertedId
}

let nextTaskNumber = 1

async function seedTask(fields: Record<string, unknown> = {}) {
  const { insertedId } = await Task.collection.insertOne({ title: 'Late task', taskNumber: nextTaskNumber++, ...fields })
  return insertedId
}

async function seedRound(sprint: unknown, overrides: Record<string, unknown> = {}) {
  return PokerSession.create({
    organization: ids.organization,
    project: ids.project,
    sprint,
    facilitator: ids.user,
    createdBy: ids.user,
    participants: [ids.member],
    queue: [{ task: await seedTask(), status: 'pending' }],
    ...overrides
  })
}

async function invitedSprintNames(): Promise<string[]> {
  const response = await GET()
  expect(response.status).toBe(200)
  const body = await response.json()
  return body.data.sessions.map((session: any) => session.sprintName).sort()
}

describe('GET /api/poker-sessions/open-for-me', () => {
  useMongo()

  beforeEach(async () => {
    await Project.collection.insertOne({ _id: ids.project, name: 'Kanvaro' })
  })

  it('invites to open rounds on sprints that can still use them', async () => {
    await seedRound(await seedSprint('planning'))
    await seedRound(await seedSprint('active'), { lateAdditionReason: 'Added after planning' })

    expect(await invitedSprintNames()).toEqual(['Sprint active', 'Sprint planning'])
  })

  it('does not invite to a round whose sprint was deleted', async () => {
    await seedRound(anyId())

    expect(await invitedSprintNames()).toEqual([])
  })

  it.each(['completed', 'cancelled'])('does not invite to a round on a %s sprint', async (status) => {
    await seedRound(await seedSprint(status))
    await seedRound(await seedSprint(status), { lateAdditionReason: 'Added after planning' })

    expect(await invitedSprintNames()).toEqual([])
  })

  it('does not invite to a planning round left open after planning completed', async () => {
    await seedRound(await seedSprint('planned'))

    expect(await invitedSprintNames()).toEqual([])
  })

  it('does not invite to a late-addition round whose tasks were estimated by hand or deleted', async () => {
    const sprint = await seedSprint('active')
    const manual = await seedTask({ originalEstimateMinutes: 180, estimateLockedAt: new Date() })
    await seedRound(sprint, {
      lateAdditionReason: 'Added after planning',
      queue: [
        { task: manual, status: 'voting' },
        { task: anyId(), status: 'pending' }
      ]
    })

    expect(await invitedSprintNames()).toEqual([])
  })

  it('still invites to a late-addition round with one task left to vote on', async () => {
    const sprint = await seedSprint('active')
    const manual = await seedTask({ originalEstimateMinutes: 180, estimateLockedAt: new Date() })
    await seedRound(sprint, {
      lateAdditionReason: 'Added after planning',
      queue: [
        { task: manual, status: 'voting' },
        { task: await seedTask(), status: 'pending' }
      ]
    })

    expect(await invitedSprintNames()).toEqual(['Sprint active'])
  })

  it('does not invite to a round that has already finished', async () => {
    const sprint = await seedSprint('planning')
    await seedRound(sprint, { status: 'completed' })
    await seedRound(sprint, { status: 'abandoned' })

    expect(await invitedSprintNames()).toEqual([])
  })
})
