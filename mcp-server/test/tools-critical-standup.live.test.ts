/**
 * Task 5b "done when" for standup_lifecycle (C4): each role runs a stand-up (start, override a
 * completion check, complete, reopen) only as far as Kanvaro allows it, after confirming, and a
 * refused step leaves the stand-up as it was. The test plays the user (accept). Run against the
 * local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-standup.live.test.ts --silent=false
 *
 * Per role, admin prepares a throwaway sprint (planned through a poker round, started), whose
 * first stand-up is today's. Where the role is refused a step, admin does it, so the next step can
 * still be tried. Everything is named "MCP Test write su …" and removed at the end.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, creds, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write su'
const ALPHA = data?.projects.alpha ?? ''
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

describe.skipIf(!LIVE)('standup_lifecycle as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  let category = ''
  const sprintIds: ObjectId[] = []
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const statusOf = async (id: string) => String((await db().collection('standups').findOne({ _id: new ObjectId(id) }))?.status)

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the stand-up test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    const admin = await asUser('admin')
    category = ((await admin('project_get', { id: ALPHA, include: ['task_categories'] })).json as { include?: { task_categories?: { key?: string }[] } }).include?.task_categories?.[0]?.key ?? ''
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    const standups = (await db().collection('standups').find({ sprint: { $in: sprintIds } }).toArray()).map(x => x._id)
    const removed: Record<string, number> = {}
    for (const c of ['allocations', 'standupsummaries', 'standupblockers', 'standupoverrides', 'carryforwarditems', 'estimatedebtledgers']) {
      removed[c] = (await db().collection(c).deleteMany({ standup: { $in: standups } })).deletedCount
    }
    removed.standups = (await db().collection('standups').deleteMany({ sprint: { $in: sprintIds } })).deletedCount
    const sessions = (await db().collection('pokersessions').find({ sprint: { $in: sprintIds } }).toArray()).map(x => x._id)
    removed.votes = (await db().collection('pokervotes').deleteMany({ pokerSession: { $in: sessions } })).deletedCount
    removed.poker = (await db().collection('pokersessions').deleteMany({ sprint: { $in: sprintIds } })).deletedCount
    removed.planning = (await db().collection('sprintplanningsessions').deleteMany({ sprint: { $in: sprintIds } })).deletedCount
    removed.tasks = (await db().collection('tasks').deleteMany({ title: { $regex: `^${P}` } })).deletedCount
    removed.sprints = (await db().collection('sprints').deleteMany({ name: { $regex: `^${P}` } })).deletedCount
    await mongo.close()
    console.warn('standup_lifecycle matrix (ok = done after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('removed', removed)
  })

  /** A started sprint with one estimated task; returns today's (first) stand-up. */
  async function todaysStandup(role: string): Promise<string> {
    const admin = await asUser('admin')
    const sprint = (await admin('sprint_save', { projectId: ALPHA, name: `${P} ${role}`, goal: 'Stand-up test', startDate: day(0), endDate: day(13), teamMemberIds: ['me'] })).json!.data!._id!
    sprintIds.push(new ObjectId(sprint))
    const task = (await admin('task_create', { projectId: ALPHA, title: `${P} ${role} task`, category, description: 'Done when the test passes.', assigneeIds: ['me'] })).json!.data!._id!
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
    const first = (await db().collection('standups').find({ sprint: new ObjectId(sprint) }).sort({ standupDate: 1 }).limit(1).toArray())[0]
    expect(first, 'stand-ups generated').toBeTruthy()
    // Kanvaro opens a stand-up only from its scheduled time (09:15 in the project's zone), so
    // this test stand-up is set to have started an hour ago: the test doesn't depend on the clock.
    await db().collection('standups').updateOne({ _id: first!._id }, { $set: { scheduledStartAt: new Date(Date.now() - 3_600_000) } })
    return String(first!._id)
  }

  it.each(ROLES)('%s', async role => {
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    const standup = await todaysStandup(role)
    /** The role tries a step; if refused, the stand-up is unchanged and admin does it instead. */
    const step = async (col: string, args: Record<string, unknown>, after?: string) => {
      const before = await statusOf(standup)
      const overridesBefore = await db().collection('standupoverrides').countDocuments({ standup: new ObjectId(standup) })
      const r = await as('standup_lifecycle', { id: standup, ...args })
      row[col] = r.error ? 'no' : 'ok'
      if (r.error) {
        expect(await statusOf(standup), `${col} refused: stand-up unchanged (${r.text})`).toBe(before)
        expect(await db().collection('standupoverrides').countDocuments({ standup: new ObjectId(standup) }), `${col} refused: no override`).toBe(overridesBefore)
        const done = await admin('standup_lifecycle', { id: standup, ...args })
        expect(done.error, `admin ${col}: ${done.text}`).toBe(false)
      }
      if (after) expect(await statusOf(standup), `${col}: status after`).toBe(after)
    }

    await step('start', { action: 'start' }, 'In_Progress')
    // Day one: the only member isn't planned to full capacity (CC-1), so it is overridden.
    await step('override', { action: 'override', overrideType: 'under_allocation', reasonCode: 'deliberate_buffer', justification: 'Throwaway test sprint with a single small task.', memberIds: [creds.users.admin!.id] })
    await step('complete', { action: 'complete', notes: `${P} notes` }, 'Completed')
    await step('reopen', { action: 'reopen', reason: 'MCP test: reopening to check the reopen path.' })
    expect(await statusOf(standup), 'reopened').not.toBe('Completed')
  }, 300_000)
})
