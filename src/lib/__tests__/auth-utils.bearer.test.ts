/**
 * `allowBearer: false` makes the shared sign-in check cookie-only.
 *
 * The OAuth consent endpoint needs this: if it accepted a Bearer token, anyone
 * holding a short-lived API token could approve a fresh authorization from a
 * script and trade it for a 7-day refresh token. Every other route keeps the
 * default, which accepts Bearer tokens (decision record F3).
 *
 * Cookie-only is not enough on its own: API tokens from token exchange are
 * signed like the session's `accessToken`, so the same token could be sent as
 * the cookie. They carry `tokenUse: 'api'`, and the cookie refuses that claim
 * on every route (PR #927 review).
 */
const findById = jest.fn()
let cookieValues: Record<string, string> = {}
let authorizationHeader: string | null = 'Bearer valid'

jest.mock('@/lib/db-config', () => ({ __esModule: true, default: jest.fn() }))
jest.mock('@/models/User', () => ({ User: { findById: (...args: any[]) => findById(...args) } }))
jest.mock('jsonwebtoken', () => {
  const verify = (token: string) => {
    if (token === 'valid') return { userId: 'u1' }
    if (token === 'api-token') return { userId: 'u1', tokenUse: 'api' }
    if (token === 'refresh') return { userId: 'u1' }
    throw new Error('bad token')
  }
  return { __esModule: true, default: { verify, sign: () => 'new' }, verify, sign: () => 'new' }
})
jest.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) => (cookieValues[name] ? { value: cookieValues[name] } : undefined),
    set: jest.fn()
  }),
  headers: () => ({ get: (name: string) => (name.toLowerCase() === 'authorization' ? authorizationHeader : null) })
}))

beforeEach(() => {
  findById.mockReset()
  cookieValues = {}
  authorizationHeader = 'Bearer valid'
  findById.mockResolvedValue({ _id: 'u1', organization: 'o1', email: 'a@b.c', role: 'admin', isActive: true })
})

describe('authenticateUserWithDocument allowBearer', () => {
  it('accepts a Bearer token by default', async () => {
    const { authenticateUserWithDocument } = await import('../auth-utils')
    const result = await authenticateUserWithDocument()
    expect('user' in result && result.user.id).toBe('u1')
  })

  it('ignores a valid Bearer token when allowBearer is false and there are no cookies', async () => {
    const { authenticateUserWithDocument } = await import('../auth-utils')
    const result = await authenticateUserWithDocument({ allowBearer: false })
    expect(result).toEqual({ error: 'No authentication tokens', status: 401 })
    expect(findById).not.toHaveBeenCalled()
  })

  it('still accepts the session cookie when allowBearer is false', async () => {
    cookieValues = { accessToken: 'valid' }
    const { authenticateUserWithDocument } = await import('../auth-utils')
    const result = await authenticateUserWithDocument({ allowBearer: false })
    expect('document' in result && result.document._id).toBe('u1')
  })
})

describe('API tokens (tokenUse: api) are accepted only as a Bearer header', () => {
  it('accepts an API token in the Authorization header', async () => {
    authorizationHeader = 'Bearer api-token'
    const { authenticateUserWithDocument } = await import('../auth-utils')
    const result = await authenticateUserWithDocument()
    expect('user' in result && result.user.id).toBe('u1')
  })

  it('refuses an API token sent as the cookie on the consent check', async () => {
    authorizationHeader = null
    cookieValues = { accessToken: 'api-token' }
    const { authenticateUserWithDocument } = await import('../auth-utils')
    const result = await authenticateUserWithDocument({ allowBearer: false })
    expect(result).toEqual({ error: 'Invalid access token', status: 401 })
    expect(findById).not.toHaveBeenCalled()
  })

  it('refuses an API token sent as the cookie on ordinary routes too', async () => {
    authorizationHeader = null
    cookieValues = { accessToken: 'api-token' }
    const { authenticateUserWithDocument } = await import('../auth-utils')
    const result = await authenticateUserWithDocument()
    expect(result).toEqual({ error: 'Invalid access token', status: 401 })
  })

  it('falls back to a real refresh-token session when the cookie holds an API token', async () => {
    authorizationHeader = null
    cookieValues = { accessToken: 'api-token', refreshToken: 'refresh' }
    const { authenticateUserWithDocument } = await import('../auth-utils')
    const result = await authenticateUserWithDocument({ allowBearer: false })
    expect('document' in result && result.document._id).toBe('u1')
  })
})
