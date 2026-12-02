/**
 * Test harness for Kanvaro tools: a fake Kanvaro API, a signed-in context and an in-memory
 * audit log. `call(name, args)` runs one tool as the signed-in user ME.
 */
import type { AuditEntry, AuditLog } from '../../src/audit.js'
import type { SignedInContext } from '../../src/auth/context.js'
import { runSignedIn } from '../../src/auth/context.js'
import type { TokenExchanger } from '../../src/auth/exchange.js'
import { createKanvaroClient } from '../../src/kanvaro/client.js'
import { createLogger } from '../../src/log.js'
import type { CallToolResult } from '@modelcontextprotocol/server'
import type { AskUser, ToolResult, ToolRuntime } from '../../src/tools/define.js'
import { tools } from '../../src/tools/index.js'
import { createRateLimiter } from '../../src/tools/limits.js'

export const log = createLogger({ level: 'error', destination: { write: () => undefined } })
export const ME = '6650f1c2a9e4b3d2c1f00f66'
export const ID = '6650f1c2a9e4b3d2c1f00a11'

export type Reply = { status: number; body?: unknown }

/** A request the tool sent to the fake Kanvaro: method, path and parsed JSON body. */
export type Sent = { method: string; path: string; body?: unknown }

export function harness(reply: (path: string, method: string) => Reply, opts: { auditReady?: () => Promise<boolean> } = {}) {
  const calls: URL[] = []
  const sent: Sent[] = []
  /** The headers of each request, in the same order as `sent`. */
  const headers: Record<string, string>[] = []
  const fetchImpl: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    calls.push(url)
    sent.push({ method, path: url.pathname, ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as unknown } : {}) })
    headers.push({ ...(init?.headers as Record<string, string> | undefined) })
    const r = reply(url.pathname, method)
    return Promise.resolve(new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status }))
  }
  const entries: AuditEntry[] = []
  const audit: AuditLog = { record: e => { entries.push(e); return Promise.resolve() }, recordLimited: () => Promise.resolve() }
  const runtime: ToolRuntime = {
    kanvaro: createKanvaroClient({ baseUrl: 'http://kanvaro.internal', timeoutMs: 1000, fetchImpl }),
    audit, limiter: createRateLimiter(), log,
    ...(opts.auditReady ? { auditReady: opts.auditReady } : {}),
  }
  const exchanger = { exchange: () => Promise.reject(new Error('no')), exchangeWithInfo: () => Promise.reject(new Error('no')), invalidate: () => undefined, size: 0 } as unknown as TokenExchanger
  const ctx: SignedInContext = {
    requestId: 'r1', mcp: { token: 'm', userId: ME, clientId: 'kanvaro-claude-code', scopes: ['kanvaro'], expiresAt: 9e9, jti: 'j' },
    kanvaro: { token: 'k', expiresAt: 9e9 }, exchanger,
  }
  const find = (name: string) => {
    const tool = tools.find(t => t.name === name)
    if (!tool) throw new Error(`no tool ${name}`)
    return tool
  }
  const format = (result: ToolResult) => {
    const r = result as CallToolResult
    const text = (r.content ?? []).map(c => (c as { text: string }).text).join('\n')
    return { result: r, text, json: r.isError ? undefined : (JSON.parse(text.split('\n')[0] ?? '') as Record<string, unknown>) }
  }
  const call = async (name: string, args: Record<string, unknown>, ask?: AskUser) =>
    format(await runSignedIn(ctx, () => find(name).call(args, runtime, ask)))
  /**
   * A critical tool's two rounds, with the test playing the user: `summary` is what the form
   * showed (undefined if the first round was refused, which is then the result).
   */
  const confirmed = async (name: string, args: Record<string, unknown>, answer: 'accept' | 'decline' = 'accept') => {
    const first = (await runSignedIn(ctx, () => find(name).call(args, runtime, { canAsk: true }))) as Record<string, unknown>
    if (first.resultType !== 'input_required') return { summary: undefined, ...format(first as ToolResult) }
    const summary = (first.inputRequests as { confirm: { params: { message: string } } }).confirm.params.message
    const inputResponses = { confirm: answer === 'accept' ? { action: 'accept', content: { confirm: true } } : { action: 'decline' } }
    return { summary, ...(await call(name, args, { canAsk: true, requestState: first.requestState, inputResponses })) }
  }
  return { calls, sent, headers, entries, call, confirmed }
}

export const ok = (body: unknown): Reply => ({ status: 200, body })

// A populated user the way Kanvaro returns it, with fields that must never leave.
export const kanvaroUser = { _id: ME, firstName: 'Ana', lastName: 'Silva', email: 'ana@x', role: 'team_member', avatar: '/a.png', hourlyRate: 50, passwordResetOtp: '123456' }
