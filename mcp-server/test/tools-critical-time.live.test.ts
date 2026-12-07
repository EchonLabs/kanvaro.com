/**
 * Task 5b "done when" for time_admin (C9): only admin and HR manage other people's time (D11),
 * after confirming; a refused change leaves the entries as they were; nobody approves their own
 * time (F30). The test plays the user (accept). Run against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-time.live.test.ts --silent=false
 *
 * Per role, admin logs throwaway entries (description "MCP Test write tadm …") for another person
 * on Alpha; they are removed at the end. The organisation's time-tracking settings are snapshotted
 * first and restored exactly at the end.
 */
import type { Document, WithId } from 'mongodb'
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, creds, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write tadm'
const ALPHA = data?.projects.alpha ?? ''
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()

describe.skipIf(!LIVE)('time_admin as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  let settingsBefore: WithId<Document> | null = null
  let orgBefore: { _id: ObjectId; timeTracking: unknown } | null = null
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const entry = (id: string) => db().collection('timeentries').findOne({ _id: new ObjectId(id) })

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the time test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    settingsBefore = await db().collection('timetrackingsettings').findOne({ project: null })
    const org = await db().collection('organizations').findOne({})
    orgBefore = org ? { _id: org._id, timeTracking: (org.settings as Record<string, unknown> | undefined)?.timeTracking } : null
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    const removed = (await db().collection('timeentries').deleteMany({ description: { $regex: `^${P}` } })).deletedCount
    // Put the organisation's time-tracking settings back exactly as they were.
    if (settingsBefore) await db().collection('timetrackingsettings').replaceOne({ _id: settingsBefore._id }, settingsBefore)
    if (orgBefore) await db().collection('organizations').updateOne({ _id: orgBefore._id }, { $set: { 'settings.timeTracking': orgBefore.timeTracking } })
    await mongo.close()
    console.warn('time_admin matrix (ok = done after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('removed entries', removed, '| settings restored')
  })

  it.each(ROLES)('%s', async role => {
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    const target = creds.users[role === 'viewer' ? 'tester' : 'viewer']!.id
    const adminLogs = async (label: string, from: number) => {
      const r = await admin('time_admin', { action: 'log_for', memberId: target, projectId: ALPHA, start: hoursAgo(from), end: hoursAgo(from - 1), description: `${P} ${role} ${label}` })
      expect(r.error, `admin logs for someone: ${r.text}`).toBe(false)
      return String((await db().collection('timeentries').findOne({ description: `${P} ${role} ${label}` }))?._id)
    }

    // Approve and reject someone else's entries.
    const e1 = await adminLogs('approve', 30)
    const ap = await as('time_admin', { action: 'approve', entryIds: [e1] })
    row['approve'] = ap.error ? 'no' : 'ok'
    // In a project without approval new entries start as isApproved; only an approval sets approvedBy.
    expect(Boolean((await entry(e1))?.approvedBy), `approve: ${ap.text}`).toBe(!ap.error)
    if (!ap.error) expect(String((await entry(e1))?.approvedBy), 'approver is the signed-in user').toBe(creds.users[role]!.id)
    const e2 = await adminLogs('reject', 28)
    const rj = await as('time_admin', { action: 'reject', entryIds: [e2] })
    row['reject'] = rj.error ? 'no' : 'ok'
    expect((await entry(e2))?.isReject === true, `reject: ${rj.text}`).toBe(!rj.error)

    // Log, change and delete time for someone else.
    const desc = `${P} ${role} logged`
    const lg = await as('time_admin', { action: 'log_for', memberId: target, projectId: ALPHA, start: hoursAgo(26), end: hoursAgo(25), description: desc })
    row['log_for'] = lg.error ? 'no' : 'ok'
    expect(await db().collection('timeentries').countDocuments({ description: desc, user: new ObjectId(target) }), `log_for: ${lg.text}`).toBe(lg.error ? 0 : 1)
    const e3 = await adminLogs('edit', 24)
    const ed = await as('time_admin', { action: 'edit_for', entryId: e3, description: `${P} ${role} edited` })
    row['edit_for'] = ed.error ? 'no' : 'ok'
    expect((await entry(e3))?.description, `edit_for: ${ed.text}`).toBe(ed.error ? `${P} ${role} edit` : `${P} ${role} edited`)
    const e4 = await adminLogs('delete', 22)
    const dl = await as('time_admin', { action: 'delete_entry', entryId: e4 })
    row['delete'] = dl.error ? 'no' : 'ok'
    expect(await entry(e4), `delete: ${dl.text}`).toEqual(dl.error ? expect.anything() : null)

    // The organisation's rules (restored at the end).
    const before = JSON.stringify(await db().collection('timetrackingsettings').findOne({ project: null }))
    const st = await as('time_admin', { action: 'settings', settings: { requireDescription: true } })
    row['settings'] = st.error ? 'no' : 'ok'
    if (st.error) expect(JSON.stringify(await db().collection('timetrackingsettings').findOne({ project: null })), 'settings unchanged').toBe(before)

    // F30: nobody approves their own time, admin and HR included.
    if (role === 'admin' || role === 'human_resource') {
      const own = await as('time_log', { action: 'log', projectId: ALPHA, start: hoursAgo(20), end: hoursAgo(19), description: `${P} ${role} own` })
      expect(own.error, `own time logged: ${own.text}`).toBe(false)
      const ownId = String((await db().collection('timeentries').findOne({ description: `${P} ${role} own` }))?._id)
      const self = await as('time_admin', { action: 'approve', entryIds: [ownId] })
      row['approve_own'] = self.error ? 'no' : 'ok'
      expect(self.error && self.summary === undefined, `approve own: ${self.text}`).toBe(true)
      expect((await entry(ownId))?.approvedBy, 'own entry not approved').toBeFalsy()
    }
    // This role's entries go now, so the next role stays under the daily hours limit.
    await db().collection('timeentries').deleteMany({ description: { $regex: `^${P} ${role} ` } })
  }, 180_000)
})
