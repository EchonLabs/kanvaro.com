/**
 * Critical write tools, group B (task 5b): money. Catalogue row C8, finance_write:
 *   add_budget, update_budget, delete_budget   budget entries (they move the project's budget total)
 *   record_burn_rate                           a burn-rate reading
 *   add_expense, update_expense, delete_expense
 *   add_income, update_income, delete_income
 *   set_member_rate                            a team member's hourly rate on the project
 *
 * Every call needs the user's confirmation in the client (decision D5, define.ts); the summary
 * gives the amounts. The project is read as the user and the server checks project access and the
 * permission (`requireAccess`) first. This is a finance tool: rates and budgets are returned.
 *
 * Security and data integrity, on top of Kanvaro's checks:
 * - Amounts must be positive numbers and categories from Kanvaro's lists: budget create adds the
 *   amount and category straight onto the project's budget object, unchecked.
 * - Budget updates always send the amount and category (current ones if unchanged): Kanvaro
 *   otherwise subtracts the old amount and adds `undefined`, so the project's budget total
 *   becomes NaN on a description-only change (finding F29).
 * - Expenses: the full amount is unit price × quantity, worked out here (Kanvaro stores whatever
 *   it is sent). Attachments are not offered.
 * - Burn rate: velocity, capacity and utilization are required (Kanvaro's model needs them), the
 *   project's budget must have a spent figure (Kanvaro's sum is NaN otherwise), and the sprint must
 *   be in the project. Member rates: only for team members, through
 *   the team route (which needs budget permission), never a project update (F27).
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { actionFields, date, given, kanvaroId, personId, resolvePerson, unwrap } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'
import { projectOf, requireAccess } from './access.js'

type Item = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && '_id' in v ? String(v._id) : '')
const money = (n: unknown) => (typeof n === 'number' ? n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : str(n) || '?')
const round2 = (n: number) => Math.round(n * 100) / 100

const BUDGET_CATEGORIES = ['materials', 'overhead', 'external', 'other'] as const
const INCOME_CATEGORIES = ['invoice', 'consulting', 'other'] as const

const ACTIONS = {
  add_budget: { fields: ['amount', 'currency', 'category', 'description', 'billingReference', 'notes', 'isRecurring', 'recurringFrequency'], required: ['amount', 'category', 'description'], permission: 'financial:manage_budget' },
  update_budget: { fields: ['entryId', 'amount', 'category', 'description', 'billingReference', 'notes', 'status'], required: ['entryId'], permission: 'financial:manage_budget' },
  delete_budget: { fields: ['entryId'], required: ['entryId'], permission: 'financial:manage_budget' },
  record_burn_rate: { fields: ['date', 'plannedBurn', 'actualBurn', 'sprintId', 'velocity', 'capacity', 'utilization', 'notes'], required: ['date', 'plannedBurn', 'actualBurn', 'velocity', 'capacity', 'utilization'], permission: 'financial:manage_budget' },
  add_expense: { fields: ['name', 'description', 'unitPrice', 'quantity', 'expenseDate', 'category', 'isBillable', 'paidStatus', 'paidById'], required: ['name', 'unitPrice', 'quantity', 'expenseDate', 'category'], permission: 'financial:create_expense' },
  update_expense: { fields: ['expenseId', 'name', 'description', 'unitPrice', 'quantity', 'expenseDate', 'category', 'isBillable', 'paidStatus', 'paidById'], required: ['expenseId'], permission: 'financial:create_expense' },
  delete_expense: { fields: ['expenseId'], required: ['expenseId'], permission: 'financial:create_expense' },
  add_income: { fields: ['invoiceNumber', 'category', 'subCategory', 'description', 'utilizableBudget', 'approvedDate', 'actualStartDate', 'paidStatus', 'receivedById'], required: ['invoiceNumber', 'category', 'description', 'utilizableBudget', 'approvedDate'], permission: 'financial:create_income' },
  update_income: { fields: ['incomeId', 'invoiceNumber', 'category', 'subCategory', 'description', 'utilizableBudget', 'approvedDate', 'actualStartDate', 'paidStatus', 'receivedById'], required: ['incomeId'], permission: 'financial:create_income' },
  delete_income: { fields: ['incomeId'], required: ['incomeId'], permission: 'financial:create_income' },
  set_member_rate: { fields: ['memberId', 'hourlyRate'], required: ['memberId', 'hourlyRate'], permission: 'financial:budget_handling' },
} as const
type Action = keyof typeof ACTIONS

interface Input {
  projectId: string
  action: Action
  entryId?: string
  expenseId?: string
  incomeId?: string
  amount?: number
  currency?: string
  category?: string
  description?: string
  billingReference?: string
  notes?: string
  isRecurring?: boolean
  recurringFrequency?: 'monthly' | 'quarterly' | 'yearly'
  status?: 'active' | 'cancelled' | 'completed'
  date?: string
  plannedBurn?: number
  actualBurn?: number
  sprintId?: string
  velocity?: number
  capacity?: number
  utilization?: number
  name?: string
  unitPrice?: number
  quantity?: number
  expenseDate?: string
  isBillable?: boolean
  paidStatus?: 'paid' | 'unpaid'
  paidById?: string
  invoiceNumber?: string
  subCategory?: 'amc' | 'cr' | 'other'
  utilizableBudget?: number
  approvedDate?: string
  actualStartDate?: string
  receivedById?: string
  memberId?: string
  hourlyRate?: number | null
}

type Request = { method: 'POST' | 'PUT' | 'DELETE'; path: string; query?: Record<string, string>; body?: Record<string, unknown> }

/** "amount 5,000 → 6,000; status active → cancelled" */
const changes = (before: Item, after: Record<string, unknown>, labels: Record<string, string>) =>
  Object.entries(after).filter(([k, v]) => v !== undefined && labels[k] && str(before[k]) !== str(v))
    .map(([k, v]) => `${labels[k]} ${typeof before[k] === 'number' ? money(before[k]) : str(before[k]) || 'not set'} → ${typeof v === 'number' ? money(v) : str(v)}`).join('; ')

