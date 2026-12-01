/**
 * POST /api/oauth/authorize identifies the user through the shared sign-in
 * check, in cookie-only mode (a Bearer token must never approve consent).
 */
import { NextRequest } from 'next/server'

const cookieDelete = jest.fn()
const authenticateUserWithDocument = jest.fn()
const issueAuthorizationCode = jest.fn().mockResolvedValue('code123')

jest.mock('next/headers', () => ({ cookies: () => ({ delete: cookieDelete, get: () => undefined }) }))
jest.mock('@/lib/auth-utils', () => ({
  authenticateUserWithDocument: (...args: any[]) => authenticateUserWithDocument(...args)
}))
jest.mock('@/lib/oauth', () => ({
  NO_STORE_HEADERS: {},
  OAuthConfigError: class OAuthConfigError extends Error {},
  buildRedirect: (uri: string, params: Record<string, string>) => `${uri}?${new URLSearchParams(params)}`,
  validateAuthorizeRequest: () => ({
    ok: true,
    client: { id: 'kanvaro-claude-code', name: 'Claude Code' },
    redirectUri: 'http://localhost:3333/cb',
    codeChallenge: 'challenge',
    state: 's1',
    resource: 'https://mcp.example'
  }),
  issueAuthorizationCode: (...args: any[]) => issueAuthorizationCode(...args)
}))

const user = { _id: { toString: () => 'u1' }, email: 'ann@example.com', firstName: 'Ann', lastName: 'Lee' }

const post = (action: string) =>
  new NextRequest('http://localhost/api/oauth/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', host: 'localhost' },
    body: JSON.stringify({ action })
  })

beforeEach(() => jest.clearAllMocks())

describe('POST /api/oauth/authorize sign-in', () => {
  it('uses the shared sign-in check with Bearer tokens disabled', async () => {
    authenticateUserWithDocument.mockResolvedValue({ user: { id: 'u1' }, document: user })
    const { POST } = await import('../authorize/route')
    await POST(post('check'))
    expect(authenticateUserWithDocument).toHaveBeenCalledWith({ allowBearer: false })
  })

  it('returns the signed-in user on check', async () => {
    authenticateUserWithDocument.mockResolvedValue({ user: { id: 'u1' }, document: user })
    const { POST } = await import('../authorize/route')
    const res = await POST(post('check'))
    expect(res.status).toBe(200)
    expect((await res.json()).user).toEqual({ email: 'ann@example.com', firstName: 'Ann', lastName: 'Lee' })
  })

  it('returns 401 and clears the session cookies when signed out', async () => {
    authenticateUserWithDocument.mockResolvedValue({ error: 'No authentication tokens', status: 401 })
    const { POST } = await import('../authorize/route')
    const res = await POST(post('check'))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ authenticated: false, validParams: true })
    expect(cookieDelete).toHaveBeenCalledWith('accessToken')
    expect(cookieDelete).toHaveBeenCalledWith('refreshToken')
  })

  it('returns 500 without signing the user out when the sign-in check fails internally', async () => {
    authenticateUserWithDocument.mockResolvedValue({ error: 'Internal server error', status: 500 })
    const { POST } = await import('../authorize/route')
    const res = await POST(post('check'))
    expect(res.status).toBe(500)
    expect(cookieDelete).not.toHaveBeenCalled()
  })

  it('issues a code for the signed-in user on approve', async () => {
    authenticateUserWithDocument.mockResolvedValue({ user: { id: 'u1' }, document: user })
    const { POST } = await import('../authorize/route')
    const res = await POST(post('approve'))
    expect(res.status).toBe(200)
    expect(issueAuthorizationCode).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1' }))
    expect((await res.json()).redirectUrl).toContain('code=code123')
  })
})
