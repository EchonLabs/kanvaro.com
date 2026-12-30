/**
 * Every API route handler must call a login check, or be listed in
 * src/lib/security/public-api-routes.ts.
 */
import { readdirSync, readFileSync } from 'fs'
import { join, relative, sep } from 'path'
import { PUBLIC_API_ROUTES, isPublicApiRequest } from '@/lib/security/public-api-routes'

const API_DIR = join(process.cwd(), 'src', 'app', 'api')
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']

const GUARD_CALL = new RegExp(
  '\\b(' +
    [
      'authenticateUser',
      'authenticateUserWithDocument',
      'withAuth',
      'with\\w*Permission',
      'reject\\w+',
      'checkSetupOrPermission',
      'checkUploadAccess',
      'isCronRequestAuthorised',
      'handleCronJobRequest',
    ].join('|') +
    ')\\s*\\('
)

function findRouteFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') findRouteFiles(join(dir, entry.name), out)
    } else if (entry.name === 'route.ts') {
      out.push(join(dir, entry.name))
    }
  }
  return out
}

// Comments are dropped so "requires authenticateUser()" in a comment doesn't count.
function stripComments(src: string): string {
  let out = ''
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const next = src[i + 1]
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++
    } else if (c === '/' && next === '*') {
      i = src.indexOf('*/', i + 2)
      i = i < 0 ? src.length : i + 2
    } else if (c === '"' || c === "'" || c === '`') {
      const start = i++
      while (i < src.length && src[i] !== c) i += src[i] === '\\' ? 2 : 1
      out += src.slice(start, ++i)
    } else {
      out += c
      i++
    }
  }
  return out
}

function handlers(src: string): Map<string, string> {
  const result = new Map<string, string>()
  for (const method of METHODS) {
    const re = new RegExp(`\\nexport\\s+(?:(?:async\\s+)?function\\s+${method}\\b|const\\s+${method}\\s*=)`)
    const match = re.exec('\n' + src)
    if (!match) continue
    const rest = src.slice(match.index)
    const end = rest.slice(1).search(/\nexport\s/)
    result.set(method, end < 0 ? rest : rest.slice(0, end + 1))
  }
  return result
}

// A guard counts when called directly or through a helper in the same file.
function isGuarded(body: string, src: string, seen = new Set<string>()): boolean {
  if (GUARD_CALL.test(body)) return true
  for (const [, name] of Array.from(body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g))) {
    if (seen.has(name)) continue
    seen.add(name)
    const def = new RegExp(
      `(?:function\\s+${name}\\s*\\(|(?:const|let)\\s+${name}\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|\\w+)\\s*=>)[\\s\\S]*?\\n\\}`
    ).exec(src)
    if (def && isGuarded(def[0], src, seen)) return true
  }
  return false
}

function routePath(file: string): string {
  const dir = relative(API_DIR, file).split(sep).slice(0, -1).join('/')
  return '/api' + (dir ? '/' + dir : '')
}

function sampleUrl(pattern: string): string {
  return pattern.replace(/\[\.\.\.[^\]]+\]/g, 'a/b').replace(/\[[^\]]+\]/g, 'x')
}

const routes = findRouteFiles(API_DIR).map((file) => {
  const src = stripComments(readFileSync(file, 'utf8'))
  return { path: routePath(file), src, handlers: handlers(src) }
})

describe('API auth coverage', () => {
  it('finds the route files', () => {
    expect(routes.length).toBeGreaterThan(100)
  })

  it('every handler checks the caller or is on the public list', () => {
    const unguarded: string[] = []
    for (const route of routes) {
      for (const [method, body] of Array.from(route.handlers)) {
        if (isGuarded(body, route.src)) continue
        if (isPublicApiRequest(sampleUrl(route.path), method)) continue
        unguarded.push(`${method} ${route.path}`)
      }
    }
    expect(unguarded).toEqual([])
  })

  it('the public list names only existing routes and methods', () => {
    const stale: string[] = []
    for (const entry of PUBLIC_API_ROUTES) {
      if (entry.prefix) continue
      const route = routes.find((r) => r.path === entry.path)
      for (const method of entry.methods) {
        if (!route?.handlers.has(method)) stale.push(`${method} ${entry.path}`)
      }
    }
    expect(stale).toEqual([])
  })

  it('detects an unguarded handler, ignoring comments', () => {
    const src = stripComments(
      '/** requires authenticateUser() */\nexport async function GET() {\n  return ok()\n}\n'
    )
    expect(isGuarded(handlers(src).get('GET')!, src)).toBe(false)
  })

  it('accepts a guard called through a local helper', () => {
    const src = stripComments(
      'async function check() {\n  return authenticateUser()\n}\nexport async function GET() {\n  await check()\n}\n'
    )
    expect(isGuarded(handlers(src).get('GET')!, src)).toBe(true)
  })
})
