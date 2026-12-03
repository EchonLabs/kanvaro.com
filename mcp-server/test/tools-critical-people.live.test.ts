/**
 * Task 5b "done when" for people_admin (C10): each role invites, changes, deactivates and assigns
 * custom roles only as far as Kanvaro allows it, after confirming; a refused change leaves the
 * person as they were; nobody acts on their own account. The test plays the user (accept). Run
 * against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-people.live.test.ts --silent=false
 *
 * The person acted on is a low-privilege test user (the viewer, or the tester for the viewer's own
 * run). Every test user's role, active state, employee code and custom role are snapshotted first
 * and restored at the end; invitations go to mcp-test-invite-…@kanvaro.test and are removed.
 */
import type { Document, WithId } from 'mongodb'
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, creds, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const INVITE = 'mcp-test-invite-'

describe.skipIf(!LIVE)('people_admin as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  let users: WithId<Document>[] = []
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const user = (id: string) => db().collection('users').findOne({ _id: new ObjectId(id) })

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the people test restores a local database only')
    mongo = await new MongoClient(URI).connect()
    const ids = Object.values(creds.users).map(u => new ObjectId(u.id))
    users = await db().collection('users').find({ _id: { $in: ids } }, { projection: { role: 1, isActive: 1, memberId: 1, customRole: 1 } }).toArray()
    expect(users.length, 'test users found').toBe(ids.length)
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    // Every test user back exactly as they were.
    for (const u of users) {
      const set: Record<string, unknown> = { role: u.role, isActive: u.isActive }
      const unset: Record<string, ''> = {}
      for (const k of ['memberId', 'customRole'] as const) if (u[k] === undefined) unset[k] = ''; else set[k] = u[k]
      await db().collection('users').updateOne({ _id: u._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) })
    }
    const removed = (await db().collection('userinvitations').deleteMany({ email: { $regex: `^${INVITE}` } })).deletedCount
    await mongo.close()
    console.warn('people_admin matrix (ok = done after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('removed invitations', removed, '| test users restored')
  })

  it.each(ROLES)('%s', async role => {
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    const target = creds.users[role === 'viewer' ? 'tester' : 'viewer']!.id
    const me = creds.users[role]!.id

    // Invite, then cancel an invitation admin sent.
    const email = `${INVITE}${role.replace(/_/g, '-')}@kanvaro.test`
    const inv = await as('people_admin', { action: 'invite', email, role: 'viewer' })
    row['invite'] = inv.error ? 'no' : 'ok'
    expect(await db().collection('userinvitations').countDocuments({ email }), `invite: ${inv.text}`).toBe(inv.error ? 0 : 1)
    const other = `${INVITE}${role.replace(/_/g, '-')}-2@kanvaro.test`
    expect((await admin('people_admin', { action: 'invite', email: other, role: 'viewer' })).error, 'admin invites').toBe(false)
    const invId = String((await db().collection('userinvitations').findOne({ email: other }))?._id)
    const cancel = await as('people_admin', { action: 'cancel_invite', invitationId: invId })
    row['cancel'] = cancel.error ? 'no' : 'ok'
    expect(await db().collection('userinvitations').countDocuments({ email: other }), `cancel: ${cancel.text}`).toBe(cancel.error ? 1 : 0)

    // Change someone's employee code.
    const code = `MCP-${role}`
    const upd = await as('people_admin', { action: 'update_member', memberId: target, employeeCode: code })
    row['update'] = upd.error ? 'no' : 'ok'
    expect((await user(target))?.memberId === code, `update: ${upd.text}`).toBe(!upd.error)

    // Deactivate and reactivate (admin restores if the role can't).
    const off = await as('people_admin', { action: 'deactivate', memberId: target })
    row['deactivate'] = off.error ? 'no' : 'ok'
    expect((await user(target))?.isActive, `deactivate: ${off.text}`).toBe(off.error)
    if (!off.error) {
      const on = await as('people_admin', { action: 'reactivate', memberId: target })
      row['reactivate'] = on.error ? 'no' : 'ok'
      if (on.error) await admin('people_admin', { action: 'reactivate', memberId: target })
    }
    expect((await user(target))?.isActive, 'target active again').toBe(true)

    // Give and take away a custom role.
    const give = await as('people_admin', { action: 'set_custom_role', memberId: target, customRoleId: data!.customRole })
    row['custom_role'] = give.error ? 'no' : 'ok'
    expect(String((await user(target))?.customRole ?? '') === data!.customRole, `custom role: ${give.text}`).toBe(!give.error)
    if (!give.error) await as('people_admin', { action: 'set_custom_role', memberId: target, customRoleId: null })

    // Never on your own account.
    const self = await as('people_admin', { action: 'deactivate', memberId: me })
    expect(self.error && self.summary === undefined, `self: ${self.text}`).toBe(true)
    expect((await user(me))?.isActive, 'still active').toBe(true)
  }, 180_000)
})
