/**
 * F12 estimate assistant: read-only accuracy test (Architecture Plan v1.1, phase 2).
 *
 * Replays each project's history from oldest to newest. For every finished
 * task it builds the suggestion only from tasks that finished before it, then
 * compares it with the time really logged. Nothing is written to any database.
 *
 *   npx tsx scripts/estimate-backtest.ts --uri mongodb://localhost:27017 --db kanvaro_prod_copy
 *
 * Reads the database directly with the mongodb driver, so it needs no
 * config.json and never starts the app or its schedulers.
 */
import { MongoClient, type Document } from 'mongodb'

import { resolveTaskStatusCategory } from '../src/constants/taskStatuses'
import { findFirstGuess } from '../src/lib/estimates/first-guess'
import { median } from '../src/lib/estimates/stats'
import {
  correctGuess,
  rangeWithoutGuess,
  type HistoryTask
} from '../src/lib/estimates/suggest'

/** Fewer tested tasks than this give an early signal, not a decision. */
const MIN_DECISION_SAMPLE = 30

interface Args { uri: string; db: string }

function parseArgs(argv: string[]): Args {
  const args: Args = { uri: 'mongodb://localhost:27017', db: 'kanvaro_prod_copy' }
  for (let i = 0; i < argv.length; i += 2) {
    if (argv[i] === '--uri') args.uri = argv[i + 1]
    else if (argv[i] === '--db') args.db = argv[i + 1]
    else throw new Error(`Unknown argument ${argv[i]}. Use --uri and --db.`)
  }
  return args
}

interface FinishedTask extends HistoryTask {
  projectId: string
  title: string
  finishedAt: number
}

/** Running totals for one group of results. */
class Tally {
  answered = 0
  withinHigh = 0
  insideRange = 0
  overDouble = 0
  lowErrors: number[] = []

  add(actual: number, low: number, high: number) {
    this.answered += 1
    if (actual <= high) this.withinHigh += 1
    if (actual >= low && actual <= high) this.insideRange += 1
    if (actual > 2 * high) this.overDouble += 1
    this.lowErrors.push(Math.abs(actual - low) / actual)
  }
}

const pct = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : '-')
const err = (values: number[]) => (values.length ? `${Math.round(100 * median(values)!)}%` : '-')

/** Words used for the simple similar-wording comparison. */
function words(title: string): string[] {
  const seen: Record<string, true> = {}
  return (title.toLowerCase().match(/[a-z0-9]+/g) || []).filter((word) => {
    if (word.length < 3 || seen[word]) return false
    seen[word] = true
    return true
  })
}

function overlap(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0
  const inA: Record<string, true> = {}
  a.forEach((word) => { inA[word] = true })
  const shared = b.filter((word) => inA[word]).length
  return shared / (a.length + b.length - shared)
}

