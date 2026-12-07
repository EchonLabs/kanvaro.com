/**
 * Read tools, group 4 (task 4.3): organisation, finance, testing and docs.
 * Catalogue rows R23–R26 (0.6). Kanvaro checks every permission; each tool takes a `part`
 * (the kind of data) and only the inputs that part uses.
 *
 * Kanvaro's test-executions list checks project access only when a project is given
 * (finding F16), so this tool always asks for one.
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { PRIORITIES, date, includeOf, kanvaroId, label, ownIdentity, search, unwrap, withSections } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'

/** Refuses inputs the chosen part doesn't use, naming them. */
function onlyInputs(part: string, input: Record<string, unknown>, allowed: readonly string[]): void {
  const extra = Object.keys(input).filter(k => k !== 'part' && input[k] !== undefined && !allowed.includes(k))
  if (extra.length) throw new ToolInputError(`${part} doesn't take: ${extra.join(', ')}.`)
}

function needs<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new ToolInputError(message)
  return value
}

// --- Organisation -----------------------------------------------------------------------

const ORG_PARTS = ['profile', 'settings', 'holidays', 'roles', 'time_tracking_settings'] as const

const ORG_INPUTS: Record<(typeof ORG_PARTS)[number], readonly string[]> = {
  profile: [],
  settings: [],
  holidays: ['id'],
  roles: ['id'],
  time_tracking_settings: ['projectId'],
}

const organizationGet = defineTool({
  name: 'organization_get',
  title: 'Organisation information',
  description: descriptionOf('organization_get'),
  kind: 'read',
  input: {
    part: z.enum(ORG_PARTS).describe('profile, settings, holidays (holiday sets, or one set\'s holidays with id), roles (all, or one custom role with id), time_tracking_settings.'),
    id: kanvaroId().optional().describe('holidays: a holiday set id. roles: a custom role id.'),
    projectId: kanvaroId().optional().describe('time_tracking_settings: the settings for one project.'),
  },
  // Kanvaro returns these as computed views; the filter drops secrets, rates (e.g. the
  // default hourly rate) and internal fields everywhere. The holiday API key has its own
  // route, which this tool never calls.
  filter: true,
  target: i => (i.id ? `${i.part}:${i.id}` : i.projectId ? `project:${i.projectId}` : undefined),
  run: async (i, ctx) => {
    onlyInputs(i.part, i, ORG_INPUTS[i.part])
    switch (i.part) {
      case 'profile': {
        const org = await ctx.kanvaro.get<Record<string, unknown>>('/api/organization')
        const { id, name, domain, timezone, currency, language, industry, size, settings, billing } = org
        return { id, name, domain, timezone, currency, language, industry, size, settings, billing }
      }
      case 'settings':
        return ctx.kanvaro.get('/api/organization/settings')
      case 'holidays':
        return ctx.kanvaro.get(i.id ? apiPath('organization', 'holiday-sets', i.id, 'holidays') : '/api/organization/holiday-sets').then(unwrap)
      case 'roles':
        return ctx.kanvaro.get(i.id ? apiPath('roles', i.id) : '/api/roles').then(unwrap)
      case 'time_tracking_settings':
        return ctx.kanvaro.get('/api/time-tracking/settings', { query: { projectId: i.projectId } })
    }
  },
})

// --- Finance ----------------------------------------------------------------------------

const FINANCE_PARTS = ['budget', 'burn_rate', 'expenses', 'income'] as const

const FINANCE_INPUTS: Record<(typeof FINANCE_PARTS)[number], readonly string[]> = {
  budget: ['id', 'projectId', 'category', 'status'],
  burn_rate: ['projectId', 'sprintId', 'from', 'to'],
  expenses: ['projectId'],
  income: ['projectId'],
}

