import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, sep } from 'path'
import { NextRequest } from 'next/server'
import { middleware } from '@/middleware'
import { isPublicApiRequest } from '@/lib/security/public-api-routes'

function request(path: string, init: { method?: string; cookie?: string; authorization?: string } = {}) {
  const headers: Record<string, string> = {}
  if (init.cookie) headers.cookie = init.cookie
  if (init.authorization) headers.authorization = init.authorization
  return new NextRequest(`http://localhost${path}`, { method: init.method || 'GET', headers })
}

const passes = (res: Response) => res.headers.get('x-middleware-next') === '1'

describe('middleware /api guard', () => {
  it('returns 401 for a private route without credentials', async () => {
    const res = middleware(request('/api/projects'))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'No authentication tokens' })
  })

  it.each([
    ['access-token cookie', { cookie: 'accessToken=abc' }],
    ['refresh-token cookie', { cookie: 'refreshToken=abc' }],
    ['Bearer token', { authorization: 'Bearer abc' }],
  ])('lets a private route through with a %s', (_label, init) => {
    expect(passes(middleware(request('/api/projects', init)))).toBe(true)
  })

  it('does not accept an empty Bearer header', () => {
    expect(middleware(request('/api/projects', { authorization: 'Bearer ' })).status).toBe(401)
  })

  it.each([
    ['POST', '/api/auth/login'],
    ['POST', '/api/auth/refresh'],
    ['GET', '/api/health'],
    ['HEAD', '/api/health'],
    ['GET', '/api/setup/status'],
    ['POST', '/api/setup/complete'],
    ['GET', '/api/members/validate-invitation'],
    ['GET', '/api/cron/standup/daily-digest'],
    ['GET', '/api/uploads/logos/logo.png'],
    ['POST', '/api/oauth/token'],
    ['OPTIONS', '/api/projects'],
  ])('lets public %s %s through without credentials', (method, path) => {
    expect(passes(middleware(request(path, { method })))).toBe(true)
  })

  it.each([
    ['GET', '/api/auth/login'], // only POST is public
    ['GET', '/api/uploads/attachments/contract.pdf'],
    ['GET', '/api/uploads/logos-and-more/x.png'], // prefix must end at a segment
    ['GET', '/api/settings/email'],
    ['GET', '/api/debug/users'],
  ])('blocks %s %s without credentials', (method, path) => {
    expect(middleware(request(path, { method })).status).toBe(401)
  })

  it('leaves page redirects unchanged', () => {
    const res = middleware(request('/dashboard'))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toContain('/login?returnTo=')
  })
})

describe('scheduled jobs', () => {
  // A cron route missing from the public list would silently stop running.
  const root = join(__dirname, '..', 'app', 'api', 'cron')
  const files: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (name === 'route.ts') files.push(full)
    }
  }
  walk(root)

  const cases = files.flatMap((file) => {
    const dirs = relative(root, file).split(sep).slice(0, -1)
    const path = ['/api/cron', ...dirs].join('/').replace(/\[[^\]]+\]/g, 'x')
    const exported = Array.from(
      readFileSync(file, 'utf8').matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)
    )
    return exported.map((m) => [m[1], path] as [string, string])
  })

  it('finds the cron routes', () => {
    expect(cases.length).toBeGreaterThanOrEqual(7)
  })

  it.each(cases)('lets %s %s through without credentials', (method, path) => {
    expect(passes(middleware(request(path, { method })))).toBe(true)
  })
})

describe('isPublicApiRequest', () => {
  it('matches dynamic segments only within one segment', () => {
    expect(isPublicApiRequest('/api/cron/standup/x', 'GET')).toBe(true)
    expect(isPublicApiRequest('/api/cron/standup/x/y', 'GET')).toBe(false)
  })
})
