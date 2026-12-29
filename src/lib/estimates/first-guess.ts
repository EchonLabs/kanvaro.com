/**
 * Finds a task's first guess, in minutes (Architecture Plan v1.1, section 1.7).
 *
 * Kanvaro keeps only the current estimate on a task, so the first guess is
 * recovered in this order:
 *  1. the first `kind: 'guess'` entry F12 saved on the task;
 *  2. the earliest `estimated_hours_changed` activity: its old value if it was
 *     above 0 (the value set when the task was created), otherwise its new value;
 *  3. the task's current `estimatedHours`.
 * A value of 0 is never a guess: the create page used to turn 0.5 into 0.
 */

export interface FirstGuessSources {
  estimateGuesses?: ReadonlyArray<{
    kind: string
    guessMinutes?: number | null
    loggedMinutesAtGuess?: number | null
  }> | null
  /** `estimated_hours_changed` activities for this task, in any order. */
  estimateActivities?: ReadonlyArray<{
    createdAt: Date | string
    oldValue?: string | null
    newValue?: string | null
  }> | null
  estimatedHours?: number | null
}

export interface FirstGuess {
  minutes: number
  loggedMinutesAtGuess: number
  source: 'saved' | 'activity' | 'current'
}

function hoursToMinutes(value: unknown): number | null {
  const hours = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(hours) && hours > 0 ? Math.round(hours * 60) : null
}

export function findFirstGuess(sources: FirstGuessSources): FirstGuess | null {
  const saved = sources.estimateGuesses?.find(
    (entry) => entry.kind === 'guess' && (entry.guessMinutes ?? 0) > 0
  )
  if (saved) {
    return {
      minutes: saved.guessMinutes!,
      loggedMinutesAtGuess: saved.loggedMinutesAtGuess ?? 0,
      source: 'saved'
    }
  }

  const earliest = [...(sources.estimateActivities ?? [])].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  )[0]
  if (earliest) {
    const value = hoursToMinutes(earliest.oldValue) ?? hoursToMinutes(earliest.newValue)
    if (value) return { minutes: value, loggedMinutesAtGuess: 0, source: 'activity' }
  }

  const current = hoursToMinutes(sources.estimatedHours)
  return current ? { minutes: current, loggedMinutesAtGuess: 0, source: 'current' } : null
}
