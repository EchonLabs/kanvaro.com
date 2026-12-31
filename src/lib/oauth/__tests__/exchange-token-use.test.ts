/**
 * Token exchange marks the API tokens it issues with `tokenUse: 'api'`.
 *
 * They are signed with the same secret as the browser session's `accessToken`,
 * so without the claim the shared sign-in check could not tell them apart, and
 * an API token sent as `Cookie: accessToken=…` would pass as a browser session
 * (for example on the OAuth consent route). PR #927 review. The cookie side of
 * the rule is tested in `src/lib/__tests__/auth-utils.bearer.test.ts`.
 */
import jwt from 'jsonwebtoken'

const userDoc = { _id: 'u1', email: 'pat@example.test', role: 'admin', isActive: true }

jest.mock('@/models/OAuthAuthorizationCode', () => ({ OAuthAuthorizationCode: {} }))
jest.mock('@/models/OAuthRefreshToken', () => ({
  OAuthRefreshToken: { exists: jest.fn().mockResolvedValue(null) }
}))
jest.mock('@/models/User', () => ({ User: { findById: jest.fn(async () => userDoc) } }))
jest.mock('../tokens', () => {
  const actual = jest.requireActual('../tokens')
  return {
    ...actual,
    verifyMcpAccessToken: jest.fn(() => ({
      sub: 'u1',
      client_id: 'kanvaro-claude-code',
      scope: 'kanvaro',
      exp: Math.floor(Date.now() / 1000) + 600
    }))
  }
})

import { exchangeToken } from '../service'
import { getClient, ACCESS_TOKEN_TYPE, MCP_SERVER_CLIENT_ID } from '../config'
import { API_TOKEN_USE, getJwtSecret } from '@/lib/auth/jwt-secrets'

describe('exchangeToken', () => {
  it('issues an API token carrying tokenUse: api', async () => {
    const client = getClient(MCP_SERVER_CLIENT_ID)!
    const result = await exchangeToken({
      client,
      subjectToken: 'subject.token.value',
      subjectTokenType: ACCESS_TOKEN_TYPE
    })

    const decoded = jwt.verify(result.access_token, getJwtSecret()) as any
    expect(decoded.tokenUse).toBe(API_TOKEN_USE)
    expect(String(decoded.userId)).toBe('u1')
  })
})
