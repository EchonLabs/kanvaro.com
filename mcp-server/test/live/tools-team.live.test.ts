/**
 * Phase 6 "done when": team_overview as each of the 9 test users against a real Kanvaro. Admin,
 * HR, the project manager and the custom-role user see both test projects; team member, QA,
 * tester, client and viewer only their own (the 0.7 baseline). Each user's overview holds
 * exactly the open tasks Kanvaro's own task list gives them, and never a rate or a secret.
 * Read only. Run against the local test instance (0.7):
 *   node tools/run-live.mjs test/live/tools-team.live.test.ts
 */
import { afterAll, describe, expect, it } from 'vitest'
import { BASE, LIVE, ROLES, asUser, data, login } from '../helpers/live.js'

/** Roles that see every project (0.7 §3). */
const ALL = new Set(['admin', 'human_resource', 'project_manager', 'custom'])
const SECRETS = /passwordReset|"password"|"token"|hourlyRate|billingRate|memberRates|"email"/i

describe.skipIf(!LIVE)('team_overview as each test role (live Kanvaro)', () => {
  const rows: string[] = []
  afterAll(() => {
    console.warn('team_overview: role, projects in progress, open tasks, overdue, blocked')
    for (const r of rows) console.warn(r)
  })

  it.each(ROLES)('%s', async who => {
    const as = await asUser(who)
    const alpha = data!.projects.alpha!, beta = data!.projects.beta!

    // Progress: which projects this user's tasks come from.
    const prog = await as('team_overview', { view: 'progress' })
    expect(prog.error, prog.text).toBe(false)
    expect(prog.text).not.toMatch(SECRETS)
    const seen = new Set(((prog.json as unknown as { projects: { project: { id: string } }[] }).projects).map(p => p.project.id))
    if (ALL.has(who)) {
      expect([...seen], 'sees both test projects').toEqual(expect.arrayContaining([alpha, beta]))
    } else {
      expect(seen.has(beta), 'never Beta').toBe(false)
      expect([...seen].every(id => id === alpha), `only Alpha: ${[...seen].join(', ')}`).toBe(true)
    }

    // By person: exactly the open tasks Kanvaro's own list gives this user.
    const mine = await as('team_overview', { view: 'by_person' })
    expect(mine.error, mine.text).toBe(false)
    expect(mine.text).not.toMatch(SECRETS)
    const j = mine.json as unknown as { openTasks: number; note?: string; people: { tasks: { id: string }[]; more?: number }[] }
    const direct = await (await fetch(`${BASE}/api/tasks?excludeStatus=done,cancelled&limit=500`, { headers: { Cookie: `accessToken=${await login(who)}` } })).json() as { pagination?: { total?: number } }
    expect(j.openTasks, 'same open tasks as Kanvaro\'s list').toBe(Math.min(500, direct.pagination?.total ?? -1))

    // At risk, and a project the user can't open.
    const risk = await as('team_overview', { view: 'at_risk' })
    expect(risk.error, risk.text).toBe(false)
    expect(risk.text).not.toMatch(SECRETS)
    const r = risk.json as unknown as { overdue: { count: number }; blocked: { count: number } }
    // The test data has a task waiting on an unfinished one; roles that see every project must
    // find it (Kanvaro's list once stopped filling in dependencies and this went silently to 0).
    if (ALL.has(who)) expect(r.blocked.count, 'finds the blocked test task').toBeGreaterThan(0)
    const hidden = await as('team_overview', { view: 'by_person', projectId: beta })
    expect(hidden.error, `Beta: ${hidden.text}`).toBe(!ALL.has(who))

    rows.push([who.padEnd(16), [...seen].map(id => (id === alpha ? 'alpha' : id === beta ? 'beta' : 'other')).sort().join('+').padEnd(20), String(j.openTasks).padEnd(6), String(r.overdue.count).padEnd(6), String(r.blocked.count)].join(''))
  }, 120_000)
})
