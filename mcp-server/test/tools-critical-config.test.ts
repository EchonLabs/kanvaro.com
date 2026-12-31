/**
 * Task 5b, C7: project_config against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: what the user is shown (current → new, Kanvaro's own
 * impact previews), and the exact request: listed stand-up settings only, the factor only through
 * the migration, and the whole working calendar sent back with only the change.
 */
import { describe, expect, it } from 'vitest'
import type { Reply, Sent } from './helpers/tools.js'
import { ME, harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const BO = '6650f1c2a9e4b3d2c1f00b02'
const OUTSIDER = '6650f1c2a9e4b3d2c1f00b09'
const T1 = '6650f1c2a9e4b3d2c1f00c01'
const T2 = '6650f1c2a9e4b3d2c1f00c02'
const LK = '6650f1c2a9e4b3d2c1f00d01'
const IN = '6650f1c2a9e4b3d2c1f00d02'

type Perms = { globalPermissions?: string[]; projectPermissions?: Record<string, string[]>; accessibleProjects?: string[] }
const member = (...perms: string[]): Perms => ({ globalPermissions: [], projectPermissions: { [PROJECT]: perms }, accessibleProjects: [PROJECT] })

function kanvaro(perms: Perms = member('standup:configure'), extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (path === '/api/auth/permissions') return ok(perms)
    const base = `/api/projects/${PROJECT}`
    if (method === 'GET' && path === base) return ok({ success: true, data: { _id: PROJECT, name: 'Alpha', teamMembers: [{ memberId: BO }, { memberId: ME }] } })
    if (method === 'GET' && path === `${base}/standup-settings`) return ok({ success: true, data: { settings: { standupLocalTime: '09:30', durationMinutes: 15, enabled: true, pointsToHours: 4 } } })
    if (method === 'POST' && path === `${base}/standup-settings/points-migration`) {
      return ok({ success: true, data: { currentFactor: 4, proposedFactor: 6, affected: [{ id: T1 }, { id: T2 }], excluded: [{ id: 'x' }], totalDeltaMinutes: 480, noop: false } })
    }
    if (method === 'GET' && path === `${base}/working-calendar`) {
      return ok({ success: true, data: { calendar: { workingDaysOfWeek: [1, 2, 3, 4, 5], standardHoursPerDay: 8, timezone: 'Asia/Colombo', subscribedHolidaySetIds: [LK] }, availableHolidaySets: [{ id: LK, name: 'Sri Lanka' }, { id: IN, name: 'India' }] } })
    }
    if (method === 'POST' && path === `${base}/working-calendar/preview-impact`) return ok({ success: true, data: { items: [{}, {}], summary: '2 upcoming stand-ups are cancelled.', blockedCount: 0 } })
    return ok({ success: true, data: { ok: true } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method === 'PUT')

describe('project_config (C7)', () => {
  it('standup_settings: shows current → new for each; sends only those; https meeting link; facilitator on the team', async () => {
    const h = kanvaro()
    const r = await h.confirmed('project_config', { id: PROJECT, action: 'standup_settings', standup: { standupLocalTime: '10:00', durationMinutes: 20, defaultFacilitatorId: 'me' } })
    expect(r.summary).toMatch(/^Change project "Alpha"'s stand-up settings: start time 09:30 → 10:00; length \(minutes\) 15 → 20; default facilitator not set → /)
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/projects/${PROJECT}/standup-settings`, body: { standupLocalTime: '10:00', durationMinutes: 20, defaultFacilitator: ME } }])
    expect((await h.confirmed('project_config', { id: PROJECT, action: 'standup_settings', standup: { defaultFacilitatorId: OUTSIDER } })).text).toBe('The default facilitator must be on the project team.')
    for (const standup of [{ meetingUrl: 'javascript:alert(1)' }, { meetingUrl: 'http://meet.example.com' }, { pointsToHours: 6 }, { notificationSwitches: {} }, { standupLocalTime: '25:00' }]) {
      expect((await h.confirmed('project_config', { id: PROJECT, action: 'standup_settings', standup })).result.isError, JSON.stringify(standup)).toBe(true)
    }
    expect(writes(h)).toHaveLength(1)
  })

  it('points_to_hours: Kanvaro\'s preview in the summary; the migration reconverts exactly the affected tasks', async () => {
    const h = kanvaro()
    const r = await h.confirmed('project_config', { id: PROJECT, action: 'points_to_hours', pointsToHours: 6 })
    expect(r.summary).toBe('Change project "Alpha"\'s points-to-hours factor from 4 to 6. 2 task estimates are reconverted (+8 hours in all). 1 keeps its estimate (completed sprint or frozen).\n\nMake this change? Nothing has changed yet.')
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/projects/${PROJECT}/standup-settings/points-migration`, body: { pointsToHours: 6, confirmedTaskIds: [T1, T2] } }])
  })

  it('points_to_hours with nothing to reconvert sets the factor directly (safe: no estimates change)', async () => {
    const h = kanvaro(member('standup:configure'), (path, method) => (method === 'POST' && path.endsWith('/points-migration') ? ok({ success: true, data: { currentFactor: 4, affected: [], excluded: [], totalDeltaMinutes: 0 } }) : undefined))
    expect((await h.confirmed('project_config', { id: PROJECT, action: 'points_to_hours', pointsToHours: 6 })).summary).toMatch(/No task estimates need reconverting\./)
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/projects/${PROJECT}/standup-settings`, body: { pointsToHours: 6 } }])
    expect((await h.confirmed('project_config', { id: PROJECT, action: 'points_to_hours', pointsToHours: 4 })).text).toBe('The factor is already 4.')
  })

  it('working_calendar: sends the whole calendar back with only the change; shows Kanvaro\'s impact preview', async () => {
    const h = kanvaro()
    const r = await h.confirmed('project_config', { id: PROJECT, action: 'working_calendar', workingDays: ['mon', 'tue', 'wed', 'thu'] })
    expect(r.summary).toMatch(/^Change project "Alpha"'s working calendar: working days mon, tue, wed, thu, fri → mon, tue, wed, thu\. 2 upcoming stand-ups are cancelled\./)
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/projects/${PROJECT}/working-calendar`, body: { workingDaysOfWeek: [1, 2, 3, 4], standardHoursPerDay: 8, timezone: 'Asia/Colombo', subscribedHolidaySetIds: [LK] } }])
    const preview = h.sent.find(s => s.path.endsWith('/preview-impact'))
    expect(preview?.body).toEqual({ change: { kind: 'working_week', workingDaysOfWeek: [1, 2, 3, 4] } })
  })

  it('working_calendar: holiday sets must be the organisation\'s; nothing to change is said; hours alone keep the rest', async () => {
    const h = kanvaro()
    expect((await h.confirmed('project_config', { id: PROJECT, action: 'working_calendar', holidaySetIds: [OUTSIDER] })).text).toBe(`Not a holiday set of this organisation: ${OUTSIDER} (project_get include working_calendar).`)
    expect((await h.confirmed('project_config', { id: PROJECT, action: 'working_calendar', workingDays: ['fri', 'mon', 'tue', 'wed', 'thu'] })).text).toBe('That is already the project\'s calendar.')
    expect((await h.confirmed('project_config', { id: PROJECT, action: 'working_calendar', holidaySetIds: [LK, IN] })).summary).toMatch(/holiday sets Sri Lanka → Sri Lanka, India\. 2 upcoming stand-ups are cancelled\./)
    await h.confirmed('project_config', { id: PROJECT, action: 'working_calendar', hoursPerDay: 7 })
    expect(writes(h).map(w => w.body)).toEqual([
      { workingDaysOfWeek: [1, 2, 3, 4, 5], standardHoursPerDay: 8, timezone: 'Asia/Colombo', subscribedHolidaySetIds: [LK, IN] },
      { workingDaysOfWeek: [1, 2, 3, 4, 5], standardHoursPerDay: 7, timezone: 'Asia/Colombo', subscribedHolidaySetIds: [LK] },
    ])
  })

  it('needs standup:configure in the project; each action takes only its own fields', async () => {
    const no = kanvaro(member('project:update'))
    expect((await no.confirmed('project_config', { id: PROJECT, action: 'working_calendar', hoursPerDay: 7 })).text).toBe('You do not have permission to do this in Kanvaro.')
    expect(writes(no)).toHaveLength(0)
    const h = kanvaro()
    expect((await h.confirmed('project_config', { id: PROJECT, action: 'points_to_hours', pointsToHours: 6, hoursPerDay: 7 })).text).toBe('points_to_hours does not take: hoursPerDay.')
    expect((await h.confirmed('project_config', { id: PROJECT, action: 'working_calendar' })).text).toBe('Give at least one part of the calendar to change.')
  })
})
