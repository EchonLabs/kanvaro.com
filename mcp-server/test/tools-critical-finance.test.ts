/**
 * Task 5b, C8: finance_write against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: the amounts the user is shown, the exact request
 * (budget updates always carry amount and category, F29; expense totals worked out here; rates
 * only through the team route), the server's access checks, and refusals before anyone is asked.
 */
import { describe, expect, it } from 'vitest'
import type { Reply, Sent } from './helpers/tools.js'
import { harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const OTHER_PROJECT = '6650f1c2a9e4b3d2c1f00a98'
const ENTRY = '6650f1c2a9e4b3d2c1f00e01'
const EXP = '6650f1c2a9e4b3d2c1f00e02'
const INC = '6650f1c2a9e4b3d2c1f00e03'
const SPRINT = '6650f1c2a9e4b3d2c1f00e04'
const BO = '6650f1c2a9e4b3d2c1f00b02'
const ANA = '6650f1c2a9e4b3d2c1f00b01'

type Item = Record<string, unknown>
type Perms = { globalPermissions?: string[]; projectPermissions?: Record<string, string[]>; accessibleProjects?: string[] }
const member = (...perms: string[]): Perms => ({ globalPermissions: [], projectPermissions: { [PROJECT]: perms }, accessibleProjects: [PROJECT] })
const ALL = member('financial:manage_budget', 'financial:create_expense', 'financial:create_income', 'financial:budget_handling')

function kanvaro(perms: Perms = ALL, extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (path === '/api/auth/permissions') return ok(perms)
    const base = `/api/projects/${PROJECT}`
    if (method === 'GET' && path === base) return ok({ success: true, data: { _id: PROJECT, name: 'Alpha', settings: { allowExpenseTracking: true }, teamMembers: [{ memberId: BO, hourlyRate: 80 }] } })
    if (method === 'GET' && path === `/api/budget/${ENTRY}`) return ok({ _id: ENTRY, project: { _id: PROJECT, name: 'Alpha' }, amount: 5000, currency: 'USD', category: 'external', description: 'Design agency', status: 'active' })
    if (method === 'GET' && path === `${base}/expenses`) return ok({ success: true, data: [{ _id: EXP, name: 'Laptops', unitPrice: 1500, quantity: 2, fullAmount: 3000, category: 'materials', expenseDate: '2026-12-01T00:00:00.000Z' }] })
    if (method === 'GET' && path === `${base}/income`) return ok({ success: true, data: [{ _id: INC, invoiceNumber: 'INV-12', category: 'consulting', utilizableBudget: 10000, description: 'Phase 1' }] })
    if (method === 'GET' && path === `/api/sprints/${SPRINT}`) return ok({ success: true, data: { _id: SPRINT, project: { _id: OTHER_PROJECT } } })
    if (method === 'GET' && path === `/api/users/${BO}`) return ok({ success: true, data: { _id: BO, firstName: 'Bo', lastName: 'Lee' } })
    return ok({ success: true, data: { _id: 'new', hourlyRate: 95, budget: { total: 6000 } } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('finance_write (C8)', () => {
  it('add_budget: amount, currency and category shown; positive numbers and known categories only', async () => {
    const h = kanvaro()
    const r = await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_budget', amount: 5000, category: 'external', description: 'Design agency' })
    expect(r.summary).toMatch(/^Add 5,000 USD to project "Alpha"'s budget \(external\): "Design agency"\. The project's budget total goes up by 5,000\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: '/api/budget', body: { projectId: PROJECT, amount: 5000, currency: 'USD', category: 'external', description: 'Design agency' } }])
    expect(r.json).toEqual({ data: { _id: 'new', hourlyRate: 95, budget: { total: 6000 } } })
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_budget', amount: -1, category: 'external', description: 'x' })).result.isError).toBe(true)
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_budget', amount: 1, category: '__proto__', description: 'x' })).result.isError).toBe(true)
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_budget', amount: 1, category: 'travel', description: 'x' })).text).toBe('category is one of: materials, overhead, external, other.')
    expect(writes(h)).toHaveLength(1)
  })

  it('update_budget: always sends amount and category, or Kanvaro sets the budget total to NaN (F29)', async () => {
    const h = kanvaro()
    const r = await h.confirmed('finance_write', { projectId: PROJECT, action: 'update_budget', entryId: ENTRY, description: 'Design agency (phase 2)' })
    expect(r.summary).toMatch(/^Change the budget entry 5,000 USD \(external, "Design agency"\) of project "Alpha": description Design agency → Design agency \(phase 2\)\./)
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/budget/${ENTRY}`, body: { amount: 5000, category: 'external', description: 'Design agency (phase 2)' } }])
    const other = kanvaro(ALL, (path, method) => (method === 'GET' && path === `/api/budget/${ENTRY}` ? ok({ _id: ENTRY, project: OTHER_PROJECT, amount: 1 }) : undefined))
    expect((await other.confirmed('finance_write', { projectId: PROJECT, action: 'delete_budget', entryId: ENTRY })).text).toBe('That budget entry is not in this project.')
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'delete_budget', entryId: ENTRY })).summary).toMatch(/^Delete the budget entry of 5,000 USD \(external, "Design agency"\) from project "Alpha"; its budget total goes down by 5,000\. This cannot be undone\./)
  })

  it('record_burn_rate: a sprint of another project is refused', async () => {
    const h = kanvaro()
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'record_burn_rate', date: '2026-12-02', plannedBurn: 1000, actualBurn: 1200, velocity: 20, capacity: 160, utilization: 0.8, sprintId: SPRINT })).text).toBe('That sprint is not in this project.')
    const r = await h.confirmed('finance_write', { projectId: PROJECT, action: 'record_burn_rate', date: '2026-12-02', plannedBurn: 1000, actualBurn: 1200, velocity: 20, capacity: 160, utilization: 0.8 })
    expect(r.summary).toMatch(/^Record a burn rate for project "Alpha" on 2026-12-02: planned 1,000, actual 1,200\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: '/api/burn-rate', body: { projectId: PROJECT, date: '2026-12-02', plannedBurn: 1000, actualBurn: 1200, velocity: 20, capacity: 160, utilization: 0.8 } }])
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'record_burn_rate', date: '2026-12-02', plannedBurn: 1, actualBurn: 1 })).text).toBe('record_burn_rate needs: velocity, capacity, utilization.')
    const noSpent = kanvaro(ALL, (path, method) => (method === 'GET' && path === `/api/projects/${PROJECT}` ? ok({ success: true, data: { _id: PROJECT, name: 'Alpha', budget: { total: 100 } } }) : undefined))
    expect((await noSpent.confirmed('finance_write', { projectId: PROJECT, action: 'record_burn_rate', date: '2026-12-02', plannedBurn: 1, actualBurn: 1, velocity: 1, capacity: 1, utilization: 1 })).text).toMatch(/^Kanvaro cannot record a burn rate for this project yet/)
  })

  it('expenses: the total is unit price × quantity, worked out here; updates recompute it', async () => {
    const h = kanvaro()
    const r = await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_expense', name: 'Laptops', unitPrice: 1500, quantity: 2, expenseDate: '2026-12-01', category: 'materials' })
    expect(r.summary).toMatch(/^Add an expense to project "Alpha": "Laptops", 2 × 1,500 = 3,000 \(materials, 2026-12-01, unpaid\)\. It counts against the project's budget\./)
    await h.confirmed('finance_write', { projectId: PROJECT, action: 'update_expense', expenseId: EXP, quantity: 3 })
    expect(writes(h)).toEqual([
      { method: 'POST', path: `/api/projects/${PROJECT}/expenses`, body: { name: 'Laptops', unitPrice: 1500, quantity: 2, fullAmount: 3000, expenseDate: '2026-12-01', category: 'materials' } },
      { method: 'PUT', path: `/api/projects/${PROJECT}/expenses`, body: { expenseId: EXP, quantity: 3, fullAmount: 4500 } },
    ])
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_expense', name: 'X', unitPrice: 1, quantity: 1, expenseDate: '2026-12-01', category: 'materials', fullAmount: 999 })).result.isError).toBe(true)
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_expense', name: 'X', unitPrice: 1, quantity: 1, expenseDate: '2026-12-01', category: 'materials', paidById: BO })).text).toBe('paidById goes with paidStatus "paid".')
    const del = await h.confirmed('finance_write', { projectId: PROJECT, action: 'delete_expense', expenseId: EXP })
    expect(del.summary).toMatch(/^Delete the expense "Laptops" of 3,000 \(materials, 2026-12-01\) from project "Alpha"\./)
    expect(h.calls.at(-1)?.searchParams.get('expenseId')).toBe(EXP)
  })

  it('expenses: refused before anyone is asked when the project has expense tracking off', async () => {
    const h = kanvaro(ALL, (path, method) => (method === 'GET' && path === `/api/projects/${PROJECT}` ? ok({ success: true, data: { _id: PROJECT, name: 'Alpha', settings: { allowExpenseTracking: false } } }) : undefined))
    const r = await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_expense', name: 'X', unitPrice: 1, quantity: 1, expenseDate: '2026-12-01', category: 'materials' })
    expect(r.summary).toBeUndefined()
    expect(r.text).toBe('Expense tracking is turned off for this project (project_team set_settings).')
  })

  it('income: add, change and delete through the project income route', async () => {
    const h = kanvaro()
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_income', invoiceNumber: 'INV-13', category: 'consulting', description: 'Phase 2', utilizableBudget: 8000, approvedDate: '2026-11-30' })).summary)
      .toMatch(/^Record income for project "Alpha": invoice INV-13 \(consulting\), 8,000 to use, approved 2026-11-30, unpaid: "Phase 2"\./)
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'update_income', incomeId: INC, paidStatus: 'paid', receivedById: 'me' })).summary).toMatch(/^Change the income entry INV-12 of project "Alpha": paid status not set → paid\./)
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'add_income', invoiceNumber: 'X', category: 'materials', description: 'x', utilizableBudget: 1, approvedDate: '2026-11-30' })).text).toBe('category is one of: invoice, consulting, other.')
    expect(writes(h).map(w => `${w.method} ${w.path}`)).toEqual([`POST /api/projects/${PROJECT}/income`, `PUT /api/projects/${PROJECT}/income`])
  })

  it('update_income sends the whole entry, as Kanvaro replaces it: nothing else is cleared', async () => {
    const entry = { _id: INC, invoiceNumber: 'INV-7', category: 'invoice', subCategory: 'other', customSubCategory: 'Retainer', description: 'Q4', utilizableBudget: 5000, approvedDate: '2026-11-01T00:00:00.000Z', actualStartDate: '2026-11-05T00:00:00.000Z', paidStatus: 'paid', receivedBy: BO,
      attachments: [{ name: 'inv.pdf', url: '/uploads/inv.pdf', size: 10, type: 'application/pdf', uploadedBy: { _id: BO, firstName: 'Bo' }, uploadedAt: '2026-11-02T00:00:00.000Z' }] }
    const withIncome = (data: Item[]) => kanvaro(ALL, (path, method) => (method === 'GET' && path === `/api/projects/${PROJECT}/income` ? ok({ success: true, data }) : undefined))
    const h = withIncome([entry])
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'update_income', incomeId: INC, description: 'Q4 retainer' })).result.isError).toBeFalsy()
    expect(writes(h).at(-1)!.body).toEqual({
      incomeId: INC, invoiceNumber: 'INV-7', category: 'invoice', subCategory: 'other', customSubCategory: 'Retainer', description: 'Q4 retainer', utilizableBudget: 5000,
      approvedDate: '2026-11-01T00:00:00.000Z', actualStartDate: '2026-11-05T00:00:00.000Z', paidStatus: 'paid', receivedBy: BO,
      attachments: [{ name: 'inv.pdf', url: '/uploads/inv.pdf', size: 10, type: 'application/pdf', uploadedBy: BO, uploadedAt: '2026-11-02T00:00:00.000Z' }],
    })
    // Marking an unpaid entry paid needs who received it, before anything is asked.
    const unpaid = withIncome([{ ...entry, paidStatus: 'unpaid', receivedBy: undefined }])
    expect((await unpaid.confirmed('finance_write', { projectId: PROJECT, action: 'update_income', incomeId: INC, paidStatus: 'paid' })).text).toBe('A paid entry needs receivedById.')
    expect(writes(unpaid)).toHaveLength(0)
  })

  it('set_member_rate: through the team route, team members only, with the old and new rate shown (F27)', async () => {
    const h = kanvaro()
    const r = await h.confirmed('finance_write', { projectId: PROJECT, action: 'set_member_rate', memberId: BO, hourlyRate: 95 })
    expect(r.summary).toMatch(/^Set Bo Lee's hourly rate on project "Alpha" from 80 to 95\. Time they log on it is costed at this rate\./)
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/projects/${PROJECT}/team`, body: { memberId: BO, hourlyRate: 95 } }])
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'set_member_rate', memberId: BO, hourlyRate: null })).summary).toMatch(/^Clear Bo Lee's hourly rate on project "Alpha" \(was 80\)/)
    expect((await h.confirmed('finance_write', { projectId: PROJECT, action: 'set_member_rate', memberId: ANA, hourlyRate: 50 })).text).toBe('That person is not on the project team.')
  })

  it('each action needs its own permission in the project; no access is "not found"', async () => {
    const pm = kanvaro(member('financial:manage_budget'))
    expect((await pm.confirmed('finance_write', { projectId: PROJECT, action: 'set_member_rate', memberId: BO, hourlyRate: 95 })).text).toBe('You do not have permission to do this in Kanvaro.')
    expect((await pm.confirmed('finance_write', { projectId: PROJECT, action: 'add_income', invoiceNumber: 'X', category: 'other', description: 'x', utilizableBudget: 1, approvedDate: '2026-11-30' })).text).toBe('You do not have permission to do this in Kanvaro.')
    const elsewhere = kanvaro({ globalPermissions: ['financial:manage_budget'], projectPermissions: {}, accessibleProjects: [] })
    expect((await elsewhere.confirmed('finance_write', { projectId: PROJECT, action: 'add_budget', amount: 1, category: 'other', description: 'x' })).text).toBe('Not found, or you do not have access to it.')
    expect([...writes(pm), ...writes(elsewhere)]).toHaveLength(0)
  })
})
