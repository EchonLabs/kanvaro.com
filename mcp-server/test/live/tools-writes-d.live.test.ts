/**
 * Live role test for the three everyday writes the other live files don't call (8.1: every tool,
 * all nine test users): project_update, task_link and standup_update. Each role's change must be
 * saved exactly when the tool reports success, and a refusal must leave the data as it was.
 * Run against the local test instance (0.7):
 *   node tools/run-live.mjs test/live/tools-writes-d.live.test.ts
 *
 * Alpha's description is saved first and put back at the end. Admin prepares two tasks per role
 * and one throwaway sprint whose first stand-up is started today. Everything made here is named
 * "MCP Test write d …" and removed at the end.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, data } from '../helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write d'
const ALPHA = data?.projects.alpha ?? ''
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

describe.skipIf(!LIVE)('project_update, task_link and standup_update as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  let descriptionBefore: unknown
  let standup = ''
  let category = ''
  let sprintId: ObjectId | undefined
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const project = () => db().collection('projects').findOne({ _id: new ObjectId(ALPHA) })
  const standupDoc = () => db().collection('standups').findOne({ _id: new ObjectId(standup) })
  const blockers = () => db().collection('standupblockers').countDocuments({ standup: new ObjectId(standup) })

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: this test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    descriptionBefore = (await project())?.description
    const admin = await asUser('admin')
    category = ((await admin('project_get', { id: ALPHA, include: ['task_categories'] })).json as { include?: { task_categories?: { key?: string }[] } }).include?.task_categories?.[0]?.key ?? ''

    // A started sprint with one estimated task (the same preparation as the standup_lifecycle test).
    const sprint = (await admin('sprint_save', { projectId: ALPHA, name: `${P} sprint`, goal: 'Stand-up update test', startDate: day(0), endDate: day(13), teamMemberIds: ['me'] })).json!.data!._id!
    sprintId = new ObjectId(sprint)
    const task = (await admin('task_create', { projectId: ALPHA, title: `${P} sprint task`, category, description: 'Done when the test passes.', assigneeIds: ['me'] })).json!.data!._id!
    await admin('task_update', { id: task, sprintId: sprint })
    await admin('sprint_planning', { id: sprint, action: 'open' })
    const sessionId = ((await admin('poker', { action: 'create', sprintId: sprint, taskIds: [task], participantIds: ['me'], deckType: 'hours', estimationUnit: 'hours' })).json as { data?: { session?: { _id?: string } } }).data!.session!._id!
    await admin('poker', { action: 'vote', sessionId, taskId: task, card: 8 })
    await admin('poker_reveal', { sessionId, taskId: task, action: 'reveal' })
    await admin('poker_reveal', { sessionId, taskId: task, action: 'finalize', finalValue: 8 })
    const checklist = JSON.stringify(((await admin('sprint_get', { id: sprint, include: ['planning_checklist'] })).json as { include?: unknown }).include)
    const warnings = [...new Set([...checklist.matchAll(/"checkId":"(PA-\d+)","kind":"advisory","passed":false/g)].map(m => m[1]))]
    expect((await admin('sprint_lifecycle', { id: sprint, action: 'finish_planning', acknowledgedCheckIds: warnings })).error, 'planning finished').toBe(false)
    expect((await admin('sprint_lifecycle', { id: sprint, action: 'start' })).error, 'sprint started').toBe(false)
    const first = (await db().collection('standups').find({ sprint: sprintId }).sort({ standupDate: 1 }).limit(1).toArray())[0]
    expect(first, 'stand-ups generated').toBeTruthy()
    // Kanvaro opens a stand-up only from its scheduled time: this one is set to an hour ago.
    await db().collection('standups').updateOne({ _id: first!._id }, { $set: { scheduledStartAt: new Date(Date.now() - 3_600_000) } })
    standup = String(first!._id)
    expect((await admin('standup_lifecycle', { id: standup, action: 'start' })).error, 'stand-up started').toBe(false)
  }, 180_000)

  afterAll(async () => {
    if (!mongo) return
    await db().collection('projects').updateOne({ _id: new ObjectId(ALPHA) }, { $set: { description: descriptionBefore } })
    const removed: Record<string, number> = {}
    if (sprintId) {
      const standups = (await db().collection('standups').find({ sprint: sprintId }).toArray()).map(x => x._id)
      for (const c of ['allocations', 'standupsummaries', 'standupblockers', 'standupoverrides', 'carryforwarditems', 'estimatedebtledgers']) {
        removed[c] = (await db().collection(c).deleteMany({ standup: { $in: standups } })).deletedCount
      }
      removed.standups = (await db().collection('standups').deleteMany({ sprint: sprintId })).deletedCount
      const sessions = (await db().collection('pokersessions').find({ sprint: sprintId }).toArray()).map(x => x._id)
      removed.votes = (await db().collection('pokervotes').deleteMany({ pokerSession: { $in: sessions } })).deletedCount
      removed.poker = (await db().collection('pokersessions').deleteMany({ sprint: sprintId })).deletedCount
      removed.planning = (await db().collection('sprintplanningsessions').deleteMany({ sprint: sprintId })).deletedCount
    }
    removed.tasks = (await db().collection('tasks').deleteMany({ title: { $regex: `^${P}` } })).deletedCount
    removed.sprints = (await db().collection('sprints').deleteMany({ name: { $regex: `^${P}` } })).deletedCount
    expect((await project())?.description, 'Alpha description put back').toBe(descriptionBefore)
    await mongo.close()
    console.warn('project_update / task_link / standup_update matrix (ok = saved, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(16))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(16))].join(''))
    console.warn('removed', removed)
  })

  it.each(ROLES)('%s', async role => {
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})

    // project_update: a description only this role writes.
    const text = `Main project for MCP role tests (last changed by ${role})`
    const upd = await as('project_update', { id: ALPHA, description: text })
    row['project_update'] = upd.error ? 'no' : 'ok'
    expect((await project())?.description === text, `project_update: ${upd.text}`).toBe(!upd.error)
    if (role === 'admin') {
      // Kanvaro empties a links list left out: sending only Figma must keep the documentation links (PR #954 review).
      const was = (await project())?.externalLinks as { figma?: string[]; documentation?: string[] } | undefined
      const docs = ['https://docs.example.test/mcp']
      expect((await as('project_update', { id: ALPHA, externalLinks: { figma: [], documentation: docs } })).error).toBe(false)
      const figma = await as('project_update', { id: ALPHA, externalLinks: { figma: ['https://figma.com/file/mcp'] } })
      const links = (await project())?.externalLinks as { figma?: string[]; documentation?: string[] } | undefined
      expect([links?.figma, links?.documentation], `figma only: ${figma.text}`).toEqual([['https://figma.com/file/mcp'], docs])
      await as('project_update', { id: ALPHA, externalLinks: { figma: was?.figma ?? [], documentation: was?.documentation ?? [] } })
    }

    // task_link: two fresh tasks in Alpha, A waits for B.
    const make = async (n: string) => (await admin('task_create', { projectId: ALPHA, title: `${P} ${role} ${n}`, category, description: 'Link test.' })).json!.data!._id!
    const a = await make('A'), b = await make('B')
    const link = await as('task_link', { id: a, targetTaskId: b, relationship: 'blocked_by' })
    row['task_link'] = link.error ? 'no' : 'ok'
    const deps = ((await db().collection('tasks').findOne({ _id: new ObjectId(a) }))?.dependencies as unknown[] | undefined ?? []).map(String)
    expect(deps.includes(b), `task_link: ${link.text}`).toBe(!link.error)

    // standup_update: raise a blocker (not versioned) and record your attendance (versioned).
    const before = await blockers()
    const raise = await as('standup_update', { id: standup, action: 'raise_blocker', description: `${P}: waiting on test data (${role})`, blockerType: 'technical', severity: 'low' })
    row['raise_blocker'] = raise.error ? 'no' : 'ok'
    expect((await blockers()) === before + 1, `raise_blocker: ${raise.text}`).toBe(!raise.error)

    const version = Number((await standupDoc())?.version ?? 0)
    const att = await as('standup_update', { id: standup, action: 'attendance', memberId: 'me', state: 'present' })
    row['attendance'] = att.error ? 'no' : 'ok'
    expect(Number((await standupDoc())?.version ?? 0) > version, `attendance: ${att.text}`).toBe(!att.error)
  }, 120_000)
})
