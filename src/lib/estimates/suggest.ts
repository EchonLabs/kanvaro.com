/**
 * F12 estimate assistant: the calculations.
 *
 * Pure functions only. No database access, so the API route and the
 * read-only accuracy test (`scripts/estimate-backtest.ts`) use exactly the
 * same arithmetic. Everything is in minutes; convert for display at the end.
 *
 * Three answers (Architecture Plan v1.1, FR-2 to FR-6):
 *  - "I don't know"      → past logged time, median to 80th percentile
 *  - a guess             → the guess × past (real time ÷ first guess)
 *  - a task in progress  → only past tasks that took longer than the time
 *                          already logged
 */
import { estimationAccuracy } from '@/lib/standup/debt'
import { minutes } from '@/lib/standup/minutes'

import { median, percentile } from './stats'

/** FR-4: a group needs at least this many finished tasks to be used. */
export const MIN_HISTORY = 10
/** FR-6: a recalculated range needs at least this many longer tasks. */
export const MIN_LONGER_TASKS = 3
export const LOW_PERCENTILE = 0.5
export const HIGH_PERCENTILE = 0.8

/** One finished task of the project, with the time really logged on it. */
export interface HistoryTask {
  taskId: string
  type: string
  /** Completed time entries on the task, in minutes. Always above 0. */
  loggedMinutes: number
  /** The first guess, in minutes, or null when nobody gave one. */
  firstGuessMinutes: number | null
  /** Time already logged when the first guess was made (usually 0). */
  loggedMinutesAtGuess: number
}

/** Which history the range came from. */
export type Basis = 'type' | 'project'

export type Suggestion =
  | { kind: 'range'; lowMinutes: number; highMinutes: number; basis: Basis; sampleSize: number }
  | { kind: 'not_enough_history'; sampleSize: number }

interface Pool {
  tasks: HistoryTask[]
  basis: Basis | null
}

/**
 * FR-4: tasks of the same type when there are at least MIN_HISTORY of them,
 * otherwise the whole project when it has that many, otherwise nothing.
 */
function choosePool(
  history: readonly HistoryTask[],
  type: string,
  keep: (task: HistoryTask) => boolean
): Pool {
  const sameType = history.filter((task) => task.type === type && keep(task))
  if (sameType.length >= MIN_HISTORY) return { tasks: sameType, basis: 'type' }
  const project = history.filter(keep)
  if (project.length >= MIN_HISTORY) return { tasks: project, basis: 'project' }
  return { tasks: project, basis: null }
}

function rangeOf(values: number[], basis: Basis, round = false): Suggestion {
  const low = median(values)!
  const high = percentile(values, HIGH_PERCENTILE)!
  return {
    kind: 'range',
    lowMinutes: round ? Math.round(low) : low,
    highMinutes: round ? Math.round(high) : high,
    basis,
    sampleSize: values.length
  }
}

/** FR-3: the person selected "I don't know". */
export function rangeWithoutGuess(history: readonly HistoryTask[], type: string): Suggestion {
  const pool = choosePool(history, type, () => true)
  if (!pool.basis) return { kind: 'not_enough_history', sampleSize: pool.tasks.length }
  return rangeOf(pool.tasks.map((task) => task.loggedMinutes), pool.basis)
}

/** Real time ÷ first guess, counting only time logged after the guess. */
export function guessRatio(task: HistoryTask): number | null {
  if (!task.firstGuessMinutes || task.firstGuessMinutes <= 0) return null
  const afterGuess = task.loggedMinutes - task.loggedMinutesAtGuess
  if (afterGuess <= 0) return null
  return afterGuess / task.firstGuessMinutes
}

/** FR-2: correct a guess with the project's past accuracy. */
export function correctGuess(
  history: readonly HistoryTask[],
  type: string,
  guessMinutes: number
): Suggestion {
  if (!(guessMinutes > 0)) throw new RangeError('guessMinutes must be above 0')
  const pool = choosePool(history, type, (task) => guessRatio(task) !== null)
  if (!pool.basis) return { kind: 'not_enough_history', sampleSize: pool.tasks.length }
  const corrected = pool.tasks.map((task) => guessMinutes * guessRatio(task)!)
  return rangeOf(corrected, pool.basis, true)
}

/** FR-6: a task planned without a guess, with time already logged. */
export function rangeAfterLogged(
  history: readonly HistoryTask[],
  type: string,
  loggedMinutes: number
): Suggestion {
  const pool = choosePool(history, type, () => true)
  if (!pool.basis) return { kind: 'not_enough_history', sampleSize: pool.tasks.length }
  const longer = pool.tasks.map((task) => task.loggedMinutes).filter((m) => m > loggedMinutes)
  if (longer.length < MIN_LONGER_TASKS) return { kind: 'not_enough_history', sampleSize: longer.length }
  return rangeOf(longer, pool.basis)
}

/** Minutes to hours for display, rounded up to the next half hour. */
export function toDisplayHours(minutes: number): number {
  return Math.ceil(minutes / 30) / 2
}

export interface ProjectAccuracy {
  /** First guesses over the real time, as a percentage. Above 100 means work finished faster than guessed. */
  percent: number
  /** How many finished tasks with a guess it is based on. */
  sampleSize: number
}

/**
 * FR-11: how accurate the project's past guesses were. Uses the stand-up
 * module's measure, counting only time logged after each guess, and gives
 * nothing below MIN_HISTORY tasks: a percentage from three tasks says more
 * about those three tasks than about the project.
 */
export function projectAccuracy(history: readonly HistoryTask[]): ProjectAccuracy | null {
  const guessed = history.filter((task) => guessRatio(task) !== null)
  if (guessed.length < MIN_HISTORY) return null
  const percent = estimationAccuracy(
    guessed.map((task) => ({
      originalEstimateMinutes: minutes(Math.round(task.firstGuessMinutes!)),
      totalLoggedMinutesOnTask: minutes(Math.round(task.loggedMinutes - task.loggedMinutesAtGuess))
    }))
  )
  return percent === undefined ? null : { percent: Math.round(percent), sampleSize: guessed.length }
}
