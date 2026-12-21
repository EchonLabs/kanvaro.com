/**
 * `withPokerPermission` and poker sessions saved before `estimationUnit`
 * existed.
 *
 * Such a session meant story points (or hours, on the hours deck). The loader
 * fills that in for the handlers, which finalize votes with it, but must not
 * write it back: a read stays a read, and a later save of another field leaves
 * the stored document as it was.
 */
import mongoose from 'mongoose'
import { NextRequest, NextResponse } from 'next/server'

import { PokerSession } from '@/models/PokerSession'
import { Permission } from '@/lib/permissions/permission-definitions'

import { withPokerPermission } from '../route-helpers'
import { anyId, ids, useMongo } from './helpers/mongo'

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
  PermissionService: { hasPermission: jest.fn().mockResolvedValue(true) }
}))

let mockUserId: mongoose.Types.ObjectId
let mockOrgId: mongoose.Types.ObjectId

const { organization, project, user } = ids

beforeAll(() => {
  mockUserId = user
  mockOrgId = organization
})

/** Written past the model, as a session saved before the field existed would be. */
async function insertLegacySession(deckType: 'fibonacci' | 'hours') {
  const _id = anyId()
  await PokerSession.collection.insertOne({
    _id,
    organization,
    project,
    sprint: anyId(),
    facilitator: user,
    participants: [user],
    createdBy: user,
    status: 'open',
    deckType,
    pointsToHours: 4,
    queue: [],
    createdAt: new Date(),
    updatedAt: new Date()
  })
  return _id
}

/** Runs a handler through the real loader and returns the unit it saw. */
async function unitSeenByHandler(sessionId: mongoose.Types.ObjectId, saveStatus?: string) {
  let seen: string | undefined
  const route = withPokerPermission({ permission: Permission.SPRINT_VIEW }, async (_request, context) => {
    seen = context.pokerSession.estimationUnit
    if (saveStatus) {
      context.pokerSession.status = saveStatus
      await context.pokerSession.save()
    }
    return NextResponse.json({ ok: true })
  })

  const response = await route(new NextRequest('http://localhost/x'), {
    params: { id: String(sessionId) }
  })
  expect(response.status).toBe(200)
  return seen
}

describe('withPokerPermission — sessions saved before the unit existed', () => {
  useMongo()

  it('hands a points-deck session to the handler as story points', async () => {
    const id = await insertLegacySession('fibonacci')
    expect(await unitSeenByHandler(id)).toBe('story_points')
  })

  it('hands an hours-deck session to the handler as hours', async () => {
    const id = await insertLegacySession('hours')
    expect(await unitSeenByHandler(id)).toBe('hours')
  })

  it('does not write the filled-in unit back, even when the handler saves', async () => {
    const id = await insertLegacySession('fibonacci')

    await unitSeenByHandler(id, 'completed')

    const raw = await PokerSession.collection.findOne({ _id: id })
    expect(raw?.status).toBe('completed')
    expect(raw).not.toHaveProperty('estimationUnit')
  })

  it('keeps a stored unit as it is', async () => {
    const id = await insertLegacySession('fibonacci')
    await PokerSession.collection.updateOne({ _id: id }, { $set: { estimationUnit: 'hours' } })

    expect(await unitSeenByHandler(id)).toBe('hours')
  })
})
