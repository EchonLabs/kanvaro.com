/**
 * Seeds one demo project for the estimate assistant (F12), so the estimate
 * panel has history to show on a local or dev database.
 *
 * Creates the project "F12 Estimate Demo" with 40 finished tasks and their
 * time entries, plus two open tasks to try the panel on. Titles and hours are
 * made up. The hours follow the shape of real Kanvaro history (about half the
 * tasks take up to 5 hours, 8 in 10 up to 16 hours, a few take much longer),
 * so the ranges look like the ones people will see in practice.
 *
 * What the demo shows:
 *  - "I don't know" for a bug:     3–10 hours, from 16 finished bugs
 *  - "I don't know" for a task:    5–16 hours, from 14 finished tasks
 *  - "I don't know" for a feature: 6–12 hours, from 10 finished features
 *  - a guess: 12 finished tasks had a first guess, so guesses get corrected
 *  - "Login page freezes on slow networks" is in progress with 3 hours logged
 *  - "Add CSV export to the payments report" has similar finished tasks
 *
 * Uses the database in config.json. Refuses any database whose name contains
 * "prod". Idempotent: a second run leaves the project alone.
 *
 *   node scripts/seed-estimate-demo.js           # create
 *   node scripts/seed-estimate-demo.js --remove  # delete everything it created
 */
const fs = require('fs')
const path = require('path')
const { MongoClient, ObjectId } = require('mongodb')

const PROJECT_NAME = 'F12 Estimate Demo'
const MARKER = 'f12-estimate-demo'
const DAY = 24 * 60 * 60 * 1000

/**
 * The finished tasks, oldest first: [type, title, real hours, first guess or null].
 * Per type, nearest-rank median and 80th percentile give the ranges above.
 */
const FINISHED = [
  ['bug', 'Fix login timeout on mobile', 2, 1.5],
  ['task', 'Set up staging database backups', 3, null],
  ['feature', 'Add CSV export to the invoice list', 8, 6],
  ['bug', 'Invoice total ignores discounts', 1, null],
  ['task', 'Update payment provider SDK', 5, 4],
  ['bug', 'CSV export misses the last row', 0.5, null],
  ['feature', 'Add dark mode to the dashboard', 12, null],
  ['task', 'Write onboarding guide for new clients', 2, null],
  ['bug', 'Date picker shows the wrong month', 2.5, 2],
  ['bug', 'Search returns archived projects', 4, null],
  ['task', 'Migrate email templates to the new layout', 8, 6],
  ['feature', 'Add filters to the time report', 6, null],
  ['bug', 'Password reset email not sent', 1, 1],
  ['task', 'Clean up unused API keys', 1, null],
  ['bug', 'Session expires during file upload', 14, 8],
  ['feature', 'Add PDF export to the time report', 10, 8],
  ['task', 'Review access rights for client users', 3, null],
  ['bug', 'Kanban card shows the wrong assignee', 1.5, null],
  ['task', 'Prepare release notes for version 2', 1.5, null],
  ['bug', 'Notification badge does not clear', 3, null],
  ['feature', 'Add bulk edit for tasks', 18, 12],
  ['bug', 'Timer keeps running after logout', 5, 4],
  ['task', 'Load test the reports page', 12, null],
  ['bug', 'Chart labels overlap on small screens', 2, null],
  ['feature', 'Add Excel export to the budget page', 5, null],
  ['task', 'Upgrade Node.js on the build server', 4, 3],
  ['bug', 'Login fails for emails with capitals', 6, null],
  ['task', 'Document the invoice approval flow', 6, null],
  ['feature', 'Add recurring tasks', 30, null],
  ['bug', 'Budget page rounds hours wrongly', 8, 5],
  ['task', 'Move file storage to the new bucket', 16, null],
  ['feature', 'Add reminders before due dates', 3, null],
  ['bug', 'Export to CSV breaks on long titles', 10, null],
  ['task', 'Audit slow database queries', 24, null],
  ['feature', 'Add a client portal summary page', 4, null],
  ['bug', 'Sprint report counts cancelled tasks', 20, null],
  ['task', 'Set up error alerts for payments', 5, null],
  ['feature', 'Add two-step login', 2, null],
  ['bug', 'Reports page crashes for large projects', 32, null],
  ['task', 'Rewrite the import script for timesheets', 40, null]
]

