/**
 * Response filter for tool results (task 4.1, rules from the tool catalogue 0.6 §5).
 *
 * Each tool lists the fields it returns as a shape; everything else is dropped. On top of
 * that, some fields are removed everywhere, whatever the shape says:
 *   - passwords and password-reset codes (Kanvaro finding F1);
 *   - rates (any `…hourlyRate`, `…billingRate`, `memberRates`) and budgets, unless the tool is
 *     a finance tool;
 *   - API keys and Mongo internals (__v, counters);
 *   - any key the log redaction treats as secret: `token`, `*Token`, `*Secret`, `*Password`,
 *     `*Credential(s)`, OTPs and the like (e.g. an invitation's `token`).
 * Raw Mongoose documents (some Kanvaro routes return them by mistake) are read as plain data:
 * internal keys (`$__`, `$__parent`, `__parentArray`, …) are dropped and `_doc` is unwrapped,
 * so a document's parent (e.g. a whole project with its budget) can't ride along.
 *
 * User objects are reduced to id, name, email and role — also inside values kept whole: any
 * object with a `firstName` or `lastName` is treated as a person, since Kanvaro populates
 * users in several ways (the user itself, or `{ user, hourlyRate }`).
 */
import { isSensitiveKey } from '../log.js'

/**
 * Which fields to keep.
 * - `true`: keep the value as it is (minus the fields removed everywhere).
 * - `'user'`: a Kanvaro user, reduced to { id, name, email, role }.
 * - an object: keep only these keys, each with its own shape.
 * Arrays are filtered item by item with the same shape.
 */
export type Shape = true | 'user' | { readonly [key: string]: Shape }

export interface FilterOptions {
  /** Keep rates and budgets (finance and financial-report tools only). */
  allowRates?: boolean
}

/** Removed at any depth, always. */
const ALWAYS_REMOVED = new Set([
  'password',
  'passwordHash',
  'passwordResetOtp',
  'passwordResetToken',
  'passwordResetExpiry',
  'apiKey',
  '__v',
  '_counterRollbackProject',
])

/**
 * Removed at any depth unless the tool allows rates: hourlyRate, defaultHourlyRate, billingRate,
 * memberRates, budget, and cost / totalCost (time × rate, so they reveal the rate).
 */
const RATE_KEY = /(?:hourly|billing)rate|memberrates|^budgets?$|^(?:total)?cost$/i

export const USER_FIELDS = ['id', 'name', 'email', 'role'] as const

export function filterResponse(value: unknown, shape: Shape, opts: FilterOptions = {}): unknown {
  return pick(value, shape, opts.allowRates === true, 0)
}

const MAX_DEPTH = 32

function pick(raw: unknown, shape: Shape, rates: boolean, depth: number): unknown {
  if (depth > MAX_DEPTH) return undefined
  const value = plain(raw)
  if (Array.isArray(value)) return value.map(v => pick(v, shape, rates, depth + 1)).filter(v => v !== undefined)
  if (shape === true) return scrub(value, rates, depth)
  if (shape === 'user') return reduceUser(value)
  if (!isPlainObject(value)) return isScalar(value) || isDate(value) ? value : undefined
  const out: Record<string, unknown> = {}
  for (const [key, sub] of Object.entries(shape)) {
    if (!Object.prototype.hasOwnProperty.call(value, key) || isRemoved(key, rates)) continue
    const v = pick(value[key], sub, rates, depth + 1)
    if (v !== undefined) out[key] = v
  }
  return out
}

/** A value kept whole: drops the always-removed fields at any depth. */
function scrub(raw: unknown, rates: boolean, depth: number): unknown {
  if (depth > MAX_DEPTH) return undefined
  const value = plain(raw)
  if (Array.isArray(value)) return value.map(v => scrub(v, rates, depth + 1))
  if (!isPlainObject(value)) return value
  if (looksLikeUser(value)) return reduceUser(value)
  const out: Record<string, unknown> = {}
  for (const [key, v] of Object.entries(value)) {
    if (!isRemoved(key, rates)) out[key] = scrub(v, rates, depth + 1)
  }
  return out
}

/** A populated user → { id, name, email, role }. An unpopulated reference (an id) stays as it is. */
function reduceUser(value: unknown): unknown {
  if (typeof value === 'string') return value
  value = plain(value)
  if (!isPlainObject(value)) return value === null ? null : undefined
  const id = stringOf(value._id) ?? stringOf(value.id)
  const name =
    stringOf(value.name) ??
    ([stringOf(value.firstName), stringOf(value.lastName)].filter(Boolean).join(' ') || undefined)
  const out: Record<string, string> = {}
  if (id) out.id = id
  if (name) out.name = name
  const email = stringOf(value.email)
  if (email) out.email = email
  const role = stringOf(value.role)
  if (role) out.role = role
  return out
}

/**
 * A serialised Mongoose document → its data: `_doc` merged with any other plain keys (e.g.
 * virtuals), internal keys dropped. Anything else is returned as it is.
 */
function plain(v: unknown): unknown {
  if (!isPlainObject(v)) return v
  const doc = isPlainObject(v._doc) ? v._doc : undefined
  if (!doc && !Object.keys(v).some(isInternal)) return v
  const out: Record<string, unknown> = { ...(doc ?? {}) }
  for (const [k, val] of Object.entries(v)) if (k !== '_doc' && !isInternal(k)) out[k] = val
  return out
}

/** Mongoose internals: `$__`, `$isNew`, `$__parent`, `__parentArray`, `__index`, … (`__v` is in ALWAYS_REMOVED). */
function isInternal(key: string): boolean {
  return key.startsWith('$') || (key.startsWith('__') && key !== '__v')
}

function isDate(v: unknown): boolean {
  return v instanceof Date
}

function looksLikeUser(v: Record<string, unknown>): boolean {
  return typeof v.firstName === 'string' || typeof v.lastName === 'string'
}

function isRemoved(key: string, rates: boolean): boolean {
  return ALWAYS_REMOVED.has(key) || isInternal(key) || isSensitiveKey(key) || (!rates && RATE_KEY.test(key))
}

function stringOf(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined
}

function isScalar(v: unknown): boolean {
  return v === null || ['string', 'number', 'boolean'].includes(typeof v)
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}