const financeGet = defineTool({
  name: 'finance_get',
  title: 'Financial data',
  description: descriptionOf('finance_get'),
  kind: 'read',
  paged: true,
  input: {
    part: z.enum(FINANCE_PARTS).describe('budget (entries, or one with id), burn_rate, expenses or income. All but budget need projectId.'),
    id: kanvaroId().optional().describe('budget: one budget entry.'),
    projectId: kanvaroId().optional(),
    sprintId: kanvaroId().optional().describe('burn_rate only.'),
    category: label().optional().describe('budget only.'),
    status: label().optional().describe('budget only.'),
    from: date().optional().describe('burn_rate only, with to.'),
    to: date().optional().describe('burn_rate only, with from.'),
  },
  filter: true,
  allowRates: true,
  target: i => (i.id ? `budget_entry:${i.id}` : i.projectId ? `project:${i.projectId}` : undefined),
  run: async (i, ctx) => {
    onlyInputs(i.part, i, FINANCE_INPUTS[i.part])
    switch (i.part) {
      case 'budget': {
        if (i.id) {
          if (i.projectId || i.category || i.status) throw new ToolInputError('Give either a budget entry id or filters, not both.')
          return { data: await ctx.kanvaro.get(apiPath('budget', i.id)) }
        }
        const body = await ctx.kanvaro.get<{ budgetEntries?: unknown; pagination?: unknown }>('/api/budget', {
          query: { projectId: i.projectId, category: i.category, status: i.status }, paging: ctx.paging,
        })
        return { data: body.budgetEntries ?? [], pagination: body.pagination }
      }
      case 'burn_rate': {
        const projectId = needs(i.projectId, 'burn_rate needs a projectId.')
        if (!i.from !== !i.to) throw new ToolInputError('Give both from and to, or neither.')
        return { data: await ctx.kanvaro.get('/api/burn-rate', { query: { projectId, sprintId: i.sprintId, startDate: i.from, endDate: i.to } }) }
      }
      case 'expenses': {
        const body = await ctx.kanvaro.get<{ data?: unknown; currency?: unknown }>(apiPath('projects', needs(i.projectId, 'expenses needs a projectId.'), 'expenses'))
        return { data: body.data ?? [], currency: body.currency }
      }
      case 'income':
        return { data: unwrap(await ctx.kanvaro.get(apiPath('projects', needs(i.projectId, 'income needs a projectId.'), 'income'))) }
    }
  },
})

// --- Testing ----------------------------------------------------------------------------

const TEST_PARTS = ['test_cases', 'test_plans', 'test_suites', 'test_executions', 'test_reports'] as const
type TestPart = (typeof TEST_PARTS)[number]

const TEST_INPUTS: Record<TestPart, readonly string[]> = {
  test_cases: ['id', 'include', 'projectId', 'testSuiteId', 'priority', 'search'],
  test_plans: ['id', 'projectId', 'testCaseId', 'status', 'search'],
  test_suites: ['id', 'include', 'projectId', 'testSuiteId'],
  test_executions: ['id', 'projectId', 'testCaseId', 'testPlanId', 'status'],
  test_reports: ['projectId', 'testPlanId'],
}

/** One item by id: the route under /api/<route>/<id>, plus sections. */
async function oneTestItem(ctx: ToolContext, route: string, id: string, sections: Record<string, string>, wanted?: readonly string[]) {
  const paths = Object.fromEntries(Object.entries(sections).map(([name, sub]) => [name, { path: apiPath(route, id, sub) }]))
  return withSections(ctx, apiPath(route, id), paths, wanted)
}

