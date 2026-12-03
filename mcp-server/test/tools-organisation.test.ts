/**
 * Task 4.3, group 4: organisation, finance, testing and docs, against a fake Kanvaro API.
 */
import { describe, expect, it } from 'vitest'
import { organisationTools } from '../src/tools/organisation.js'
import { ID, harness, kanvaroUser, ok } from './helpers/tools.js'

const OTHER = '6650f1c2a9e4b3d2c1f00b22'
const person = { id: kanvaroUser._id, name: 'Ana Silva', email: 'ana@x', role: 'team_member' }
const query = (u: URL | undefined) => Object.fromEntries(u?.searchParams ?? [])
const route = (u: URL | undefined) => (u ? u.pathname + u.search : '')

describe('group 4 read tools', () => {
  it('registers 4 read-only tools', () => {
    expect(organisationTools.map(t => t.name)).toEqual(['organization_get', 'finance_get', 'testing_get', 'docs_get'])
    for (const t of organisationTools) expect(t.annotations.readOnlyHint, t.name).toBe(true)
  })

  it('organization_get: profile keeps only the listed fields, and no rates', async () => {
    const h = harness(() => ok({ id: ID, name: 'Acme', currency: 'EUR', emailConfig: { smtp: { password: 'x' } }, settings: { timeTracking: { defaultHourlyRate: 40, maxDailyHours: 8 } } }))
    const { json } = await h.call('organization_get', { part: 'profile' })
    expect(route(h.calls[0])).toBe('/api/organization')
    expect(json).toEqual({ id: ID, name: 'Acme', currency: 'EUR', settings: { timeTracking: { maxDailyHours: 8 } } })
  })

  it.each([
    [{ part: 'holidays' }, '/api/organization/holiday-sets'],
    [{ part: 'holidays', id: ID }, `/api/organization/holiday-sets/${ID}/holidays`],
    [{ part: 'roles' }, '/api/roles'],
    [{ part: 'roles', id: ID }, `/api/roles/${ID}`],
    [{ part: 'settings' }, '/api/organization/settings'],
    [{ part: 'time_tracking_settings', projectId: ID }, `/api/time-tracking/settings?projectId=${ID}`],
  ])('organization_get %o → %s', async (args, path) => {
    const h = harness(() => ok({ success: true, data: {} }))
    await h.call('organization_get', args)
    expect(route(h.calls[0])).toBe(path)
  })

  it('organization_get refuses inputs the part does not use', async () => {
    const h = harness(() => ok({}))
    expect((await h.call('organization_get', { part: 'profile', id: ID })).text).toBe('profile doesn\'t take: id.')
    expect(h.calls).toHaveLength(0)
  })

  it('finance_get keeps money figures, lists budget entries with paging', async () => {
    const h = harness(() => ok({ budgetEntries: [{ _id: ID, amount: 500, budget: 9000, hourlyRate: 40, addedBy: kanvaroUser }], pagination: { page: 1, total: 1 } }))
    const { json } = await h.call('finance_get', { part: 'budget', projectId: ID, category: 'labor' })
    expect(route(h.calls[0])).toBe(`/api/budget?projectId=${ID}&category=labor&page=1&limit=25`)
    expect(json).toEqual({ data: [{ _id: ID, amount: 500, budget: 9000, hourlyRate: 40, addedBy: person }], pagination: { page: 1, total: 1 } })
  })

  it('finance_get: burn rate, expenses and income need a project; routes and query names', async () => {
    const h = harness(() => ok({ success: true, data: [], currency: 'EUR' }))
    expect((await h.call('finance_get', { part: 'income' })).text).toBe('income needs a projectId.')
    expect((await h.call('finance_get', { part: 'burn_rate', projectId: ID, from: '2026-11-01' })).text).toBe('Give both from and to, or neither.')
    await h.call('finance_get', { part: 'burn_rate', projectId: ID, sprintId: OTHER, from: '2026-11-01', to: '2026-11-30' })
    expect(query(h.calls[0])).toEqual({ projectId: ID, sprintId: OTHER, startDate: '2026-11-01', endDate: '2026-11-30' })
    expect((await h.call('finance_get', { part: 'expenses', projectId: ID })).json).toEqual({ data: [], currency: 'EUR' })
    expect(h.calls[1]?.pathname).toBe(`/api/projects/${ID}/expenses`)
    expect((await h.call('finance_get', { part: 'expenses', projectId: ID, sprintId: ID })).text).toBe('expenses doesn\'t take: sprintId.')
  })

  it('testing_get lists with Kanvaro\'s names and paging', async () => {
    const h = harness(() => ok({ success: true, data: [{ _id: ID, title: 'Login works' }], pagination: { total: 1 } }))
    const { json } = await h.call('testing_get', { part: 'test_suites', projectId: ID, testSuiteId: OTHER, page: 2 })
    expect(route(h.calls[0])).toBe(`/api/test-suites?projectId=${ID}&parentSuiteId=${OTHER}&page=2&limit=25`)
    expect(json).toEqual({ data: [{ _id: ID, title: 'Login works' }], pagination: { total: 1 } })
  })

  it('testing_get: one test case with its history', async () => {
    const h = harness(path => ok({ success: true, data: { path } }))
    const { json } = await h.call('testing_get', { part: 'test_cases', id: ID, include: ['history'] })
    expect(json).toEqual({ data: { path: `/api/test-cases/${ID}` }, include: { history: { path: `/api/test-cases/${ID}/history` } } })
    expect((await h.call('testing_get', { part: 'test_cases', id: ID, include: ['children'] })).text).toBe('test_cases has no section: children.')
  })

  it('testing_get: executions always need a project (F16); reports need a project or a plan', async () => {
    const h = harness(() => ok({ success: true, data: {} }))
    expect((await h.call('testing_get', { part: 'test_executions', status: 'failed' })).text).toBe('test_executions needs a projectId or an id.')
    expect((await h.call('testing_get', { part: 'test_reports' })).text).toBe('test_reports needs either a projectId or a testPlanId.')
    expect(h.calls).toHaveLength(0)
    await h.call('testing_get', { part: 'test_executions', projectId: ID, status: 'failed' })
    await h.call('testing_get', { part: 'test_reports', testPlanId: ID })
    expect(h.calls.map(route)).toEqual([`/api/test-executions?projectId=${ID}&status=failed&page=1&limit=25`, `/api/test-reports/test-plan/${ID}`])
  })

  it('docs_get: public help only', async () => {
    const h = harness(() => ok([{ slug: 'sprints', title: 'Sprints' }]))
    await h.call('docs_get', { part: 'docs', search: 'sprint planning' })
    await h.call('docs_get', { part: 'docs', slug: 'guides/sprints' })
    await h.call('docs_get', { part: 'docs', category: 'guides' })
    expect(h.calls.map(query)).toEqual([
      { action: 'search', search: 'sprint planning', visibility: 'public' },
      { action: 'doc', slug: 'guides/sprints', visibility: 'public' },
      { action: 'filter', category: 'guides', visibility: 'public' },
    ])
  })

  it('docs_get: templates use the organisation id from Kanvaro; document templates without download links', async () => {
    const h = harness(path => {
      if (path === '/api/organization') return ok({ id: ID, name: 'Acme' })
      if (path === '/api/document-templates') return ok({ success: true, documents: [{ _id: OTHER, name: 'NDA', fileUrl: '/api/x/download', fileId: 'f1' }] })
      return ok([{ _id: OTHER, name: 'Scrum project', createdBy: { _id: ID, name: 'Ana Silva', email: 'ana@x' } }])
    })
    const tasks = await h.call('docs_get', { part: 'task_templates', search: 'bug' })
    expect(query(h.calls[1])).toEqual({ search: 'bug', userId: kanvaroUser._id, organizationId: ID })
    expect(h.calls[1]?.pathname).toBe('/api/templates/tasks')
    expect(tasks.json).toEqual({ data: [{ _id: OTHER, name: 'Scrum project', createdBy: { _id: ID, name: 'Ana Silva', email: 'ana@x' } }] })
    expect((await h.call('docs_get', { part: 'document_templates' })).json).toEqual({ data: [{ _id: OTHER, name: 'NDA' }] })
  })
})
