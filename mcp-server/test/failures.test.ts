/**
 * Task 8.3 failure tests, the tool side (the token-key and exchange outages are in auth,
 * exchange and signin-again tests; readiness in http tests; see
 * docs/phase-8/8.3-failure-tests.md).
 *
 * The point: when Kanvaro or the audit database fails, the server refuses plainly and never
 * returns a result that is partly data, partly failure, and never changes anything it could not
 * record.
 */
import { describe, expect, it } from 'vitest'
import { createAuditGate } from '../src/audit.js'
import { DESCRIPTIONS } from '../src/tools/descriptions.js'
import { tools } from '../src/tools/index.js'
import type { Reply } from './helpers/tools.js'
import { harness, ok } from './helpers/tools.js'

const example = (name: string) => (DESCRIPTIONS as unknown as Record<string, { example: Record<string, unknown> }>)[name]!.example
const reads = tools.filter(t => t.kind === 'read')
const down: Reply = { status: 503, body: { error: 'Service unavailable' } }

describe('8.3: the audit database is down', () => {
  it('the gate pings at most every 5 s, shares one ping, and treats a failed or slow ping as down', async () => {
    let t = 0
    let pings = 0
    let mode: 'ok' | 'fail' | 'hang' = 'ok'
    const gate = createAuditGate(() => {
      pings++
      return mode === 'ok' ? Promise.resolve() : mode === 'fail' ? Promise.reject(new Error('down')) : new Promise<void>(() => undefined)
    }, { ttlMs: 5_000, timeoutMs: 20, now: () => t })
    expect(await Promise.all([gate(), gate(), gate()])).toEqual([true, true, true])
    expect(pings).toBe(1)
    mode = 'fail'
    expect(await gate()).toBe(true) // still within 5 s of the good ping
    t = 6_000
    expect(await gate()).toBe(false)
    mode = 'hang'
    t = 12_000
    expect(await gate()).toBe(false)
    mode = 'ok'
    t = 18_000
    expect(await gate()).toBe(true)
  })

  it.each(['projects_list', 'task_update', 'delete_item'])('%s is refused before Kanvaro is called', async name => {
    const h = harness(() => ok({ success: true, data: [] }), { auditReady: () => Promise.resolve(false) })
    const r = await h.call(name, example(name), { canAsk: true })
    expect(r.text).toMatch(/cannot record what it does right now.*Nothing was read or changed/)
    expect(h.sent).toEqual([])
  })
})

describe('8.3: Kanvaro is down', () => {
  it.each(reads.map(t => t.name))('%s answers a plain "unavailable" error, with no data', async name => {
    const h = harness(() => down)
    const r = await h.call(name, example(name))
    expect(r.result.isError, r.text).toBe(true)
    expect(r.json).toBeUndefined()
    expect(r.text).toMatch(/Kanvaro|unavailable|try again/i)
  })

  it('an item whose extra section fails because Kanvaro went down fails as a whole (no half result)', async () => {
    const h = harness(path => (path.endsWith('/team') ? down : ok({ success: true, data: { _id: 'p1', name: 'Alpha' } })))
    const r = await h.call('project_get', { id: '6650f1c2a9e4b3d2c1f00a11', include: ['team'] })
    expect(r.result.isError).toBe(true)
    expect(r.json).toBeUndefined()
  })

  it('a section Kanvaro refuses (no permission) is still shown as that section\'s answer', async () => {
    const h = harness(path => (path.endsWith('/team') ? { status: 403, body: { error: 'No access' } } : ok({ success: true, data: { _id: 'p1', name: 'Alpha' } })))
    const r = await h.call('project_get', { id: '6650f1c2a9e4b3d2c1f00a11', include: ['team'] })
    expect(r.result.isError).toBeFalsy()
    expect(JSON.stringify(r.json)).toMatch(/"team":\{"error":/)
  })

  it('team_overview: a page that fails halfway through the task list fails the whole overview', async () => {
    let calls = 0
    const page = Array.from({ length: 100 }, (_, n) => ({ _id: `t${n}`, title: 'T', status: 'todo', project: { _id: 'p', name: 'P' } }))
    const h = harness(path => (path === '/api/tasks' && ++calls === 2 ? down : ok({ success: true, data: page, pagination: { total: 300 } })))
    const r = await h.call('team_overview', { view: 'progress' })
    expect(r.result.isError).toBe(true)
    expect(r.json).toBeUndefined()
  })

  it('a critical change that Kanvaro fails to save is reported as failed, never as done', async () => {
    const h = harness((_path, method) => (method === 'GET' ? ok({ success: true, data: { _id: 'r1', name: 'Spare', permissions: ['task:read'], userCount: 0 } }) : down))
    const r = await h.confirmed('roles_admin', { action: 'delete', roleId: '6650f1c2a9e4b3d2c1f00f03' })
    expect(r.summary).toBeDefined()
    expect(r.result.isError).toBe(true)
    expect(h.entries.at(-1)?.outcome).not.toBe('ok')
  })
})
