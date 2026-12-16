/**
 * Task 4.3 "done when": every read tool (groups 1 and 2 so far), run as each of the 9 test users against a real
 * Kanvaro, returns what Kanvaro returns to that user (baseline: docs/phase-0/0.7) and never
 * a reset code, password or rate.
 *
 * Needs the local test instance (0.7) and its git-ignored credentials:
 *   node tools/run-live.mjs test/live/tools-roles.live.test.ts
 * Skipped otherwise. Sign-in is bypassed: each user's Kanvaro token (from Kanvaro's own login)
 * is put in the signed-in context, so this tests the tools, not OAuth.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { noAudit } from '../../src/audit.js'
import { runSignedIn } from '../../src/auth/context.js'
import type { TokenExchanger } from '../../src/auth/exchange.js'
import { createKanvaroClient } from '../../src/kanvaro/client.js'
import { createLogger } from '../../src/log.js'
import type { ToolRuntime } from '../../src/tools/define.js'
import { tools } from '../../src/tools/index.js'
import { createRateLimiter } from '../../src/tools/limits.js'

const LIVE = process.env.KANVARO_LIVE === '1'
const here = new URL('../../tools/', import.meta.url)
const read = (f: string): unknown => JSON.parse(fs.readFileSync(new URL(f, here), 'utf8'))
const creds = LIVE ? (read('.test-users.json') as { users: Record<string, { id: string; email: string; password: string }> }) : { users: {} }
const data = LIVE ? (read('.test-data.json') as { base: string; projects: Record<string, string>; tasks: Record<string, string>; epic: string; stories: { id?: string; _id?: string }[] | string[]; sprint: string }) : undefined
const BASE = process.env.KANVARO_URL ?? data?.base ?? 'http://localhost:3000'

/** Expected per role (0.7 §3): projects seen, test tasks seen (of 9), Beta task readable. */
const BASELINE: Record<string, { projects: string[]; tasks: number; beta: boolean }> = {
  admin: { projects: ['alpha', 'beta'], tasks: 9, beta: true },
  human_resource: { projects: ['alpha', 'beta'], tasks: 9, beta: true },
  project_manager: { projects: ['alpha', 'beta'], tasks: 9, beta: true },
  custom: { projects: ['alpha', 'beta'], tasks: 9, beta: true },
  qa_engineer: { projects: ['alpha'], tasks: 7, beta: false },
  team_member: { projects: ['alpha'], tasks: 4, beta: false },
  tester: { projects: ['alpha'], tasks: 1, beta: false },
  client: { projects: ['alpha'], tasks: 0, beta: false },
  viewer: { projects: ['alpha'], tasks: 0, beta: false },
}

const SECRETS = [/passwordReset/i, /"password"/i, /"token"/i, /"otp"/i, /\$__/]
/** Rates, budgets and costs: allowed only in finance_get and the money reports. */
const RATES = [/hourlyRate/i, /billingRate/i, /memberRates/i, /"budget"/i, /"cost"/i]
const MONEY = /^(reports\.(budget|burn_rate)|finance_get\.\w+):/

async function login(role: string): Promise<string> {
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
  limiter: createRateLimiter({ readsPerMinute: 10_000 }),
  log: createLogger({ level: 'error', destination: { write: () => undefined } }),
}

const noExchange = { exchange: () => Promise.reject(new Error('live test: no exchange')), exchangeWithInfo: () => Promise.reject(new Error('no')), invalidate: () => undefined, size: 0 } as unknown as TokenExchanger

