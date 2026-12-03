/**
 * Task 5a, group C: test management, help articles, notifications and your own time, against a
 * fake Kanvaro API. The point of each test: what reaches Kanvaro, and the server's own checks
 * where Kanvaro checks too little (F19, F20, F21).
 */
import { describe, expect, it } from 'vitest'
import { otherWriteTools } from '../src/tools/other-writes.js'
import type { Reply, Sent } from './helpers/tools.js'
import { ID, ME, harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const BETA = '6650f1c2a9e4b3d2c1f00a98'
const OTHER = '6650f1c2a9e4b3d2c1f00b22'
const TASK = '6650f1c2a9e4b3d2c1f00c33'
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()

type Perms = { globalPermissions?: string[]; projectPermissions?: Record<string, string[]>; accessibleProjects?: string[] }
const member = (...perms: string[]): Perms => ({ globalPermissions: [], projectPermissions: { [PROJECT]: perms }, accessibleProjects: [PROJECT] })
/** QA engineer and tester: test permissions organisation-wide, but only some projects (F21). */
const qaElsewhere: Perms = { globalPermissions: ['test_suite:create', 'test_case:create', 'test_case:update', 'test_execution:create'], projectPermissions: {}, accessibleProjects: [OTHER] }

function kanvaro(perms: Perms, extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (path === '/api/auth/permissions') return ok(perms)
    if (method === 'GET' && /^\/api\/test-(cases|plans|suites|executions)\//.test(path)) return ok({ success: true, data: { _id: ID, project: { _id: PROJECT } } })
    if (method === 'GET' && path.startsWith('/api/tasks/')) return ok({ success: true, data: { _id: TASK, project: { _id: PROJECT } } })
    if (method === 'GET' && path.startsWith('/api/time-tracking/entries/')) return ok({ timeEntry: { _id: ID, user: { _id: ME }, startTime: hoursAgo(3), endTime: hoursAgo(2) } })
    if (path === '/api/time-tracking/entries' || path.startsWith('/api/time-tracking/entries/')) return ok({ timeEntry: { _id: ID, duration: 60, hourlyRate: 50 } })
    if (path === '/api/time-tracking/timer') return ok({ activeTimer: { _id: 'tm', hourlyRate: 50 } })
    if (path === '/api/notifications') return ok({ success: true })
    return ok({ success: true, data: { _id: 'new' } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('group C write tools', () => {
  it('registers 4 write tools, none read-only, none destructive', () => {
    expect(otherWriteTools.map(t => t.name)).toEqual(['testing_save', 'docs_save', 'notifications_mark', 'time_log'])
    for (const t of otherWriteTools) expect(t.annotations, t.name).toMatchObject({ readOnlyHint: false, destructiveHint: false })
  })

  describe('testing_save (W16)', () => {
    it('each part takes only its own fields, and Kanvaro\'s raw lists are not inputs', async () => {
      const h = kanvaro(member('test_case:create'))
      for (const [args, text] of [
        [{ part: 'test_suite', projectId: PROJECT, name: 'Login', steps: [] }, 'test_suite create does not take: steps.'],
        [{ part: 'test_case', projectId: PROJECT, title: 'T', description: 'D' }, 'test_case create needs: testSuiteId.'],
        [{ part: 'test_execution', testCaseId: TASK, result: 'passed', projectId: PROJECT }, 'test_execution create does not take: projectId.'],
        [{ part: 'test_plan', id: ID, projectId: PROJECT }, 'test_plan update does not take: projectId.'],
        [{ part: 'test_plan', id: ID, name: 'x', addTestCaseIds: [TASK] }, 'Adding test cases is its own call: give only id and addTestCaseIds.'],
      ] as const) {
        expect((await h.call('testing_save', args)).text, JSON.stringify(args)).toBe(text)
      }
      for (const args of [{ part: 'test_plan', id: ID, testCases: [TASK] }, { part: 'test_case', id: ID, customFields: {} }, { part: 'test_execution', id: ID, attachments: [] }]) {
        expect((await h.call('testing_save', args)).result.isError).toBe(true)
      }
      expect(writes(h)).toHaveLength(0)
    })

    it('an organisation-wide test permission is not enough without project access (F21)', async () => {
      const h = kanvaro(qaElsewhere)
      expect((await h.call('testing_save', { part: 'test_suite', projectId: PROJECT, name: 'Login' })).text).toBe('Not found, or you do not have access to it.')
      expect((await h.call('testing_save', { part: 'test_case', id: ID, title: 'Edited' })).text).toBe('Not found, or you do not have access to it.')
      expect((await h.call('testing_save', { part: 'test_execution', testCaseId: TASK, result: 'failed' })).text).toBe('Not found, or you do not have access to it.')
      expect(writes(h)).toHaveLength(0)
    })

    it('create: Kanvaro\'s names; an execution\'s project comes from its test case', async () => {
      const h = kanvaro(member('test_case:create', 'test_execution:create'))
      await h.call('testing_save', { part: 'test_case', projectId: PROJECT, testSuiteId: OTHER, title: 'Login', description: 'Log in works', steps: [{ step: 'Open', expectedResult: 'Form' }], estimatedMinutes: 10 })
      await h.call('testing_save', { part: 'test_execution', testCaseId: TASK, result: 'failed', actualResult: 'Nothing happens', executionMinutes: 5 })
      expect(writes(h)).toEqual([
        { method: 'POST', path: '/api/test-cases', body: { projectId: PROJECT, testSuiteId: OTHER, title: 'Login', description: 'Log in works', steps: [{ step: 'Open', expectedResult: 'Form' }], estimatedExecutionTime: 10 } },
        { method: 'POST', path: '/api/test-executions', body: { testCaseId: TASK, status: 'failed', actualResult: 'Nothing happens', executionTime: 5 } },
      ])
      expect(h.sent.map(r => `${r.method} ${r.path}`)).toContain(`GET /api/test-cases/${TASK}`)
    })

    it('update: reads the item, checks the update permission in its project, PUTs only what was given', async () => {
      const noUpdate = kanvaro(member('test_case:create'))
      expect((await noUpdate.call('testing_save', { part: 'test_case', id: ID, title: 'Edited' })).text).toBe('You do not have permission to do this in Kanvaro.')
      expect(writes(noUpdate)).toHaveLength(0)
      const h = kanvaro(member('test_plan:update', 'test_plan:manage'))
      await h.call('testing_save', { part: 'test_plan', id: ID, status: 'active', assigneeId: 'me' })
      await h.call('testing_save', { part: 'test_plan', id: ID, addTestCaseIds: [TASK, OTHER] })
      expect(writes(h)).toEqual([
        { method: 'PUT', path: `/api/test-plans/${ID}`, body: { assignedTo: ME, status: 'active' } },
        { method: 'POST', path: `/api/test-plans/${ID}/test-cases`, body: { testCaseIds: [TASK, OTHER] } },
      ])
    })
  })

  describe('docs_save (W17)', () => {
    it('only plain slugs: Kanvaro builds a file path from it (F20)', async () => {
      const h = kanvaro(member())
      for (const slug of ['../README', '..%2FREADME', 'a/b', 'Logging', 'x.md', '']) {
        expect((await h.call('docs_save', { action: 'update', slug, title: 'T' })).result.isError, slug).toBe(true)
      }
      expect(h.sent).toHaveLength(0)
    })

    it('a new article must be public (internal ones are readable by anyone, F24) and have a summary; an update changes only what is given', async () => {
      const h = kanvaro(member(), (path) => (path.startsWith('/api/docs/admin') ? ok({ success: true, article: { slug: 'logging-time', title: 'Logging time', visibility: 'public' } }) : undefined))
      expect((await h.call('docs_save', { action: 'create', slug: 'logging-time', title: 'Logging time', summary: 'How to' })).text).toBe('To create, confirm it is public (visibility: "public"): articles are visible to anyone, without signing in.')
      expect((await h.call('docs_save', { action: 'create', slug: 'logging-time', title: 'Logging time', visibility: 'public' })).text).toBe('To create, give a summary: Kanvaro does not show articles without one.')
      expect((await h.call('docs_save', { action: 'create', slug: 'logging-time', title: 'Logging time', summary: 'How to', visibility: 'internal' })).result.isError).toBe(true)
      const { json } = await h.call('docs_save', { action: 'create', slug: 'logging-time', title: 'Logging time', summary: 'How to', visibility: 'public', content: '# Hi' })
      expect(json).toEqual({ data: { slug: 'logging-time', title: 'Logging time', visibility: 'public' } })
      await h.call('docs_save', { action: 'update', slug: 'logging-time', title: 'Logging time', summary: 'How to log time' })
      expect(h.sent).toEqual([
        { method: 'POST', path: '/api/docs/admin', body: { slug: 'logging-time', title: 'Logging time', summary: 'How to', visibility: 'public', content: '# Hi' } },
        { method: 'PUT', path: '/api/docs/admin/logging-time', body: { title: 'Logging time', summary: 'How to log time' } },
      ])
    })
  })

  describe('notifications_mark (W18)', () => {
    it('one or all, in Kanvaro\'s action names; says whether anything changed', async () => {
      const h = kanvaro(member(), (path) => (path === '/api/notifications' ? ok({ success: false }) : undefined))
      const { json } = await h.call('notifications_mark', { action: 'read', notificationId: OTHER })
      expect(json).toEqual({ data: { changed: false } })
      await h.call('notifications_mark', { action: 'read_all' })
      expect(h.sent.map(r => r.body)).toEqual([{ action: 'markAsRead', notificationId: OTHER }, { action: 'markAllRead' }])
      expect((await h.call('notifications_mark', { action: 'read_all', notificationId: OTHER })).text).toBe('read needs a notificationId; read_all takes none.')
    })
  })

  describe('time_log (W19)', () => {
    const log = { action: 'log', projectId: PROJECT, taskId: TASK, start: hoursAgo(3), end: hoursAgo(1), description: 'Fixed login' }

    it('logs your own time: the server adds your id; no duration, rate or user from the input', async () => {
      const h = kanvaro(member())
      const { json } = await h.call('time_log', log)
      expect(writes(h)).toEqual([{ method: 'POST', path: '/api/time-tracking/entries', body: { projectId: PROJECT, taskId: TASK, startTime: log.start, endTime: log.end, description: 'Fixed login', userId: ME } }])
      expect(json).toEqual({ data: { _id: ID, duration: 60 } })
      for (const extra of [{ userId: OTHER }, { duration: 600 }, { hourlyRate: 1 }, { memberId: OTHER }]) {
        expect((await h.call('time_log', { ...log, ...extra })).result.isError, Object.keys(extra)[0]).toBe(true)
      }
      expect(writes(h)).toHaveLength(1)
    })

    it('checks the times itself: start before end, not in the future, at most 24 hours (F19)', async () => {
      const h = kanvaro(member())
      expect((await h.call('time_log', { ...log, start: hoursAgo(1), end: hoursAgo(3) })).text).toBe('start must be before end.')
      expect((await h.call('time_log', { ...log, end: new Date(Date.now() + 3_600_000).toISOString() })).text).toBe('Time cannot be logged in the future.')
      expect((await h.call('time_log', { ...log, start: hoursAgo(30) })).text).toBe('One entry can be at most 24 hours.')
      expect((await h.call('time_log', { ...log, start: '2026-12-01 09:00' })).result.isError).toBe(true)
      expect(h.sent).toHaveLength(0)
    })

    it('a task must be one you can read, in the given project (Kanvaro\'s timer checks neither, F19)', async () => {
      const h = kanvaro(member(), (path, method) => (method === 'GET' && path.startsWith('/api/tasks/') ? ok({ success: true, data: { _id: TASK, project: { _id: BETA } } }) : undefined))
      expect((await h.call('time_log', { action: 'start_timer', projectId: PROJECT, taskId: TASK })).text).toBe('That task is not in this project.')
      expect((await h.call('time_log', log)).text).toBe('That task is not in this project.')
      expect(writes(h)).toHaveLength(0)
    })

    it('edit: only your own entry, and only before anyone approved or rejected it (F19)', async () => {
      const theirs = kanvaro(member(), (path, method) => (method === 'GET' && path.startsWith('/api/time-tracking/entries/') ? ok({ timeEntry: { user: { _id: OTHER } } }) : undefined))
      expect((await theirs.call('time_log', { action: 'edit', id: ID, description: 'x' })).text).toBe('You can change only your own time entries.')
      const approved = kanvaro(member(), (path, method) => (method === 'GET' && path.startsWith('/api/time-tracking/entries/') ? ok({ timeEntry: { user: ME, approvedBy: { _id: OTHER } } }) : undefined))
      expect((await approved.call('time_log', { action: 'edit', id: ID, end: hoursAgo(1) })).text).toBe('This entry has been approved or rejected; ask your manager to change it.')
      expect([...writes(theirs), ...writes(approved)]).toHaveLength(0)

      const h = kanvaro(member())
      await h.call('time_log', { action: 'edit', id: ID, end: hoursAgo(1), description: 'Longer' })
      expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/time-tracking/entries/${ID}`, body: { endTime: expect.any(String) as string, description: 'Longer' } }])
      expect((await h.call('time_log', { action: 'edit', id: ID, start: hoursAgo(1) })).text).toBe('start must be before end.')
    })

    it('timer: start, pause and stop send only their fields; rates never come back', async () => {
      const h = kanvaro(member())
      const { json } = await h.call('time_log', { action: 'start_timer', projectId: PROJECT, description: 'Review' })
      await h.call('time_log', { action: 'pause' })
      await h.call('time_log', { action: 'stop', description: 'Done' })
      expect(writes(h)).toEqual([
        { method: 'POST', path: '/api/time-tracking/timer', body: { projectId: PROJECT, description: 'Review' } },
        { method: 'PUT', path: '/api/time-tracking/timer', body: { action: 'pause' } },
        { method: 'PUT', path: '/api/time-tracking/timer', body: { action: 'stop', description: 'Done' } },
      ])
      expect(json).toEqual({ timer: { _id: 'tm' } })
      expect((await h.call('time_log', { action: 'pause', id: ID })).text).toBe('pause does not take: id.')
    })
  })
})
