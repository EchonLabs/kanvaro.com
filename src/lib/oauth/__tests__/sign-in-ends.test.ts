/**
 * When an AI app's sign-in (OAuth refresh token family) ends. PR #954 review:
 * - a new password, by reset, change or security settings, disconnects every AI app the user
 *   signed in to, so someone who knew the old password loses access;
 * - refreshing never keeps a sign-in going past REFRESH_FAMILY_MAX_TTL.
 */
import crypto from 'crypto'
import mongoose from 'mongoose'
import bcrypt from 'bcryptjs'
import { NextRequest } from 'next/server'

const mockCaller = { id: '' }

jest.mock('@/lib/db-config', () => ({
  __esModule: true,
  default: jest.fn().mockResolvedValue(undefined),
  connectDB: jest.fn().mockResolvedValue(undefined),
  hasDatabaseConfig: jest.fn().mockResolvedValue(true),
}))
jest.mock('@/lib/auth-utils', () => ({
  authenticateUser: jest.fn(async () => ({ user: { id: mockCaller.id, email: 'pat@example.test', role: 'team_member' } })),
}))
jest.mock('@/lib/email/EmailService', () => ({
  emailService: { sendEmail: jest.fn().mockResolvedValue(true), generatePasswordResetConfirmationEmail: jest.fn(() => '<p>done</p>') },
}))

import { User } from '@/models/User'
import { OAuthRefreshToken } from '@/models/OAuthRefreshToken'
import { useMongo } from '@/lib/standup/__tests__/helpers/mongo'
import { rotateRefreshToken } from '../service'
import { CLAUDE_CODE_CLIENT_ID, REFRESH_FAMILY_MAX_TTL, REFRESH_TOKEN_TTL, getClient } from '../config'
import { randomToken, sha256Hex } from '../tokens'
import { POST as resetPassword } from '@/app/api/auth/reset-password/route'
import { POST as changePassword } from '@/app/api/auth/change-password/route'
import { PUT as settingsPassword } from '@/app/api/settings/security/password/route'

useMongo()

// Refreshing signs a new access token: a throwaway ES256 key and issuer for this file.
process.env.OAUTH_ISSUER = 'https://kanvaro.example.test'
process.env.OAUTH_SIGNING_PRIVATE_KEY = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

const DAY = 24 * 3600 * 1000
const client = () => getClient(CLAUDE_CODE_CLIENT_ID)!

async function makeUser() {
  const user = await User.create({
    firstName: 'Pat', lastName: 'Test', email: `pat-${new mongoose.Types.ObjectId()}@example.test`,
    password: await bcrypt.hash('old-password', 4), role: 'team_member', organization: new mongoose.Types.ObjectId(), isActive: true,
  })
  mockCaller.id = user._id.toString()
  return user
}

/** A refresh token as an AI app holds it; returns the raw token. */
async function signIn(userId: unknown, over: Record<string, unknown> = {}) {
  const token = randomToken()
  await OAuthRefreshToken.create({
    tokenHash: sha256Hex(token), userId, clientId: CLAUDE_CODE_CLIENT_ID, familyId: String(new mongoose.Types.ObjectId()),
    resource: 'https://mcp.example.test/mcp', scope: 'kanvaro', expiresAt: new Date(Date.now() + DAY), ...over,
  })
  return token
}

const json = (body: unknown, method = 'POST') =>
  new NextRequest('http://localhost/api', { method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })

const liveTokens = (userId: unknown) => OAuthRefreshToken.countDocuments({ userId, revokedAt: null })

describe('a new password disconnects AI apps', () => {
  it.each([
    ['reset (forgot password)', async (u: any) => {
      await User.updateOne({ _id: u._id }, { passwordResetToken: 'reset-123', passwordResetExpiry: new Date(Date.now() + DAY) })
      return resetPassword(json({ resetToken: 'reset-123', newPassword: 'new-password-1' }) as any)
    }],
    ['change (signed in)', () => changePassword(json({ currentPassword: 'old-password', newPassword: 'new-password-1' }))],
    ['security settings', () => settingsPassword(json({ currentPassword: 'old-password', newPassword: 'new-password-1' }, 'PUT'))],
  ])('%s', async (_how, change: (u: any) => Promise<Response>) => {
    const user = await makeUser()
    const other = await makeUser()
    mockCaller.id = user._id.toString()
    const token = await signIn(user._id)
    await signIn(user._id)
    await signIn(other._id)

    const res = await change(user)
    expect(res.status).toBe(200)

    expect(await liveTokens(user._id)).toBe(0)
    expect(await liveTokens(other._id)).toBe(1)
    await expect(rotateRefreshToken({ client: client(), refreshToken: token })).rejects.toMatchObject({ error: 'invalid_grant' })
  })
})

describe('a sign-in ends REFRESH_FAMILY_MAX_TTL after it began', () => {
  it('refreshing keeps the end date and never goes past it', async () => {
    const user = await makeUser()
    const end = new Date(Date.now() + 2 * DAY)
    const token = await signIn(user._id, { familyExpiresAt: end })
    const next = await rotateRefreshToken({ client: client(), refreshToken: token })
    const doc = await OAuthRefreshToken.findOne({ tokenHash: sha256Hex(next.refresh_token) })
    expect(doc!.familyExpiresAt!.getTime()).toBe(end.getTime())
    expect(doc!.expiresAt.getTime()).toBe(end.getTime()) // not 7 days
  })

  it('after the end date the refresh is refused', async () => {
    const user = await makeUser()
    const token = await signIn(user._id, { familyExpiresAt: new Date(Date.now() - 1000) })
    await expect(rotateRefreshToken({ client: client(), refreshToken: token })).rejects.toMatchObject({ error: 'invalid_grant' })
  })

  it('a token from before the limit gets one from its next refresh', async () => {
    const user = await makeUser()
    const token = await signIn(user._id)
    const next = await rotateRefreshToken({ client: client(), refreshToken: token })
    const doc = await OAuthRefreshToken.findOne({ tokenHash: sha256Hex(next.refresh_token) })
    const max = Date.now() + REFRESH_FAMILY_MAX_TTL * 1000
    expect(doc!.familyExpiresAt!.getTime()).toBeLessThanOrEqual(max)
    expect(doc!.familyExpiresAt!.getTime()).toBeGreaterThan(max - 60_000)
    expect(doc!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + REFRESH_TOKEN_TTL * 1000)
  })
})
