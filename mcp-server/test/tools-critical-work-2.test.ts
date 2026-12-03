/**
 * Task 5b, C1 part 2: delete_item for project setup (status, category, version, calendar day),
 * ceremonies (sprint event, allocation), testing, help articles and notifications, against a
 * fake Kanvaro API, with the test playing the user in the confirmation form. The point of each
 * test: the summary, the exact request, and the server's own checks (F18, F20, F21).
 */
import { describe, expect, it } from 'vitest'
import type { Sent } from './helpers/tools.js'
import { ID, harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const OTHER = '6650f1c2a9e4b3d2c1f00b22'
const V = '6650f1c2a9e4b3d2c1f00d55'
const O = '6650f1c2a9e4b3d2c1f00e66'
const A = '6650f1c2a9e4b3d2c1f00f77'
const N = '6650f1c2a9e4b3d2c1f00a88'
const TASK_A = '6650f1c2a9e4b3d2c1f00b11'
const TASK_B = '6650f1c2a9e4b3d2c1f00b12'
const alpha = { _id: PROJECT, name: 'Alpha' }

type Perms = { globalPermissions?: string[]; projectPermissions?: Record<string, string[]>; accessibleProjects?: string[] }
const member = (...perms: string[]): Perms => ({ globalPermissions: [], projectPermissions: { [PROJECT]: perms }, accessibleProjects: [PROJECT] })
const deletes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method === 'DELETE')

