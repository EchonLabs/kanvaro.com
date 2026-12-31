/**
 * Task 5b "done when" for finance_write (C8): each role changes a project's money only as far as
 * Kanvaro allows it, after confirming; a refused change leaves the money as it was; a budget
 * entry's description can be changed without breaking the budget (F29); and nobody changes the
 * money of a project they are not on. The test plays the user (accept). Run against the local test
 * instance (0.7):
 *   node tools/run-live.mjs test/live/tools-critical-finance.live.test.ts
 *
 * Per role, admin creates a throwaway project with a budget, expenses on, the role and one more
 * person on its team. Projects are named "MCP Test write fin …" and removed at the end with their
 * budget entries, expenses, income and burn rates.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, describe, expect, it } from 'vitest'
import { BASE, LIVE, ROLES, asUser, creds, data, login } from '../helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write fin'
const BETA = data?.projects.beta ?? ''
const BETA_ROLES = new Set(['admin', 'human_resource', 'project_manager', 'custom'])
const today = () => new Date().toISOString().slice(0, 10)

describe.skipIf(!LIVE)('finance_write as each test role (live Kanvaro)', () => {
  const projectIds: ObjectId[] = []
  const matrix: Record<string, Record<string, string>> = {}
  let mongo: MongoClient | undefined
  const db = async () => (mongo ??= await new MongoClient(URI).connect()).db()
  const count = async (coll: string, filter: Record<string, unknown>) => (await db()).collection(coll).countDocuments(filter)

  afterAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) return
    const d = await db()
    const removed: Record<string, number> = {}
    for (const c of ['budgetentries', 'expenses', 'projectincomes', 'burnrates']) removed[c] = (await d.collection(c).deleteMany({ project: { $in: projectIds } })).deletedCount
    removed.projects = (await d.collection('projects').deleteMany({ name: { $regex: `^${P}` } })).deletedCount
    await mongo?.close()
    console.warn('finance_write matrix (ok = done after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('removed', removed)
  })

  it.each(ROLES)('%s', async role => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the finance test cleans up a local database only')
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    const teammate = creds.users[role === 'viewer' ? 'tester' : 'viewer']!.id

    // A project with a budget (made directly: project_create doesn't take budgets).
    const token = await login('admin')
    const made = await fetch(`${BASE}/api/projects`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: `${P} ${role}`, startDate: today(), budget: { total: 0, spent: 0, currency: 'USD', categories: { materials: 0, overhead: 0, external: 0 } } }) })
    const id = ((await made.json()) as { data?: { _id?: string } }).data!._id!
    const oid = new ObjectId(id)
    projectIds.push(oid)
    for (const memberId of role === 'admin' ? [teammate] : [creds.users[role]!.id, teammate]) {
      expect((await admin('project_team', { id, action: 'add_member', memberId, role: 'project_member' })).error, 'team set up').toBe(false)
    }
    expect((await admin('project_team', { id, action: 'set_settings', settings: { allowExpenseTracking: true } })).error, 'expenses on').toBe(false)
    const total = async () => ((await (await db()).collection('projects').findOne({ _id: oid }))?.budget as { total?: number } | undefined)?.total

    /** The role tries; refused means nothing was stored. */
    const tryStep = async (col: string, args: Record<string, unknown>, stored: () => Promise<number>) => {
      const before = await stored()
      const r = await as('finance_write', { projectId: id, ...args })
      row[col] = r.error ? 'no' : 'ok'
      expect(await stored(), `${col}: ${r.text}`).toBe(r.error ? before : before + 1)
      return r
    }

    await tryStep('budget', { action: 'add_budget', amount: 5000, category: 'external', description: `${P} agency` }, () => count('budgetentries', { project: oid }))
    if (row.budget === 'no') expect((await admin('finance_write', { projectId: id, action: 'add_budget', amount: 5000, category: 'external', description: `${P} agency` })).error, 'admin adds a budget entry').toBe(false)
    expect(await total(), 'budget total').toBe(5000)
    // F29: a description-only change, which Kanvaro alone fails on; through MCP it works and the total stays.
    const entry = await (await db()).collection('budgetentries').findOne({ project: oid })
    const renamed = await as('finance_write', { projectId: id, action: 'update_budget', entryId: String(entry!._id), description: `${P} agency (phase 2)` })
    row['budget_edit'] = renamed.error ? 'no' : 'ok'
    expect((await (await db()).collection('budgetentries').findOne({ _id: entry!._id }))?.description, `budget edit: ${renamed.text}`).toBe(renamed.error ? `${P} agency` : `${P} agency (phase 2)`)
    expect(await total(), 'budget total unchanged by a description edit').toBe(5000)

    const exp = await tryStep('expense', { action: 'add_expense', name: `${P} laptops`, unitPrice: 1500, quantity: 2, expenseDate: today(), category: 'materials' }, () => count('expenses', { project: oid }))
    if (!exp.error) expect((await (await db()).collection('expenses').findOne({ project: oid }))?.fullAmount, 'expense total').toBe(3000)
    const inc = await tryStep('income', { action: 'add_income', invoiceNumber: `${P}-1`, category: 'consulting', description: 'Phase 1', utilizableBudget: 8000, approvedDate: today() }, () => count('projectincomes', { project: oid }))
    if (!inc.error) {
      // Kanvaro's income PUT replaces the whole entry: a one-field change must keep the rest (PR #954 review).
      const before = await (await db()).collection('projectincomes').findOne({ project: oid })
      const up = await as('finance_write', { projectId: id, action: 'update_income', incomeId: String(before!._id), description: 'Phase 1 (revised)' })
      expect(up.error, `income edit: ${up.text}`).toBe(false)
      const after = await (await db()).collection('projectincomes').findOne({ _id: before!._id })
      expect([after?.description, after?.invoiceNumber, after?.utilizableBudget, String(after?.approvedDate)], 'only the description changed')
        .toEqual(['Phase 1 (revised)', before!.invoiceNumber, 8000, String(before!.approvedDate)])
    }
    await tryStep('burn_rate', { action: 'record_burn_rate', date: today(), plannedBurn: 100, actualBurn: 120, velocity: 10, capacity: 80, utilization: 0.75 }, () => count('burnrates', { project: oid }))
    const rate = await as('finance_write', { projectId: id, action: 'set_member_rate', memberId: teammate, hourlyRate: 95 })
    row['rate'] = rate.error ? 'no' : 'ok'
    const stored = ((await (await db()).collection('projects').findOne({ _id: oid }))?.teamMembers as { memberId: unknown; hourlyRate?: number }[]).find(m => String(m.memberId) === teammate)?.hourlyRate
    if (rate.error) expect(stored, `rate refused: ${rate.text}`).not.toBe(95)
    else expect(stored, 'rate set').toBe(95)

    // Beta: nobody outside it changes its money.
    if (!BETA_ROLES.has(role)) {
      const before = await count('budgetentries', { project: new ObjectId(BETA) })
      const r = await as('finance_write', { projectId: BETA, action: 'add_budget', amount: 1, category: 'other', description: `${P} beta` })
      row['beta'] = r.error ? 'no' : 'ok'
      expect(r.error && r.summary === undefined, `Beta: ${r.text}`).toBe(true)
      expect(await count('budgetentries', { project: new ObjectId(BETA) }), 'Beta budget unchanged').toBe(before)
    }
  }, 180_000)
})
