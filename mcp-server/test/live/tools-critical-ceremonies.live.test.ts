/**
 * Task 5b "done when" for sprint_lifecycle (C3): each role moves a sprint through planning, start
 * and completion only as far as Kanvaro allows it, after confirming; a refused step leaves the
 * sprint as it was; and unfinished tasks never move into another project's sprint (F26). The test
 * plays the user (accept). Run against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-ceremonies.live.test.ts --silent=false
 *
 * Per role, admin prepares a throwaway sprint ready to plan (goal, an estimated task with a
 * description, planning open). Where the role is refused a step, admin does it, so the next step
 * can still be tried. Everything is named "MCP Test write life …" and removed at the end.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write life'
const ALPHA = data?.projects.alpha ?? ''
const BETA = data?.projects.beta ?? ''
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

describe.skipIf(!LIVE)('sprint_lifecycle as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  let category = ''
  let betaSprint = ''
  const sprintIds: string[] = []
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const statusOf = async (id: string) => String((await db().collection('sprints').findOne({ _id: new ObjectId(id) }))?.status)

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the lifecycle test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    const admin = await asUser('admin')
    category = ((await admin('project_get', { id: ALPHA, include: ['task_categories'] })).json as { include?: { task_categories?: { key?: string }[] } }).include?.task_categories?.[0]?.key ?? ''
    betaSprint = (await admin('sprint_save', { projectId: BETA, name: `${P} beta`, startDate: day(200), endDate: day(213) })).json!.data!._id!
    sprintIds.push(betaSprint)
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    const ids = sprintIds.map(id => new ObjectId(id))
    const removed = {
      standups: (await db().collection('standups').deleteMany({ sprint: { $in: ids } })).deletedCount,
      votes: (await db().collection('pokervotes').deleteMany({ pokerSession: { $in: (await db().collection('pokersessions').find({ sprint: { $in: ids } }).toArray()).map(x => x._id) } })).deletedCount,
      poker: (await db().collection('pokersessions').deleteMany({ sprint: { $in: ids } })).deletedCount,
      planning: (await db().collection('sprintplanningsessions').deleteMany({ sprint: { $in: ids } })).deletedCount,
      tasks: (await db().collection('tasks').deleteMany({ title: { $regex: `^${P}` } })).deletedCount,
      sprints: (await db().collection('sprints').deleteMany({ name: { $regex: `^${P}` } })).deletedCount,
    }
    await mongo.close()
    console.warn('sprint_lifecycle matrix (ok = done after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('removed', removed)
  })

  it.each(ROLES)('%s', async role => {
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    /** The role tries a step; if refused, the sprint is unchanged and admin does it instead. */
    const step = async (col: string, args: Record<string, unknown>, expectAfter?: string) => {
      const before = await statusOf(String(args.id))
      const r = await as('sprint_lifecycle', args)
      row[col] = r.error ? 'no' : 'ok'
      if (r.error) {
        expect(await statusOf(String(args.id)), `${col} refused: sprint unchanged (${r.text})`).toBe(before)
        const done = await admin('sprint_lifecycle', args)
        expect(done.error, `admin ${col}: ${done.text}`).toBe(false)
      }
      if (expectAfter) expect(await statusOf(String(args.id)), `${col}: status after`).toBe(expectAfter)
    }

    // A sprint ready to plan, and a second one to take the unfinished work.
    const sprint = (await admin('sprint_save', { projectId: ALPHA, name: `${P} ${role}`, goal: 'Lifecycle test', startDate: day(0), endDate: day(13), teamMemberIds: ['me'] })).json!.data!._id!
    const next = (await admin('sprint_save', { projectId: ALPHA, name: `${P} ${role} next`, startDate: day(14), endDate: day(27) })).json!.data!._id!
    sprintIds.push(sprint, next)
    const task = (await admin('task_create', { projectId: ALPHA, title: `${P} ${role} task`, category, description: 'Done when the test passes.', assigneeIds: ['me'] })).json!.data!._id!
    await admin('task_update', { id: task, sprintId: sprint })
    expect((await admin('sprint_planning', { id: sprint, action: 'open' })).error, 'planning opened').toBe(false)
    // Planning needs a poker round per task (PC-9), facilitated by admin: create, vote, reveal and
    // finalise, all through MCP (poker_reveal, C5). Only the facilitator may reveal: another role
    // is refused before being asked.
    const session = (await admin('poker', { action: 'create', sprintId: sprint, taskIds: [task], participantIds: ['me'], deckType: 'hours', estimationUnit: 'hours' })).json as { data?: { session?: { _id?: string } } } | undefined
    const sessionId = session?.data?.session?._id
    expect(sessionId, 'poker session').toBeTruthy()
    expect((await admin('poker', { action: 'vote', sessionId, taskId: task, card: 2 })).error, 'vote').toBe(false)
    if (role !== 'admin') {
      const notMine = await as('poker_reveal', { sessionId, taskId: task, action: 'reveal' })
      row['reveal_other'] = notMine.error ? 'no' : 'ok'
      expect(notMine.error && notMine.summary === undefined, `reveal someone else's round: ${notMine.text}`).toBe(true)
    }
    const revealed = await admin('poker_reveal', { sessionId, taskId: task, action: 'reveal' })
    expect(revealed.error, `reveal: ${revealed.text}`).toBe(false)
    expect(revealed.summary, 'reveal summary').toMatch(/^Reveal the votes on task .* \(1 of 1 voted\)/)
    const finalised = await admin('poker_reveal', { sessionId, taskId: task, action: 'finalize', finalValue: 2 })
    expect(finalised.error, `finalize: ${finalised.text}`).toBe(false)
    expect((await db().collection('tasks').findOne({ _id: new ObjectId(task) }))?.originalEstimateMinutes, 'estimate set by poker').toBe(120)

    // The waiver (admin only; admin steps in when the role is refused). Then the lifecycle.
    const waiver = { id: sprint, action: 'waive_planning', waivedCheckIds: ['PC-9'], justification: 'MCP lifecycle test: no poker round in a throwaway sprint' }
    const waive = await as('sprint_lifecycle', waiver)
    row['waive'] = waive.error ? 'no' : 'ok'
    if (waive.error) expect((await admin('sprint_lifecycle', waiver)).error, 'admin waives PC-9').toBe(false)
    // The advisory warnings the checklist reports are accepted, as a user would after reading them.
    const checklist = JSON.stringify(((await admin('sprint_get', { id: sprint, include: ['planning_checklist'] })).json as { include?: unknown }).include)
    const warnings = [...new Set([...checklist.matchAll(/"checkId":"(PA-\d+)","kind":"advisory","passed":false/g)].map(m => m[1]))]
    await step('finish_plan', { id: sprint, action: 'finish_planning', acknowledgedCheckIds: warnings }, 'planned')
    row['unwaive'] = (await as('sprint_lifecycle', { id: sprint, action: 'remove_waiver' })).error ? 'no' : 'ok'
    row['standups'] = (await as('sprint_lifecycle', { id: sprint, action: 'generate_standups' })).error ? 'no' : 'ok'
    await step('start', { id: sprint, action: 'start' }, 'active')
    if (role === 'admin') {
      // F26: never into another project's sprint, even for someone who can see both.
      const cross = await as('sprint_lifecycle', { id: sprint, action: 'complete', moveToSprintId: betaSprint })
      expect(cross.error && cross.summary === undefined, `F26: ${cross.text}`).toBe(true)
      expect(await statusOf(sprint), 'F26: sprint still active').toBe('active')
    }
    await step('complete', { id: sprint, action: 'complete', moveToSprintId: next }, 'completed')
  }, 240_000)
})