const testingGet = defineTool({
  name: 'testing_get',
  title: 'Test management',
  description: descriptionOf('testing_get'),
  kind: 'read',
  paged: true,
  input: {
    part: z.enum(TEST_PARTS).describe('test_cases, test_plans, test_suites, test_executions (need projectId or id) or test_reports (projectId or testPlanId).'),
    id: kanvaroId().optional().describe('One item of that part.'),
    include: includeOf(['history', 'children'] as const).describe('With id: history (a test case\'s runs) or children (a test suite\'s sub-suites).'),
    projectId: kanvaroId().optional(),
    testSuiteId: kanvaroId().optional().describe('test_cases: in this suite. test_suites: children of this suite.'),
    testPlanId: kanvaroId().optional(),
    testCaseId: kanvaroId().optional(),
    status: label().optional().describe('test_plans or test_executions, e.g. failed, passed, blocked.'),
    priority: z.enum(PRIORITIES).optional().describe('test_cases only.'),
    search: search().optional().describe('test_cases or test_plans.'),
  },
  filter: itemOrList(),
  target: i => (i.id ? `${i.part}:${i.id}` : i.projectId ? `project:${i.projectId}` : i.testPlanId ? `test_plan:${i.testPlanId}` : undefined),
  run: async (i, ctx) => {
    onlyInputs(i.part, i, TEST_INPUTS[i.part])
    const listed = (route: string, query: Record<string, string | undefined>) => ctx.kanvaro.get(`/api/${route}`, { query, paging: ctx.paging })
    const one = (route: string, sections: Record<string, string> = {}) => {
      const wrong = (i.include ?? []).filter(s => !(s in sections))
      if (wrong.length) throw new ToolInputError(`${i.part} has no section: ${wrong.join(', ')}.`)
      return oneTestItem(ctx, route, i.id!, sections, i.include)
    }
    if (i.include?.length && !i.id) throw new ToolInputError('include needs an id.')
    switch (i.part) {
      case 'test_cases':
        return i.id ? one('test-cases', { history: 'history' }) : listed('test-cases', { projectId: i.projectId, testSuiteId: i.testSuiteId, priority: i.priority, search: i.search })
      case 'test_plans':
        return i.id ? one('test-plans') : listed('test-plans', { projectId: i.projectId, testCaseId: i.testCaseId, status: i.status, search: i.search })
      case 'test_suites':
        return i.id ? one('test-suites', { children: 'children' }) : listed('test-suites', { projectId: i.projectId, parentSuiteId: i.testSuiteId })
      case 'test_executions':
        if (i.id) return one('test-executions')
        return listed('test-executions', { projectId: needs(i.projectId, 'test_executions needs a projectId or an id.'), testCaseId: i.testCaseId, testPlanId: i.testPlanId, status: i.status })
      case 'test_reports':
        if (!i.projectId === !i.testPlanId) throw new ToolInputError('test_reports needs either a projectId or a testPlanId.')
        return { data: unwrap(await ctx.kanvaro.get(i.projectId ? apiPath('test-reports', 'project', i.projectId) : apiPath('test-reports', 'test-plan', i.testPlanId!))) }
    }
  },
})

/** Kanvaro's `{ data, pagination }` list, or one item with its sections. */
function itemOrList() {
  return { data: true, pagination: true, include: true } as const
}

// --- Docs and templates -----------------------------------------------------------------

const DOC_PARTS = ['docs', 'document_templates', 'project_templates', 'task_templates'] as const

const DOC_INPUTS: Record<(typeof DOC_PARTS)[number], readonly string[]> = {
  docs: ['slug', 'search', 'category'],
  document_templates: [],
  project_templates: ['search', 'category'],
  task_templates: ['search', 'category'],
}

const docsGet = defineTool({
  name: 'docs_get',
  title: 'Help documents and templates',
  description: descriptionOf('docs_get'),
  kind: 'read',
  input: {
    part: z.enum(DOC_PARTS).describe('docs (Kanvaro help), document_templates, project_templates or task_templates.'),
    slug: z.string().trim().min(1).max(200).regex(/^[a-z0-9/_-]+$/i, 'must be a document slug').optional().describe('docs: one document by its slug.'),
    search: search().optional(),
    category: label().optional(),
  },
  filter: true,
  run: async (i, ctx) => {
    onlyInputs(i.part, i, DOC_INPUTS[i.part])
    switch (i.part) {
      case 'docs': {
        // Public help only: Kanvaro's docs route also serves internal documents on request.
        const visibility = 'public'
        if (i.slug) {
          if (i.search || i.category) throw new ToolInputError('Give either a slug or search/category, not both.')
          return { data: await ctx.kanvaro.get('/api/docs', { query: { action: 'doc', slug: i.slug, visibility } }) }
        }
        if (i.search && !i.category) return { data: await ctx.kanvaro.get('/api/docs', { query: { action: 'search', search: i.search, visibility } }) }
        return { data: await ctx.kanvaro.get('/api/docs', { query: { action: 'filter', category: i.category, search: i.search, visibility } }) }
      }
      case 'document_templates': {
        // Not the download links: the AI can't download files.
        const body = await ctx.kanvaro.get<{ documents?: Record<string, unknown>[] }>('/api/document-templates')
        return { data: (body.documents ?? []).map(({ fileUrl: _f, fileId: _i, ...doc }) => doc) }
      }
      case 'project_templates':
      case 'task_templates': {
        // Kanvaro wants the organisation id; it comes from Kanvaro, never from the input.
        const route = i.part === 'project_templates' ? 'projects' : 'tasks'
        const body = await ctx.kanvaro.get(`/api/templates/${route}`, {
          query: { category: i.category, search: i.search },
          serverIdentity: await ownIdentity(ctx),
        })
        return { data: unwrap(body) }
      }
    }
  },
})

export const organisationTools: readonly Tool[] = [organizationGet, financeGet, testingGet, docsGet]
