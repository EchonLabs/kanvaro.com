/**
 * A sprint that ends takes its open poker rounds with it.
 *
 * Deleting, completing or cancelling a sprint used to leave every open round
 * `open`, so voters kept getting "a sprint is being estimated" invites for a
 * sprint that was gone or finished. Each route now closes them after its own
 * write; what closing does is covered in `poker-closure.integration.test.ts`.
 */
import { NextRequest } from 'next/server'

function sprintDoc(status: string) {
  return {
    _id: 's1',
    name: 'Sprint 13',
    status,
    organization: { toString: () => 'o1' },
    project: { _id: 'p1', toString: () => 'p1' },
    startDate: new Date('2026-12-01T00:00:00Z'),
    endDate: new Date('2026-12-12T00:00:00Z'),
    tasks: [],
    save: jest.fn(async () => undefined)
  }
}

/** A thenable query chain: awaited directly, or after any number of `.populate()`s. */
function chainOf(value: unknown) {
  const chain: any = {
    populate: () => chain,
    select: () => chain,
    lean: () => chain,
    then: (resolve: any, reject: any) => Promise.resolve(value).then(resolve, reject)
  }
  return chain
}

function load(sprintStatus: string) {
  jest.resetModules()
  const sprint = sprintDoc(sprintStatus)
  const closeRounds = jest.fn(async () => undefined)

  jest.doMock('@/lib/db-config', () => ({ __esModule: true, default: jest.fn() }))
  jest.doMock('@/lib/auth-utils', () => ({
    authenticateUser: jest.fn().mockResolvedValue({ user: { id: 'u1', organization: 'o1' } })
  }))
  jest.doMock('@/lib/permissions/permission-service', () => ({
    PermissionService: {
      hasAnyPermission: jest.fn().mockResolvedValue(true),
      hasPermission: jest.fn().mockResolvedValue(true)
    }
  }))
  jest.doMock('@/lib/activity-logger', () => ({ logActivity: () => Promise.resolve() }))
  jest.doMock('@/lib/standup/reconcile', () => ({
    assertScheduleChangeAllowed: jest.fn(async () => undefined),
    reconcileSprintSchedule: jest.fn(async () => undefined)
  }))
  jest.doMock('@/lib/standup/poker-closure', () => ({
    abandonOpenPokerSessionsQuietly: closeRounds
  }))
  jest.doMock('@/lib/completion-service', () => ({ CompletionService: {} }))
  jest.doMock('@/models/Sprint', () => ({
    Sprint: {
      findById: jest.fn(() => chainOf(sprint)),
      findByIdAndUpdate: jest.fn(() => chainOf(sprint)),
      findByIdAndDelete: jest.fn(async () => sprint)
    }
  }))
  jest.doMock('@/models/Task', () => ({
    Task: {
      find: jest.fn(() => chainOf([])),
      updateMany: jest.fn(async () => ({})),
      // Complete Sprint refuses a sprint with no tasks.
      countDocuments: jest.fn(async () => 1)
    }
  }))
  jest.doMock('@/models/Story', () => ({
    Story: { find: jest.fn(() => chainOf([])), updateMany: jest.fn(async () => ({})) }
  }))
  jest.doMock('@/models/Project', () => ({ Project: {} }))
  jest.doMock('@/models/Epic', () => ({}))
  jest.doMock('@/models/ProjectStandupSettings', () => ({ ProjectStandupSettings: {} }))

  return {
    sprintRoute: require('@/app/api/sprints/[id]/route'),
    completeRoute: require('@/app/api/sprints/[id]/complete/route'),
    closeRounds
  }
}

const params = { params: { id: 's1' } }
const request = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/api/sprints/s1', {
    method,
    ...(body ? { body: JSON.stringify(body) } : {})
  })

describe('closing open poker rounds when a sprint ends', () => {
  afterEach(() => jest.resetModules())

  it('DELETE closes the deleted sprint’s rounds', async () => {
    const { sprintRoute, closeRounds } = load('planning')

    const response = await sprintRoute.DELETE(request('DELETE'), params)

    expect(response.status).toBe(200)
    expect(closeRounds).toHaveBeenCalledWith('s1', 'Sprint Delete')
  })

  it.each([
    ['planning', 'cancelled'],
    ['active', 'completed']
  ])('PUT from %s to %s closes the rounds', async (from, to) => {
    const { sprintRoute, closeRounds } = load(from)

    const response = await sprintRoute.PUT(request('PUT', { status: to }), params)

    expect(response.status).toBe(200)
    expect(closeRounds).toHaveBeenCalledWith('s1', 'Sprint Update')
  })

  it('PUT that leaves the sprint running does not close its rounds', async () => {
    const { sprintRoute, closeRounds } = load('planning')

    const response = await sprintRoute.PUT(request('PUT', { name: 'Renamed' }), params)

    expect(response.status).toBe(200)
    expect(closeRounds).not.toHaveBeenCalled()
  })

  it('Complete Sprint closes the rounds', async () => {
    const { completeRoute, closeRounds } = load('active')

    const response = await completeRoute.POST(request('POST', {}), params)

    expect(response.status).toBe(200)
    expect(closeRounds).toHaveBeenCalledWith('s1', 'Sprint Complete')
  })
})