/**
 * Kanvaro's income PUT replaces the whole entry: a field left out is cleared (paid becomes unpaid,
 * attachments go). So the change is laid over the entry as it is now and everything is sent.
 */
function incomeUpdate(current: Item, fields: Record<string, unknown>): Record<string, unknown> {
  const paid = (fields.paidStatus ?? current.paidStatus) === 'paid'
  const receivedBy = paid ? (fields.receivedBy ?? (idOf(current.receivedBy) || undefined)) : undefined
  if (paid && !receivedBy) throw new ToolInputError('A paid entry needs receivedById.')
  if (!paid && fields.receivedBy) throw new ToolInputError('receivedById goes with paidStatus "paid".')
  const keep = (k: string) => (fields[k] !== undefined ? fields[k] : current[k] ?? undefined)
  const attachments = (Array.isArray(current.attachments) ? (current.attachments as Item[]) : []).map(a => ({
    name: a.name, url: a.url, size: a.size, type: a.type, uploadedBy: idOf(a.uploadedBy) || undefined, uploadedAt: a.uploadedAt,
  }))
  return given({
    invoiceNumber: keep('invoiceNumber'), category: keep('category'), subCategory: keep('subCategory'), customSubCategory: current.customSubCategory ?? undefined,
    description: keep('description'), utilizableBudget: keep('utilizableBudget'), approvedDate: keep('approvedDate'), actualStartDate: keep('actualStartDate'),
    paidStatus: paid ? 'paid' : 'unpaid', receivedBy, attachments,
  })
}

async function listItem(ctx: ToolContext, projectId: string, kind: 'expenses' | 'income', id: string): Promise<Item> {
  const list = unwrap(await ctx.kanvaro.get(apiPath('projects', projectId, kind))) as Item[]
  const item = (Array.isArray(list) ? list : []).find(x => idOf(x._id) === id)
  if (!item) throw new ToolInputError(`That ${kind === 'expenses' ? 'expense' : 'income entry'} is not in this project.`)
  return item
}

function checkCategory(i: Input, allowed: readonly string[]): void {
  if (i.category !== undefined && !allowed.includes(i.category)) throw new ToolInputError(`category is one of: ${allowed.join(', ')}.`)
}

