/**
 * Task 5b "done when" for project_team (C6): each role changes a project's team and settings only
 * as far as Kanvaro allows it, after confirming; a refused change leaves the project as it was;
 * and nobody changes the team of a project they are not on. The test plays the user (accept).
 * Run against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical-projects.live.test.ts --silent=false
 *
 * Per role, admin creates a throwaway project and puts the role on its team (as a project
 * member), so the seed projects' teams are never touched. Where the role is refused a change,
 * admin makes it, so the next one can still be tried. Projects are named "MCP Test write team …"
 * and removed at the end, with their capacities.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, creds, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write team'
const BETA = data?.projects.beta ?? ''
const BETA_ROLES = new Set(['admin', 'human_resource', 'project_manager', 'custom'])
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

describe.skipIf(!LIVE)('project_team as each test role (live Kanvaro)', () => {
  const projectIds: string[] = []
  const matrix: Record<string, Record<string, string>> = {}
  let mongo: MongoClient | undefined
  const db = async () => (mongo ??= await new MongoClient(URI).connect()).db()
  const project = async (id: string) => (await db()).collection('projects').findOne({ _id: new ObjectId(id) })
  const onTeam = async (id: string, user: string) => ((await project(id))?.teamMembers as { memberId: unknown }[] | undefined ?? []).some(m => String(m.memberId) === user)

  afterAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) return
    const d = await db()
    const ids = projectIds.map(id => new ObjectId(id))
    const removed = {
      capacities: (await d.collection('membercapacities').deleteMany({ project: { $in: ids } })).deletedCount,
      projects: (await d.collection('projects').deleteMany({ name: { $regex: `^${P}` } })).deletedCount,
    }
    await mongo?.close()
    console.warn('project_team matrix (ok = done after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('removed', removed)
  })

  it.each(ROLES)('%s', async role => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the team test cleans up a local database only')
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    const me = creds.users[role]!.id
    // Someone to add and remove: the viewer (or, for the viewer, the tester).
    const target = creds.users[role === 'viewer' ? 'tester' : 'viewer']!.id
    const client = creds.users.client!.id

    const id = (await admin('project_create', { name: `${P} ${role}`, startDate: day(0) })).json!.data!._id!
    projectIds.push(id)
    if (role !== 'admin') expect((await admin('project_team', { id, action: 'add_member', memberId: me, role: 'project_member' })).error, 'role put on the team').toBe(false)

    /** The role tries; if refused, the project is unchanged and admin does it instead. */
    const step = async (col: string, args: Record<string, unknown>, changed: () => Promise<boolean>) => {
      const before = JSON.stringify(await project(id))
      const r = await as('project_team', { id, ...args })
      row[col] = r.error ? 'no' : 'ok'
      if (r.error) {
        expect(JSON.stringify(await project(id)), `${col} refused: project unchanged (${r.text})`).toBe(before)
        expect((await admin('project_team', { id, ...args })).error, `admin ${col}`).toBe(false)
      }
      expect(await changed(), `${col}: change visible`).toBe(true)
    }

    await step('add', { action: 'add_member', memberId: target, role: 'project_viewer' }, () => onTeam(id, target))
    await step('capacity', { action: 'set_capacity', memberId: target, dailyHours: 6 }, async () => (await (await db()).collection('membercapacities').countDocuments({ project: new ObjectId(id), member: new ObjectId(target) })) > 0)
    await step('settings', { action: 'set_settings', settings: { requireApproval: true } }, async () => ((await project(id))?.settings as { requireApproval?: boolean } | undefined)?.requireApproval === true)
    await step('client', { action: 'set_client', clientId: client }, async () => String((await project(id))?.client) === client)
    await step('remove', { action: 'remove_member', memberId: target }, async () => !(await onTeam(id, target)))

    // Beta: nobody outside it changes its team.
    if (!BETA_ROLES.has(role)) {
      const beta = await as('project_team', { id: BETA, action: 'add_member', memberId: target })
      row['beta_add'] = beta.error ? 'no' : 'ok'
      expect(beta.error && beta.summary === undefined, `Beta team: ${beta.text}`).toBe(true)
      expect(await onTeam(BETA, target), 'Beta team unchanged').toBe(false)
    }
  }, 180_000)
})
