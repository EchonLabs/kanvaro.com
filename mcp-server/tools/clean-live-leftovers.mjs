// Removes what an interrupted live-test run left in the local test database. Each live test
// deletes its own data at the end; if the run is stopped (Ctrl+C, closed terminal) that step
// never runs. Everything the tests create is named "MCP Test write …", "MCP Test set …" or
// "MCP Test day …" (the seed data never is), so only those, and what hangs off them, go.
//
//   node tools/clean-live-leftovers.mjs            # show what would be removed
//   node tools/clean-live-leftovers.mjs --yes      # remove it
//   node tools/clean-live-leftovers.mjs --yes --sessions   # also end every Claude sign-in session
//
// Env: MONGODB_URI (default mongodb://localhost:27017/kanvaro2). Refuses a non-local database.
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { MongoClient } = require('mongodb')

const URI = process.env.MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
if (!/localhost|127\.0\.0\.1/.test(URI)) {
  console.error('Refusing: this cleans a local test database only.')
  process.exit(2)
}
const apply = process.argv.includes('--yes')
const sessions = process.argv.includes('--sessions')
const NAMED = /^MCP Test (write|set|day)\b/
const STANDUP_PARTS = ['allocations', 'standupsummaries', 'standupblockers', 'standupoverrides', 'carryforwarditems', 'estimatedebtledgers']

const mongo = await new MongoClient(URI).connect()
const db = mongo.db()
const plan = [] // [collection, filter]
const ids = async (c, filter) => (await db.collection(c).find(filter).project({ _id: 1 }).toArray()).map(d => d._id)

// Projects and sprints made by the tests, and what belongs to them.
const projects = await ids('projects', { name: NAMED })
const sprints = await ids('sprints', { $or: [{ name: NAMED }, { project: { $in: projects } }] })
const standups = await ids('standups', { sprint: { $in: sprints } })
const sessionsOfPoker = await ids('pokersessions', { sprint: { $in: sprints } })
for (const c of STANDUP_PARTS) plan.push([c, { standup: { $in: standups } }])
plan.push(['standups', { _id: { $in: standups } }])
plan.push(['pokervotes', { pokerSession: { $in: sessionsOfPoker } }])
plan.push(['pokersessions', { _id: { $in: sessionsOfPoker } }])
plan.push(['sprintplanningsessions', { sprint: { $in: sprints } }])
for (const c of ['tasks', 'stories', 'epics', 'budgetentries', 'expenses', 'projectincomes', 'burnrates', 'projectstandupsettings', 'workingcalendars', 'sprintevents']) {
  plan.push([c, { project: { $in: projects } }])
}
plan.push(['sprints', { _id: { $in: sprints } }])
plan.push(['projects', { _id: { $in: projects } }])

// Anything else named by a test, in any collection (tasks, roles, holiday sets, time entries…).
const sets = await ids('holidaysets', { name: NAMED })
plan.push(['holidays', { holidaySet: { $in: sets } }])
for (const c of (await db.listCollections().toArray()).map(x => x.name)) {
  plan.push([c, { $or: [{ name: NAMED }, { title: NAMED }, { description: NAMED }] }])
}
if (sessions) plan.push(['oauthrefreshtokens', {}])

// Each item once, even when two rules match it (a test project is also named by a test).
const found = {}
for (const [c, filter] of plan) {
  for (const id of await ids(c, filter)) (found[c] ??= new Map()).set(String(id), id)
}
const counts = {}
for (const [c, byId] of Object.entries(found)) {
  counts[c] = apply ? (await db.collection(c).deleteMany({ _id: { $in: [...byId.values()] } })).deletedCount : byId.size
}
await mongo.close()
const total = Object.values(counts).reduce((a, b) => a + b, 0)
console.log(total ? `${apply ? 'Removed' : 'Would remove'} ${total}:` : 'Nothing left over.')
for (const [c, n] of Object.entries(counts)) console.log(`  ${c.padEnd(24)} ${n}`)
if (total && !apply) console.log('\nRun again with --yes to remove them.')