/** Checks the input and access, reads what changes, and says what will happen. */
async function plan(i: Input, ctx: ToolContext): Promise<{ summary: string; request: Request }> {
  const a = ACTIONS[i.action]
  actionFields(i as unknown as Record<string, unknown>, ['projectId', ...a.fields], [...a.required])
  const project = unwrap(await ctx.kanvaro.get(apiPath('projects', i.projectId))) as Item
  await requireAccess(ctx, i.projectId, a.permission)
  const name = `"${str(project.name) || 'untitled'}"`
  const FOREVER = 'This cannot be undone.'
  switch (i.action) {
    case 'add_budget': {
      checkCategory(i, BUDGET_CATEGORIES)
      if (i.isRecurring && !i.recurringFrequency) throw new ToolInputError('A recurring entry needs a recurringFrequency.')
      const currency = i.currency ?? 'USD'
      return {
        summary: `Add ${money(i.amount)} ${currency} to project ${name}'s budget (${i.category!}): "${i.description!}"${i.isRecurring ? `, recurring ${i.recurringFrequency!}` : ''}. The project's budget total goes up by ${money(i.amount)}.`,
        request: { method: 'POST', path: '/api/budget', body: given({ projectId: i.projectId, amount: i.amount, currency, category: i.category, description: i.description, billingReference: i.billingReference, notes: i.notes, isRecurring: i.isRecurring, recurringFrequency: i.recurringFrequency }) },
      }
    }
    case 'update_budget':
    case 'delete_budget': {
      const entry = unwrap(await ctx.kanvaro.get(apiPath('budget', i.entryId!))) as Item
      if (projectOf(entry) !== i.projectId) throw new ToolInputError('That budget entry is not in this project.')
      const what = `${money(entry.amount)} ${str(entry.currency)} (${str(entry.category)}, "${str(entry.description)}")`
      if (i.action === 'delete_budget') {
        return { summary: `Delete the budget entry of ${what} from project ${name}; its budget total goes down by ${money(entry.amount)}. ${FOREVER}`, request: { method: 'DELETE', path: apiPath('budget', i.entryId!) } }
      }
      checkCategory(i, BUDGET_CATEGORIES)
      // Always the amount and category, or Kanvaro sets the project's budget total to NaN (F29).
      const body = { amount: i.amount ?? entry.amount, category: i.category ?? entry.category, ...given({ description: i.description, billingReference: i.billingReference, notes: i.notes, status: i.status }) }
      const list = changes(entry, body, { amount: 'amount', category: 'category', description: 'description', billingReference: 'billing reference', notes: 'notes', status: 'status' })
      if (!list) throw new ToolInputError('Give at least one field to change.')
      return { summary: `Change the budget entry ${what} of project ${name}: ${list}.${i.amount !== undefined && i.amount !== entry.amount ? ' The project\'s budget total changes by the difference.' : ''}`, request: { method: 'PUT', path: apiPath('budget', i.entryId!), body } }
    }
    case 'record_burn_rate': {
      // Kanvaro works out budget left as total − spent and fails (500) when the budget has no spent figure.
      const budget = project.budget as Item | undefined
      if (budget && typeof budget === 'object' && typeof budget.spent !== 'number') {
        throw new ToolInputError('Kanvaro cannot record a burn rate for this project yet: its budget has no spent figure (it gets one with the first expense).')
      }
      // …and refuses a negative budget left (an overspent project).
      if (budget && typeof budget.total === 'number' && typeof budget.spent === 'number' && budget.total < budget.spent) {
        throw new ToolInputError('Kanvaro cannot record a burn rate for this project: it has spent more than its budget.')
      }
      if (i.sprintId) {
        const sprint = unwrap(await ctx.kanvaro.get(apiPath('sprints', i.sprintId))) as Item
        // Kanvaro doesn't check the sprint is the project's.
        if (projectOf(sprint) !== i.projectId) throw new ToolInputError('That sprint is not in this project.')
      }
      return {
        summary: `Record a burn rate for project ${name} on ${i.date!}: planned ${money(i.plannedBurn)}, actual ${money(i.actualBurn)}.`,
        request: { method: 'POST', path: '/api/burn-rate', body: given({ projectId: i.projectId, sprintId: i.sprintId, date: i.date, plannedBurn: i.plannedBurn, actualBurn: i.actualBurn, velocity: i.velocity, capacity: i.capacity, utilization: i.utilization, notes: i.notes }) },
      }
    }
    case 'add_expense':
    case 'update_expense':
    case 'delete_expense': {
      const settings = (project.settings ?? {}) as Item
      if (i.action === 'add_expense' && settings.allowExpenseTracking === false) throw new ToolInputError('Expense tracking is turned off for this project (project_team set_settings).')
      if (i.action === 'delete_expense') {
        const e = await listItem(ctx, i.projectId, 'expenses', i.expenseId!)
        return { summary: `Delete the expense "${str(e.name)}" of ${money(e.fullAmount)} (${str(e.category)}, ${str(e.expenseDate).slice(0, 10)}) from project ${name}. ${FOREVER}`, request: { method: 'DELETE', path: apiPath('projects', i.projectId, 'expenses'), query: { expenseId: i.expenseId! } } }
      }
      checkCategory(i, BUDGET_CATEGORIES)
      if (i.paidById && i.paidStatus !== 'paid') throw new ToolInputError('paidById goes with paidStatus "paid".')
      const current = i.action === 'update_expense' ? await listItem(ctx, i.projectId, 'expenses', i.expenseId!) : {}
      const unitPrice = i.unitPrice ?? (current.unitPrice as number | undefined)
      const quantity = i.quantity ?? (current.quantity as number | undefined)
      // The full amount is always unit price × quantity; Kanvaro stores whatever it is sent.
      const fullAmount = i.unitPrice !== undefined || i.quantity !== undefined || i.action === 'add_expense' ? round2(Number(unitPrice) * Number(quantity)) : undefined
      const fields = given({ name: i.name, description: i.description, unitPrice: i.unitPrice, quantity: i.quantity, fullAmount, expenseDate: i.expenseDate, category: i.category, isBillable: i.isBillable, paidStatus: i.paidStatus, paidBy: resolvePerson(i.paidById, ctx) })
      if (i.action === 'add_expense') {
        return {
          summary: `Add an expense to project ${name}: "${i.name!}", ${money(i.quantity)} × ${money(i.unitPrice)} = ${money(fullAmount)} (${i.category!}, ${i.expenseDate!}, ${i.paidStatus ?? 'unpaid'}${i.isBillable ? ', billable' : ''}). It counts against the project's budget.`,
          request: { method: 'POST', path: apiPath('projects', i.projectId, 'expenses'), body: fields },
        }
      }
      const list = changes(current, fields, { name: 'name', description: 'description', unitPrice: 'unit price', quantity: 'quantity', fullAmount: 'amount', expenseDate: 'date', category: 'category', isBillable: 'billable', paidStatus: 'paid status' })
      if (!list) throw new ToolInputError('Give at least one field to change.')
      return { summary: `Change the expense "${str(current.name)}" of project ${name}: ${list}.`, request: { method: 'PUT', path: apiPath('projects', i.projectId, 'expenses'), body: { expenseId: i.expenseId, ...fields } } }
    }
    case 'add_income':
    case 'update_income':
    case 'delete_income': {
      if (i.action === 'delete_income') {
        const e = await listItem(ctx, i.projectId, 'income', i.incomeId!)
        return { summary: `Delete the income entry ${str(e.invoiceNumber)} of ${money(e.utilizableBudget)} (${str(e.category)}) from project ${name}. ${FOREVER}`, request: { method: 'DELETE', path: apiPath('projects', i.projectId, 'income'), query: { incomeId: i.incomeId! } } }
      }
      checkCategory(i, INCOME_CATEGORIES)
      if (i.action === 'add_income' && i.receivedById && i.paidStatus !== 'paid') throw new ToolInputError('receivedById goes with paidStatus "paid".')
      const fields = given({ invoiceNumber: i.invoiceNumber, category: i.category, subCategory: i.subCategory, description: i.description, utilizableBudget: i.utilizableBudget, approvedDate: i.approvedDate, actualStartDate: i.actualStartDate, paidStatus: i.paidStatus, receivedBy: resolvePerson(i.receivedById, ctx) })
      if (i.action === 'add_income') {
        return {
          summary: `Record income for project ${name}: invoice ${i.invoiceNumber!} (${i.category!}${i.subCategory ? `, ${i.subCategory}` : ''}), ${money(i.utilizableBudget)} to use, approved ${i.approvedDate!}, ${i.paidStatus ?? 'unpaid'}: "${i.description!}".`,
          request: { method: 'POST', path: apiPath('projects', i.projectId, 'income'), body: fields },
        }
      }
      const current = await listItem(ctx, i.projectId, 'income', i.incomeId!)
      const list = changes(current, fields, { invoiceNumber: 'invoice', category: 'category', subCategory: 'sub-category', description: 'description', utilizableBudget: 'amount', approvedDate: 'approved', actualStartDate: 'start', paidStatus: 'paid status' })
      if (!list) throw new ToolInputError('Give at least one field to change.')
      return { summary: `Change the income entry ${str(current.invoiceNumber)} of project ${name}: ${list}.`, request: { method: 'PUT', path: apiPath('projects', i.projectId, 'income'), body: { incomeId: i.incomeId, ...incomeUpdate(current, fields) } } }
    }
    case 'set_member_rate': {
      const member = resolvePerson(i.memberId, ctx)!
      const team = (Array.isArray(project.teamMembers) ? project.teamMembers : []) as Item[]
      const entry = team.find(m => idOf(m.memberId ?? m) === member)
      if (!entry) throw new ToolInputError('That person is not on the project team.')
      const u = unwrap(await ctx.kanvaro.get(apiPath('users', member))) as Item
      const who = [str(u.firstName), str(u.lastName)].filter(Boolean).join(' ') || 'this person'
      const was = typeof entry.hourlyRate === 'number' ? money(entry.hourlyRate) : 'not set'
      return {
        summary: i.hourlyRate === null
          ? `Clear ${who}'s hourly rate on project ${name} (was ${was}). Their time on it is then costed at their default rate.`
          : `Set ${who}'s hourly rate on project ${name} from ${was} to ${money(i.hourlyRate)}. Time they log on it is costed at this rate.`,
        request: { method: 'PUT', path: apiPath('projects', i.projectId, 'team'), body: { memberId: member, hourlyRate: i.hourlyRate } },
      }
    }
  }
}

