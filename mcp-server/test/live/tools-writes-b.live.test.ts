/**
 * Task 5a group B "done when": each role can make only the setup, planning, event and poker
 * changes Kanvaro allows it, and none of the F18 gaps reach Kanvaro through MCP. Run against the
 * local test instance (0.7):
 *   node tools/run-live.mjs test/live/tools-writes-b.live.test.ts
 *
 * Setup (as admin): a test sprint in Alpha with one task and an open planning session, and a
 * test sprint in Beta. Everything created is named "MCP Test write …" (or belongs to those
 * sprints) and removed at the end, straight from the local database. Stand-up changes are
 * covered by unit tests only: the test instance has no stand-ups yet.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, creds, data } from '../helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write'
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
const ALPHA = data?.projects.alpha ?? ''
const BETA = data?.projects.beta ?? ''
const BETA_ROLES = new Set(['admin', 'human_resource', 'project_manager', 'custom'])
/** Roles without project:update in Alpha. Kanvaro itself lets viewer and client add statuses (F18). */
const NO_PROJECT_UPDATE = ['viewer', 'client', 'team_member', 'qa_engineer', 'tester']

describe.skipIf(!LIVE)('group B write tools as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  const sprints = { alpha: '', beta: '' }
  const matrix: Record<string, Record<string, string>> = {}
  const oid = (id: string) => new ObjectId(id)
  const db = () => mongo.db()
  const hasStatus = (project: string, title: string) => db().collection('projects').countDocuments({ _id: oid(project), 'settings.kanbanStatuses.title': title })
  const hasVersion = (project: string, name: string) => db().collection('projects').countDocuments({ _id: oid(project), 'versions.name': name })
  const events = (title: string) => db().collection('sprintevents').countDocuments({ title })

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the write test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    const admin = await asUser('admin')
    const a = await admin('sprint_save', { projectId: ALPHA, name: `${P} B sprint alpha`, startDate: day(90), endDate: day(104) })
    const b = await admin('sprint_save', { projectId: BETA, name: `${P} B sprint beta`, startDate: day(90), endDate: day(104) })
    expect(a.error || b.error, `${a.text} ${b.text}`).toBe(false)
    sprints.alpha = a.json!.data!._id!
    sprints.beta = b.json!.data!._id!
    const project = await admin('project_get', { id: ALPHA, include: ['task_categories'] })
    const cat = (project.json as { include?: { task_categories?: { key?: string }[] } }).include?.task_categories?.[0]?.key ?? ''
    const task = await admin('task_create', { projectId: ALPHA, title: `${P} B poker task`, category: cat })
    expect((await admin('task_update', { id: task.json!.data!._id!, sprintId: sprints.alpha })).error).toBe(false)
    const open = await admin('sprint_planning', { id: sprints.alpha, action: 'open' })
    expect(open.error, open.text).toBe(false)
  }, 120_000)

  afterAll(async () => {
    if (!mongo) return
    const ids = Object.values(sprints).filter(Boolean).map(oid)
    const removed = {
      statusesAndVersions: (await db().collection('projects').updateMany(
        { _id: { $in: [ALPHA, BETA].map(oid) } },
        { $pull: { 'settings.kanbanStatuses': { title: { $regex: `^${P}` } }, versions: { name: { $regex: `^${P}` } } } } as never,
      )).modifiedCount,
      events: (await db().collection('sprintevents').deleteMany({ $or: [{ title: { $regex: `^${P}` } }, { sprint: { $in: ids } }] })).deletedCount,
      pokerVotes: (await db().collection('pokervotes').deleteMany({ pokerSession: { $in: (await db().collection('pokersessions').find({ sprint: { $in: ids } }).toArray()).map(s => s._id) } })).deletedCount,
      poker: (await db().collection('pokersessions').deleteMany({ sprint: { $in: ids } })).deletedCount,
      planning: (await db().collection('sprintplanningsessions').deleteMany({ sprint: { $in: ids } })).deletedCount,
      tasks: (await db().collection('tasks').deleteMany({ title: { $regex: `^${P}` } })).deletedCount,
      sprints: (await db().collection('sprints').deleteMany({ name: { $regex: `^${P}` } })).deletedCount,
    }
    await mongo.close()
    console.warn('group B write matrix (ok = done, no = refused):')
    const tools = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...tools.map(t => t.padEnd(13))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...tools.map(t => (row[t] ?? '-').padEnd(13))].join(''))
    console.warn('cleaned up', removed)
  })

  it.each(ROLES)('%s', async role => {
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    const mark = <T extends { error: boolean }>(col: string, r: T): T => { row[col] = r.error ? 'no' : 'ok'; return r }
    const userId = creds.users[role]!.id

    // project_setup: a status and a version in Alpha; each lands once when allowed, never otherwise.
    const status = `${P} st ${role}`
    const st = mark('add_status', await as('project_setup', { id: ALPHA, action: 'add_status', title: status }))
    expect(await hasStatus(ALPHA, status), `add_status: ${st.text}`).toBe(st.error ? 0 : 1)
    const version = `${P} v ${role}`
    const ver = mark('add_version', await as('project_setup', { id: ALPHA, action: 'add_version', name: version, version: `0.0.${ROLES.indexOf(role)}` }))
    expect(await hasVersion(ALPHA, version), `add_version: ${ver.text}`).toBe(ver.error ? 0 : 1)
    if (NO_PROJECT_UPDATE.includes(role)) {
      expect(st.error, 'F18: no status without project:update').toBe(true)
      expect(ver.error, 'F18: no version without project:update').toBe(true)
    }

    // sprint_event_save: create in Alpha, then update by PUT; the project never changes.
    const title = `${P} event ${role}`
    const ev = mark('event_create', await as('sprint_event_save', { projectId: ALPHA, sprintId: sprints.alpha, eventType: 'review', title, scheduledDate: day(95), duration: 30 }))
    expect(await events(title), `event_create: ${ev.text}`).toBe(ev.error ? 0 : 1)
    const evId = (ev.json as { _id?: string } | undefined)?._id
    if (evId) {
      const up = mark('event_update', await as('sprint_event_save', { id: evId, status: 'completed', outcomes: { decisions: ['MCP write test'] } }))
      const saved = await db().collection('sprintevents').findOne({ _id: oid(evId) })
      expect(String(saved?.project), 'event stays in Alpha').toBe(ALPHA)
      expect(saved?.status, `event_update: ${up.text}`).toBe(up.error ? 'scheduled' : 'completed')
      if (!up.error) {
        // Kanvaro replaces the whole outcomes object: notes alone must keep the decisions (PR #954 review).
        const notes = await as('sprint_event_save', { id: evId, outcomes: { notes: 'Went well' } })
        const kept = (await db().collection('sprintevents').findOne({ _id: oid(evId) }))?.outcomes as { decisions?: string[]; notes?: string } | undefined
        expect([kept?.notes, kept?.decisions], `notes only: ${notes.text}`).toEqual(['Went well', ['MCP write test']])
      }
    }

    // sprint_planning update and poker create on the Alpha test sprint.
    const goal = `${P} goal ${role}`
    const plan = mark('plan_update', await as('sprint_planning', { id: sprints.alpha, action: 'update', sprintGoal: goal }))
    const sprint = await db().collection('sprints').findOne({ _id: oid(sprints.alpha) })
    if (!plan.error) expect(sprint?.goal, 'sprint goal read back').toBe(goal)
    else expect(sprint?.goal, 'refused: goal not set by this role').not.toBe(goal)
    const taskIds = (await db().collection('tasks').find({ sprint: oid(sprints.alpha) }).toArray()).map(t => String(t._id))
    const pk = mark('poker_create', await as('poker', { action: 'create', sprintId: sprints.alpha, taskIds }))
    expect(await db().collection('pokersessions').countDocuments({ sprint: oid(sprints.alpha), createdBy: oid(userId) }), `poker_create: ${pk.text}`).toBe(pk.error ? 0 : 1)

    // Beta: someone who isn't on it changes nothing there (Kanvaro alone would allow statuses and events, F18).
    if (!BETA_ROLES.has(role)) {
      const bs = `${P} beta st ${role}`
      row['beta_status'] = (await as('project_setup', { id: BETA, action: 'add_status', title: bs })).error ? 'no' : 'ok'
      expect(await hasStatus(BETA, bs), 'status in Beta').toBe(0)
      const bt = `${P} beta event ${role}`
      row['beta_event'] = (await as('sprint_event_save', { projectId: BETA, sprintId: sprints.beta, eventType: 'review', title: bt, scheduledDate: day(95), duration: 30 })).error ? 'no' : 'ok'
      expect(await events(bt), 'event in Beta').toBe(0)
      row['beta_poker'] = (await as('poker', { action: 'create', sprintId: sprints.beta, taskIds })).error ? 'no' : 'ok'
      expect(await db().collection('pokersessions').countDocuments({ sprint: oid(sprints.beta) }), 'poker in Beta').toBe(0)
      expect([row['beta_status'], row['beta_event'], row['beta_poker']]).toEqual(['no', 'no', 'no'])
    }
  }, 180_000)
})