describe.skipIf(!LIVE)('read tools as each test role (live Kanvaro)', () => {
  it.each(Object.keys(BASELINE))('%s', async role => {
    const d = data!
    const storyId = (() => { const s = d.stories[0]; return typeof s === 'string' ? s : (s?.id ?? s?._id ?? '') })()
    const testTasks = new Set(Object.values(d.tasks))
    const expected = BASELINE[role]!
    const token = await login(role)
    const ctx = { requestId: `live-${role}`, mcp: { token: 'mcp', userId: creds.users[role]!.id, clientId: 'kanvaro-claude-code', scopes: ['kanvaro'], expiresAt: 9e9, jti: 'j' }, kanvaro: { token, expiresAt: 9e9 }, exchanger: noExchange }
    const outputs: string[] = []
    const call = async (name: string, args: Record<string, unknown>) => {
      const tool = tools.find(t => t.name === name)!
      const r = await runSignedIn(ctx, () => tool.call(args, runtime))
      const text = (r.content as { text: string }[]).map(c => c.text).join('\n')
      const kind = args.report ?? args.part
      outputs.push(`${typeof kind === 'string' ? `${name}.${kind}` : name}: ${text}`)
      return { error: r.isError === true, text, json: r.isError ? undefined : (JSON.parse(text.split('\n')[0] ?? 'null') as { data?: unknown; include?: Record<string, unknown> }) }
    }

    // Projects seen.
    const projects = await call('projects_list', { limit: 100 })
    expect(projects.error, projects.text).toBe(false)
    const seen = new Set(((projects.json?.data ?? []) as { _id: string }[]).map(p => p._id))
    expect(['alpha', 'beta'].filter(k => seen.has(d.projects[k]!)), 'projects').toEqual(expected.projects)

    // Test tasks seen (all pages).
    let visible = 0
    for (let page = 1; page <= 20; page++) {
      const r = await call('tasks_list', { limit: 100, page })
      expect(r.error, r.text).toBe(false)
      const items = (r.json?.data ?? []) as { _id: string }[]
      visible += items.filter(t => testTasks.has(t._id)).length
      if (items.length < 100) break
    }
    expect(visible, 'test tasks visible').toBe(expected.tasks)

    // A Beta task: readable, or a plain "not found".
    const beta = await call('task_get', { id: d.tasks.beta_secret })
    expect(beta.error ? 'refused' : 'ok', beta.text).toBe(expected.beta ? 'ok' : 'refused')
    if (!expected.beta) expect(beta.text).toBe('Not found, or you do not have access to it.')

    // Every other group-1 tool runs (refusals are allowed; crashes and leaks are not).
    const alpha = d.projects.alpha!
    await call('project_get', { id: alpha, include: ['team', 'insights', 'statuses', 'task_categories', 'versions', 'attachments', 'working_calendar', 'member_capacity', 'standup_settings'] })
    await call('project_tasks', { id: alpha })
    await call('tasks_list', { view: 'backlog', projectId: alpha })
    await call('tasks_list', { assigneeId: 'me' })
    await call('task_get', { id: d.tasks.overdue, include: ['history', 'dependencies', 'attachments'] })
    await call('stories_list', { projectId: alpha })
    if (storyId) await call('story_get', { id: storyId, include: ['attachments'] })
    await call('epics_list', { projectId: alpha })
    await call('epic_get', { id: d.epic, include: ['attachments'] })
    await call('sprints_list', { projectId: alpha })
    await call('sprint_get', { id: d.sprint, include: ['analytics', 'planning_session', 'planning_checklist', 'standups', 'poker_sessions', 'attachments'] })

    // Group 2: stand-ups, planning poker, sprint events.
    await call('sprint_events', { sprintId: d.sprint })
    await call('sprint_events', { projectId: alpha })
    const mine = await call('my_standup', {})
    const standupId = (mine.json as { standupId?: string | null } | undefined)?.standupId
    if (standupId) await call('standup_get', { id: standupId, include: ['allocations', 'blockers', 'carry_forward', 'checks', 'debt', 'summary', 'variance', 'yesterday', 'sprint_close'], memberId: 'me' })
    await call('standup_health', { sprintId: d.sprint })
    await call('standup_health', { oversight: true })
    await call('poker_get', {})

    // Group 3: dashboard, activity, calendar, notifications, reports.
    await call('dashboard', {})
    await call('activity_list', { projectId: alpha, dateRange: 'month' })
    await call('activity_list', { memberId: 'me' })
    await call('calendar', { from: '2026-01-01', to: '2027-12-31' })
    await call('notifications_list', {})
    for (const report of ['overview', 'budget', 'burn_rate', 'velocity', 'sprint', 'team_performance', 'gantt']) {
      await call('reports', { report, projectId: alpha })
    }
    await call('reports', { report: 'gantt' })
    // F15: Beta's budget report never for those who can't see Beta (others also need REPORTING_VIEW).
    const betaBudget = await call('reports', { report: 'budget', projectId: d.projects.beta! })
    if (!expected.beta) expect(betaBudget.error, 'Beta budget report').toBe(true)
    // Group 4: organisation, finance, testing, docs.
    for (const part of ['profile', 'settings', 'holidays', 'roles', 'time_tracking_settings']) await call('organization_get', { part })
    for (const part of ['budget', 'burn_rate', 'expenses', 'income']) await call('finance_get', { part, projectId: alpha })
    await call('finance_get', { part: 'budget' })
    for (const part of ['test_cases', 'test_plans', 'test_suites', 'test_executions', 'test_reports']) await call('testing_get', { part, projectId: alpha })
    await call('docs_get', { part: 'docs', search: 'sprint' })
    for (const part of ['document_templates', 'project_templates', 'task_templates']) await call('docs_get', { part })
    // Beta's finances never for those who can't see Beta.
    const betaFinance = await call('finance_get', { part: 'budget', projectId: d.projects.beta! })
    if (!expected.beta) expect(betaFinance.error, 'Beta finance').toBe(true)
    // Groups 5 and 6: people, search, time tracking.
    await call('people_list', { limit: 100 })
    await call('people_list', { id: creds.users[role]!.id })
    for (const part of ['entries', 'summary', 'my_timer', 'team_timers', 'employees', 'report']) await call('time_view', { part })
    await call('time_view', { part: 'entries', memberId: 'me' })
    await call('time_view', { part: 'employee_projects', memberId: creds.users[role]!.id })
    await call('search', { search: 'MCP Test' })
    // Search finds nothing in Beta for those who can't see it.
    const betaSearch = await call('search', { search: 'Beta' })
    if (!expected.beta) expect(betaSearch.text, 'Beta in search').not.toMatch(/MCP Test Beta|Beta-only|Beta budget/)

    for (const out of outputs) {
      expect(out, 'internal error').not.toMatch(/Something went wrong in the Kanvaro MCP server/)
      for (const bad of SECRETS) expect(out, `${bad} in ${out.slice(0, 80)}`).not.toMatch(bad)
      if (!MONEY.test(out)) for (const bad of RATES) expect(out, `${bad} in ${out.slice(0, 80)}`).not.toMatch(bad)
    }
    // A short trace per role, for the report.
    console.warn(`[${role}] ` + outputs.map(o => { const [name, rest = ''] = o.split(': ', 2); return `${name}=${rest.startsWith('{') ? 'ok' : rest.slice(0, 40)}` }).join(' | '))
  }, 120_000)
})
