/**
 * F12 calculations, pinned to the worked examples in the Architecture Plan
 * v1.1 (section 1.2 and FR-2 to FR-6), so the document and the code cannot
 * drift apart.
 */
import { median, percentile } from '../stats'
import {
  MIN_HISTORY,
  correctGuess,
  guessRatio,
  projectAccuracy,
  rangeAfterLogged,
  rangeWithoutGuess,
  toDisplayHours,
  type HistoryTask
} from '../suggest'

const h = (hours: number) => Math.round(hours * 60)

let next = 0
function task(type: string, loggedHours: number, guessHours: number | null = null, loggedAtGuessHours = 0): HistoryTask {
  next += 1
  return {
    taskId: `t${next}`,
    type,
    loggedMinutes: h(loggedHours),
    firstGuessMinutes: guessHours === null ? null : h(guessHours),
    loggedMinutesAtGuess: h(loggedAtGuessHours)
  }
}

/** Plan section 1.2: the project's 10 finished bugs. */
const BUG_HOURS = [1, 1, 2, 2, 3, 4, 5, 8, 12, 30]
const bugs = () => BUG_HOURS.map((hours) => task('bug', hours))

describe('percentile (nearest rank)', () => {
  it('gives 6–8 for 5, 6 and 8 hours, the feature definition example', () => {
    expect(median([5, 6, 8])).toBe(6)
    expect(percentile([5, 6, 8], 0.8)).toBe(8)
  })

  it('does not depend on input order', () => {
    expect(percentile([30, 1, 12, 2], 0.5)).toBe(2)
  })

  it('returns undefined for no values and rejects a bad p', () => {
    expect(percentile([], 0.5)).toBeUndefined()
    expect(() => percentile([1], 0)).toThrow(RangeError)
    expect(() => percentile([1], 1.5)).toThrow(RangeError)
  })
})

describe('rangeWithoutGuess (FR-3)', () => {
  it('suggests 3–8 hours from the plan’s 10 past bugs', () => {
    expect(rangeWithoutGuess(bugs(), 'bug')).toEqual({
      kind: 'range', lowMinutes: h(3), highMinutes: h(8), basis: 'type', sampleSize: 10
    })
  })

  it('uses the whole project when the type has fewer than 10 tasks (FR-4)', () => {
    const history = [...BUG_HOURS.slice(0, 9).map((x) => task('bug', x)), task('task', 2), task('task', 2), task('task', 2)]
    const result = rangeWithoutGuess(history, 'bug')
    expect(result).toMatchObject({ kind: 'range', basis: 'project', sampleSize: 12 })
  })

  it('gives no range with fewer than 10 tasks in the whole project', () => {
    const history = BUG_HOURS.slice(0, MIN_HISTORY - 1).map((x) => task('bug', x))
    expect(rangeWithoutGuess(history, 'bug')).toEqual({ kind: 'not_enough_history', sampleSize: 9 })
  })
})

describe('correctGuess (FR-2)', () => {
  /** Plan section 1.2: real time ÷ first guess for 10 past tasks. */
  const RATIOS = [0.8, 1.0, 1.0, 1.2, 1.25, 1.3, 1.4, 1.5, 2.0, 2.5]
  const guessed = () => RATIOS.map((ratio) => task('task', 4 * ratio, 4))

  it('turns a 4-hour guess into 5–6 hours', () => {
    expect(correctGuess(guessed(), 'task', h(4))).toEqual({
      kind: 'range', lowMinutes: h(5), highMinutes: h(6), basis: 'type', sampleSize: 10
    })
  })

  it('counts only tasks that had a guess', () => {
    const history = [...guessed().slice(0, 9), ...bugs()]
    expect(correctGuess(history, 'task', h(4))).toEqual({ kind: 'not_enough_history', sampleSize: 9 })
  })

  it('compares the guess only with time logged after it', () => {
    const late = task('task', 10, 4, 2)
    expect(guessRatio(late)).toBe(2)
    expect(guessRatio(task('task', 3, 4, 3))).toBeNull()
    expect(guessRatio(task('task', 3))).toBeNull()
  })

  it('rejects a guess of 0', () => {
    expect(() => correctGuess(guessed(), 'task', 0)).toThrow(RangeError)
  })
})

describe('rangeAfterLogged (FR-6)', () => {
  it('after 3 hours, uses only the 5 longer bugs: 8–12 hours', () => {
    expect(rangeAfterLogged(bugs(), 'bug', h(3))).toEqual({
      kind: 'range', lowMinutes: h(8), highMinutes: h(12), basis: 'type', sampleSize: 5
    })
  })

  it('after 8 hours, two longer bugs are too few for a range', () => {
    expect(rangeAfterLogged(bugs(), 'bug', h(8))).toEqual({ kind: 'not_enough_history', sampleSize: 2 })
  })
})

describe('toDisplayHours', () => {
  it('rounds up to the next half hour', () => {
    expect(toDisplayHours(h(3))).toBe(3)
    expect(toDisplayHours(181)).toBe(3.5)
    expect(toDisplayHours(10)).toBe(0.5)
  })
})

describe('projectAccuracy (FR-11)', () => {
  it('compares guesses with the time logged after them', () => {
    // Each task took twice its guess: guesses were 50% of the real time.
    const history = Array.from({ length: MIN_HISTORY }, () => task('bug', 5, 2, 1))

    expect(projectAccuracy(history)).toEqual({ percent: 50, sampleSize: MIN_HISTORY })
  })

  it('gives nothing below the minimum number of guessed tasks', () => {
    const history = [
      ...Array.from({ length: MIN_HISTORY - 1 }, () => task('bug', 4, 4)),
      ...bugs()
    ]

    expect(projectAccuracy(history)).toBeNull()
  })
})
