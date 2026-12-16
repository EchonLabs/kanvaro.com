/**
 * Task 5b "done when" for delete_item part 2: project setup, sprint events, test items and help
 * articles. Each role deletes only what Kanvaro allows it to, after confirming, and none of the
 * F18/F21 gaps reach Kanvaro through MCP: viewers can't delete statuses or versions, nobody
 * deletes Beta's sprint events or test cases from outside Beta. The test plays the user (accept).
 * Run against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-2.live.test.ts --silent=false
 *
 * Admin creates throwaway items per role, named "MCP Test write del2 …" (articles
 * mcp-test-del2-…); whatever is left is removed at the end.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BASE, LIVE, ROLES, asUser, creds, data, login } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write del2'
const ALPHA = data?.projects.alpha ?? ''
const BETA = data?.projects.beta ?? ''
const BETA_ROLES = new Set(['admin', 'human_resource', 'project_manager', 'custom'])
/** Roles Kanvaro itself lets delete a status (no check) or version (any member) in Alpha (F18). */
const NO_PROJECT_UPDATE = ['viewer', 'client', 'team_member', 'qa_engineer', 'tester']
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

describe.skipIf(!LIVE)('delete_item part 2 as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  const sprints = { alpha: data?.sprint ?? '', beta: '' }
  const slugs: string[] = []
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const oid = (id: string) => new ObjectId(id)
  const hasStatus = (title: string) => db().collection('projects').countDocuments({ _id: oid(ALPHA), 'settings.kanbanStatuses.title': title })
  const hasVersion = (name: string) => db().collection('projects').countDocuments({ _id: oid(ALPHA), 'versions.name': name })
  const count = (coll: string, id: string | undefined) => (id ? db().collection(coll).countDocuments({ _id: oid(id) }) : Promise.resolve(0))

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the delete test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    const admin = await asUser('admin')
    const s = await admin('sprint_save', { projectId: BETA, name: `${P} beta sprint`, startDate: day(150), endDate: day(164) })
    expect(s.error, s.text).toBe(false)
    sprints.beta = s.json!.data!._id!
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    const re = { $regex: `^${P}` }
    const removed = {
      statusesAndVersions: (await db().collection('projects').updateMany({ _id: { $in: [oid(ALPHA), oid(BETA)] } },
        { $pull: { 'settings.kanbanStatuses': { title: re }, versions: { name: re } } } as never)).modifiedCount,
      events: (await db().collection('sprintevents').deleteMany({ title: re })).deletedCount,
      cases: (await db().collection('testcases').deleteMany({ title: re })).deletedCount,
      suites: (await db().collection('testsuites').deleteMany({ name: re })).deletedCount,
      sprints: (await db().collection('sprints').deleteMany({ name: re })).deletedCount,
      articles: 0,
    }
    await mongo.close()
    try {
      const token = await login('admin')
      for (const slug of slugs) if ((await fetch(`${BASE}/api/docs/admin/${slug}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })).ok) removed.articles++
    } catch (err) {
      console.warn(`articles not removed (${String(err)}): ${slugs.join(', ')}`)
    }
    console.warn('delete_item part 2 matrix (ok = deleted after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('left over and removed', removed)
  })

  it.each(ROLES)('%s', async role => {
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    const mark = <T extends { error: boolean }>(col: string, r: T): T => { row[col] = r.error ? "no" : "ok"; return r }
    const me = creds.users[role]!.id

    // Status and version in Alpha (admin adds them; the role deletes).
    const status = `${P} st ${role}`
    await admin('project_setup', { id: ALPHA, action: 'add_status', title: status })
    const statuses = ((await admin('project_get', { id: ALPHA, include: ['statuses'] })).json as { include?: { statuses?: { key: string; title: string }[] } }).include?.statuses ?? []
    const key = statuses.find(s => s.title === status)?.key
    expect(key, 'status set up').toBeTruthy()
    const st = mark('status', await as('delete_item', { type: 'status', id: ALPHA, key }))
    expect(await hasStatus(status), `status: ${st.text}`).toBe(st.error ? 1 : 0)

    const vname = `${P} v ${role}`
    await admin('project_setup', { id: ALPHA, action: 'add_version', name: vname, version: `9.${ROLES.indexOf(role)}.0` })
    const versionId = ((await db().collection('projects').findOne({ _id: oid(ALPHA) }))?.versions as { _id: ObjectId; name: string }[]).find(v => v.name === vname)?._id.toHexString()
    const ver = mark('version', await as('delete_item', { type: 'version', id: ALPHA, versionId }))
    expect(await hasVersion(vname), `version: ${ver.text}`).toBe(ver.error ? 1 : 0)
    if (NO_PROJECT_UPDATE.includes(role)) expect([st.error, ver.error], 'F18: no status or version delete without project:update').toEqual([true, true])

    // A sprint event in Alpha the role attends (so it can see it).
    const ev = await admin('sprint_event_save', { projectId: ALPHA, sprintId: sprints.alpha, eventType: 'review', title: `${P} event ${role}`, scheduledDate: day(10), duration: 30, attendeeIds: [me] })
    const evId = (ev.json as { _id?: string } | undefined)?._id
    const evDel = mark('event', await as('delete_item', { type: 'sprint_event', id: evId }))
    expect(await count('sprintevents', evId), `event: ${evDel.text}`).toBe(evDel.error ? 1 : 0)

    // A test case in Alpha.
    const suite = (await admin('testing_save', { part: 'test_suite', projectId: ALPHA, name: `${P} suite ${role}` })).json?.data?._id
    const tc = (await admin('testing_save', { part: 'test_case', projectId: ALPHA, testSuiteId: suite, title: `${P} case ${role}`, description: 'delete test' })).json?.data?._id
    const tcDel = mark('test_case', await as('delete_item', { type: 'test_case', id: tc }))
    expect(await count('testcases', tc), `test case: ${tcDel.text}`).toBe(tcDel.error ? 1 : 0)

    // A help article.
    const slug = `mcp-test-del2-${role.replace(/_/g, '-')}`
    const created = await admin('docs_save', { action: 'create', slug, title: `${P} article ${role}`, summary: 'delete test', visibility: 'public', content: 'delete test' })
    expect(created.error, `article set up: ${created.text}`).toBe(false)
    slugs.push(slug)
    // Kanvaro lists articles from a 5-minute cache: refresh it so the new one shows (test only).
    await fetch(`${BASE}/api/docs?action=index&forceRefresh=true`).then(r => r.body?.cancel())
    const art = mark('article', await as('delete_item', { type: 'article', slug }))
    if (!art.error) {
      slugs.splice(slugs.indexOf(slug), 1)
      expect(art.summary, 'article summary').toContain(`${P} article ${role}`)
    }

    // Beta: nobody outside it deletes its sprint events or test cases (F18, F21).
    if (!BETA_ROLES.has(role)) {
      const bev = (await admin('sprint_event_save', { projectId: BETA, sprintId: sprints.beta, eventType: 'review', title: `${P} beta event ${role}`, scheduledDate: day(155), duration: 30, attendeeIds: [me] })).json as { _id?: string } | undefined
      row['beta_event'] = (await as('delete_item', { type: 'sprint_event', id: bev?._id })).error ? 'no' : 'ok'
      expect(await count('sprintevents', bev?._id), 'Beta event still there').toBe(1)
      const bsuite = (await admin('testing_save', { part: 'test_suite', projectId: BETA, name: `${P} beta suite ${role}` })).json?.data?._id
      const btc = (await admin('testing_save', { part: 'test_case', projectId: BETA, testSuiteId: bsuite, title: `${P} beta case ${role}`, description: 'delete test' })).json?.data?._id
      row['beta_case'] = (await as('delete_item', { type: 'test_case', id: btc })).error ? 'no' : 'ok'
      expect(await count('testcases', btc), 'Beta test case still there').toBe(1)
      expect([row['beta_event'], row['beta_case']]).toEqual(['no', 'no'])
    }
  }, 240_000)
})
