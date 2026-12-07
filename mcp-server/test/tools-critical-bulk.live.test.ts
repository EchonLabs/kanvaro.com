/**
 * Task 5b "done when" for tasks_bulk (C2): each role changes only the tasks Kanvaro lets it,
 * after confirming, and nobody changes or creates tasks in a project they are not on. The test
 * plays the user (accept). Run against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-bulk.live.test.ts --silent=false
 *
 * Everything created is named "MCP Test write bulk …" and removed at the end.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write bulk'
const ALPHA = data?.projects.alpha ?? ''
const BETA = data?.projects.beta ?? ''
const BETA_ROLES = new Set(['admin', 'human_resource', 'project_manager', 'custom'])

describe.skipIf(!LIVE)('tasks_bulk as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  const cats: Record<string, string> = {}
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const task = (id: string | undefined) => db().collection('tasks').findOne({ _id: new ObjectId(id) })

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the bulk test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    const admin = await asUser('admin')
    for (const [name, id] of [['alpha', ALPHA], ['beta', BETA]] as const) {
      const p = await admin('project_get', { id, include: ['task_categories'] })
      cats[name] = (p.json as { include?: { task_categories?: { key?: string }[] } }).include?.task_categories?.[0]?.key ?? ''
    }
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    const removed = (await db().collection('tasks').deleteMany({ title: { $regex: `^${P}` } })).deletedCount
    await mongo.close()
    console.warn('tasks_bulk matrix (ok = done after confirming, part = some refused, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(13))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(13))].join(''))
    console.warn('removed tasks', removed)
  })

  it.each(ROLES)('%s', async role => {
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})

    // create_many: two tasks in Alpha.
    const names = [`${P} new ${role} 1`, `${P} new ${role} 2`]
    const made = await as('tasks_bulk', { action: 'create_many', projectId: ALPHA, tasks: names.map(title => ({ title, category: cats.alpha })) })
    row['create_many'] = made.error ? 'no' : 'ok'
    expect(await db().collection('tasks').countDocuments({ title: { $in: names } }), `create_many: ${made.text}`).toBe(made.error ? 0 : 2)

    // update_many: two of admin's tasks in Alpha, priority to low.
    const ids: string[] = []
    for (const n of [1, 2]) ids.push((await admin('task_create', { projectId: ALPHA, title: `${P} upd ${role} ${n}`, category: cats.alpha, priority: 'high' })).json!.data!._id!)
    const upd = await as('tasks_bulk', { action: 'update_many', taskIds: ids, changes: { priority: 'low' } })
    const lows = (await Promise.all(ids.map(task))).filter(t => t?.priority === 'low').length
    row['update_many'] = upd.error ? 'no' : lows === 2 ? 'ok' : 'part'
    expect(lows, `update_many: ${upd.text}`).toBe(upd.error ? 0 : (upd.json as unknown as { updated: string[] }).updated.length)

    // reorder: those two tasks in their column.
    const column = String((await task(ids[0]))?.status ?? 'todo')
    const re = await as('tasks_bulk', { action: 'reorder', projectId: ALPHA, status: column, orderedTaskIds: [ids[1], ids[0]] })
    row['reorder'] = re.error ? 'no' : 'ok'
    if (!re.error) expect([(await task(ids[1]))?.position, (await task(ids[0]))?.position], 'reorder read back').toEqual([0, 1])

    // Beta: no change to its tasks, no new tasks there (F17, F25).
    if (!BETA_ROLES.has(role)) {
      const beta = (await admin('task_create', { projectId: BETA, title: `${P} beta ${role}`, category: cats.beta, priority: 'high' })).json!.data!._id!
      const bu = await as('tasks_bulk', { action: 'update_many', taskIds: [beta], changes: { priority: 'low' } })
      row['beta_update'] = bu.error ? 'no' : 'ok'
      expect(bu.summary, 'no form for a Beta task').toBeUndefined()
      expect((await task(beta))?.priority, 'Beta task unchanged').toBe('high')
      const bc = await as('tasks_bulk', { action: 'create_many', projectId: BETA, tasks: [{ title: `${P} beta new ${role}`, category: cats.beta }] })
      row['beta_create'] = bc.error ? 'no' : 'ok'
      expect(await db().collection('tasks').countDocuments({ title: `${P} beta new ${role}` }), 'no task created in Beta').toBe(0)
      expect([row['beta_update'], row['beta_create']]).toEqual(['no', 'no'])
    }
  }, 240_000)
})
