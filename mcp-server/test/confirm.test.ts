/**
 * Task 5b: the user's own confirmation for critical tools (decision D5). The store's rules (one
 * user, client, tool and exact input; once; 5 minutes); the wrapper's two rounds (the first only
 * reads and asks the client to show a form, the retry makes the change only if the user ticked
 * it); and the same through a real MCP client over HTTP, playing the user.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import type { McpHttpHandler } from '@modelcontextprotocol/server'
import type { RequestHandler } from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AuditEntry } from '../src/audit.js'
import type { SignedInContext } from '../src/auth/context.js'
import { runSignedIn } from '../src/auth/context.js'
import type { TokenExchanger } from '../src/auth/exchange.js'
import { createApp, finishApp } from '../src/http/app.js'
import type { RunningServer } from '../src/http/server.js'
import { startServer } from '../src/http/server.js'
import { apiPath, createKanvaroClient } from '../src/kanvaro/client.js'
import { createLogger } from '../src/log.js'
import { createMcpEndpoint, mountMcp } from '../src/mcp/server.js'
import type { PendingKey } from '../src/tools/confirm.js'
import { CODE, createConfirmationStore, inputHash } from '../src/tools/confirm.js'
import type { AskUser, ToolRuntime } from '../src/tools/define.js'
import { MAX_SUMMARY, defineTool, kanvaroId } from '../src/tools/define.js'
import { createRateLimiter } from '../src/tools/limits.js'

const log = createLogger({ level: 'error', destination: { write: () => undefined } })
const ID = '6b0000000000000000000001'
const OTHER = '6b0000000000000000000002'
const key = (over: Partial<PendingKey> = {}): PendingKey => ({ userId: 'u1', clientId: 'c1', tool: 'item_delete', input: inputHash({ id: ID }), ...over })

describe('confirmation store', () => {
  it('issues 8-character handles, valid 5 minutes, that work once', () => {
    const store = createConfirmationStore()
    const { code, expiresInSeconds } = store.issue(key())
    expect(code).toMatch(CODE)
    expect(expiresInSeconds).toBe(300)
    expect(store.redeem(key(), code)).toBe(true)
    expect(store.redeem(key(), code)).toBe(false)
  })

  it.each([
    ['another user', { userId: 'u2' }],
    ['another client', { clientId: 'c2' }],
    ['another tool', { tool: 'project_delete' }],
    ['another input', { input: inputHash({ id: OTHER }) }],
  ])('refuses a handle used by %s, and the handle is then gone', (_what, over) => {
    const store = createConfirmationStore()
    const { code } = store.issue(key())
    expect(store.redeem(key(over), code)).toBe(false)
    expect(store.redeem(key(), code)).toBe(false)
  })

  it('refuses a handle after 5 minutes', () => {
    let t = 0
    const store = createConfirmationStore({ now: () => t })
    const { code } = store.issue(key())
    t = 300_000
    expect(store.redeem(key(), code)).toBe(false)
  })

  it('holds at most maxPending handles, dropping the oldest', () => {
    const store = createConfirmationStore({ maxPending: 2 })
    const first = store.issue(key()).code
    const second = store.issue(key()).code
    const third = store.issue(key()).code
    expect([store.redeem(key(), first), store.redeem(key(), second), store.redeem(key(), third)]).toEqual([false, true, true])
  })

  it('hashes an input the same way in any key order, ignoring left-out fields', () => {
    expect(inputHash({ id: ID, reason: 'x', note: undefined })).toBe(inputHash({ reason: 'x', id: ID }))
    expect(inputHash({ id: ID, ids: [1, 2] })).not.toBe(inputHash({ id: ID, ids: [2, 1] }))
    expect(inputHash({ id: ID, n: 1 })).not.toBe(inputHash({ id: ID, n: '1' }))
  })
})

// --- The wrapper ----------------------------------------------------------------------------

const itemDelete = defineTool({
  name: 'item_delete',
  title: 'Delete a task',
  description: 'Deletes a task.',
  kind: 'critical',
  input: { id: kanvaroId(), reason: z.string().max(200).optional() },
  filter: { deleted: true },
  target: i => `task:${i.id}`,
  preview: async (i, ctx) => {
    const t = await ctx.kanvaro.get<{ title: string }>(apiPath('tasks', i.id))
    return `Delete task "${t.title}".`
  },
  run: async (i, ctx) => ctx.kanvaro.delete(apiPath('tasks', i.id)),
})

function fakeKanvaro(title = 'Fix login') {
  const sent: string[] = []
  const fetchImpl: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    sent.push(`${init?.method ?? 'GET'} ${url.pathname}`)
    const body = init?.method === 'DELETE' ? { deleted: true } : { title }
    return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
  }
  return { sent, fetchImpl, deletes: () => sent.filter(s => s.startsWith('DELETE')) }
}

function runtimeWith(fetchImpl: typeof fetch, opts: { now?: () => number; writesPerMinute?: number } = {}) {
  const entries: AuditEntry[] = []
  const runtime: ToolRuntime = {
    kanvaro: createKanvaroClient({ baseUrl: 'http://kanvaro.internal', timeoutMs: 1000, fetchImpl }),
    audit: { record: e => { entries.push(e); return Promise.resolve() }, recordLimited: e => { entries.push(e); return Promise.resolve() } },
    limiter: createRateLimiter({ writesPerMinute: opts.writesPerMinute ?? 20 }),
    log,
    confirmations: createConfirmationStore({ ...(opts.now ? { now: opts.now } : {}) }),
  }
  return { runtime, entries }
}

const exchanger = { exchange: () => Promise.reject(new Error('no')), exchangeWithInfo: () => Promise.reject(new Error('no')), invalidate: () => undefined, size: 0 } as unknown as TokenExchanger
const signedInAs = (userId = 'u1', clientId = 'kanvaro-claude-code'): SignedInContext => ({
  requestId: 'r1', mcp: { token: 'm', userId, clientId, scopes: ['kanvaro'], expiresAt: 9e9, jti: 'j' }, kanvaro: { token: 'k', expiresAt: 9e9 }, exchanger,
})

/** The user's answer, as the client sends it back. */
const answer = (action: 'accept' | 'decline' | 'cancel', confirm?: boolean) => ({ confirm: { action, ...(confirm === undefined ? {} : { content: { confirm } }) } })

