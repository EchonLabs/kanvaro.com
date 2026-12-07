/**
 * Task 5b "done when" for project_config (C7): each role changes a project's stand-up settings,
 * points-to-hours factor and working calendar only as far as Kanvaro allows it, after confirming;
 * a refused change leaves everything as it was; the factor change reconverts estimates; and
 * nobody changes the setup of a project they are not on. The test plays the user (accept).
 * Run against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-config.live.test.ts --silent=false
 *
 * Per role, admin creates a throwaway project with the role on its team and one task estimated
 * in story points. Projects are named "MCP Test write cfg …" and removed at the end with their
 * settings, calendars and tasks.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, creds, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write cfg'
const BETA = data?.projects.beta ?? ''
const BETA_ROLES = new Set(['admin', 'human_resource', 'project_manager', 'custom'])
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

describe.skipIf(!LIVE)('project_config as each test role (live Kanvaro)', () => {
  const projectIds: ObjectId[] = []
  const matrix: Record<string, Record<string, string>> = {}
  let mongo: MongoClient | undefined
  const db = async () => (mongo ??= await new MongoClient(URI).connect()).db()
  const settingsOf = async (id: ObjectId) => (await db()).collection('projectstandupsettings').findOne({ project: id })
  const calendarOf = async (id: ObjectId) => (await db()).collection('workingcalendars').findOne({ project: id, scope: 'project' })

  afterAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) return
    const d = await db()
    const removed = {
      settings: (await d.collection('projectstandupsettings').deleteMany({ project: { $in: projectIds } })).deletedCount,
      calendars: (await d.collection('workingcalendars').deleteMany({ project: { $in: projectIds } })).deletedCount,
      tasks: (await d.collection('tasks').deleteMany({ title: { $regex: `^${P}` } })).deletedCount,
      projects: (await d.collection('projects').deleteMany({ name: { $regex: `^${P}` } })).deletedCount,
    }
    await mongo?.close()
    console.warn('project_config matrix (ok = done after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('removed', removed)
  })

  it.each(ROLES)('%s', async role => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the config test cleans up a local database only')
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})

    const id = (await admin('project_create', { name: `${P} ${role}`, startDate: day(0) })).json!.data!._id!
    const oid = new ObjectId(id)
    projectIds.push(oid)
    if (role !== 'admin') expect((await admin('project_team', { id, action: 'add_member', memberId: creds.users[role]!.id, role: 'project_member' })).error, 'role on the team').toBe(false)
    const cats = ((await admin('project_get', { id, include: ['task_categories'] })).json as { include?: { task_categories?: { key?: string }[] } }).include?.task_categories ?? []
    const category = cats[0]?.key ?? (await admin('project_setup', { id, action: 'add_category', title: 'Development' }), 'development')
    const task = (await admin('task_create', { projectId: id, title: `${P} ${role} task`, category })).json!.data!._id!
    expect((await admin('task_estimate', { id: task, value: 3, unit: 'story_points' })).error, 'task estimated in points').toBe(false)

    /** The role tries; if refused, nothing changed and admin does it instead. */
    const step = async (col: string, args: Record<string, unknown>, snapshot: () => Promise<unknown>, changed: () => Promise<boolean>) => {
      const before = JSON.stringify(await snapshot())
      const r = await as('project_config', { id, ...args })
      row[col] = r.error ? 'no' : 'ok'
      if (r.error) {
        expect(JSON.stringify(await snapshot()), `${col} refused: unchanged (${r.text})`).toBe(before)
        const done = await admin('project_config', { id, ...args })
        expect(done.error, `admin ${col}: ${done.text}`).toBe(false)
      }
      expect(await changed(), `${col}: change visible`).toBe(true)
    }

    await step('settings', { action: 'standup_settings', standup: { standupLocalTime: '10:15', durationMinutes: 20 } },
      () => settingsOf(oid), async () => (await settingsOf(oid))?.standupLocalTime === '10:15')
    await step('points', { action: 'points_to_hours', pointsToHours: 6 },
      async () => [await settingsOf(oid), await (await db()).collection('tasks').findOne({ _id: new ObjectId(task) })],
      async () => (await (await db()).collection('tasks').findOne({ _id: new ObjectId(task) }))?.originalEstimateMinutes === 3 * 6 * 60)
    await step('calendar', { action: 'working_calendar', workingDays: ['mon', 'tue', 'wed', 'thu'], hoursPerDay: 7 },
      () => calendarOf(oid), async () => JSON.stringify((await calendarOf(oid))?.workingDaysOfWeek) === '[1,2,3,4]' && (await calendarOf(oid))?.standardMinutesPerDay === 420)

    // Beta: nobody outside it changes its setup.
    if (!BETA_ROLES.has(role)) {
      const before = JSON.stringify(await calendarOf(new ObjectId(BETA)))
      const r = await as('project_config', { id: BETA, action: 'working_calendar', hoursPerDay: 5 })
      row['beta'] = r.error ? 'no' : 'ok'
      expect(r.error && r.summary === undefined, `Beta: ${r.text}`).toBe(true)
      expect(JSON.stringify(await calendarOf(new ObjectId(BETA))), 'Beta calendar unchanged').toBe(before)
    }
  }, 180_000)
})