function kanvaro(perms: Perms) {
  return harness((path, method) => {
    if (method !== 'GET') return ok({ success: true })
    if (path === '/api/auth/permissions') return ok(perms)
    if (path === `/api/projects/${PROJECT}`) return ok({ success: true, data: { ...alpha, versions: [{ _id: V, name: 'Spring', version: '2.1.0' }] } })
    if (path === `/api/projects/${PROJECT}/statuses`) return ok({ success: true, data: [{ key: 'todo', title: 'To Do' }, { key: 'review', title: 'Review' }] })
    if (path === `/api/projects/${PROJECT}/task-categories`) return ok({ success: true, data: [{ key: 'qa', title: 'QA' }, { key: 'dev', title: 'Development' }] })
    if (path === `/api/projects/${PROJECT}/working-calendar`) return ok({ success: true, data: { calendar: { overrides: [{ id: O, name: 'Christmas', date: '2026-12-25', effect: 'non_working' }] } } })
    if (path === '/api/tasks') return ok({ success: true, data: [], pagination: { total: 3 } })
    if (path.startsWith('/api/sprint-events/')) return ok({ _id: ID, title: 'Sprint 14 retro', eventType: 'retrospective', scheduledDate: '2026-12-14T15:00:00.000Z', project: alpha })
    if (path === `/api/standups/${ID}`) return ok({ success: true, data: { standup: { id: ID, version: 7 } } })
    if (path === `/api/standups/${ID}/allocations`) return ok({ success: true, data: { members: [{ allocations: [{ _id: A, plannedMinutes: 120, member: { firstName: 'Bo', lastName: 'Lee' }, task: { displayId: '4.3', title: 'Fix login' } }] }] } })
    if (path.startsWith('/api/test-executions/')) return ok({ success: true, data: { _id: ID, status: 'failed', executedAt: '2026-12-01T10:00:00.000Z', testCase: { title: 'Login works' }, project: PROJECT } })
    if (/^\/api\/test-(cases|plans|suites)\//.test(path)) return ok({ success: true, data: { _id: ID, title: 'Login works', name: 'Login works', project: alpha } })
    if (path === '/api/docs') return ok({ slug: 'logging-time', title: 'Logging time' })
    if (path === '/api/notifications') return ok({ success: true, data: { notifications: [{ _id: N, title: 'Task overdue' }] } })
    return { status: 404, body: { error: 'nope' } }
  })
}

describe('delete_item (C1, part 2)', () => {
  it('status: needs project:update (Kanvaro checks nothing, F18); says how many tasks move to To do', async () => {
    const viewer = kanvaro(member('project:read'))
    expect((await viewer.confirmed('delete_item', { type: 'status', id: PROJECT, key: 'review' })).text).toBe('You do not have permission to do this in Kanvaro.')
    expect(deletes(viewer)).toHaveLength(0)
    const h = kanvaro(member('project:update'))
    const r = await h.confirmed('delete_item', { type: 'status', id: PROJECT, key: 'review' })
    expect(r.summary).toMatch(/^Delete status "Review" from project "Alpha"\. Its 3 tasks move to To do\. This cannot be undone\./)
    expect(deletes(h)).toEqual([{ method: 'DELETE', path: `/api/projects/${PROJECT}/statuses` }])
    const sentDelete = h.calls.filter(u => u.pathname === `/api/projects/${PROJECT}/statuses`).at(-1)
    expect(sentDelete?.searchParams.get('key')).toBe('review')
  })

  it('category: moves its tasks to another category, or leaves them without one', async () => {
    const h = kanvaro(member('project:update'))
    const moved = await h.confirmed('delete_item', { type: 'category', id: PROJECT, key: 'qa', moveToKey: 'dev' })
    expect(moved.summary).toMatch(/^Delete category "QA" from project "Alpha"\. Its 3 tasks move to "Development"\./)
    const unassigned = await h.confirmed('delete_item', { type: 'category', id: PROJECT, key: 'qa' })
    expect(unassigned.summary).toMatch(/Its 3 tasks lose their category\./)
    expect(deletes(h).map(r => r.body)).toEqual([{ key: 'qa', action: 'migrate', targetKey: 'dev' }, { key: 'qa', action: 'unassign' }])
    expect((await h.confirmed('delete_item', { type: 'category', id: PROJECT, key: 'qa', moveToKey: 'qa' })).text).toBe('moveToKey must be another category of this project.')
  })

  it('version and calendar day: named in the summary; version needs project:update, a day standup:configure', async () => {
    const h = kanvaro(member('project:update', 'standup:configure'))
    expect((await h.confirmed('delete_item', { type: 'version', id: PROJECT, versionId: V })).summary).toMatch(/^Delete version 2\.1\.0 "Spring" from project "Alpha"\./)
    expect((await h.confirmed('delete_item', { type: 'calendar_day', id: PROJECT, overrideId: O })).summary).toMatch(/^Remove "Christmas" \(2026-12-25, non working\) from project "Alpha"'s working calendar\./)
    expect(deletes(h).map(r => r.path)).toEqual([`/api/projects/${PROJECT}/versions/${V}`, `/api/projects/${PROJECT}/working-calendar/overrides/${O}`])
    const plain = kanvaro(member())
    expect((await plain.confirmed('delete_item', { type: 'version', id: PROJECT, versionId: V })).text).toBe('You do not have permission to do this in Kanvaro.')
  })

  it("sprint event: the team member's organisation-wide view permission is not enough without the project (F18)", async () => {
    const elsewhere = kanvaro({ globalPermissions: ['sprint_event:view'], projectPermissions: {}, accessibleProjects: [OTHER] })
    expect((await elsewhere.confirmed('delete_item', { type: 'sprint_event', id: ID })).text).toBe('Not found, or you do not have access to it.')
    expect(deletes(elsewhere)).toHaveLength(0)
    const h = kanvaro(member('sprint_event:view'))
    expect((await h.confirmed('delete_item', { type: 'sprint_event', id: ID })).summary).toMatch(/^Delete the retrospective event "Sprint 14 retro" in Alpha on 2026-12-14\./)
    expect(deletes(h)).toEqual([{ method: 'DELETE', path: `/api/sprint-events/view-sprint-event/${ID}` }])
  })

  it('allocation: names the person, task and time; sends the stand-up version', async () => {
    const h = kanvaro(member())
    const r = await h.confirmed('delete_item', { type: 'allocation', id: ID, allocationId: A })
    expect(r.summary).toMatch(/^Remove Bo Lee's allocation on task 4\.3 "Fix login" \(120 minutes\) from this stand-up\./)
    const i = h.sent.findIndex(s => s.method === 'DELETE')
    expect(h.sent[i]?.path).toBe(`/api/standups/${ID}/allocations/${A}`)
    expect(h.headers[i]?.['X-Standup-Version']).toBe('7')
  })

  it('test items: project access and the permission first (F21); a result needs test_execution:update', async () => {
    const qa = kanvaro({ globalPermissions: ['test_case:delete', 'test_execution:update'], projectPermissions: {}, accessibleProjects: [OTHER] })
    expect((await qa.confirmed('delete_item', { type: 'test_case', id: ID })).text).toBe('Not found, or you do not have access to it.')
    expect((await qa.confirmed('delete_item', { type: 'test_execution', id: ID })).text).toBe('Not found, or you do not have access to it.')
    expect(deletes(qa)).toHaveLength(0)
    const h = kanvaro(member('test_case:delete', 'test_execution:update', 'test_plan:manage'))
    expect((await h.confirmed('delete_item', { type: 'test_case', id: ID })).summary).toMatch(/^Delete test case "Login works" in Alpha\./)
    expect((await h.confirmed('delete_item', { type: 'test_execution', id: ID })).summary).toMatch(/^Delete the failed test result of test case "Login works" from 2026-12-01\./)
    expect((await h.confirmed('delete_item', { type: 'test_plan_cases', id: ID, testCaseIds: [TASK_A, TASK_B] })).summary).toMatch(/^Take 2 test cases out of test plan "Login works" in Alpha\. The test cases themselves stay\./)
    expect(deletes(h)).toEqual([
      { method: 'DELETE', path: `/api/test-cases/${ID}` },
      { method: 'DELETE', path: `/api/test-executions/${ID}` },
      { method: 'DELETE', path: `/api/test-plans/${ID}/test-cases`, body: { testCaseIds: [TASK_A, TASK_B] } },
    ])
  })

  it('article: by a plain slug only (Kanvaro builds a file path from it, F20)', async () => {
    const h = kanvaro(member())
    for (const slug of ['../README', 'a/b', 'Logging']) expect((await h.confirmed('delete_item', { type: 'article', slug })).result.isError, slug).toBe(true)
    expect(h.sent).toHaveLength(0)
    expect((await h.confirmed('delete_item', { type: 'article', slug: 'logging-time' })).summary).toMatch(/^Delete the help article "Logging time" \(logging-time\)\./)
    expect(deletes(h)).toEqual([{ method: 'DELETE', path: '/api/docs/admin/logging-time' }])
    expect((await h.confirmed('delete_item', { type: 'article', id: ID, slug: 'x' })).text).toBe('article does not take: id.')
  })

  it("notification: only your own (Kanvaro's list is yours); deleted through its action", async () => {
    const h = kanvaro(member())
    expect((await h.confirmed('delete_item', { type: 'notification', id: N })).summary).toMatch(/^Delete your notification "Task overdue"\./)
    expect(h.sent.filter(s => s.method === 'POST')).toEqual([{ method: 'POST', path: '/api/notifications', body: { action: 'delete', notificationId: N } }])
    expect((await h.confirmed('delete_item', { type: 'notification', id: OTHER })).text).toBe('Not found, or you do not have access to it.')
  })
})
