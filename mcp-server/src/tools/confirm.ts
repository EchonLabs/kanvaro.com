/**
 * The user's own confirmation for critical writes (task 5b, decision D5).
 *
 * A critical tool's first round changes nothing. It reads what would change, then asks the MCP
 * client to show the user a confirmation form with a plain summary (MCP elicitation, returned as
 * a 2026-07-28 `input_required` result). The client retries the same call with the user's
 * answer; the change runs only if they accepted and ticked "confirm". The AI model never builds
 * that answer, so it can't confirm for the user.
 *
 * The retry carries back a `requestState` this server handed out: a pending-change handle that:
 *   - is random (8 characters, about 40 bits) and never derived from the input;
 *   - belongs to one user, one client, one tool and one exact input (a hash of it), so a
 *     changed input needs a new confirmation;
 *   - works once: any use, right or wrong, removes it;
 *   - expires after 5 minutes.
 * The handle is only a key to state kept here, so it needs no signature: a forged or altered one
 * matches nothing.
 *
 * Held in memory: fine for the single server process (decision D7); a restart drops pending
 * confirmations, which only means asking again.
 */
import { createHash, randomInt } from 'node:crypto'
import { z } from 'zod'

/** The confirmation form the client shows: one required tick box. */
export const CONFIRM_FORM = z.object({
  confirm: z.boolean().describe('Tick to make the change described above.'),
})

/** Who asked for which change. */
export interface PendingKey {
  userId: string
  clientId: string
  tool: string
  /** `inputHash(input)` of the tool input, without the code. */
  input: string
}

export interface ConfirmationStore {
  /** Creates a code for this change. */
  issue(key: PendingKey): { code: string; expiresInSeconds: number }
  /** True once, for the code issued for exactly this change and still in time. */
  redeem(key: PendingKey, code: string): boolean
}

export interface ConfirmationOptions {
  ttlMs?: number
  now?: () => number
  /** Most pending codes held at once (default 10,000); the oldest go first. */
  maxPending?: number
}

export const CONFIRM_TTL_MS = 5 * 60_000
/** No 0/O, 1/I/L, so a code is easy to read back: 31 characters, 8 of them about 40 bits. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const CODE = /^[A-HJKMNP-Z2-9]{8}$/

export function createConfirmationStore(opts: ConfirmationOptions = {}): ConfirmationStore {
  const ttl = opts.ttlMs ?? CONFIRM_TTL_MS
  const now = opts.now ?? Date.now
  const max = opts.maxPending ?? 10_000
  const pending = new Map<string, PendingKey & { expiresAt: number }>()

  return {
    issue(key) {
      const t = now()
      if (pending.size >= max) {
        for (const [code, p] of pending) if (p.expiresAt <= t) pending.delete(code)
        // Still full: drop the oldest (a Map keeps insertion order).
        for (const code of pending.keys()) {
          if (pending.size < max) break
          pending.delete(code)
        }
      }
      let code = newCode()
      while (pending.has(code)) code = newCode()
      pending.set(code, { ...key, expiresAt: t + ttl })
      return { code, expiresInSeconds: Math.round(ttl / 1000) }
    },
    redeem(key, code) {
      const p = pending.get(code)
      if (!p) return false
      pending.delete(code)
      return p.expiresAt > now() && p.userId === key.userId && p.clientId === key.clientId && p.tool === key.tool && p.input === key.input
    },
  }
}

function newCode(): string {
  let code = ''
  for (let i = 0; i < 8; i++) code += ALPHABET[randomInt(ALPHABET.length)]
  return code
}

/** A stable hash of a tool input: the same fields and values give the same hash, in any key order. */
export function inputHash(input: unknown): string {
  return createHash('sha256').update(canonical(input)).digest('hex')
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') {
    const entries = Object.entries(v).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}
