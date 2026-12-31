/**
 * Shared setup for the live tests (KANVARO_LIVE=1): the local test instance (0.7), its
 * git-ignored credentials and data, and a way to call any tool as one test user. Sign-in is
 * bypassed: the user's Kanvaro token from Kanvaro's own login goes in the signed-in context.
 */
import fs from 'node:fs'
import { noAudit } from '../../src/audit.js'
import { runSignedIn } from '../../src/auth/context.js'
import type { TokenExchanger } from '../../src/auth/exchange.js'
import { createKanvaroClient } from '../../src/kanvaro/client.js'
import { createLogger } from '../../src/log.js'
import type { ToolRuntime } from '../../src/tools/define.js'
import { tools } from '../../src/tools/index.js'
import { createRateLimiter } from '../../src/tools/limits.js'

export const LIVE = process.env.KANVARO_LIVE === '1'
const here = new URL('../../tools/', import.meta.url)
const read = (f: string): unknown => JSON.parse(fs.readFileSync(new URL(f, here), 'utf8'))

export type TestData = { base: string; projects: Record<string, string>; tasks: Record<string, string>; epic: string; sprint: string; timeEntries: string[]; customRole: string }
export const creds = LIVE ? (read('.test-users.json') as { users: Record<string, { id: string; email: string; password: string }> }) : { users: {} }
export const data = LIVE ? (read('.test-data.json') as TestData) : undefined
export const BASE = process.env.KANVARO_URL ?? data?.base ?? 'http://localhost:3000'
export const ROLES = ['admin', 'human_resource', 'project_manager', 'custom', 'qa_engineer', 'team_member', 'tester', 'client', 'viewer'] as const

export async function login(role: string): Promise<string> {
  const u = creds.users[role]
  if (!u) throw new Error(`no credentials for ${role}`)
  const r = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) })
  const c = r.headers.getSetCookie().map(x => x.split(';')[0] ?? '').find(x => x.startsWith('accessToken='))
  if (!c) throw new Error(`login ${role}: ${r.status}`)
  return c.slice('accessToken='.length)
}

const runtime: ToolRuntime = {
  kanvaro: createKanvaroClient({ baseUrl: BASE, timeoutMs: 30_000 }),
  audit: noAudit,
  limiter: createRateLimiter({ readsPerMinute: 10_000, writesPerMinute: 10_000 }),
  log: createLogger({ level: 'error', destination: { write: () => undefined } }),
}

const noExchange = { exchange: () => Promise.reject(new Error('live test: no exchange')), exchangeWithInfo: () => Promise.reject(new Error('no')), invalidate: () => undefined, size: 0 } as unknown as TokenExchanger

export type LiveResult = { error: boolean; text: string; json: { data?: Record<string, unknown> & { _id?: string } } | undefined; summary?: string }

/**
 * Signs in as `role` and returns a function that calls a tool as that user. A critical tool runs
 * both rounds, the test playing the user: `answer` is what they do with the confirmation form
 * (default accept); `summary` is what the form showed.
 */
export async function asUser(role: string) {
  const token = await login(role)
  const ctx = { requestId: `live-${role}`, mcp: { token: 'mcp', userId: creds.users[role]!.id, clientId: 'kanvaro-claude-code', scopes: ['kanvaro'], expiresAt: 9e9, jti: 'j' }, kanvaro: { token, expiresAt: 9e9 }, exchanger: noExchange }
  return async (name: string, args: Record<string, unknown>, answer: 'accept' | 'decline' = 'accept'): Promise<LiveResult> => {
    const tool = tools.find(t => t.name === name)
    if (!tool) throw new Error(`no tool ${name}`)
    let r = (await runSignedIn(ctx, () => tool.call(args, runtime, { canAsk: true }))) as Record<string, unknown>
    let summary: string | undefined
    if (r.resultType === 'input_required') {
      summary = (r.inputRequests as { confirm: { params: { message: string } } }).confirm.params.message
      const inputResponses = { confirm: answer === 'accept' ? { action: 'accept', content: { confirm: true } } : { action: 'decline' } }
      const requestState = r.requestState
      r = await runSignedIn(ctx, () => tool.call(args, runtime, { canAsk: true, requestState, inputResponses }))
    }
    const text = ((r.content ?? []) as { text: string }[]).map(c => c.text).join('\n')
    const error = r.isError === true
    return { error, text, json: error ? undefined : (JSON.parse(text.split('\n')[0] ?? 'null') as LiveResult['json']), ...(summary ? { summary } : {}) }
  }
}
