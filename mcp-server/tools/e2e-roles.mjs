// End-to-end check for every test role, through the real sign-in (task 4.3 / 8.1):
// Kanvaro login → consent → code + PKCE → MCP access token → MCP server (token check,
// token exchange at Kanvaro) → every read tool. Compares with the 0.7 baseline and scans
// every result for secrets and rates. Finishes by revoking the sign-in.
//
// Needs: Kanvaro with the OAuth sign-in (K-1..K-7) and the 0.7 test data, and this MCP
// server, both running locally. Credentials and ids come from the git-ignored files.
//   node mcp-server/tools/e2e-roles.mjs [kanvaroUrl] [mcpUrl] [--why]
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2).filter(a => !a.startsWith('--'))
/** --why: print Kanvaro's reason for each refused call. */
const WHY = process.argv.includes('--why')
const K = args[0] ?? 'http://localhost:3000'
const M = args[1] ?? 'http://localhost:3100/mcp'
const CLIENT = 'kanvaro-claude-code'
const REDIRECT = 'http://localhost:33418/callback'
const users = JSON.parse(fs.readFileSync(path.join(here, '.test-users.json'), 'utf8')).users
const d = JSON.parse(fs.readFileSync(path.join(here, '.test-data.json'), 'utf8'))

/** 0.7 §3: projects seen, test tasks seen (of 9), Beta task readable. */
const BASELINE = {
  admin: [['alpha', 'beta'], 9, true],
  human_resource: [['alpha', 'beta'], 9, true],
  project_manager: [['alpha', 'beta'], 9, true],
  custom: [['alpha', 'beta'], 9, true],
  qa_engineer: [['alpha'], 7, false],
  team_member: [['alpha'], 4, false],
  tester: [['alpha'], 1, false],
  client: [['alpha'], 0, false],
  viewer: [['alpha'], 0, false],
}
const SECRETS = [/passwordReset/i, /"password"/i, /"token"/i, /"otp"/i, /\$__/]
/** Rates, budgets and costs: allowed only in finance_get and the money reports. */
const RATES = [/hourlyRate/i, /billingRate/i, /memberRates/i, /"budget"/i, /"cost"/i]
const MONEY = /^(reports\.(budget|burn_rate)|finance_get\.\w+)$/