/** Open tasks to try the panel on: [type, title, status, hours already logged]. */
const OPEN = [
  ['bug', 'Login page freezes on slow networks', 'in_progress', 3],
  ['feature', 'Add CSV export to the payments report', 'todo', 0]
]

const CATEGORIES = [
  { key: 'dev', title: 'Development', order: 0 },
  { key: 'qa', title: 'QA', order: 1 },
  { key: 'design', title: 'Design', order: 2 }
]

function readDatabaseTarget() {
  const config = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config.json'), 'utf8'))
  const uri = config.database && config.database.uri
  if (!uri) throw new Error('config.json has no database.uri. Run the setup wizard first.')
  if (!config.organizationId) throw new Error('config.json has no organizationId. Run the setup wizard first.')
  const dbName = new URL(uri.replace(/^mongodb(\+srv)?:/, 'http:')).pathname.replace(/^\//, '') || 'test'
  if (/prod/i.test(dbName)) throw new Error(`Refusing to seed "${dbName}": demo data never goes into a production database.`)
  return { uri, dbName, organization: new ObjectId(config.organizationId) }
}

/** Splits a task's hours into one session a day of at most 6 hours, on working days from `start`. */
function sessions(hours, start) {
  const out = []
  let left = Math.round(hours * 60)
  let day = new Date(start)
  while (left > 0) {
    while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day = new Date(day.getTime() + DAY)
    const minutes = Math.min(left, 360)
    const startTime = new Date(day.getTime() + 4 * 60 * 60 * 1000) // 09:30 in Colombo
    out.push({ startTime, endTime: new Date(startTime.getTime() + minutes * 60000), duration: minutes })
    left -= minutes
    day = new Date(day.getTime() + DAY)
  }
  return out
}

function timeEntry({ organization, project, task, user, session, description }) {
  return {
    user,
    organization,
    project,
    task,
    description,
    startTime: session.startTime,
    endTime: session.endTime,
    duration: session.duration,
    isBillable: true,
    status: 'completed',
    tags: [],
    isApproved: false,
    isReject: false,
    createdAt: session.startTime,
    updatedAt: session.endTime
  }
}

async function remove(db, organization) {
  const project = await db.collection('projects').findOne({ organization, tags: MARKER })
  if (!project) {
    console.log('No demo project found; nothing to remove.')
    return
  }
  const taskIds = (await db.collection('tasks').find({ project: project._id }).project({ _id: 1 }).toArray()).map((task) => task._id)
  const entries = await db.collection('timeentries').deleteMany({ project: project._id })
  // Activities store the task, not the project. They appear once someone edits a demo task.
  await db.collection('taskactivities').deleteMany({ task: { $in: taskIds } })
  const tasks = await db.collection('tasks').deleteMany({ project: project._id })
  await db.collection('counters').deleteMany({ scope: 'task', project: project._id })
  await db.collection('projects').deleteOne({ _id: project._id })
  console.log(`Removed "${project.name}": ${tasks.deletedCount} tasks, ${entries.deletedCount} time entries.`)
}

async function seed(db, organization) {
  const existing = await db.collection('projects').findOne({ organization, tags: MARKER })
  if (existing) {
    console.log(`"${existing.name}" already exists (${existing._id}); leaving it alone. Run with --remove first to reseed.`)
    return
  }

  const people = await db
    .collection('users')
    .find({ organization, role: { $in: ['admin', 'project_manager', 'team_member'] }, isActive: { $ne: false } })
    .project({ _id: 1, role: 1 })
    .sort({ _id: 1 })
    .toArray()
  const owner = people.find((person) => person.role === 'admin') || people[0]
  if (!owner) throw new Error('The organization has no admin, project manager or team member to own the demo project.')
  const workers = people.map((person) => person._id)

  // Same counter the app uses, so the next real project does not reuse the number.
  const counter = await db
    .collection('counters')
    .findOneAndUpdate(
      { scope: 'project', organization },
      { $inc: { seq: 1 }, $set: { updatedAt: new Date() } },
      { upsert: true, returnDocument: 'after' }
    )
  const projectNumber = (counter.value || counter).seq

  const now = new Date()
  const projectId = new ObjectId()
  // Finished work runs from June to November, a new task starting every few
  // days so several are in progress at once, as in a real team. The open tasks
  // were picked up this week.
  const firstDay = new Date('2026-06-01T00:00:00.000Z')
  const openDay = new Date('2026-12-28T00:00:00.000Z')
  await db.collection('projects').insertOne({
    _id: projectId,
    name: PROJECT_NAME,
    description: 'Made-up history for trying the estimate assistant. Remove with: node scripts/seed-estimate-demo.js --remove',
    status: 'active',
    priority: 'medium',
    isDraft: false,
    organization,
    createdBy: owner._id,
    projectNumber,
    teamMembers: workers.map((memberId) => ({ memberId })),
    isBillableByDefault: true,
    projectRoles: [],
    startDate: firstDay,
    settings: {
      allowTimeTracking: true,
      allowManualTimeSubmission: true,
      allowExpenseTracking: true,
      requireApproval: false,
      notifications: { taskUpdates: true, budgetAlerts: true, deadlineReminders: true },
      kanbanStatuses: [],
      taskCategories: CATEGORIES,
      estimateStartingLimitHours: 4
    },
    tags: [MARKER],
    customFields: {},
    attachments: [],
    versions: [],
    memberRates: [],
    archived: false,
    createdAt: now,
    updatedAt: now
  })

  const tasks = []
  const entries = []
  const addTask = ({ number, type, title, status, hours, guess, archived, index, start }) => {
    const taskId = new ObjectId()
    const worker = workers[index % workers.length]
    const helper = workers.length > 1 && index % 10 === 3 ? workers[(index + 1) % workers.length] : null
    const work = sessions(hours, start)
    work.forEach((session, i) => {
      entries.push(
        timeEntry({
          organization,
          project: projectId,
          task: taskId,
          user: helper && i === work.length - 1 ? helper : worker,
          session,
          description: `Worked on ${title.toLowerCase()}`
        })
      )
    })
    const createdAt = new Date(start.getTime() - DAY)
    const lastEnd = work.length ? work[work.length - 1].endTime : createdAt
    tasks.push({
      _id: taskId,
      title,
      description: '',
      status,
      priority: 'medium',
      isBillable: true,
      type,
      category: index % 3 === 0 ? 'qa' : 'dev',
      organization,
      project: projectId,
      taskNumber: number,
      displayId: `${projectNumber}.${number}`,
      assignedTo: [{ _id: new ObjectId(), user: worker }],
      createdBy: owner._id,
      ...(guess ? { estimatedHours: guess, originalEstimateMinutes: Math.round(guess * 60) } : {}),
      position: index,
      labels: [MARKER],
      dependencies: [],
      attachments: [],
      subtasks: [],
      comments: [],
      archived,
      remindersSent: { dueSoon24h: false, overdue: false },
      ...(status === 'done' ? { completedAt: lastEnd } : {}),
      createdAt,
      updatedAt: lastEnd
    })
  }

  FINISHED.forEach(([type, title, hours, guess], index) => {
    // Completing a sprint archives its finished tasks, so most real history is archived.
    const start = new Date(firstDay.getTime() + index * 4 * DAY)
    addTask({ number: index + 1, type, title, status: 'done', hours, guess, archived: index < 30, index, start })
  })
  OPEN.forEach(([type, title, status, hours], i) => {
    addTask({ number: FINISHED.length + i + 1, type, title, status, hours, guess: null, archived: false, index: FINISHED.length + i, start: openDay })
  })

  await db.collection('tasks').insertMany(tasks)
  await db.collection('timeentries').insertMany(entries)
  await db.collection('counters').insertOne({
    scope: 'task',
    project: projectId,
    seq: tasks.length,
    updatedAt: now
  })

  const guessed = FINISHED.filter((row) => row[3] !== null).length
  console.log(`Created "${PROJECT_NAME}" (project ${projectNumber}, ${projectId}):`)
  console.log(`  ${FINISHED.length} finished tasks (${guessed} with a first guess), ${OPEN.length} open tasks, ${entries.length} time entries`)
  console.log(`  team: ${workers.length} people from this organization`)
}

async function main() {
  const { uri, dbName, organization } = readDatabaseTarget()
  const client = await MongoClient.connect(uri)
  try {
    const db = client.db(dbName)
    console.log(`Database: ${dbName}`)
    if (process.argv.includes('--remove')) await remove(db, organization)
    else await seed(db, organization)
  } finally {
    await client.close()
  }
}

main().catch((error) => {
  console.error(error.message || error)
  process.exit(1)
})
