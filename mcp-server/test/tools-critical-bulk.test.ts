/**
 * Task 5b, C2: tasks_bulk against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: what the user is shown; that Kanvaro's own bulk
 * routes are never used (F25) and each task goes through the single-task route with only its
 * listed fields; partial failures are reported; and the server's access checks.
 */
import { describe, expect, it } from 'vitest'
import { criticalBulkTools } from '../src/tools/critical-bulk.js'
import type { Reply, Sent } from './helpers/tools.js'
import { ME, harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const OTHER = '6650f1c2a9e4b3d2c1f00b22'
const T1 = '6650f1c2a9e4b3d2c1f00c01'
const T2 = '6650f1c2a9e4b3d2c1f00c02'
const T3 = '6650f1c2a9e4b3d2c1f00c03'
const titles: Record<string, [string, string]> = { [T1]: ['4.1', 'Fix login'], [T2]: ['4.2', 'Payment page'], [T3]: ['4.3', 'Search'] }

type Perms = { globalPermissions?: string[]; projectPermissions?: Record<string, string[]>; accessibleProjects?: string[] }
const member = (...perms: string[]): Perms => ({ globalPermissions: [], projectPermissions: { [PROJECT]: perms }, accessibleProjects: [PROJECT] })

function kanvaro(perms: Perms, extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  let n = 0
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (path === '/api/auth/permissions') return ok(perms)
    const task = /^\/api\/tasks\/([0-9a-f]{24})$/.exec(path)?.[1]
    if (method === 'GET' && task) return titles[task] ? ok({ success: true, data: { _id: task, displayId: titles[task][0], title: titles[task][1], project: { _id: PROJECT } } }) : { status: 404, body: { error: 'Task not found' } }
    if (method === 'GET' && path === '/api/tasks') return ok({ success: true, data: [T1, T2, T3].map(id => ({ _id: id, displayId: titles[id]![0], title: titles[id]![1] })) })
    if (method === 'GET' && path === `/api/projects/${PROJECT}`) return ok({ success: true, data: { _id: PROJECT, name: 'Alpha' } })
    if (method === 'GET' && path === `/api/projects/${PROJECT}/task-categories`) return ok({ success: true, data: [{ key: 'development', title: 'Development' }] })
    if (method === 'POST' && path === '/api/tasks') return ok({ success: true, data: { _id: `6650f1c2a9e4b3d2c1f00d0${++n}`, displayId: `4.${10 + n}`, title: 'new', hourlyRate: 9 } })
    return ok({ success: true })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('tasks_bulk (C2)', () => {
  it('is a critical tool, destructive, confirmed by the user', () => {
    expect(criticalBulkTools.map(t => t.name)).toEqual(['tasks_bulk'])
    expect(criticalBulkTools[0]!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
  })

  it('update_many: shows the tasks and the change, then updates each through the single-task route', async () => {
    const h = kanvaro(member())
    const r = await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1, T2], changes: { status: 'done', priority: 'high', assigneeIds: ['me', OTHER] } })
    expect(r.summary).toMatch(/^Change 2 tasks \(4\.1 "Fix login", 4\.2 "Payment page"\): set status to "done", priority to high, assignees to you and 1 other\. Kanvaro checks each task/)
    const body = { status: 'done', priority: 'high', assignedTo: [{ user: ME }, { user: OTHER }] }
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/tasks/${T1}`, body }, { method: 'PUT', path: `/api/tasks/${T2}`, body }])
    expect(r.json).toEqual({ updated: [T1, T2], failed: [] })
  })

  it('update_many: a new due date says dependents move too, and blockers are changed first', async () => {
    // T2 depends on T1 (and on a task not listed); T3 depends on T2. Listed in the wrong order.
    const deps: Record<string, string[]> = { [T2]: [T1, OTHER], [T3]: [T2] }
    const h = kanvaro(member(), (path, method) => {
      const id = /^\/api\/tasks\/([0-9a-f]{24})$/.exec(path)?.[1]
      return method === 'GET' && id && titles[id] ? ok({ success: true, data: { _id: id, displayId: titles[id][0], title: titles[id][1], project: { _id: PROJECT }, dependencies: (deps[id] ?? []).map(d => ({ _id: d })) } }) : undefined
    })
    const r = await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T3, T2, T1], changes: { dueDate: '2026-12-20' } })
    expect(r.summary).toMatch(/Kanvaro also moves the tasks that depend on any of these \(and theirs\) by as many days as that task's due date moves later, including tasks not listed here\./)
    expect(writes(h).map(w => w.path)).toEqual([T1, T2, T3].map(id => `/api/tasks/${id}`))
    expect(r.json).toEqual({ updated: [T1, T2, T3], failed: [] })
    // No due date: no note.
    expect((await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1], changes: { status: 'done' } })).summary).not.toMatch(/also moves/)
  })

  it('F25: never calls Kanvaro\'s bulk, bulk-create or sync routes', async () => {
    const h = kanvaro(member('task:create'))
    await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1], changes: { status: 'done' } })
    await h.confirmed('tasks_bulk', { action: 'create_many', projectId: PROJECT, tasks: [{ title: 'A', category: 'development' }] })
    expect(h.sent.map(s => s.path).filter(p => /\/api\/tasks\/(bulk|bulk-create|bulk-csv|sync)/.test(p))).toEqual([])
  })

  it('update_many: only the listed changes; a task the user cannot see stops everything before it starts', async () => {
    const h = kanvaro(member())
    for (const changes of [{ project: OTHER }, { title: 'x' }, { hourlyRate: 1 }, { 'comments.0.content': 'x' }]) {
      expect((await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1], changes })).result.isError, Object.keys(changes)[0]).toBe(true)
    }
    const unseen = await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1, OTHER], changes: { status: 'done' } })
    expect(unseen.summary).toBeUndefined()
    expect(unseen.text).toBe('Not found, or you do not have access to it.')
    expect((await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1, T1], changes: { status: 'done' } })).text).toBe('Each task may appear only once in taskIds.')
    expect((await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1], changes: {} })).text).toBe('Give at least one field to change.')
    expect(writes(h)).toHaveLength(0)
  })

  it('update_many: tasks Kanvaro refuses are reported; the others are changed', async () => {
    const h = kanvaro(member(), (path, method) => (method === 'PUT' && path.endsWith(T2) ? { status: 403, body: { error: 'You can only edit tasks assigned to you' } } : undefined))
    const r = await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1, T2, T3], changes: { priority: 'low' } })
    expect(r.json).toEqual({ updated: [T1, T3], failed: [{ id: T2, error: 'You do not have permission to do this in Kanvaro. You can only edit tasks assigned to you.' }] })
    const none = kanvaro(member(), (_p, method) => (method === 'PUT' ? { status: 403, body: { error: 'Nope' } } : undefined))
    expect((await none.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1], changes: { priority: 'low' } })).text).toBe('No task was changed. You do not have permission to do this in Kanvaro. Nope.')
  })

  it('create_many: needs project access and task:create (F17); categories checked; each created with only its fields', async () => {
    const elsewhere = kanvaro({ globalPermissions: ['task:create'], projectPermissions: {}, accessibleProjects: [OTHER] })
    expect((await elsewhere.confirmed('tasks_bulk', { action: 'create_many', projectId: PROJECT, tasks: [{ title: 'A', category: 'development' }] })).text).toBe('Not found, or you do not have access to it.')
    expect(writes(elsewhere)).toHaveLength(0)

    const h = kanvaro(member('task:create'))
    expect((await h.confirmed('tasks_bulk', { action: 'create_many', projectId: PROJECT, tasks: [{ title: 'A', category: 'qa' }] })).text).toBe('Not a category of this project: qa (project_get include task_categories).')
    expect((await h.confirmed('tasks_bulk', { action: 'create_many', projectId: PROJECT, tasks: [{ title: 'A', category: 'development', project: OTHER }] })).result.isError).toBe(true)
    const r = await h.confirmed('tasks_bulk', { action: 'create_many', projectId: PROJECT, tasks: [{ title: 'Login page', category: 'development', assigneeIds: ['me'] }, { title: 'Logout', category: 'Development', priority: 'low' }] })
    expect(r.summary).toMatch(/^Create 2 tasks in project "Alpha": "Login page", "Logout"\./)
    expect(writes(h)).toEqual([
      { method: 'POST', path: '/api/tasks', body: { project: PROJECT, title: 'Login page', category: 'development', assignedTo: [{ user: ME }] } },
      { method: 'POST', path: '/api/tasks', body: { project: PROJECT, title: 'Logout', category: 'Development', priority: 'low' } },
    ])
    expect(r.json).toEqual({ created: [{ _id: expect.any(String) as string, displayId: '4.11', title: 'new' }, { _id: expect.any(String) as string, displayId: '4.12', title: 'new' }], failed: [] })
  })

  it('reorder: needs task:update in the project; every task must be in that column', async () => {
    const no = kanvaro(member())
    expect((await no.confirmed('tasks_bulk', { action: 'reorder', projectId: PROJECT, status: 'todo', orderedTaskIds: [T2, T1] })).text).toBe('You do not have permission to do this in Kanvaro.')
    const h = kanvaro(member('task:update'))
    const r = await h.confirmed('tasks_bulk', { action: 'reorder', projectId: PROJECT, status: 'todo', orderedTaskIds: [T3, T1, T2] })
    expect(r.summary).toMatch(/^Reorder 3 tasks in the "todo" column, in this order: 4\.3 "Search", 4\.1 "Fix login", 4\.2 "Payment page"\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: '/api/tasks/reorder', body: { projectId: PROJECT, status: 'todo', orderedTaskIds: [T3, T1, T2] } }])
    expect((await h.confirmed('tasks_bulk', { action: 'reorder', projectId: PROJECT, status: 'todo', orderedTaskIds: [T1, OTHER] })).text).toBe(`These tasks are not in the "todo" column of this project: ${OTHER}.`)
  })

  it('each action takes only its own fields; at most 50 tasks', async () => {
    const h = kanvaro(member('task:create', 'task:update'))
    expect((await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: [T1] })).text).toBe('update_many needs: changes.')
    expect((await h.confirmed('tasks_bulk', { action: 'create_many', projectId: PROJECT, tasks: [{ title: 'A', category: 'development' }], status: 'todo' })).text).toBe('create_many does not take: status.')
    const many = Array.from({ length: 51 }, (_, k) => `6650f1c2a9e4b3d2c1f1${String(k).padStart(4, '0')}`)
    expect((await h.confirmed('tasks_bulk', { action: 'update_many', taskIds: many, changes: { status: 'done' } })).result.isError).toBe(true)
    expect(writes(h)).toHaveLength(0)
  })
})