async function loadFinishedTasks(db: ReturnType<MongoClient['db']>): Promise<{ tasks: FinishedTask[]; names: Record<string, string> }> {
  const projects = await db.collection('projects')
    .find({}, { projection: { name: 1, 'settings.kanbanStatuses': 1 } }).toArray()
  const statuses: Record<string, Array<{ key: string; category?: any }>> = {}
  const names: Record<string, string> = {}
  projects.forEach((project) => {
    statuses[String(project._id)] = project.settings?.kanbanStatuses || []
    names[String(project._id)] = String(project.name || '(no name)')
  })

  // Same rule as loadTotalLoggedOnTasks: completed entries only.
  const time: Record<string, { minutes: number; lastEnd: number }> = {}
  const rows = await db.collection('timeentries').aggregate<Document>([
    { $match: { status: 'completed', task: { $ne: null } } },
    { $group: { _id: '$task', minutes: { $sum: '$duration' }, lastEnd: { $max: { $ifNull: ['$endTime', '$startTime'] } } } }
  ]).toArray()
  rows.forEach((row) => {
    time[String(row._id)] = { minutes: Math.round(row.minutes || 0), lastEnd: new Date(row.lastEnd).getTime() }
  })

  const activities: Record<string, Array<{ createdAt: Date; oldValue?: string; newValue?: string }>> = {}
  const changes = await db.collection('taskactivities')
    .find({ action: 'estimated_hours_changed' }, { projection: { task: 1, createdAt: 1, oldValue: 1, newValue: 1 } })
    .toArray()
  changes.forEach((change) => {
    const key = String(change.task)
    ;(activities[key] = activities[key] || []).push({
      createdAt: change.createdAt, oldValue: change.oldValue, newValue: change.newValue
    })
  })

  // Archived tasks are included on purpose: completing a sprint archives its
  // finished tasks (src/app/api/sprints/[id]/complete/route.ts), so they are
  // most of the history.
  const raw = await db.collection('tasks').find(
    {},
    { projection: { project: 1, type: 1, status: 1, title: 1, estimatedHours: 1, estimateGuesses: 1, completedAt: 1 } }
  ).toArray()

  const tasks: FinishedTask[] = []
  raw.forEach((task) => {
    const id = String(task._id)
    const projectId = String(task.project)
    const logged = time[id]
    if (!logged || logged.minutes <= 0) return
    if (resolveTaskStatusCategory(task.status, statuses[projectId]) !== 'done') return
    const guess = findFirstGuess({
      estimateGuesses: task.estimateGuesses,
      estimateActivities: activities[id],
      estimatedHours: task.estimatedHours
    })
    tasks.push({
      taskId: id,
      projectId,
      type: task.type || '',
      title: task.title || '',
      loggedMinutes: logged.minutes,
      firstGuessMinutes: guess ? guess.minutes : null,
      loggedMinutesAtGuess: guess ? guess.loggedMinutesAtGuess : 0,
      finishedAt: task.completedAt ? new Date(task.completedAt).getTime() : logged.lastEnd
    })
  })
  tasks.sort((a, b) => a.finishedAt - b.finishedAt)
  return { tasks, names }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const client = await new MongoClient(args.uri, { serverSelectionTimeoutMS: 5000 }).connect()
  try {
    const { tasks, names } = await loadFinishedTasks(client.db(args.db))
    console.log(`Database ${args.db}: ${tasks.length} finished tasks with logged time\n`)

    const overall = new Tally()
    const byProject: Record<string, Tally> = {}
    const byType: Record<string, Tally> = {}
    const finishedPerProject: Record<string, number> = {}
    const earlier: Record<string, FinishedTask[]> = {}

    // Guess correction: raw guess vs corrected guess, on the same tasks.
    const rawGuessErrors: number[] = []
    const correctedErrors: number[] = []
    const corrected = new Tally()

    // Similar wording vs task type, on the same tasks.
    const typeErrors: number[] = []
    const wordingErrors: number[] = []

    tasks.forEach((task) => {
      const history = earlier[task.projectId] || []
      const actual = task.loggedMinutes

      const range = rangeWithoutGuess(history, task.type)
      if (range.kind === 'range') {
        overall.add(actual, range.lowMinutes, range.highMinutes)
        ;(byProject[task.projectId] = byProject[task.projectId] || new Tally()).add(actual, range.lowMinutes, range.highMinutes)
        ;(byType[task.type || '(none)'] = byType[task.type || '(none)'] || new Tally()).add(actual, range.lowMinutes, range.highMinutes)

        const myWords = words(task.title)
        const similar = history
          .map((past) => ({ past, score: overlap(myWords, words(past.title)) }))
          .filter((match) => match.score >= 0.3)
          .sort((a, b) => b.score - a.score)
          .slice(0, 5)
        if (similar.length >= 3) {
          const fromWording = median(similar.map((match) => match.past.loggedMinutes))!
          wordingErrors.push(Math.abs(actual - fromWording) / actual)
          typeErrors.push(Math.abs(actual - range.lowMinutes) / actual)
        }
      }

      if (task.firstGuessMinutes) {
        const result = correctGuess(history, task.type, task.firstGuessMinutes)
        if (result.kind === 'range') {
          const afterGuess = actual - task.loggedMinutesAtGuess
          if (afterGuess > 0) {
            rawGuessErrors.push(Math.abs(afterGuess - task.firstGuessMinutes) / afterGuess)
            correctedErrors.push(Math.abs(afterGuess - result.lowMinutes) / afterGuess)
            corrected.add(afterGuess, result.lowMinutes, result.highMinutes)
          }
        }
      }

      ;(earlier[task.projectId] = history).push(task)
      finishedPerProject[task.projectId] = (finishedPerProject[task.projectId] || 0) + 1
    })

    const line = (label: string, t: Tally) =>
      console.log(`${label.slice(0, 30).padEnd(31)}${String(t.answered).padStart(7)}${pct(t.withinHigh, t.answered).padStart(9)}${pct(t.insideRange, t.answered).padStart(9)}${pct(t.overDouble, t.answered).padStart(9)}${err(t.lowErrors).padStart(9)}`)
    const header = (label: string) =>
      console.log(`${label.padEnd(31)}${'tested'.padStart(7)}${'≤ high'.padStart(9)}${'in range'.padStart(9)}${'> 2×high'.padStart(9)}${'low err'.padStart(9)}`)

    console.log('1. "I don\'t know" range (target: 80% finish within the high end)')
    header('Group')
    line('All projects', overall)
    Object.keys(byType).sort().forEach((type) => line(`  type: ${type}`, byType[type]))
    console.log('')
    header('Project')
    Object.keys(byProject)
      .sort((a, b) => byProject[b].answered - byProject[a].answered)
      .forEach((id) => line(names[id] || id, byProject[id]))

    console.log('\n2. Guess correction (only where 10 earlier tasks had a guess)')
    if (!corrected.answered) {
      console.log('   No task had 10 earlier tasks with a guess. Cannot be tested yet.')
    } else {
      console.log(`   Tested ${corrected.answered} tasks. Median error: raw guess ${err(rawGuessErrors)}, corrected ${err(correctedErrors)}. Within the corrected high end: ${pct(corrected.withinHigh, corrected.answered)}.`)
      if (corrected.answered < MIN_DECISION_SAMPLE) console.log(`   Fewer than ${MIN_DECISION_SAMPLE} tasks: treat this as an early signal only.`)
    }

    console.log('\n3. Similar wording vs task type (tasks with at least 3 similar earlier titles)')
    console.log(`   Tested ${wordingErrors.length} tasks. Median error: task type ${err(typeErrors)}, similar wording ${err(wordingErrors)}.`)

    // Plan section 5.2.
    const bigProjects = Object.keys(finishedPerProject).filter((id) => finishedPerProject[id] >= 30).length
    const share = overall.answered ? overall.withinHigh / overall.answered : 0
    console.log('\n4. Rule after phase 2 (Architecture Plan v1.1, section 5.2)')
    console.log(`   Projects with 30+ finished tasks with logged time: ${bigProjects} → ${bigProjects ? 'continue' : 'STOP and improve time logging first'}`)
    console.log(`   Within the high end: ${pct(overall.withinHigh, overall.answered)} → ${share >= 0.7 && share <= 0.9 ? 'keep the 80th percentile' : 'ADJUST the high end before building screens'}`)
    if (corrected.answered >= MIN_DECISION_SAMPLE) {
      const better = median(correctedErrors)! < median(rawGuessErrors)!
      console.log(`   Corrected guesses ${better ? 'closer' : 'no closer'} than raw guesses → ${better ? 'correction on once a project has 10 guesses' : 'show project accuracy beside the guess instead'}`)
    } else {
      console.log('   Guess correction: not enough guesses to decide → save guesses from launch, decide later')
    }
    if (wordingErrors.length) {
      const gain = 1 - median(wordingErrors)! / median(typeErrors)!
      console.log(`   Similar wording error is ${Math.round(Math.abs(gain) * 100)}% ${gain >= 0 ? 'lower' : 'higher'} than task type → ${gain >= 0.1 ? 'use similar tasks for the range' : 'keep task type; list similar tasks only'}`)
    }
  } finally {
    await client.close()
  }
}

main().catch((error) => {
  console.error('Backtest failed:', error instanceof Error ? error.message : error)
  process.exit(1)
})
