/**
 * Task 5b, C5: poker_reveal against a fake Kanvaro API, with the test playing the user in the
 * confirmation form. The point of each test: only the facilitator of an open session, for a task
 * in it, is asked at all; what they are shown; and the exact request.
 */
import { describe, expect, it } from 'vitest'
import type { Reply, Sent } from './helpers/tools.js'
import { ME, harness, ok } from './helpers/tools.js'

const SESSION = '6650f1c2a9e4b3d2c1f01188'
const TASK = '6650f1c2a9e4b3d2c1f00c33'
const DONE = '6650f1c2a9e4b3d2c1f00c34'
const OTHER = '6650f1c2a9e4b3d2c1f00b22'

const session = (over: Record<string, unknown> = {}) => ({
  _id: SESSION, status: 'open', facilitator: ME, currentTask: TASK, estimationUnit: 'story_points', hideVoterIdentity: false, allowRevote: true,
  progress: { round: 1, voted: 2, expected: 3 },
  queue: [{ task: TASK, status: 'voting', displayId: '4.3', title: 'Fix login' }, { task: DONE, status: 'estimated', displayId: '4.4', title: 'Search' }],
  ...over,
})

function kanvaro(s: Record<string, unknown> = session(), extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (method === 'GET' && path === `/api/poker-sessions/${SESSION}`) return ok({ success: true, data: { session: s } })
    return ok({ success: true, data: { finalValue: 5, sessionStatus: 'open' } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('poker_reveal (C5)', () => {
  it('reveal: says how many voted and that names are shown; posts to reveal', async () => {
    const h = kanvaro()
    const r = await h.confirmed('poker_reveal', { sessionId: SESSION, taskId: TASK, action: 'reveal' })
    expect(r.summary).toMatch(/^Reveal the votes on task 4\.3 "Fix login" \(2 of 3 voted\)\. Everyone in the session sees them, with names, and voting on it stops\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/poker-sessions/${SESSION}/tasks/${TASK}/reveal`, body: {} }])
    const hidden = kanvaro(session({ hideVoterIdentity: true }))
    expect((await hidden.confirmed('poker_reveal', { sessionId: SESSION, taskId: TASK, action: 'reveal' })).summary).toMatch(/sees them, without names/)
  })

  it('finalize: needs the value; it becomes the original estimate, in the session\'s unit', async () => {
    const h = kanvaro()
    expect((await h.confirmed('poker_reveal', { sessionId: SESSION, taskId: TASK, action: 'finalize' })).text).toBe('finalize needs: finalValue.')
    expect((await h.confirmed('poker_reveal', { sessionId: SESSION, taskId: TASK, action: 'finalize', finalValue: 0 })).result.isError).toBe(true)
    const r = await h.confirmed('poker_reveal', { sessionId: SESSION, taskId: TASK, action: 'finalize', finalValue: 5 })
    expect(r.summary).toMatch(/^Set the estimate of task 4\.3 "Fix login" to 5 story points from this poker round\. It becomes the task's original estimate\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/poker-sessions/${SESSION}/tasks/${TASK}/finalize`, body: { finalValue: 5 } }])
  })

  it('revote: only where the session allows it', async () => {
    const h = kanvaro()
    expect((await h.confirmed('poker_reveal', { sessionId: SESSION, taskId: TASK, action: 'revote' })).summary).toMatch(/^Start a new round of voting on task 4\.3 "Fix login"; this round's votes are set aside\./)
    expect(writes(h)).toEqual([{ method: 'POST', path: `/api/poker-sessions/${SESSION}/tasks/${TASK}/finalize`, body: { revote: true } }])
    const no = kanvaro(session({ allowRevote: false }))
    expect((await no.confirmed('poker_reveal', { sessionId: SESSION, taskId: TASK, action: 'revote' })).text).toBe('This poker session does not allow revotes.')
  })

  it('nobody is asked to confirm what Kanvaro would refuse', async () => {
    for (const [s, args, text] of [
      [session({ facilitator: OTHER }), { taskId: TASK, action: 'reveal' }, 'Only the facilitator of this poker session can reveal votes or set estimates.'],
      [session({ status: 'completed' }), { taskId: TASK, action: 'reveal' }, 'This poker session is closed.'],
      [session(), { taskId: OTHER, action: 'reveal' }, 'That task is not in this poker session.'],
      [session(), { taskId: DONE, action: 'finalize', finalValue: 3 }, 'That task has already been estimated in this session.'],
    ] as const) {
      const h = kanvaro(s)
      const r = await h.confirmed('poker_reveal', { sessionId: SESSION, ...args })
      expect(r.summary, text).toBeUndefined()
      expect(r.text).toBe(text)
      expect(writes(h)).toHaveLength(0)
    }
  })

  it('a session the user cannot see is "not found"', async () => {
    const h = kanvaro(session(), (path, method) => (method === 'GET' ? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'That poker session no longer exists.' } } } : undefined))
    expect((await h.confirmed('poker_reveal', { sessionId: SESSION, taskId: TASK, action: 'reveal' })).text).toBe('Not found, or you do not have access to it.')
    expect(writes(h)).toHaveLength(0)
  })
})
