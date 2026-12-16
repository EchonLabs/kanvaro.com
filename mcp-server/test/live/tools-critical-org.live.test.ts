/**
 * Task 5b "done when" for organization_admin (C12): each role changes the organisation's profile
 * and holidays exactly as far as Kanvaro's own permissions allow (organization:update,
 * holiday:manage), after confirming; refusals come before the form. The test plays the user
 * (accept). Run against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-org.live.test.ts --silent=false
 *
 * The organisation record is saved first and put back exactly at the end; holiday sets made here
 * are named "MCP Test set …" and removed with their holidays; the organisation calendar is put
 * back as it was. refresh_holidays is tried only by roles that are refused (it calls an outside
 * service).
 */
import type { Document, ObjectId } from 'mongodb'
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BASE, LIVE, ROLES, asUser, login } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test set'

describe.skipIf(!LIVE)('organization_admin as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  let orgBefore: Document | null = null
  let calendarsBefore: Document[] = []
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const org = () => db().collection('organizations').findOne({})
  const setNamed = (name: string) => db().collection('holidaysets').findOne({ name })
  const holiday = (set: ObjectId, name: string) => db().collection('holidays').findOne({ holidaySet: set, name })
  const orgCalendar = () => db().collection('workingcalendars').findOne({ scope: 'organization' })

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the organisation test restores a local database only')
    mongo = await new MongoClient(URI).connect()
    orgBefore = await org()
    calendarsBefore = await db().collection('workingcalendars').find({ scope: 'organization' }).toArray()
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    const sets = await db().collection('holidaysets').find({ name: { $regex: `^${P}` } }).toArray()
    const ids = sets.map(s => s._id)
    const holidays = (await db().collection('holidays').deleteMany({ holidaySet: { $in: ids } })).deletedCount
    await db().collection('holidaysets').deleteMany({ _id: { $in: ids } })
    await db().collection('workingcalendars').deleteMany({ scope: 'organization' })
    if (calendarsBefore.length) await db().collection('workingcalendars').insertMany(calendarsBefore)
    if (orgBefore) await db().collection('organizations').replaceOne({ _id: orgBefore._id as ObjectId }, orgBefore)
    expect(JSON.stringify(await org()), 'organisation record put back').toBe(JSON.stringify(orgBefore))
    await mongo.close()
    console.warn('organization_admin matrix (ok = done after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(10))].join(''))
    for (const [r, row] of Object.entries(matrix)) console.warn([r.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(10))].join(''))
    console.warn('removed sets', ids.length, 'holidays', holidays)
  })

  it.each(ROLES.map((r, n) => [r, n] as const))('%s', async (who, n) => {
    const admin = await asUser('admin')
    const as = await asUser(who)
    const row: Record<string, string> = (matrix[who] = {})
    // What Kanvaro itself grants this user, organisation-wide.
    const perms = await (await fetch(`${BASE}/api/auth/permissions`, { headers: { Cookie: `accessToken=${await login(who)}` } })).json() as { globalPermissions?: string[] }
    const canOrg = (perms.globalPermissions ?? []).includes('organization:update')
    const canHol = (perms.globalPermissions ?? []).includes('holiday:manage')
    const mark = (k: string, r: { error: boolean }) => { row[k] = r.error ? 'no' : 'ok' }

    // Profile: a value only this role sets.
    const days = 40 + n
    const prof = await as('organization_admin', { action: 'update_profile', notificationRetentionDays: days })
    mark('profile', prof)
    expect(prof.error, `profile: ${prof.text}`).toBe(!canOrg)
    if (prof.error) expect(prof.summary, 'refused before the form').toBeUndefined()
    const notes = ((await org())?.settings as { notifications?: { retentionDays?: number } } | undefined)?.notifications
    expect(notes?.retentionDays === days, 'saved iff allowed').toBe(canOrg)
    if (!prof.error) expect(JSON.stringify(prof.json), 'no rates in the answer').not.toMatch(/HourlyRate/i)

    // A holiday set (admin makes it if refused, so the next steps can be tried).
    const name = `${P} ${who}`
    const made = await as('organization_admin', { action: 'create_holiday_set', name, countryCode: 'LK' })
    mark('set', made)
    expect(made.error, `set: ${made.text}`).toBe(!canHol)
    expect(Boolean(await setNamed(name))).toBe(canHol)
    if (made.error) expect((await admin('organization_admin', { action: 'create_holiday_set', name })).error, 'admin creates').toBe(false)
    const set = (await setNamed(name))!._id
    const setId = String(set)

    // Holidays (far in the future: no stand-up has used these days).
    const days2 = [
      { name: 'MCP Test day A', date: '2031-01-14', type: 'public' },
      { name: 'MCP Test day B', date: '2031-02-04', type: 'company', isFullDay: false, minutesIfPartial: 240 },
    ]
    const add = await as('organization_admin', { action: 'add_holidays', holidaySetId: setId, holidays: days2 })
    mark('add', add)
    expect(add.error, `add: ${add.text}`).toBe(!canHol)
    expect(await db().collection('holidays').countDocuments({ holidaySet: set })).toBe(canHol ? 2 : 0)
    if (add.error) expect((await admin('organization_admin', { action: 'add_holidays', holidaySetId: setId, holidays: days2 })).error, 'admin adds').toBe(false)
    const a = (await holiday(set, 'MCP Test day A'))!
    const b = (await holiday(set, 'MCP Test day B'))!

    const upd = await as('organization_admin', { action: 'update_holiday', holidaySetId: setId, holidayId: String(a._id), name: 'MCP Test day A2' })
    mark('update', upd)
    expect(upd.error, `update: ${upd.text}`).toBe(!canHol)
    expect(Boolean(await holiday(set, 'MCP Test day A2'))).toBe(canHol)

    const rev = await as('organization_admin', { action: 'revoke_holiday', holidaySetId: setId, holidayId: String(b._id), reason: 'MCP test: revoking a test holiday' })
    mark('revoke', rev)
    expect(rev.error, `revoke: ${rev.text}`).toBe(!canHol)
    expect((await holiday(set, 'MCP Test day B'))?.status === 'revoked').toBe(canHol)

    const def = await as('organization_admin', { action: 'set_default_holiday_set', holidaySetId: setId })
    mark('default', def)
    expect(def.error, `default: ${def.text}`).toBe(!canHol)
    const subscribed = ((await orgCalendar())?.subscribedHolidaySets as unknown[] | undefined)?.map(String) ?? []
    expect(subscribed[0] === setId).toBe(canHol)

    if (!canHol) {
      const ref = await as('organization_admin', { action: 'refresh_holidays' })
      expect(ref.error && ref.summary === undefined, `refresh refused before the form: ${ref.text}`).toBe(true)
    }
  }, 180_000)
})
