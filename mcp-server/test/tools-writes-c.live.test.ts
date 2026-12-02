/**
 * Task 5a group C "done when": each role can make only the test, article, notification and time
 * changes Kanvaro allows it, and none of the F19–F21 gaps reach Kanvaro through MCP. Run against
 * the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-writes-c.live.test.ts --silent=false
 *
 * Setup (as admin): a test suite and test case in Beta. Everything created is named
 * "MCP Test write …" (articles: slug mcp-test-write-…) and removed at the end: database items
 * straight from the local database, articles through Kanvaro's delete route as admin. Seed
 * notifications are not changed (a made-up notification id is marked).
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BASE, LIVE, ROLES, asUser, creds, data, login } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write'
const ALPHA = data?.projects.alpha ?? ''
const BETA = data?.projects.beta ?? ''
const BETA_ROLES = new Set(['admin', 'human_resource', 'project_manager', 'custom'])
const NO_SUCH_NOTIFICATION = '6650f1c2a9e4b3d2c1f0ffff'
const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString()

describe.skipIf(!LIVE)('group C write tools as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  const beta = { suite: '', testCase: '', caseTitle: '' }
  const slugs: string[] = []
  const matrix: Record<string, Record<string, string>> = {}
  const oid = (id: string) => new ObjectId(id)
  const db = () => mongo.db()
  const count = (coll: string, filter: Record<string, unknown>) => db().collection(coll).countDocuments(filter)

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the write test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    const admin = await asUser('admin')
    const suite = await admin('testing_save', { part: 'test_suite', projectId: BETA, name: `${P} C suite beta` })
    expect(suite.error, suite.text).toBe(false)
    beta.suite = suite.json!.data!._id!
    beta.caseTitle = `${P} C case beta`
    const tc = await admin('testing_save', { part: 'test_case', projectId: BETA, testSuiteId: beta.suite, title: beta.caseTitle, description: 'Beta only' })
    expect(tc.error, tc.text).toBe(false)
    beta.testCase = tc.json!.data!._id!
  }, 120_000)

  afterAll(async () => {
    if (!mongo) return
    const re = { $regex: `^${P}` }
    const cases = (await db().collection('testcases').find({ title: re }).toArray()).map(c => c._id)
    // Database first, so a Kanvaro that stopped answering still leaves nothing behind.
    const removed = {
      executions: (await db().collection('testexecutions').deleteMany({ testCase: { $in: cases } })).deletedCount,
      cases: (await db().collection('testcases').deleteMany({ title: re })).deletedCount,
      suites: (await db().collection('testsuites').deleteMany({ name: re })).deletedCount,
      timeEntries: (await db().collection('timeentries').deleteMany({ description: re })).deletedCount,
      timers: (await db().collection('activetimers').deleteMany({ description: re })).deletedCount,
      articles: 0,
    }
    await mongo.close()
    try {
      const adminToken = await login('admin')
      for (const slug of slugs) {
        const r = await fetch(`${BASE}/api/docs/admin/${slug}`, { method: 'DELETE', headers: { Authorization: `Bearer ${adminToken}` } })
        if (r.ok) removed.articles++
      }
    } catch (err) {
      console.warn(`articles not removed (${String(err)}): ${slugs.join(', ')}`)
    }
    console.warn('group C write matrix (ok = done, no = refused):')
    const tools = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...tools.map(t => t.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...tools.map(t => (row[t] ?? '-').padEnd(12))].join(''))
    console.warn('cleaned up', removed)
  })

  it.each(ROLES)('%s', async role => {
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    const mark = <T extends { error: boolean }>(col: string, r: T): T => { row[col] = r.error ? 'no' : 'ok'; return r }
    const me = oid(creds.users[role]!.id)

    // testing_save in Alpha: a suite, a case in it, and a result for that case.
    const suiteName = `${P} suite ${role}`
    const suite = mark('suite', await as('testing_save', { part: 'test_suite', projectId: ALPHA, name: suiteName }))
    expect(await count('testsuites', { name: suiteName }), `suite: ${suite.text}`).toBe(suite.error ? 0 : 1)
    const suiteId = suite.json?.data?._id
    if (suiteId) {
      const caseTitle = `${P} case ${role}`
      const tc = mark('case', await as('testing_save', { part: 'test_case', projectId: ALPHA, testSuiteId: suiteId, title: caseTitle, description: 'MCP write test' }))
      expect(await count('testcases', { title: caseTitle }), `case: ${tc.text}`).toBe(tc.error ? 0 : 1)
      const caseId = tc.json?.data?._id
      if (caseId) {
        const ex = mark('execution', await as('testing_save', { part: 'test_execution', testCaseId: caseId, result: 'passed', actualResult: 'MCP write test' }))
        expect(await count('testexecutions', { testCase: oid(caseId) }), `execution: ${ex.text}`).toBe(ex.error ? 0 : 1)
      }
    }

    // F21: nobody who isn't on Beta changes its tests (Kanvaro alone lets QA and tester).
    if (!BETA_ROLES.has(role)) {
      row['beta_suite'] = (await as('testing_save', { part: 'test_suite', projectId: BETA, name: `${P} beta suite ${role}` })).error ? 'no' : 'ok'
      row['beta_edit'] = (await as('testing_save', { part: 'test_case', id: beta.testCase, title: `${P} hijack ${role}` })).error ? 'no' : 'ok'
      row['beta_result'] = (await as('testing_save', { part: 'test_execution', testCaseId: beta.testCase, result: 'failed' })).error ? 'no' : 'ok'
      expect([row['beta_suite'], row['beta_edit'], row['beta_result']]).toEqual(['no', 'no', 'no'])
      expect(await count('testsuites', { name: `${P} beta suite ${role}` }), 'suite in Beta').toBe(0)
      expect((await db().collection('testcases').findOne({ _id: oid(beta.testCase) }))?.title, 'Beta case unchanged').toBe(beta.caseTitle)
      expect(await count('testexecutions', { testCase: oid(beta.testCase) }), 'result on Beta case').toBe(0)
    }

    // docs_save: a public article (internal ones are readable by anyone, F24); a path outside the
    // docs folder never reaches Kanvaro (F20).
    const slug = `mcp-test-write-${role.replace(/_/g, '-')}`
    const doc = mark('article', await as('docs_save', { action: 'create', slug, title: `${P} article ${role}`, summary: 'MCP write test', visibility: 'public', content: 'MCP write test' }))
    expect((await as('docs_save', { action: 'create', slug: `${slug}-x`, title: 'x', summary: 'x', visibility: 'internal' })).error, 'internal article').toBe(true)
    if (!doc.error) slugs.push(slug)
    expect((await as('docs_save', { action: 'update', slug: '../README', title: 'x' })).error, 'traversal slug').toBe(true)

    // notifications_mark: allowed for everyone; a made-up id changes nothing.
    const nm = mark('notif', await as('notifications_mark', { action: 'read', notificationId: NO_SUCH_NOTIFICATION }))
    expect(nm.error, nm.text).toBe(false)
    expect(nm.json?.data).toEqual({ changed: false })

    // time_log: an hour yesterday in Alpha, then an edit of it; each lands only when allowed.
    const desc = `${P} time ${role}`
    const logged = mark('log', await as('time_log', { action: 'log', projectId: ALPHA, start: at(26), end: at(25), description: desc }))
    expect(await count('timeentries', { description: desc, user: me }), `log: ${logged.text}`).toBe(logged.error ? 0 : 1)
    const entryId = logged.json?.data?._id
    if (entryId) {
      const edited = mark('edit', await as('time_log', { action: 'edit', id: entryId, description: `${desc} edited` }))
      expect(await count('timeentries', { description: `${desc} edited` }), `edit: ${edited.text}`).toBe(edited.error ? 0 : 1)
    }
    // Someone else's entry is never changed through MCP, whatever Kanvaro would allow (D11).
    const seed = await db().collection('timeentries').findOne({ _id: oid(data!.timeEntries[0]!) })
    if (seed && String(seed.user) !== String(me)) {
      expect((await as('time_log', { action: 'edit', id: String(seed._id), description: `${P} hijack` })).error, 'edit another person\'s entry').toBe(true)
      expect((await db().collection('timeentries').findOne({ _id: seed._id }))?.description, 'seed entry unchanged').toBe(seed.description)
    }
    // F19: no timer on a Beta task while saying Alpha.
    const wrongTask = await as('time_log', { action: 'start_timer', projectId: ALPHA, taskId: data!.tasks.beta_secret, description: `${P} timer ${role}` })
    expect(wrongTask.error, 'timer on another project\'s task').toBe(true)
    expect(await count('activetimers', { description: `${P} timer ${role}` }), 'no timer started').toBe(0)
    // A timer on Alpha: start and stop (refused if the role can't track time there).
    const timer = mark('timer', await as('time_log', { action: 'start_timer', projectId: ALPHA, description: `${P} timer ok ${role}` }))
    if (!timer.error) mark('stop', await as('time_log', { action: 'stop' }))
  }, 180_000)
})
