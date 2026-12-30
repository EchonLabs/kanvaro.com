import mongoose from 'mongoose'

import {
  EstimateGuessInputSchema,
  isGuardedTaskUpdateKey,
  readEstimateGuess,
  SuggestBodySchema,
  toEstimateGuessEntry
} from '../schema'

const projectId = String(new mongoose.Types.ObjectId())

describe('SuggestBodySchema', () => {
  it('accepts a guess and an "I don\'t know" answer', () => {
    expect(
      SuggestBodySchema.safeParse({ projectId, type: 'bug', answer: { kind: 'guess', hours: 4 } }).success
    ).toBe(true)
    expect(
      SuggestBodySchema.safeParse({ projectId, type: 'bug', title: 'Add CSV export', answer: { kind: 'unknown' } })
        .success
    ).toBe(true)
  })

  it.each([
    ['a malformed project id', { projectId: 'abc', type: 'bug', answer: { kind: 'unknown' } }],
    ['a malformed task id', { projectId, taskId: 'abc', type: 'bug', answer: { kind: 'unknown' } }],
    ['a guess of 0 hours', { projectId, type: 'bug', answer: { kind: 'guess', hours: 0 } }],
    ['a guess over 999 hours', { projectId, type: 'bug', answer: { kind: 'guess', hours: 1000 } }],
    ['a guess with no hours', { projectId, type: 'bug', answer: { kind: 'guess' } }],
    ['an unknown answer kind', { projectId, type: 'bug', answer: { kind: 'maybe' } }],
    ['a very long title', { projectId, type: 'bug', title: 'x'.repeat(301), answer: { kind: 'unknown' } }]
  ])('rejects %s', (_label, body) => {
    expect(SuggestBodySchema.safeParse(body).success).toBe(false)
  })
})

describe('EstimateGuessInputSchema', () => {
  const guess = { kind: 'guess', guessHours: 4, suggestedLowHours: 5, suggestedHighHours: 6, basis: 'project', sampleSize: 12 }
  const unknown = { kind: 'unknown', limitHours: 4, basis: 'starting_limit', sampleSize: 3 }

  it('accepts a guess and an "I don\'t know" answer', () => {
    expect(EstimateGuessInputSchema.safeParse(guess).success).toBe(true)
    expect(EstimateGuessInputSchema.safeParse(unknown).success).toBe(true)
  })

  it.each([
    ['a guess without hours', { ...guess, guessHours: undefined }],
    ['a guess with a time limit', { ...guess, limitHours: 4 }],
    ['a range whose low end is above its high end', { ...guess, suggestedLowHours: 7 }],
    ['an unknown basis', { ...guess, basis: 'person' }],
    ['a negative sample size', { ...guess, sampleSize: -1 }],
    ['a fractional sample size', { ...guess, sampleSize: 1.5 }]
  ])('rejects %s', (_label, input) => {
    expect(EstimateGuessInputSchema.safeParse(input).success).toBe(false)
  })

  it('drops fields it does not know, such as a user id', () => {
    const parsed = EstimateGuessInputSchema.parse({ ...unknown, user: 'someone', organization: 'other' })

    expect(parsed).not.toHaveProperty('user')
    expect(parsed).not.toHaveProperty('organization')
  })
})

describe('toEstimateGuessEntry', () => {
  const now = new Date('2026-12-30T09:00:00.000Z')

  it('stores hours as whole minutes', () => {
    const input = EstimateGuessInputSchema.parse({
      kind: 'guess',
      guessHours: 4,
      suggestedLowHours: 5,
      suggestedHighHours: 6.5,
      basis: 'project',
      sampleSize: 12
    })

    expect(toEstimateGuessEntry(input, 30, now)).toEqual({
      kind: 'guess',
      guessMinutes: 240,
      suggestedLowMinutes: 300,
      suggestedHighMinutes: 390,
      loggedMinutesAtGuess: 30,
      basis: 'project',
      sampleSize: 12,
      createdAt: now
    })
  })

  it('leaves out values that were not given', () => {
    const input = EstimateGuessInputSchema.parse({ kind: 'unknown', limitHours: 0.5, basis: 'starting_limit', sampleSize: 0 })

    expect(toEstimateGuessEntry(input, 0, now)).toEqual({
      kind: 'unknown',
      limitMinutes: 30,
      loggedMinutesAtGuess: 0,
      basis: 'starting_limit',
      sampleSize: 0,
      createdAt: now
    })
  })
})

describe('readEstimateGuess', () => {
  it('treats a missing answer as no answer, not an error', () => {
    expect(readEstimateGuess(undefined)).toEqual({ ok: true, input: null })
    expect(readEstimateGuess(null)).toEqual({ ok: true, input: null })
  })

  it('explains what is wrong with an answer it cannot read', () => {
    const result = readEstimateGuess({ kind: 'guess', basis: 'project', sampleSize: 1 })

    expect(result).toEqual({ ok: false, error: expect.stringContaining('guessHours') })
  })
})

describe('isGuardedTaskUpdateKey', () => {
  it.each(['estimateGuesses', 'estimateGuesses.0.kind', 'estimateGuess', '$push', '$set'])('guards %s', (key) => {
    expect(isGuardedTaskUpdateKey(key)).toBe(true)
  })

  it.each(['estimatedHours', 'estimateValue', 'title', 'status', 'assignedTo'])('lets %s through', (key) => {
    expect(isGuardedTaskUpdateKey(key)).toBe(false)
  })
})
