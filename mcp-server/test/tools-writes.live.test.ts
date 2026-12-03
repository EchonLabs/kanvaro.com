/**
 * Task 5a "done when": each role can write only what Kanvaro allows it to, and a refused write
 * changes nothing (checked by reading back). Run against the local test instance (0.7):
 *   KANVARO_LIVE=1 node scripts/vitest.mjs run test/tools-writes.live.test.ts
 *
 * Everything created is named "MCP Test write …" and removed at the end, straight from the
 * local database (refused for a non-local one). Seed items are never changed, only tried.
 * Prints a role × tool matrix for the test report (8.1).
 */
import { MongoClient } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { LIVE, ROLES, asUser, data } from './helpers/live.js'

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const PREFIX = 'MCP Test write'
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
const BETA_ROLES = new Set(['admin', 'human_resource', 'project_manager', 'custom'])

/** Where each create lands, and the field its name is in. */
const STORE = { task: ['tasks', 'title'], story: ['stories', 'title'], epic: ['epics', 'title'], sprint: ['sprints', 'name'], project: ['projects', 'name'] } as const

describe.skipIf(!LIVE)('write tools as each test role (live Kanvaro)', () => {
  let mongo: MongoClient
  let category = ''
  const matrix: Record<string, Record<string, string>> = {}
  const count = (kind: keyof typeof STORE, name: string) => mongo.db().collection(STORE[kind][0]).countDocuments({ [STORE[kind][1]]: name })

  beforeAll(async () => {
    if (!/localhost|127\.0\.0\.1/.test(URI)) throw new Error('Refusing: the write test cleans up a local database only')
    mongo = await new MongoClient(URI).connect()
    const admin = await asUser('admin')
    const project = await admin('project_get', { id: data!.projects.alpha, include: ['task_categories'] })
    const cats = project.json as { include?: { task_categories?: { key?: string; title?: string }[] } }
    category = cats.include?.task_categories?.[0]?.key ?? cats.include?.task_categories?.[0]?.title ?? ''
    expect(category, 'Alpha needs a task category').not.toBe('')
  }, 60_000)

  afterAll(async () => {
    if (!mongo) return
    const removed: Record<string, number> = {}
    for (const [kind, [coll, field]] of Object.entries(STORE)) {
      removed[kind] = (await mongo.db().collection(coll).deleteMany({ [field]: { $regex: `^${PREFIX}` } })).deletedCount
    }
    await mongo.close()
    console.warn('write matrix (ok = done, no = refused by Kanvaro):')
    const tools = [...new Set(Object.values(matrix).flatMap(r => Object.keys(r)))]
    console.warn(['role'.padEnd(16), ...tools.map(t => t.padEnd(14))].join(''))
    for (const [role, row] of Object.entries(matrix)) console.warn([role.padEnd(16), ...tools.map(t => (row[t] ?? '-').padEnd(14))].join(''))
    console.warn('cleaned up', removed)
  })

  it.each(ROLES)('%s', async role => {
    const d = data!
    const as = await asUser(role)
    const admin = await asUser('admin')
    const row: Record<string, string> = (matrix[role] = {})
    const mark = <T extends { error: boolean }>(tool: string, r: T): T => { row[tool] = r.error ? 'no' : 'ok'; return r }

    // Creates: each lands exactly once when allowed, and leaves nothing when refused.
    const names = { task: `${PREFIX} task ${role}`, story: `${PREFIX} story ${role}`, epic: `${PREFIX} epic ${role}`, sprint: `${PREFIX} sprint ${role}`, project: `${PREFIX} project ${role}` }
    const task = mark('task_create', await as('task_create', { projectId: d.projects.alpha, title: names.task, category, assigneeIds: ['me'] }))
    mark('story_save', await as('story_save', { projectId: d.projects.alpha, title: names.story, storyPoints: 1 }))
    mark('epic_save', await as('epic_save', { projectId: d.projects.alpha, title: names.epic }))
    mark('sprint_save', await as('sprint_save', { projectId: d.projects.alpha, name: names.sprint, startDate: day(30), endDate: day(44) }))
    mark('project_create', await as('project_create', { name: names.project, isDraft: true }))
    for (const kind of Object.keys(STORE) as (keyof typeof STORE)[]) {
      const tool = { task: 'task_create', story: 'story_save', epic: 'epic_save', sprint: 'sprint_save', project: 'project_create' }[kind]
      expect(await count(kind, names[kind]), `${tool}: ${row[tool]}`).toBe(row[tool] === 'ok' ? 1 : 0)
    }

    // Changes to the task it created, each read back.
    const id = task.json?.data?._id
    if (id) {
      const upd = mark('task_update', await as('task_update', { id, status: 'in_progress', description: 'written by the MCP write test' }))
      const back = await admin('task_get', { id })
      // Kanvaro stores rich text: the description comes back as <p>…</p>.
      expect((back.json?.data?.description as string | undefined ?? '').includes('written by the MCP write test'), 'task_update read back').toBe(!upd.error)
      mark('task_comment', await as('task_comment', { id, content: `${PREFIX} comment` }))
      const comments = ((await admin('task_get', { id })).json?.data?.comments ?? []) as { content?: string }[]
      expect(comments.some(c => c.content === `${PREFIX} comment`), 'task_comment read back').toBe(row.task_comment === 'ok')
      mark('task_estimate', await as('task_estimate', { id, value: 3, unit: 'story_points', reason: 'MCP write test' }))
    }

    // Beta's task: someone who can't see Beta can't change it either.
    if (!BETA_ROLES.has(role)) {
      const before = (await admin('task_get', { id: d.tasks.beta_secret })).json?.data?.title
      const hijack = await as('task_update', { id: d.tasks.beta_secret, title: `${PREFIX} hijack` })
      expect(hijack.error, 'Beta task update').toBe(true)
      expect((await admin('task_get', { id: d.tasks.beta_secret })).json?.data?.title, 'Beta task unchanged').toBe(before)
      row['beta_update'] = 'no'
      // Nor create anything in Beta.
      const inBeta = { task: `${PREFIX} beta task ${role}`, story: `${PREFIX} beta story ${role}`, epic: `${PREFIX} beta epic ${role}` }
      row['beta_task'] = (await as('task_create', { projectId: d.projects.beta, title: inBeta.task, category })).error ? 'no' : 'ok'
      row['beta_story'] = (await as('story_save', { projectId: d.projects.beta, title: inBeta.story, storyPoints: 1 })).error ? 'no' : 'ok'
      row['beta_epic'] = (await as('epic_save', { projectId: d.projects.beta, title: inBeta.epic })).error ? 'no' : 'ok'
      for (const kind of ['task', 'story', 'epic'] as const) expect(await count(kind, inBeta[kind]), `${kind} created in Beta`).toBe(0)
    }
  }, 180_000)
})