async function signIn(role) {
  const u = users[role]
  const login = await fetch(`${K}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) })
  const cookies = login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  if (!cookies.includes('accessToken=')) throw new Error(`login ${login.status}`)
  const verifier = crypto.randomBytes(32).toString('base64url')
  const state = crypto.randomBytes(8).toString('hex')
  const approve = await fetch(`${K}/api/oauth/authorize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookies, Origin: K, 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify({ action: 'approve', client_id: CLIENT, redirect_uri: REDIRECT, response_type: 'code', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state, resource: M, scope: 'kanvaro' }),
  })
  const { redirectUrl } = await approve.json()
  if (!redirectUrl) throw new Error(`consent ${approve.status}`)
  const back = new URL(redirectUrl)
  if (back.searchParams.get('state') !== state || back.searchParams.get('iss') !== K) throw new Error('state or iss mismatch')
  const tok = await fetch(`${K}/api/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: CLIENT, code: back.searchParams.get('code'), redirect_uri: REDIRECT, code_verifier: verifier, resource: M }) })
  const t = await tok.json()
  if (!t.access_token) throw new Error(`token ${tok.status} ${t.error}`)
  return t
}

async function rpc(token, method, params) {
  const r = await fetch(M, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25', Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`${method}: HTTP ${r.status}`)
  return text.startsWith('{') ? JSON.parse(text) : JSON.parse(text.split('\n').find(l => l.startsWith('data: ')).slice(6))
}

async function checkRole(role) {
  const [projectsExpected, tasksExpected, betaExpected] = BASELINE[role]
  const problems = []
  const tokens = await signIn(role)
  const outputs = []
  const call = async (name, args) => {
    let res = (await rpc(tokens.access_token, 'tools/call', { name, arguments: args })).result
    // Each role makes more calls than the server's per-minute limit: wait it out once.
    const wait = /Try again in (\d+) seconds/.exec(res.content[0]?.text ?? '')
    if (res.isError && wait) {
      await new Promise(r => setTimeout(r, (Number(wait[1]) + 1) * 1000))
      res = (await rpc(tokens.access_token, 'tools/call', { name, arguments: args })).result
    }
    const text = res.content.map(c => c.text).join('\n')
    const kind = args.report ?? args.part
    outputs.push([kind ? `${name}.${kind}` : name, res.isError ? 'refused' : 'ok', text])
    return { error: res.isError === true, text, json: res.isError ? undefined : JSON.parse(text.split('\n')[0]) }
  }

  const listed = (await rpc(tokens.access_token, 'tools/list', {})).result.tools.length

  const projects = await call('projects_list', { limit: 100 })
  const seen = new Set((projects.json?.data ?? []).map(p => p._id))
  const projectsSeen = ['alpha', 'beta'].filter(k => seen.has(d.projects[k]))
  if (projectsSeen.join() !== projectsExpected.join()) problems.push(`projects ${projectsSeen} ≠ ${projectsExpected}`)

  const testTasks = new Set(Object.values(d.tasks))
  let visible = 0
  for (let page = 1; page <= 20; page++) {
    const r = await call('tasks_list', { limit: 100, page })
    const items = r.json?.data ?? []
    visible += items.filter(t => testTasks.has(t._id)).length
    if (items.length < 100) break
  }
  if (visible !== tasksExpected) problems.push(`tasks ${visible} ≠ ${tasksExpected}`)

  const beta = await call('task_get', { id: d.tasks.beta_secret })
  if (beta.error === betaExpected) problems.push(`Beta task ${beta.error ? 'refused' : 'readable'}`)

  const alpha = d.projects.alpha
  const story = typeof d.stories[0] === 'string' ? d.stories[0] : (d.stories[0]?.id ?? d.stories[0]?._id)
  await call('project_get', { id: alpha, include: ['team', 'insights', 'statuses', 'task_categories', 'versions', 'attachments', 'working_calendar', 'member_capacity', 'standup_settings'] })
  await call('project_tasks', { id: alpha })
  await call('tasks_list', { view: 'backlog', projectId: alpha })
  await call('task_get', { id: d.tasks.overdue, include: ['history', 'dependencies', 'attachments'] })
  await call('stories_list', { projectId: alpha })
  if (story) await call('story_get', { id: story, include: ['attachments'] })
  await call('epics_list', { projectId: alpha })
  await call('epic_get', { id: d.epic, include: ['attachments'] })
  await call('sprints_list', { projectId: alpha })
  await call('sprint_get', { id: d.sprint, include: ['analytics', 'planning_session', 'planning_checklist', 'standups', 'poker_sessions', 'attachments'] })
  await call('sprint_events', { sprintId: d.sprint })
  const mine = await call('my_standup', {})
  if (mine.json?.standupId) await call('standup_get', { id: mine.json.standupId, include: ['blockers', 'summary', 'debt'], memberId: 'me' })
  await call('standup_health', { sprintId: d.sprint })
  await call('standup_health', { oversight: true })
  await call('poker_get', {})
  await call('dashboard', {})
  await call('activity_list', { projectId: alpha, dateRange: 'month' })
  await call('calendar', { from: '2026-01-01', to: '2027-12-31' })
  await call('notifications_list', {})
  for (const report of ['overview', 'budget', 'burn_rate', 'velocity', 'sprint', 'team_performance', 'gantt']) {
    await call('reports', { report, projectId: alpha })
  }
  await call('reports', { report: 'gantt' })
  // F15: Beta's budget report never for those who can't see Beta (others also need REPORTING_VIEW).
  const betaBudget = await call('reports', { report: 'budget', projectId: d.projects.beta })
  if (!betaExpected && !betaBudget.error) problems.push('Beta budget report readable')
  // Group 4: organisation, finance, testing, docs.
  for (const part of ['profile', 'settings', 'holidays', 'roles', 'time_tracking_settings']) await call('organization_get', { part })
  for (const part of ['budget', 'burn_rate', 'expenses', 'income']) await call('finance_get', { part, projectId: alpha })
  await call('finance_get', { part: 'budget' })
  for (const part of ['test_cases', 'test_plans', 'test_suites', 'test_executions', 'test_reports']) await call('testing_get', { part, projectId: alpha })
  await call('docs_get', { part: 'docs', search: 'sprint' })
  for (const part of ['document_templates', 'project_templates', 'task_templates']) await call('docs_get', { part })
  // Beta's finances never for those who can't see Beta.
  const betaFinance = await call('finance_get', { part: 'budget', projectId: d.projects.beta })
  if (!betaExpected && !betaFinance.error) problems.push('Beta finance readable')
  // Groups 5 and 6: people, search, time tracking.
  await call('people_list', { limit: 100 })
  await call('people_list', { id: users[role].id })
  for (const part of ['entries', 'summary', 'my_timer', 'team_timers', 'employees', 'report']) await call('time_view', { part })
  await call('time_view', { part: 'entries', memberId: 'me' })
  await call('time_view', { part: 'employee_projects', memberId: users[role].id })
  await call('search', { search: 'MCP Test' })
  // Search finds nothing in Beta for those who can't see it.
  const betaSearch = await call('search', { search: 'Beta' })
  if (!betaExpected && /MCP Test Beta|Beta-only|Beta budget/.test(betaSearch.text)) problems.push('Beta found by search')

  for (const [name, , text] of outputs) {
    if (/Something went wrong in the Kanvaro MCP server/.test(text)) problems.push(`${name}: internal error`)
    for (const bad of SECRETS) if (bad.test(text)) problems.push(`${name}: contains ${bad}`)
    if (!MONEY.test(name)) for (const bad of RATES) if (bad.test(text)) problems.push(`${name}: contains ${bad}`)
  }

  // Sign out: revoke the refresh token; refreshing must then fail.
  await fetch(`${K}/api/oauth/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokens.refresh_token, client_id: CLIENT }) })
  const refresh = await fetch(`${K}/api/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: CLIENT, refresh_token: tokens.refresh_token }) })
  if (refresh.status === 200) problems.push('refresh still works after revoke')

  const refused = outputs.filter(o => o[1] === 'refused').map(o => o[0])
  const why = outputs.filter(o => o[1] === 'refused').map(o => [o[0], o[2].split(/\r?\n/)[0].slice(0, 140)])
  return { role, why, listed, calls: outputs.length, projects: projectsSeen.join('+'), tasks: visible, beta: beta.error ? 'no' : 'yes', refused, problems }
}

let failed = 0
for (const role of Object.keys(BASELINE)) {
  try {
    const r = await checkRole(role)
    if (r.problems.length) failed++
    console.log(`${r.problems.length ? 'FAIL' : 'ok  '} ${role.padEnd(16)} tools ${r.listed}, calls ${String(r.calls).padStart(2)}, projects ${r.projects.padEnd(10)} tasks ${r.tasks}, Beta ${r.beta.padEnd(3)} refused: ${[...new Set(r.refused)].join(', ') || '-'}`)
    for (const p of r.problems) console.log(`       ${p}`)
    if (WHY) for (const [name, why] of r.why) console.log(`       refused ${name}: ${why}`)
  } catch (err) {
    failed++
    console.log(`FAIL ${role.padEnd(16)} ${err.message}`)
  }
}
console.log(failed ? `\n${failed} role(s) failed` : '\nAll roles match the baseline; no secrets or rates in any result.')
process.exitCode = failed ? 1 : 0
