/**
 * Phase 6: team_overview against a fake Kanvaro task list. The point of each test: the grouping
 * (per person, overdue and blocked, per project) is right, finished tasks are never late or
 * blocking, the 500-task cap is said, a project the user can't open is "not found", and no rates
 * or emails come out.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Reply } from './helpers/tools.js'
import { harness, ok } from './helpers/tools.js'

const ALPHA = '6650f1c2a9e4b3d2c1f00a01'
const BETA = '6650f1c2a9e4b3d2c1f00a02'
const HIDDEN = '6650f1c2a9e4b3d2c1f00a09'
const user = (id: string, first: string) => ({ _id: id, firstName: first, lastName: 'Lee', email: `${first.toLowerCase()}@x`, avatar: '/a.png' })
const BO = user('6650f1c2a9e4b3d2c1f00b01', 'Bo')
const CY = user('6650f1c2a9e4b3d2c1f00b02', 'Cy')
const project = (id: string) => ({ _id: id, name: id === ALPHA ? 'Alpha' : 'Beta' })

type T = Record<string, unknown>
const task = (n: number, p: string, status: string, who: T[], due?: string, deps: T[] = []): T => ({
  _id: `6650f1c2a9e4b3d2c1f00c0${n}`, displayId: `T-${n}`, title: `Task ${n}`, status, priority: 'medium', project: project(p),
  assignedTo: who.map(u => ({ user: u, hourlyRate: 80 })), dueDate: due ? `${due}T00:00:00.000Z` : undefined, dependencies: deps,
})
const T3 = task(3, ALPHA, 'todo', [CY])
const T5 = task(5, BETA, 'done', [BO], '2026-11-20')
const TASKS = [
  task(1, ALPHA, 'todo', [BO], '2026-11-25'),
  task(2, ALPHA, 'in_progress', [BO], '2026-12-10', [{ _id: T3._id, displayId: 'T-3', title: 'Task 3', status: 'todo' }]),
  T3,
  task(4, ALPHA, 'review', [], '2026-12-01'),
  T5,
  task(6, BETA, 'cancelled', [CY]),
  task(7, BETA, 'in_progress', [CY], undefined, [{ _id: T5._id, displayId: 'T-5', title: 'Task 5', status: 'done' }]),
]

/** A fake task list that applies the filters the tool sends, and pages. */
function kanvaro(all: T[] = TASKS) {
  const h: ReturnType<typeof harness> = harness((path): Reply => {
    if (path === '/api/auth/permissions') return ok({ userRole: 'project_manager', globalPermissions: [], projectPermissions: {}, accessibleProjects: [ALPHA, BETA] })
    if (path !== '/api/tasks') return { status: 404, body: {} }
    const q = h.calls.at(-1)!.searchParams
    const excluded = (q.get('excludeStatus') ?? '').split(',').filter(Boolean)
    const to = q.get('dueDateTo')
    const rows = all.filter(t => (!q.get('project') || (t.project as T)._id === q.get('project'))
      && !excluded.includes(t.status as string)
      && (!to || (typeof t.dueDate === 'string' && t.dueDate.slice(0, 10) <= to)))
    const page = Number(q.get('page')), limit = Number(q.get('limit'))
    return ok({ success: true, data: rows.slice((page - 1) * limit, page * limit), pagination: { page, limit, total: rows.length } })
  })
  return h
}
const taskCalls = (h: { calls: URL[] }) => h.calls.filter(u => u.pathname === '/api/tasks')

describe('team_overview (Phase 6)', () => {
  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-02T09:00:00Z')) })
  afterAll(() => { vi.useRealTimers() })

  it('by_person: open tasks per person, soonest due first, with overdue counts; finished ones left out', async () => {
    const h = kanvaro()
    const r = await h.call('team_overview', { view: 'by_person' })
    const j = r.json as { openTasks: number; people: { person: { id?: string; name: string }; open: number; overdue: number; byStatus: Record<string, number>; tasks: { displayId: string }[] }[] }
    expect(j.openTasks).toBe(5)
    expect(j.people.map(p => [p.person.name, p.open, p.overdue])).toEqual([['Bo Lee', 2, 1], ['Cy Lee', 2, 0], ['Unassigned', 1, 1]])
    expect(j.people[0]!.byStatus).toEqual({ todo: 1, in_progress: 1 })
    expect(j.people[0]!.tasks.map(t => t.displayId)).toEqual(['T-1', 'T-2'])
    expect(taskCalls(h)[0]!.searchParams.get('excludeStatus')).toBe('done,cancelled')
    expect(r.text).not.toMatch(/hourlyRate|@x/)
  })

  it('at_risk: overdue (days late) and blocked by unfinished tasks only', async () => {
    const h = kanvaro()
    const j = (await h.call('team_overview', { view: 'at_risk' })).json as { overdue: { count: number; tasks: { displayId: string; daysLate: number }[] }; blocked: { count: number; tasks: { displayId: string; waitingOn: { displayId: string; status: string }[] }[] } }
    expect(j.overdue.tasks.map(t => [t.displayId, t.daysLate])).toEqual([['T-1', 7], ['T-4', 1]])
    expect(j.blocked.count).toBe(1)
    expect(j.blocked.tasks[0]).toMatchObject({ displayId: 'T-2', waitingOn: [{ displayId: 'T-3', status: 'todo' }] })
    expect(taskCalls(h)[0]!.searchParams.get('dueDateTo')).toBe('2026-12-01')
  })

  it('progress: per project, cancelled left out of the percentage', async () => {
    const j = (await kanvaro().call('team_overview', { view: 'progress' })).json as { projects: Record<string, unknown>[] }
    expect(j.projects).toEqual([
      { project: { id: ALPHA, name: 'Alpha' }, tasks: 4, done: 0, cancelled: 0, open: 4, overdue: 2, percentDone: 0, byStatus: { todo: 2, in_progress: 1, review: 1 } },
      { project: { id: BETA, name: 'Beta' }, tasks: 3, done: 1, cancelled: 1, open: 1, overdue: 0, percentDone: 50, byStatus: { done: 1, cancelled: 1, in_progress: 1 } },
    ])
  })

  it('reads at most 500 tasks and says so', async () => {
    const many = Array.from({ length: 650 }, (_, n) => ({ ...TASKS[0]!, _id: `t${n}` }))
    const h = kanvaro(many)
    const j = (await h.call('team_overview', { view: 'progress' })).json as { note?: string; projects: { tasks: number }[] }
    expect(taskCalls(h)).toHaveLength(5)
    expect(j.projects[0]!.tasks).toBe(500)
    expect(j.note).toBe('Counted the newest 500 of 650 tasks; give a projectId for a smaller, complete set.')
  })

  it('a project the user cannot open is "not found"; no task list is read', async () => {
    const h = kanvaro()
    const r = await h.call('team_overview', { view: 'by_person', projectId: HIDDEN })
    expect(r.result.isError).toBe(true)
    expect(taskCalls(h)).toHaveLength(0)
    const ok2 = await h.call('team_overview', { view: 'by_person', projectId: BETA })
    expect((ok2.json as { openTasks: number }).openTasks).toBe(1)
  })
})
