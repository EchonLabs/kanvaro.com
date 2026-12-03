/**
 * Task 5b "done when" for delete_item (C1, part 1): each role deletes only what Kanvaro allows
 * it to, nothing goes without the user's confirmation, and nobody deletes in a project they are
 * not on (F22). The test plays the user in the confirmation form (accept, or decline once).
 * Run against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-critical.live.test.ts --silent=false
 *
 * Admin creates throwaway items per role, all named "MCP Test write del …"; whatever is left is
 * removed at the end, straight from the local database.
 */
import { MongoClient, ObjectId } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const P = 'MCP Test write del'
const ALPHA = data?.projects.alpha ?? ''
const BETA = data?.projects.beta ?? ''
const BETA_ROLES = new Set(['admin', 'human_resource', 'project_manager', 'custom'])
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

describe.skipIf(!LIVE)('delete_item as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  const categories: Record<string, string> = {}
  const matrix: Record<string, Record<string, string>> = {}
  const db = () => mongo.db()
  const exists = async (coll: string, id: string | undefined) => (id ? db().collection(coll).countDocuments({ _id: new ObjectId(id) }) : 0)

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the delete test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    const admin = await asUser('admin')
    for (const [name, id] of [['alpha', ALPHA], ['beta', BETA]] as const) {
      const p = await admin('project_get', { id, include: ['task_categories'] })
      categories[name] = (p.json as { include?: { task_categories?: { key?: string }[] } }).include?.task_categories?.[0]?.key ?? ''
    }
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    const re = { $regex: `^${P}` }
    const removed = {
      tasks: (await db().collection('tasks').deleteMany({ title: re })).deletedCount,
      stories: (await db().collection('stories').deleteMany({ title: re })).deletedCount,
      epics: (await db().collection('epics').deleteMany({ title: re })).deletedCount,
      sprints: (await db().collection('sprints').deleteMany({ name: re })).deletedCount,
    }
    await mongo.close()
    console.warn('delete_item matrix (ok = deleted after confirming, no = refused):')
    const cols = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...cols.map(c => c.padEnd(12))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...cols.map(c => (row[c] ?? '-').padEnd(12))].join(''))
    console.warn('left over and removed', removed)
  })

  it.each(ROLES)('%s', async role => {
    const admin = await asUser('admin')
    const as = await asUser(role)
    const row: Record<string, string> = (matrix[role] = {})
    const newTask = async (project: string, cat: string, title: string) => (await admin('task_create', { projectId: project, title, category: cat })).json?.data?._id

    // Admin's items in Alpha, one of each, for this role to delete.
    const task = await newTask(ALPHA, categories.alpha ?? "", `${P} task ${role}`)
    const story = (await admin('story_save', { projectId: ALPHA, title: `${P} story ${role}`, storyPoints: 1 })).json?.data?._id
    const epic = (await admin('epic_save', { projectId: ALPHA, title: `${P} epic ${role}` })).json?.data?._id
    const sprint = (await admin('sprint_save', { projectId: ALPHA, name: `${P} sprint ${role}`, startDate: day(120), endDate: day(134) })).json?.data?._id
    expect([task, story, epic, sprint].every(Boolean), 'setup').toBe(true)

    // The role's own comment on the task, then deleting it.
    const comment = await as('task_comment', { id: task, content: `${P} comment ${role}` })
    const commentId = comment.json?.data?._id
    if (commentId) {
      const del = await as('delete_item', { type: 'comment', id: task, commentId })
      row['comment'] = del.error ? 'no' : 'ok'
      const left = await db().collection('tasks').countDocuments({ _id: new ObjectId(task), 'comments._id': new ObjectId(commentId) })
      expect(left, `comment: ${del.text}`).toBe(del.error ? 1 : 0)
      if (!del.error) expect(del.summary, 'comment summary').toContain(`${P} comment ${role}`)
    }

    // Declining changes nothing, whoever asks.
    const declined = await as('delete_item', { type: 'task', id: task }, 'decline')
    row['declined'] = declined.summary ? 'kept' : 'no form'
    expect(await exists('tasks', task), 'declined: task still there').toBe(1)

    // Each item: gone after confirming when allowed, still there when refused.
    for (const [type, id, coll] of [['task', task, 'tasks'], ['story', story, 'stories'], ['epic', epic, 'epics'], ['sprint', sprint, 'sprints']] as const) {
      const r = await as('delete_item', { type, id })
      row[type] = r.error ? 'no' : 'ok'
      expect(await exists(coll, id), `${type}: ${r.text}`).toBe(r.error ? 1 : 0)
    }

    // F22: nobody deletes in a project they are not on (Kanvaro alone lets QA delete Beta's tasks).
    if (!BETA_ROLES.has(role)) {
      const betaTask = await newTask(BETA, categories.beta ?? "", `${P} beta ${role}`)
      const r = await as('delete_item', { type: 'task', id: betaTask })
      row['beta_task'] = r.error ? 'no' : 'ok'
      expect(r.error, 'delete a Beta task').toBe(true)
      expect(r.summary, 'no form shown for a Beta task').toBeUndefined()
      expect(await exists('tasks', betaTask), 'Beta task still there').toBe(1)
    }
  }, 180_000)
})