function setup(opts: { now?: () => number; writesPerMinute?: number; title?: string } = {}) {
  const k = fakeKanvaro(opts.title)
  const { runtime, entries } = runtimeWith(k.fetchImpl, opts)
  const call = (args: Record<string, unknown>, ask: AskUser | undefined, userId = 'u1', clientId?: string) =>
    runSignedIn(signedInAs(userId, clientId), () => itemDelete.call(args, runtime, ask)) as Promise<Record<string, unknown>>
  /** First round: returns the state handle the client would echo back. */
  const ask1 = async (args: Record<string, unknown>, userId = 'u1', clientId?: string) =>
    (await call(args, { canAsk: true }, userId, clientId)).requestState as string
  const textOf = (r: Record<string, unknown>) => (r.content as { text: string }[]).map(c => c.text).join('\n')
  return { ...k, entries, call, ask1, textOf }
}

describe('critical tools: the user confirms in the client', () => {
  it('are marked destructive and take no confirmation field the AI could fill', () => {
    expect(itemDelete.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    expect(itemDelete.schema.safeParse({ id: ID, confirm: true }).success).toBe(false)
  })

  it('the first round only reads, and asks the client to show the summary in a form', async () => {
    const h = setup()
    const r = await h.call({ id: ID }, { canAsk: true })
    expect(r).toMatchObject({
      resultType: 'input_required',
      requestState: expect.stringMatching(CODE) as string,
      inputRequests: { confirm: { method: 'elicitation/create', params: { mode: 'form', message: 'Delete task "Fix login".\n\nMake this change? Nothing has changed yet.' } } },
    })
    expect(r).not.toHaveProperty('content')
    expect(h.sent).toEqual([`GET /api/tasks/${ID}`])
    expect(h.entries).toEqual([expect.objectContaining({ action: 'item_delete', outcome: 'ok', target: `task:${ID}`, detail: 'confirm_requested' })])
  })

  it('a summary too long for one form is refused, never shown cut', async () => {
    const h = setup({ title: 'x'.repeat(MAX_SUMMARY) })
    const r = await h.call({ id: ID }, { canAsk: true })
    expect(r).not.toHaveProperty('inputRequests')
    expect(h.textOf(r)).toMatch(/^This change is too large to show in one confirmation form\. Nothing was changed\./)
    expect(h.deletes()).toHaveLength(0)
    expect(h.entries).toEqual([expect.objectContaining({ outcome: 'refused', detail: 'confirm_too_long' })])
  })

  it('the retry makes the change only when the user accepted and ticked confirm; once', async () => {
    const h = setup()
    const state = await h.ask1({ id: ID, reason: 'duplicate' })
    const done = await h.call({ reason: 'duplicate', id: ID }, { canAsk: true, requestState: state, inputResponses: answer('accept', true) })
    expect(JSON.parse(h.textOf(done))).toEqual({ deleted: true })
    expect(h.deletes()).toEqual([`DELETE /api/tasks/${ID}`])
    expect(h.entries.at(-1)).toMatchObject({ outcome: 'ok', detail: 'confirmed; fields: reason' })
    const replay = await h.call({ id: ID, reason: 'duplicate' }, { canAsk: true, requestState: state, inputResponses: answer('accept', true) })
    expect(h.textOf(replay)).toMatch(/^This confirmation has expired or does not match the change/)
    expect(h.deletes()).toHaveLength(1)
  })

  it.each([
    ['declined', answer('decline')],
    ['cancelled', answer('cancel')],
    ['accepted without ticking', answer('accept', false)],
    ['no answer at all', {}],
  ])('nothing changes when the user %s', async (_what, inputResponses) => {
    const h = setup()
    const state = await h.ask1({ id: ID })
    const r = await h.call({ id: ID }, { canAsk: true, requestState: state, inputResponses })
    expect(h.textOf(r)).toBe('You did not confirm the change, so nothing was changed.')
    expect(h.deletes()).toHaveLength(0)
    expect(h.entries.at(-1)).toMatchObject({ outcome: 'refused', detail: 'confirm_declined' })
  })

  it('refuses a retry for a different change, another user or client, too late, or with a made-up state', async () => {
    let t = 0
    const h = setup({ now: () => t })
    const yes = answer('accept', true)
    expect(h.textOf(await h.call({ id: OTHER }, { canAsk: true, requestState: await h.ask1({ id: ID }), inputResponses: yes }))).toMatch(/^This confirmation has expired/)
    expect(h.textOf(await h.call({ id: ID }, { canAsk: true, requestState: await h.ask1({ id: ID }), inputResponses: yes }, 'u2'))).toMatch(/^This confirmation has expired/)
    expect(h.textOf(await h.call({ id: ID }, { canAsk: true, requestState: await h.ask1({ id: ID }), inputResponses: yes }, 'u1', 'other-client'))).toMatch(/^This confirmation has expired/)
    const late = await h.ask1({ id: ID })
    t = 300_001
    expect(h.textOf(await h.call({ id: ID }, { canAsk: true, requestState: late, inputResponses: yes }))).toMatch(/^This confirmation has expired/)
    for (const forged of ['ABCD2345', 'not-a-code', 42]) {
      expect(h.textOf(await h.call({ id: ID }, { canAsk: true, requestState: forged, inputResponses: yes }))).toMatch(/^This confirmation has expired/)
    }
    expect(h.deletes()).toHaveLength(0)
    expect(h.entries.filter(e => e.detail === 'confirm_invalid')).toHaveLength(7)
  })

  it('a client that cannot show a form cannot run critical tools; nothing is read or changed', async () => {
    const h = setup()
    for (const ask of [undefined, { canAsk: false }, { canAsk: false, requestState: 'ABCD2345', inputResponses: answer('accept', true) }]) {
      expect(h.textOf(await h.call({ id: ID }, ask))).toMatch(/^This change needs your confirmation in a form shown by your MCP client/)
    }
    expect(h.sent).toHaveLength(0)
    expect(h.entries.map(e => e.detail)).toEqual(['confirm_unsupported', 'confirm_unsupported', 'confirm_unsupported'])
  })

  it('the first round counts as a read; only the change counts as a write', async () => {
    const h = setup({ writesPerMinute: 1 })
    const first = await h.ask1({ id: ID })
    const second = await h.ask1({ id: OTHER })
    expect(h.textOf(await h.call({ id: ID }, { canAsk: true, requestState: first, inputResponses: answer('accept', true) }))).toContain('deleted')
    const limited = await h.call({ id: OTHER }, { canAsk: true, requestState: second, inputResponses: answer('accept', true) })
    expect(h.textOf(limited)).toMatch(/^Too many changes in a minute/)
  })

  it('checks definitions: critical tools need a preview, and others must not have one', () => {
    const base = { title: 'T', description: 'D', filter: true as const, run: () => Promise.resolve({}) }
    expect(() => defineTool({ ...base, name: 'a', kind: 'critical', input: {} })).toThrow(/need a preview/)
    expect(() => defineTool({ ...base, name: 'b', kind: 'write', input: {}, preview: () => Promise.resolve('x') })).toThrow(/need a preview/)
  })
})

// --- Over MCP, with a real client playing the user ------------------------------------------

describe('critical tools over MCP (2026-07-28)', () => {
  let running: RunningServer | undefined
  let handler: McpHttpHandler | undefined
  let client: Client | undefined

  afterEach(async () => {
    await client?.close().catch(() => undefined)
    await handler?.close()
    await running?.close(100)
    running = handler = client = undefined
  })

  /**
   * `user` answers the form; leave it out for a client that can't show forms. Like Claude Code,
   * the client probes for the 2026-07-28 protocol (`auto`); `legacy` speaks 2025 only.
   */
  async function connect(user?: (message: string) => Record<string, unknown>, mode: 'auto' | 'legacy' = 'auto') {
    const k = fakeKanvaro()
    const { runtime, entries } = runtimeWith(k.fetchImpl)
    const app = createApp({ log, readiness: { database: () => Promise.resolve(), kanvaro: () => Promise.resolve() }, trustProxy: false })
    running = await startServer(app, '127.0.0.1', 0)
    handler = createMcpEndpoint(log, { tools: [itemDelete], runtime })
    const signIn: RequestHandler = (_req, _res, next) => runSignedIn(signedInAs(), () => next())
    mountMcp(app, handler, { publicBaseUrl: running.url, host: '127.0.0.1', allowedOrigins: [], authenticate: signIn, log })
    finishApp(app)
    const shown: string[] = []
    client = new Client({ name: 't', version: '1' }, { versionNegotiation: { mode }, ...(user ? { capabilities: { elicitation: { form: {} } } } : {}) })
    if (user) {
      client.setRequestHandler('elicitation/create', request => {
        const message = (request.params as { message: string }).message
        shown.push(message)
        return Promise.resolve(user(message) as never)
      })
    }
    await client.connect(new StreamableHTTPClientTransport(new URL(`${running.url}/mcp`)))
    const textOf = (r: unknown) => ((r as { content: { text: string }[] }).content).map(c => c.text).join('\n')
    return { ...k, entries, shown, call: (args: Record<string, unknown>) => client!.callTool({ name: 'item_delete', arguments: args }), textOf }
  }

  it('the user sees the summary in the client; the change runs after they confirm', async () => {
    const c = await connect(() => ({ action: 'accept', content: { confirm: true } }))
    const r = await c.call({ id: ID })
    expect(r.isError).toBeFalsy()
    expect(JSON.parse(c.textOf(r))).toEqual({ deleted: true })
    expect(c.shown).toEqual(['Delete task "Fix login".\n\nMake this change? Nothing has changed yet.'])
    expect(c.deletes()).toEqual([`DELETE /api/tasks/${ID}`])
    expect(c.entries.map(e => e.detail)).toEqual(['confirm_requested', 'confirmed'])
  })

  it('when the user declines, nothing changes and the AI is told so', async () => {
    const c = await connect(() => ({ action: 'decline' }))
    const r = await c.call({ id: ID })
    expect(r.isError).toBe(true)
    expect(c.textOf(r)).toBe('You did not confirm the change, so nothing was changed.')
    expect(c.deletes()).toHaveLength(0)
  })

  it('a client without forms is refused before anything is read', async () => {
    const c = await connect()
    const r = await c.call({ id: ID })
    expect(r.isError).toBe(true)
    expect(c.textOf(r)).toMatch(/^This change needs your confirmation in a form/)
    expect(c.sent).toHaveLength(0)
  })

  it('an older (2025) client is refused too: this server keeps no session to ask it in', async () => {
    const c = await connect(() => ({ action: 'accept', content: { confirm: true } }), 'legacy')
    const r = await c.call({ id: ID })
    expect(r.isError).toBe(true)
    expect(c.textOf(r)).toMatch(/^This change needs your confirmation in a form/)
    expect(c.shown).toHaveLength(0)
    expect(c.deletes()).toHaveLength(0)
  })
})
