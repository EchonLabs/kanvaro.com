/**
 * Task 5b "done when" for roles_admin (C11): each role creates, changes and deletes custom roles
 * only as far as Kanvaro allows it, after confirming; nobody grants permissions they don't hold;
 * a role people have is never offered for deletion. The test plays the user (accept). Run against
 * the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-roles.live.test.ts --silent=false
 *
 * Roles made here are named "MCP Test write role …" and removed at the end. The seed custom role
 * (which the custom test user has) is only ever tried, never changed.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write role'

describe.skipIf(!LIVE)('roles_admin as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  let seedBefore = ''
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const role = (name: string) => db().collection('customroles').findOne({ name, isActive: true })

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the roles test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    seedBefore = JSON.stringify(await db().collection('customroles').findOne({ _id: new ObjectId(data!.customRole) }))
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    const removed = (await db().collection('customroles').deleteMany({ name: { $regex: `^${P}` } })).deletedCount
    expect(JSON.stringify(await db().collection('customroles').findOne({ _id: new ObjectId(data!.customRole) })), 'seed custom role untouched').toBe(seedBefore)
    await mongo.close()
    console.warn('roles_admin matrix (ok = done after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [r, row] of Object.entries(matrix)) console.warn([r.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('removed roles', removed)
  })

  it.each(ROLES)('%s', async who => {
    const admin = await asUser('admin')
    const as = await asUser(who)
    const row: Record<string, string> = (matrix[who] = {})
    const name = `${P} ${who}`

    // Create a small role (admin makes it if refused, so the next steps can be tried).
    const made = await as('roles_admin', { action: 'create', name, description: 'MCP test', permissions: ['task:read'] })
    row['create'] = made.error ? 'no' : 'ok'
    expect(Boolean(await role(name)), `create: ${made.text}`).toBe(!made.error)
    if (made.error) expect((await admin('roles_admin', { action: 'create', name, description: 'MCP test', permissions: ['task:read'] })).error, 'admin creates').toBe(false)
    const id = String((await role(name))!._id)

    // Powerful permissions: only for someone who holds them (Kanvaro's rule).
    const big = await as('roles_admin', { action: 'create', name: `${name} big`, description: 'MCP test', permissions: ['user:manage_roles', 'organization:update'] })
    row['powerful'] = big.error ? 'no' : 'ok'
    expect(Boolean(await role(`${name} big`)), `powerful: ${big.text}`).toBe(!big.error)
    if (!big.error) expect(big.summary, 'powerful permissions named').toMatch(/It includes powerful permissions: organization:update, user:manage_roles\./)

    // Add a permission.
    const upd = await as('roles_admin', { action: 'update', roleId: id, addPermissions: ['task:create'] })
    row['update'] = upd.error ? 'no' : 'ok'
    expect(((await role(name))?.permissions as string[]).includes('task:create'), `update: ${upd.text}`).toBe(!upd.error)

    // Delete the unused role.
    const del = await as('roles_admin', { action: 'delete', roleId: id })
    row['delete'] = del.error ? 'no' : 'ok'
    expect(Boolean(await role(name)), `delete: ${del.text}`).toBe(Boolean(del.error))

    // The seed role is held by the custom test user: never offered for deletion.
    const seed = await as('roles_admin', { action: 'delete', roleId: data!.customRole })
    expect(seed.error && seed.summary === undefined, `seed role: ${seed.text}`).toBe(true)
  }, 120_000)
})
