/**
 * Task 5b, C4: standup_lifecycle against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: what the user is shown, the exact request (body,
 * path, stand-up version), "me" resolved by the server, and refusals before anyone is asked.
 */
import { describe, expect, it } from 'vitest'
import type { Reply, Sent } from './helpers/tools.js'
import { ID, ME, harness, ok } from './helpers/tools.js'

const TASK = '6650f1c2a9e4b3d2c1f00c33'
const ITEM = '6650f1c2a9e4b3d2c1f00e77'
const OTHER = '6650f1c2a9e4b3d2c1f00b22'
const REASON = 'Attendance was recorded for the wrong day.'

function kanvaro(status = 'In_Progress', extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (method === 'GET' && path === `/api/standups/${ID}`) return ok({ success: true, data: { standup: { id: ID, date: '2026-12-03', status, displayedDayNumber: 3, totalSprintDays: 10, version: 4 } } })
    if (method === 'GET' && path === `/api/tasks/${TASK}`) return ok({ success: true, data: { _id: TASK, displayId: '4.3', title: 'Fix login' } })
    return ok({ success: true, data: { ok: true } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')
/** The version header sent with the (single) write. */
const versionSent = (h: { sent: Sent[]; headers: Record<string, string>[] }) => h.headers[h.sent.findIndex(r => r.method !== 'GET')]?.['X-Standup-Version']

describe('standup_lifecycle (C4)', () => {
  it('start and complete: the summary names the day; the version just read is sent', async () => {
    const h = kanvaro('Ready')
    const r = await h.confirmed('standup_lifecycle', { id: ID, action: 'start' })
    expect(r.summary).toMatch(/^Start the stand-up of 2026-12-03 \(Ready, day 3 of 10\)\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/standups/${ID}/start`, body: {} }])
    expect(versionSent(h)).toBe('4')
    const c = kanvaro()
    expect((await c.confirmed('standup_lifecycle', { id: ID, action: 'complete', notes: 'Short meeting' })).summary).toMatch(/^Complete the stand-up of 2026-12-03 \(In_Progress, day 3 of 10\)\. Kanvaro posts the day's variance/)
    expect(writes(c)).toEqual([{ method: 'POST', path: `/api/standups/${ID}/complete`, body: { notes: 'Short meeting' } }])
  })

  it('a missed stand-up is not offered for completion: backfill instead', async () => {
    const h = kanvaro('Missed')
    const r = await h.confirmed('standup_lifecycle', { id: ID, action: 'complete' })
    expect(r.summary).toBeUndefined()
    expect(r.text).toBe('A missed stand-up cannot be completed directly; use backfill.')
    const b = await h.confirmed('standup_lifecycle', { id: ID, action: 'backfill', attendance: [{ memberId: 'me', state: 'partial', partialMinutes: 240 }, { memberId: OTHER, state: 'present' }] })
    expect(b.summary).toMatch(/^Backfill the stand-up of 2026-12-03 \(Missed, day 3 of 10\) with attendance for 2 people/)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/standups/${ID}/backfill`, body: { attendance: [{ memberId: ME, state: 'partial', minutes: 240 }, { memberId: OTHER, state: 'present' }] } }])
    expect(versionSent(h)).toBeUndefined()
  })

  it('complete and reopen: what blocks them is said before anyone is asked', async () => {
    const h = kanvaro('In_Progress', (path, method) => (method === 'GET' && path.endsWith('/checks')
      ? ok({ success: true, data: { canComplete: false, blocking: ['CC-1', 'CC-7'], checks: [
        { checkId: 'CC-1', status: 'fail', overridable: true, message: 'Bo is under-allocated by 3h.' },
        { checkId: 'CC-7', status: 'fail', overridable: false, message: 'Attendance is missing for 1 person.' },
        { checkId: 'CC-2', status: 'pass', overridable: false, message: '' },
      ] } })
      : undefined))
    const c = await h.confirmed('standup_lifecycle', { id: ID, action: 'complete' })
    expect(c.summary).toBeUndefined()
    expect(c.text).toBe('This stand-up cannot be completed yet: CC-1 Bo is under-allocated by 3h. (can be overridden) CC-7 Attendance is missing for 1 person.')
    const r = await h.confirmed('standup_lifecycle', { id: ID, action: 'reopen', reason: REASON })
    expect(r.text).toBe('Only a completed stand-up can be reopened; this one is In_Progress.')
    expect(writes(h)).toHaveLength(0)
  })

  it('complete: a check already overridden no longer stops the user being asked (Kanvaro decides)', async () => {
    const h = kanvaro('In_Progress', (path, method) => (method === 'GET' && path.endsWith('/checks')
      ? ok({ success: true, data: { canComplete: false, blocking: ['CC-1'], checks: [{ checkId: 'CC-1', status: 'fail', overridable: true, message: 'Under-allocated.' }], overridesIssued: [{ type: 'under_allocation', affectedMemberIds: [ME] }] } })
      : undefined))
    expect((await h.confirmed('standup_lifecycle', { id: ID, action: 'complete' })).summary).toMatch(/^Complete the stand-up of 2026-12-03/)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/standups/${ID}/complete`, body: {} }])
  })

  it('reopen: the reason (20+ characters, as Kanvaro requires) is shown and sent', async () => {
    const h = kanvaro('Completed')
    expect((await h.confirmed('standup_lifecycle', { id: ID, action: 'reopen', reason: 'oops' })).result.isError).toBe(true)
    const r = await h.confirmed('standup_lifecycle', { id: ID, action: 'reopen', reason: REASON })
    expect(r.summary).toMatch(/^Reopen the stand-up of 2026-12-03 \(Completed, day 3 of 10\), because: "Attendance was recorded for the wrong day\."/)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/standups/${ID}/reopen`, body: { reason: REASON } }])
  })

  it('override: the reason code must fit the override type; people resolved; recorded with your name', async () => {
    const h = kanvaro()
    const wrong = await h.confirmed('standup_lifecycle', { id: ID, action: 'override', overrideType: 'over_allocation', reasonCode: 'onboarding', justification: 'She agreed to stay late to finish the release.' })
    expect(wrong.text).toBe('For over_allocation, reasonCode is one of: member_agreed_overtime, estimates_conservative, catching_up_debt, critical_deadline, task_will_split, other.')
    const r = await h.confirmed('standup_lifecycle', { id: ID, action: 'override', overrideType: 'over_allocation', reasonCode: 'member_agreed_overtime', justification: 'She agreed to stay late to finish the release.', memberIds: ['me'], memberAcknowledged: true })
    expect(r.summary).toMatch(/^Override the over allocation check on the stand-up of 2026-12-03 .*\(member agreed overtime\): "She agreed to stay late to finish the release\."\. The override is recorded with your name/)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/standups/${ID}/overrides`, body: { type: 'over_allocation', reasonCode: 'member_agreed_overtime', justification: 'She agreed to stay late to finish the release.', affectedMemberIds: [ME], memberAcknowledged: true } }])
  })

  it('write_off_debt: minutes, person and reason; sends the version', async () => {
    const h = kanvaro()
    const r = await h.confirmed('standup_lifecycle', { id: ID, action: 'write_off_debt', memberId: OTHER, minutes: 90, reason: 'Estimate was wrong from the start; agreed to drop.' })
    expect(r.summary).toMatch(/^Write off 90 minutes of estimate debt for one team member in this sprint/)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/standups/${ID}/debt`, body: { memberId: OTHER, minutes: 90, reason: 'Estimate was wrong from the start; agreed to drop.' } }])
    expect(versionSent(h)).toBe('4')
  })

  it('resolve_carry_forward and sprint_close_task: the right routes and bodies', async () => {
    const h = kanvaro()
    expect((await h.confirmed('standup_lifecycle', { id: ID, action: 'resolve_carry_forward', itemId: ITEM, resolution: 'reassigned', comment: 'Bo takes it' })).summary).toMatch(/^Resolve a carried-forward item as reassigned: "Bo takes it", from the stand-up of 2026-12-03/)
    expect((await h.confirmed('standup_lifecycle', { id: ID, action: 'sprint_close_task', taskId: TASK, disposition: 'move_to_next_sprint' })).summary).toMatch(/^At sprint close \(the stand-up of 2026-12-03 .*\), for task 4\.3 "Fix login": move it to the next sprint\./)
    expect(writes(h)).toEqual([
      { method: 'POST', path: `/api/carry-forward/${ITEM}/resolve`, body: { resolutionType: 'reassigned', comment: 'Bo takes it', standupId: ID } },
      { method: 'PATCH', path: `/api/standups/${ID}/sprint-close/tasks/${TASK}`, body: { type: 'move_to_next_sprint' } },
    ])
  })

  it('each action takes only its own fields; a stand-up the user cannot see is "not found"', async () => {
    const h = kanvaro()
    expect((await h.confirmed('standup_lifecycle', { id: ID, action: 'start', reason: REASON })).text).toBe('start does not take: reason.')
    expect((await h.confirmed('standup_lifecycle', { id: ID, action: 'write_off_debt', memberId: OTHER, minutes: 5 })).text).toBe('write_off_debt needs: reason.')
    expect(writes(h)).toHaveLength(0)
    const hidden = kanvaro('Ready', (path, method) => (method === 'GET' ? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'That stand-up no longer exists.' } } } : undefined))
    expect((await hidden.confirmed('standup_lifecycle', { id: ID, action: 'start' })).text).toBe('Not found, or you do not have access to it.')
    expect(writes(hidden)).toHaveLength(0)
  })
})
