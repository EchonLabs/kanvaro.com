import { findFirstGuess } from '../first-guess'

describe('findFirstGuess', () => {
  it('prefers a guess F12 saved on the task', () => {
    expect(
      findFirstGuess({
        estimateGuesses: [
          { kind: 'unknown' },
          { kind: 'guess', guessMinutes: 240, loggedMinutesAtGuess: 60 }
        ],
        estimateActivities: [{ createdAt: '2026-01-01', oldValue: '2', newValue: '3' }],
        estimatedHours: 5
      })
    ).toEqual({ minutes: 240, loggedMinutesAtGuess: 60, source: 'saved' })
  })

  it('uses the old value of the earliest estimate change', () => {
    expect(
      findFirstGuess({
        estimateActivities: [
          { createdAt: '2026-03-02', oldValue: '6', newValue: '9' },
          { createdAt: '2026-03-01', oldValue: '1.5', newValue: '6' }
        ],
        estimatedHours: 9
      })
    ).toEqual({ minutes: 90, loggedMinutesAtGuess: 0, source: 'activity' })
  })

  it('uses the new value when the task started without an estimate', () => {
    expect(
      findFirstGuess({ estimateActivities: [{ createdAt: '2026-03-01', oldValue: '', newValue: '4' }] })
    ).toMatchObject({ minutes: 240, source: 'activity' })
  })

  it('falls back to the current estimate', () => {
    expect(findFirstGuess({ estimatedHours: 2 })).toEqual({ minutes: 120, loggedMinutesAtGuess: 0, source: 'current' })
  })

  it('never treats 0 as a guess', () => {
    expect(findFirstGuess({ estimatedHours: 0 })).toBeNull()
    expect(findFirstGuess({ estimateActivities: [{ createdAt: '2026-03-01', oldValue: '0', newValue: '0' }] })).toBeNull()
    expect(findFirstGuess({})).toBeNull()
  })
})
