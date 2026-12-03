/**
 * Task 5b, C9: time_admin against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: admin and HR only (D11), each entry read first and
 * your own never approved (F30), the approver always yourself, another person's id only from the
 * server, times checked, and the exact requests.
 */
import { describe, expect, it } from 'vitest'
import type { Reply, Sent } from './helpers/tools.js'
import { ME, harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const OTHER_PROJECT = '6650f1c2a9e4b3d2c1f00a98'
const BO = '6650f1c2a9e4b3d2c1f00b02'
const E1 = '6650f1c2a9e4b3d2c1f00e01'
const E2 = '6650f1c2a9e4b3d2c1f00e02'
const MINE = '6650f1c2a9e4b3d2c1f00e03'
const HIDDEN = '6650f1c2a9e4b3d2c1f00e04'
const TASK = '6650f1c2a9e4b3d2c1f00c33'
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()

const entry = (id: string, user: unknown, over: Record<string, unknown> = {}) => ({
  timeEntry: { _id: id, user, duration: 120, startTime: '2026-12-01T09:00:00.000Z', endTime: '2026-12-01T11:00:00.000Z', project: { _id: PROJECT, name: 'Alpha' }, hourlyRate: 80, ...over },
})

function kanvaro(role = 'human_resource', extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (path === '/api/auth/permissions') return ok({ userRole: role, globalPermissions: [], projectPermissions: {}, accessibleProjects: [PROJECT] })
    const bo = { _id: BO, firstName: 'Bo', lastName: 'Lee' }
    if (method === 'GET' && path === `/api/time-tracking/entries/${E1}`) return ok(entry(E1, bo))
    if (method === 'GET' && path === `/api/time-tracking/entries/${E2}`) return ok(entry(E2, bo, { duration: 90, approvedBy: { firstName: 'Ann', lastName: 'Admin' } }))
    if (method === 'GET' && path === `/api/time-tracking/entries/${MINE}`) return ok(entry(MINE, { _id: ME, firstName: 'Me', lastName: 'Myself' }))
    if (method === 'GET' && path === `/api/time-tracking/entries/${HIDDEN}`) return { status: 403, body: { error: 'Forbidden' } }
    if (method === 'GET' && path === `/api/users/${BO}`) return ok({ success: true, data: bo })
    if (method === 'GET' && path === `/api/projects/${PROJECT}`) return ok({ success: true, data: { _id: PROJECT, name: 'Alpha' } })
    if (method === 'GET' && path === `/api/tasks/${TASK}`) return ok({ success: true, data: { _id: TASK, project: { _id: OTHER_PROJECT } } })
    if (method === 'GET' && path === '/api/time-tracking/settings') return ok({ settings: { requireApproval: false, maxDailyHours: 10 } })
    return ok({ message: 'done', modifiedCount: 2 })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('time_admin (C9)', () => {
  it('admin and HR only (D11): a PM is refused before anything is read', async () => {
    const pm = kanvaro('project_manager')
    const r = await pm.confirmed('time_admin', { action: 'approve', entryIds: [E1] })
    expect(r.summary).toBeUndefined()
    expect(r.text).toBe('Only admins and HR can manage other people\'s time. Use time_log for your own.')
    expect(pm.sent.map(s => s.path)).toEqual(['/api/auth/permissions'])
  })

  it('approve: each entry read first; shows people, hours and earlier approvals; the approver is always you', async () => {
    const h = kanvaro()
    const r = await h.confirmed('time_admin', { action: 'approve', entryIds: [E1, E2] })
    expect(r.summary).toMatch(/^Approve 2 time entries \(3\.5h in all\): Bo Lee, 2h on 2026-12-01 \(Alpha\); Bo Lee, 1\.5h on 2026-12-01 \(Alpha\)\. Note: Bo Lee, 1\.5h on 2026-12-01 \(Alpha\) is already approved by Ann Admin\. Recorded with your name\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: '/api/time-tracking/approve', body: { timeEntryIds: [E1, E2], action: 'approve', approvedBy: ME } }])
    expect((await h.confirmed('time_admin', { action: 'reject', entryIds: [E1], approvedBy: BO })).result.isError).toBe(true)
  })

  it('F30: your own entries, and entries you may not see, are refused before anyone is asked', async () => {
    const h = kanvaro()
    expect((await h.confirmed('time_admin', { action: 'approve', entryIds: [E1, MINE] })).text).toBe('You cannot approve or reject your own time; someone else must.')
    expect((await h.confirmed('time_admin', { action: 'reject', entryIds: [HIDDEN] })).text).toMatch(/^You do not have permission to do this in Kanvaro/)
    expect((await h.confirmed('time_admin', { action: 'approve', entryIds: [E1, E1] })).text).toBe('Each entry may appear only once.')
    expect(writes(h)).toHaveLength(0)
  })

  it('log_for: the person\'s id is added by the server; times checked; the task must be in the project', async () => {
    const h = kanvaro()
    const args = { action: 'log_for', memberId: BO, projectId: PROJECT, start: hoursAgo(3), end: hoursAgo(1), description: 'Workshop' }
    const r = await h.confirmed('time_admin', args)
    expect(r.summary).toMatch(/^Log 2h for Bo Lee on project "Alpha", .*: "Workshop"\. It is recorded as entered by you\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: '/api/time-tracking/entries', body: { projectId: PROJECT, startTime: args.start, endTime: args.end, description: 'Workshop', userId: BO } }])
    expect((await h.confirmed('time_admin', { ...args, memberId: ME })).text).toBe('For your own time, use time_log.')
    expect((await h.confirmed('time_admin', { ...args, start: hoursAgo(1), end: hoursAgo(3) })).text).toBe('start must be before end.')
    expect((await h.confirmed('time_admin', { ...args, taskId: TASK })).text).toBe('That task is not in this project.')
    expect((await h.confirmed('time_admin', { ...args, duration: 600 })).result.isError).toBe(true)
    expect(writes(h)).toHaveLength(1)
  })

  it('edit_for and delete_entry: someone else\'s entry; an earlier approval is shown; never duration or rate', async () => {
    const h = kanvaro()
    const r = await h.confirmed('time_admin', { action: 'edit_for', entryId: E2, description: 'Workshop prep' })
    expect(r.summary).toMatch(/^Change Bo Lee, 1\.5h on 2026-12-01 \(Alpha\): description\. It was approved by Ann Admin; it stays so\./)
    expect((await h.confirmed('time_admin', { action: 'edit_for', entryId: MINE, description: 'x' })).text).toBe('For your own entries, use time_log.')
    expect((await h.confirmed('time_admin', { action: 'delete_entry', entryId: E1 })).summary).toMatch(/^Delete the time entry Bo Lee, 2h on 2026-12-01 \(Alpha\)\. This cannot be undone\./)
    // Found in the 8.7 demo: your own entry is refused here too, before any form (F30).
    expect((await h.confirmed('time_admin', { action: 'delete_entry', entryId: MINE })).text).toBe('You cannot delete your own time entry here; another admin or HR must.')
    expect(writes(h)).toEqual([
      { method: 'PUT', path: `/api/time-tracking/entries/${E2}`, body: { description: 'Workshop prep' } },
      { method: 'DELETE', path: `/api/time-tracking/entries/${E1}` },
    ])
    expect(JSON.stringify(r.json)).not.toContain('hourlyRate')
  })

  it('settings: current → new; listed rules only (no default rate, no raw objects)', async () => {
    const h = kanvaro('admin')
    const r = await h.confirmed('time_admin', { action: 'settings', settings: { requireApproval: true, maxDailyHours: 9 } })
    expect(r.summary).toMatch(/^Change the organisation's time-tracking rules: logged time needs approval no → yes; max hours a day 10 → 9\./)
    expect(writes(h)).toEqual([{ method: 'PUT', path: '/api/time-tracking/settings', body: { settings: { requireApproval: true, maxDailyHours: 9 } } }])
    for (const settings of [{ defaultHourlyRate: 50 }, { roundingRules: {} }, { notifications: {} }, { maxDailyHours: 0 }]) {
      expect((await h.confirmed('time_admin', { action: 'settings', settings })).result.isError, JSON.stringify(settings)).toBe(true)
    }
    expect(writes(h)).toHaveLength(1)
  })
})
