/**
 * Task 5b, C12: organization_admin against a fake Kanvaro API, with the test playing the user in
 * the confirmation form. The point of each test: the summary says each value before and after,
 * only the listed fields are sent, Kanvaro's permission is checked before the form, holidays go
 * only into a set that exists, and nothing Kanvaro would refuse reaches the form.
 */
import { describe, expect, it } from 'vitest'
import type { Reply, Sent } from './helpers/tools.js'
import { harness, ok } from './helpers/tools.js'

const SET = '6650f1c2a9e4b3d2c1f00e01'
const OLD = '6650f1c2a9e4b3d2c1f00e02'
const HOL = '6650f1c2a9e4b3d2c1f00e03'
const GONE = '6650f1c2a9e4b3d2c1f00e04'
const NOSET = '6650f1c2a9e4b3d2c1f00e09'

function kanvaro(perms: string[] = ['organization:update', 'holiday:manage'], extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (path === '/api/auth/permissions') return ok({ userRole: 'admin', globalPermissions: perms, projectPermissions: {}, accessibleProjects: [] })
    if (method === 'GET' && path === '/api/organization') {
      return ok({ id: 'o1', name: 'Acme', domain: 'acme.com', timezone: 'UTC', currency: 'USD', language: 'en', size: 'small', settings: { notifications: { retentionDays: 30, autoCleanup: true }, timeTracking: { defaultHourlyRate: 40 } } })
    }
    if (method === 'GET' && path === '/api/currencies') return ok({ success: true, data: [{ code: 'USD' }, { code: 'LKR' }] })
    if (method === 'GET' && path === '/api/organization/holiday-sets') {
      return ok({ success: true, data: { defaultHolidaySetId: OLD, holidaySets: [{ id: SET, name: 'Company days', holidayCount: 2 }, { id: OLD, name: 'Sri Lanka', holidayCount: 25 }] } })
    }
    if (method === 'GET' && path === `/api/organization/holiday-sets/${SET}/holidays`) {
      return ok({ success: true, data: { holidays: [
        { id: HOL, name: 'Founders Day', date: '2027-03-01', type: 'company', isFullDay: true, status: 'active' },
        { id: GONE, name: 'Old Day', date: '2027-04-01', type: 'company', isFullDay: true, status: 'revoked' },
      ] } })
    }
    return ok({ success: true, data: { ok: true } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')
/** The form's text without the closing question. */
const lead = (r: { summary?: string }) => r.summary?.split('\n\n')[0]

describe('organization_admin (C12): profile', () => {
  it('says each value before and after; sends only the changed fields, in Kanvaro\'s shape', async () => {
    const h = kanvaro()
    const r = await h.confirmed('organization_admin', { action: 'update_profile', name: 'Acme Ltd', timezone: 'Asia/Colombo', currency: 'LKR', language: 'en', notificationRetentionDays: 60 })
    expect(lead(r)).toBe('Change the organisation\'s profile: name "Acme" → "Acme Ltd"; timezone "UTC" → "Asia/Colombo"; currency "USD" → "LKR"; notifications kept (days) "30" → "60". Kanvaro counts each working day for the time limits in this timezone. Amounts already recorded are not converted. Everyone in the organisation sees the change.')
    expect(writes(h)).toEqual([{ method: 'PUT', path: '/api/organization', body: { name: 'Acme Ltd', timezone: 'Asia/Colombo', currency: 'LKR', notifications: { retentionDays: 60 } } }])
  })

  it('refuses what Kanvaro would take but shouldn\'t: unknown timezone or currency, logos, roles, time rules', async () => {
    const h = kanvaro()
    expect((await h.confirmed('organization_admin', { action: 'update_profile', timezone: 'Mars/Base' })).result.isError).toBe(true)
    expect((await h.confirmed('organization_admin', { action: 'update_profile', currency: 'XYZ' })).text).toBe('XYZ is not one of Kanvaro\'s currencies.')
    for (const extra of [{ logo: 'https://evil.example/x.png' }, { defaultUserRole: 'admin' }, { allowSelfRegistration: true }, { timeTracking: { maxDailyHours: 24 } }]) {
      expect((await h.confirmed('organization_admin', { action: 'update_profile', ...extra })).result.isError, JSON.stringify(extra)).toBe(true)
    }
    expect((await h.confirmed('organization_admin', { action: 'update_profile', name: 'Acme', currency: 'USD' })).text).toBe('Nothing to change: every value given is already set.')
    expect((await h.confirmed('organization_admin', { action: 'update_profile' })).text).toBe('Give at least one field to change.')
    expect(writes(h)).toHaveLength(0)
  })

  it('checks Kanvaro\'s permission before the form', async () => {
    const h = kanvaro(['holiday:manage'])
    const r = await h.confirmed('organization_admin', { action: 'update_profile', name: 'Acme Ltd' })
    expect(r.summary).toBeUndefined()
    expect(r.result.isError).toBe(true)
    expect(writes(h)).toHaveLength(0)
  })
})

describe('organization_admin (C12): holidays', () => {
  it('add_holidays: only into a set that exists, no duplicates, part days need their minutes', async () => {
    const h = kanvaro()
    const r = await h.confirmed('organization_admin', { action: 'add_holidays', holidaySetId: SET, holidays: [
      { name: 'Pongal', date: '2027-01-14', type: 'public' },
      { name: 'Year end', date: '2026-12-31', type: 'company', isFullDay: false, minutesIfPartial: 240 },
    ] })
    expect(lead(r)).toBe('Add 2 holidays to "Company days" (2 holidays): Year end on 2026-12-31 (company, 240 minutes off); Pongal on 2027-01-14 (public, full day). Projects that follow this set treat these days as days off.')
    expect(writes(h)).toEqual([
      { method: 'POST', path: `/api/organization/holiday-sets/${SET}/holidays`, body: { name: 'Pongal', date: '2027-01-14', type: 'public', isFullDay: true } },
      { method: 'POST', path: `/api/organization/holiday-sets/${SET}/holidays`, body: { name: 'Year end', date: '2026-12-31', type: 'company', isFullDay: false, minutesIfPartial: 240 } },
    ])
    const one = { name: 'Pongal', date: '2027-01-14', type: 'public' }
    expect((await h.confirmed('organization_admin', { action: 'add_holidays', holidaySetId: NOSET, holidays: [one] })).text).toBe('That holiday set does not exist (organization_get holidays).')
    expect((await h.confirmed('organization_admin', { action: 'add_holidays', holidaySetId: SET, holidays: [{ name: 'Founders Day', date: '2027-03-01', type: 'company' }] })).text).toBe('Already in this set: Founders Day on 2027-03-01.')
    expect((await h.confirmed('organization_admin', { action: 'add_holidays', holidaySetId: SET, holidays: [one, one] })).text).toBe('The same holiday (name and date) is listed twice.')
    expect((await h.confirmed('organization_admin', { action: 'add_holidays', holidaySetId: SET, holidays: [{ ...one, isFullDay: false }] })).text).toBe('holidays[0]: a part day needs minutesIfPartial.')
    expect((await h.confirmed('organization_admin', { action: 'add_holidays', holidaySetId: SET, holidays: [{ ...one, date: '2027-02-30' }] })).result.isError).toBe(true)
    expect(writes(h)).toHaveLength(2)
  })

  it('add_holidays: reports the ones Kanvaro refused', async () => {
    let n = 0
    const h = kanvaro(undefined, (path, method) => (method === 'POST' && path.endsWith('/holidays') && n++ === 1 ? { status: 400, body: { error: { code: 'VALIDATION_FAILED', message: 'Give the holiday a name.' } } } : undefined))
    const r = await h.confirmed('organization_admin', { action: 'add_holidays', holidaySetId: SET, holidays: [{ name: 'A day', date: '2027-01-01', type: 'public' }, { name: 'B day', date: '2027-01-02', type: 'public' }] })
    expect(r.json?.failed).toEqual([{ name: 'B day', date: '2027-01-02', error: 'Kanvaro rejected the request as invalid. Give the holiday a name.' }])
    expect(r.json?.added).toHaveLength(1)
  })

  it('update_holiday and revoke_holiday: the holiday must be in that set and still active', async () => {
    const h = kanvaro()
    expect(lead(await h.confirmed('organization_admin', { action: 'update_holiday', holidaySetId: SET, holidayId: HOL, date: '2027-03-02' })))
      .toBe('Change Founders Day on 2027-03-01 (company, full day) in "Company days" (2 holidays): date "2027-03-01" → "2027-03-02". Kanvaro refuses if a completed stand-up already counted on this day.')
    expect((await h.confirmed('organization_admin', { action: 'revoke_holiday', holidaySetId: SET, holidayId: HOL, reason: 'Moved to the following Monday by the board' })).summary)
      .toMatch(/^Revoke Founders Day on 2027-03-01 \(company, full day\) in "Company days" \(2 holidays\): it stays on record but no longer counts as a day off\./)
    expect(writes(h)).toEqual([
      { method: 'PATCH', path: `/api/organization/holiday-sets/${SET}/holidays/${HOL}`, body: { date: '2027-03-02' } },
      { method: 'POST', path: `/api/organization/holiday-sets/${SET}/holidays/${HOL}/revoke`, body: { reason: 'Moved to the following Monday by the board' } },
    ])
    expect((await h.confirmed('organization_admin', { action: 'revoke_holiday', holidaySetId: SET, holidayId: GONE, reason: 'x'.repeat(25) })).text).toBe('Old Day on 2027-04-01 (company, full day) is already revoked.')
    expect((await h.confirmed('organization_admin', { action: 'revoke_holiday', holidaySetId: SET, holidayId: HOL, reason: 'too short' })).text).toBe('Give a reason of at least 20 characters.')
    expect((await h.confirmed('organization_admin', { action: 'update_holiday', holidaySetId: SET, holidayId: NOSET, name: 'X day' })).text).toBe('That holiday is not in this set (organization_get holidays with the set id).')
    expect((await h.confirmed('organization_admin', { action: 'update_holiday', holidaySetId: SET, holidayId: HOL, name: 'Founders Day' })).text).toMatch(/^Nothing to change/)
    expect((await h.confirmed('organization_admin', { action: 'update_holiday', holidaySetId: SET, holidayId: HOL, isFullDay: false })).text).toBe('update_holiday: a part day needs minutesIfPartial.')
    expect(writes(h)).toHaveLength(2)
  })

  it('sets: create (no duplicate names), the default (says which it replaces), refresh', async () => {
    const h = kanvaro()
    expect((await h.confirmed('organization_admin', { action: 'create_holiday_set', name: 'India', countryCode: 'IN' })).summary).toMatch(/^Create the holiday set "India" \(IN\)\. It starts empty/)
    expect((await h.confirmed('organization_admin', { action: 'create_holiday_set', name: 'Sri Lanka' })).text).toBe('A holiday set named "Sri Lanka" already exists.')
    expect(lead(await h.confirmed('organization_admin', { action: 'set_default_holiday_set', holidaySetId: SET })))
      .toBe('Make "Company days" (2 holidays) the organisation\'s default holiday calendar, instead of "Sri Lanka" (25 holidays). Every project without its own working calendar follows it from now on.')
    expect((await h.confirmed('organization_admin', { action: 'set_default_holiday_set', holidaySetId: OLD })).text).toBe('"Sri Lanka" (25 holidays) is already the default.')
    expect((await h.confirmed('organization_admin', { action: 'refresh_holidays' })).summary).toMatch(/^Fetch the public holidays from Kanvaro's holiday service/)
    expect(writes(h)).toEqual([
      { method: 'POST', path: '/api/organization/holiday-sets', body: { name: 'India', countryCode: 'IN' } },
      { method: 'PUT', path: '/api/organization/holiday-sets/default', body: { holidaySetId: SET } },
      { method: 'POST', path: '/api/organization/holiday-sets/refresh' },
    ])
  })

  it('needs holiday:manage, checked before the form; the API key is not offered', async () => {
    const h = kanvaro(['organization:update'])
    expect((await h.confirmed('organization_admin', { action: 'create_holiday_set', name: 'India' })).summary).toBeUndefined()
    expect((await h.confirmed('organization_admin', { action: 'set_api_key', apiKey: 'secret' })).result.isError).toBe(true)
    expect(h.sent.some(s => s.path.includes('api-key'))).toBe(false)
    expect(writes(h)).toHaveLength(0)
  })
})
