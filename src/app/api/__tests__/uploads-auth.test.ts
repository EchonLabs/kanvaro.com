/**
 * Uploaded files: only organisation logos are public (the signed-out pages
 * show them). Avatars, attachments, documents, task images and org-scoped
 * entity files need a sign-in, org-scoped files must be the caller's
 * organisation, and no path may read outside the upload folder.
 */
import { NextRequest } from 'next/server'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const ORG = '695b8c5ece7efad6b10c6521'
const OTHER_ORG = '6979591e1050137752af302d'

let base: string

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'uploads-auth-'))
  for (const dir of ['logos', 'avatars', 'attachments', join(ORG, 'tasks', 't1')]) {
    mkdirSync(join(base, dir), { recursive: true })
  }
  writeFileSync(join(base, 'logos', 'logo.png'), 'logo')
  writeFileSync(join(base, 'avatars', 'a.jpg'), 'avatar')
  writeFileSync(join(base, 'attachments', 'contract.pdf'), 'secret')
  writeFileSync(join(base, ORG, 'tasks', 't1', 'spec.pdf'), 'spec')
  writeFileSync(join(base, 'config.json'), 'config')
  process.env.UPLOADS_DIR = base
})

afterEach(() => {
  jest.resetModules()
  delete process.env.UPLOADS_DIR
  rmSync(base, { recursive: true, force: true })
})

const SIGNED_OUT = { error: 'No authentication tokens', status: 401 }
const SIGNED_IN = { user: { id: 'u1', organization: ORG } }

function load(routePath: string, auth: any) {
  const authenticateUser = jest.fn().mockResolvedValue(auth)
  jest.doMock('@/lib/auth-utils', () => ({ authenticateUser }))
  // getUploadDirectory only treats '/'-prefixed UPLOADS_DIR as absolute, which
  // breaks on a Windows temp dir; point it straight at the fixture folder.
  jest.doMock('@/lib/file-utils', () => ({
    getUploadDirectory: (type: string) => join(base, type),
    normalizeUploadUrl: (u: string) => u,
  }))
  return { route: require(routePath), authenticateUser }
}

const get = (url: string) => new NextRequest(`http://localhost${url}`)

describe('GET /api/uploads/[...path]', () => {
  const ROUTE = '@/app/api/uploads/[...path]/route'
  const call = (route: any, path: string[]) =>
    route.GET(get('/api/uploads/' + path.join('/')), { params: { path } })

  it('serves logos to signed-out callers without checking the session', async () => {
    const { route, authenticateUser } = load(ROUTE, SIGNED_OUT)
    const res = await call(route, ['logos', 'logo.png'])
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toContain('public')
    expect(authenticateUser).not.toHaveBeenCalled()
  })

  it.each([
    [['avatars', 'a.jpg']],
    [['attachments', 'contract.pdf']],
    [[ORG, 'tasks', 't1', 'spec.pdf']],
  ])('returns 401 for %j when signed out', async (path) => {
    const { route } = load(ROUTE, SIGNED_OUT)
    const res = await call(route, path)
    expect(res.status).toBe(401)
  })

  it('serves private files to a signed-in caller with a private cache header', async () => {
    const { route } = load(ROUTE, SIGNED_IN)
    const res = await call(route, ['attachments', 'contract.pdf'])
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toMatch(/^private/)
  })

  it("serves the caller's own org files", async () => {
    const { route } = load(ROUTE, SIGNED_IN)
    const res = await call(route, [ORG, 'tasks', 't1', 'spec.pdf'])
    expect(res.status).toBe(200)
  })

  it("returns 404 for another organisation's files", async () => {
    const { route } = load(ROUTE, { user: { id: 'u1', organization: OTHER_ORG } })
    const res = await call(route, [ORG, 'tasks', 't1', 'spec.pdf'])
    expect(res.status).toBe(404)
  })

  it('refuses paths that leave the upload folder, even for logos', async () => {
    const { route } = load(ROUTE, SIGNED_IN)
    expect((await call(route, ['logos', '..', 'config.json'])).status).toBe(400)
    expect((await call(route, ['logos', '../config.json'])).status).toBe(400)
  })
})

describe('GET /uploads/[...path] (legacy)', () => {
  const ROUTE = '@/app/uploads/[...path]/route'
  const call = (route: any, path: string[]) =>
    route.GET(get('/uploads/' + path.join('/')), { params: { path } })

  it('serves logos to signed-out callers', async () => {
    const { route } = load(ROUTE, SIGNED_OUT)
    expect((await call(route, ['logos', 'logo.png'])).status).toBe(200)
  })

  it('returns 401 for attachments when signed out', async () => {
    const { route } = load(ROUTE, SIGNED_OUT)
    expect((await call(route, ['attachments', 'contract.pdf'])).status).toBe(401)
  })

  it('serves attachments when signed in', async () => {
    const { route } = load(ROUTE, SIGNED_IN)
    expect((await call(route, ['attachments', 'contract.pdf'])).status).toBe(200)
  })

  it('refuses paths that leave the upload folder', async () => {
    const { route } = load(ROUTE, SIGNED_IN)
    expect((await call(route, ['logos', '..', 'config.json'])).status).toBe(400)
  })
})