const amount = () => z.number().gt(0).max(1_000_000_000)
const nonNegative = () => z.number().min(0).max(1_000_000_000)
const words = (max: number) => z.string().trim().min(1).max(max)

const financeWrite = defineTool({
  name: 'finance_write',
  title: 'Change a project\'s money',
  description: descriptionOf('finance_write'),
  kind: 'critical',
  allowRates: true,
  input: {
    projectId: kanvaroId(),
    action: z.enum(Object.keys(ACTIONS) as [Action, ...Action[]]),
    entryId: kanvaroId().optional().describe('update_budget, delete_budget: the budget entry (finance_get budget).'),
    expenseId: kanvaroId().optional(),
    incomeId: kanvaroId().optional(),
    amount: amount().optional().describe('Budget entry amount.'),
    currency: z.string().regex(/^[A-Z]{3}$/, 'must be a currency code like USD').optional(),
    category: z.string().regex(/^[a-z_]{2,30}$/).optional().describe('Budget and expense: materials, overhead, external, other. Income: invoice, consulting, other.'),
    description: words(1000).optional(),
    billingReference: words(100).optional(),
    notes: words(2000).optional(),
    isRecurring: z.boolean().optional(),
    recurringFrequency: z.enum(['monthly', 'quarterly', 'yearly']).optional(),
    status: z.enum(['active', 'cancelled', 'completed']).optional().describe('update_budget.'),
    date: date().optional().describe('record_burn_rate.'),
    plannedBurn: nonNegative().optional(),
    actualBurn: nonNegative().optional(),
    sprintId: kanvaroId().optional().describe('record_burn_rate: a sprint of this project.'),
    velocity: nonNegative().optional(),
    capacity: nonNegative().optional(),
    utilization: z.number().min(0).max(1).optional().describe('record_burn_rate: a fraction, 0.75 = 75%.'),
    name: words(200).optional().describe('Expense name.'),
    unitPrice: amount().optional(),
    quantity: z.number().gt(0).max(1_000_000).optional(),
    expenseDate: date().optional(),
    isBillable: z.boolean().optional(),
    paidStatus: z.enum(['paid', 'unpaid']).optional(),
    paidById: personId().optional().describe('Expense paid by (with paidStatus "paid").'),
    invoiceNumber: words(60).optional(),
    subCategory: z.enum(['amc', 'cr', 'other']).optional(),
    utilizableBudget: nonNegative().optional().describe('Income: the amount that can be used.'),
    approvedDate: date().optional(),
    actualStartDate: date().optional(),
    receivedById: personId().optional().describe('Income received by (with paidStatus "paid").'),
    memberId: personId().optional().describe('set_member_rate: a team member.'),
    hourlyRate: z.number().min(0).max(100_000).nullable().optional().describe('set_member_rate: the rate, or null to clear it.'),
  },
  filter: { data: true },
  target: i => `project:${i.projectId}`,
  preview: async (i, ctx) => (await plan(i, ctx)).summary,
  run: async (i, ctx) => {
    const { request: r } = await plan(i, ctx) // again, just before changing anything
    const res = r.method === 'POST' ? await ctx.kanvaro.post(r.path, { body: r.body })
      : r.method === 'PUT' ? await ctx.kanvaro.put(r.path, { body: r.body })
      : await ctx.kanvaro.delete(r.path, r.query ? { query: r.query } : {})
    return { data: unwrap(res) }
  },
})

export const criticalFinanceTools: readonly Tool[] = [financeWrite]
