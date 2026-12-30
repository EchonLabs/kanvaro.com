/**
 * Checks what the browser sends to the estimate assistant
 * (Implementation Guide section 5.5).
 *
 * Hours come in from the browser; everything is stored in minutes.
 */
import { Types } from 'mongoose'
import { z } from 'zod'

/** The most hours anyone can type, as a guess or a limit. */
export const MAX_ESTIMATE_HOURS = 999

const objectId = z.string().refine((value) => Types.ObjectId.isValid(value), { message: 'Invalid id' })
const hours = z.number().positive().max(MAX_ESTIMATE_HOURS)

/** The person's answer to "Do you have a rough idea how long this will take?" */
export const AnswerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('guess'), hours }),
  z.object({ kind: z.literal('unknown') })
])

/** Body of `POST /api/estimates/suggest`. */
export const SuggestBodySchema = z.object({
  projectId: objectId,
  type: z.string().trim().max(50),
  title: z.string().max(300).optional(),
  /** Set when estimating an existing task, so time already logged is taken into account. */
  taskId: objectId.optional(),
  answer: AnswerSchema
})

export type SuggestBody = z.infer<typeof SuggestBodySchema>

/** Where the suggested range came from, as saved on the task. */
export const SAVED_BASIS = ['type', 'project', 'starting_limit', 'none'] as const

/**
 * What `POST /api/tasks` and `PUT /api/tasks/[id]` accept and save (FR-8).
 * Unknown fields are dropped, so a request can never write anything else.
 */
export const EstimateGuessInputSchema = z
  .object({
    kind: z.enum(['guess', 'unknown']),
    guessHours: hours.optional(),
    limitHours: hours.optional(),
    suggestedLowHours: z.number().nonnegative().max(MAX_ESTIMATE_HOURS).optional(),
    suggestedHighHours: z.number().nonnegative().max(MAX_ESTIMATE_HOURS).optional(),
    basis: z.enum(SAVED_BASIS),
    sampleSize: z.number().int().nonnegative().max(1_000_000)
  })
  .refine((input) => input.kind !== 'guess' || input.guessHours !== undefined, {
    message: 'A guess needs guessHours',
    path: ['guessHours']
  })
  .refine((input) => input.kind !== 'guess' || input.limitHours === undefined, {
    message: 'Only an "I don\'t know" answer has a time limit',
    path: ['limitHours']
  })
  .refine(
    (input) =>
      input.suggestedLowHours === undefined ||
      input.suggestedHighHours === undefined ||
      input.suggestedLowHours <= input.suggestedHighHours,
    { message: 'The low end cannot be above the high end', path: ['suggestedLowHours'] }
  )

export type EstimateGuessInput = z.infer<typeof EstimateGuessInputSchema>

/** One entry of `Task.estimateGuesses`, as saved. */
export interface EstimateGuessEntry {
  kind: 'guess' | 'unknown'
  guessMinutes?: number
  limitMinutes?: number
  loggedMinutesAtGuess: number
  suggestedLowMinutes?: number
  suggestedHighMinutes?: number
  basis: (typeof SAVED_BASIS)[number]
  sampleSize: number
  createdAt: Date
}

const toMinutes = (value: number | undefined) => (value === undefined ? undefined : Math.round(value * 60))

/**
 * Turns a checked input into the entry to `$push` onto the task. Only the
 * fields listed here are copied; there is no user field, so no figure per
 * person can be built from what is saved.
 */
export function toEstimateGuessEntry(
  input: EstimateGuessInput,
  loggedMinutesAtGuess: number,
  now: Date = new Date()
): EstimateGuessEntry {
  const entry: EstimateGuessEntry = {
    kind: input.kind,
    loggedMinutesAtGuess: Math.max(0, Math.round(loggedMinutesAtGuess)),
    basis: input.basis,
    sampleSize: input.sampleSize,
    createdAt: now
  }
  const guessMinutes = toMinutes(input.guessHours)
  const limitMinutes = toMinutes(input.limitHours)
  const suggestedLowMinutes = toMinutes(input.suggestedLowHours)
  const suggestedHighMinutes = toMinutes(input.suggestedHighHours)
  if (guessMinutes !== undefined) entry.guessMinutes = guessMinutes
  if (limitMinutes !== undefined) entry.limitMinutes = limitMinutes
  if (suggestedLowMinutes !== undefined) entry.suggestedLowMinutes = suggestedLowMinutes
  if (suggestedHighMinutes !== undefined) entry.suggestedHighMinutes = suggestedHighMinutes
  return entry
}

export type EstimateGuessRead =
  | { ok: true; input: EstimateGuessInput | null }
  | { ok: false; error: string }

/**
 * Reads the optional `estimateGuess` of a task create or edit body. Missing or
 * null means the person did not answer, which is not an error.
 */
export function readEstimateGuess(value: unknown): EstimateGuessRead {
  if (value === undefined || value === null) return { ok: true, input: null }
  const parsed = EstimateGuessInputSchema.safeParse(value)
  if (!parsed.success) {
    return { ok: false, error: `Invalid estimate answer: ${parsed.error.issues[0]?.message || 'unreadable'}` }
  }
  return { ok: true, input: parsed.data }
}

/**
 * True for body keys that must never reach a task update directly: update
 * operators such as `$push`, and the saved guesses themselves (also dotted,
 * as in `estimateGuesses.0.kind`). Guesses are only added through the checked
 * `estimateGuess` field.
 */
export function isGuardedTaskUpdateKey(key: string): boolean {
  return key.charAt(0) === '$' || key === 'estimateGuess' || key.split('.')[0] === 'estimateGuesses'
}
