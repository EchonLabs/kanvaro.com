/**
 * Input building blocks shared by the tools (task 4.3), following the naming rules in
 * descriptions.ts: `id`, `projectId` …, dates as YYYY-MM-DD, `search`, `include`.
 */
import { z } from 'zod'
import { KanvaroError } from '../kanvaro/client.js'
import type { CallOptions, ToolContext } from './define.js'
import { ToolInputError, kanvaroId } from './define.js'

export { kanvaroId }

export const PRIORITIES = ['low', 'medium', 'high', 'critical'] as const

/** A person filter: a Kanvaro user id, or "me" for the signed-in user (identity rule 4.4). */
export const personId = () => z.union([z.literal('me'), kanvaroId()])

/** "me" → the signed-in user's id (from the token, never from the input). */
export function resolvePerson(value: string | undefined, ctx: ToolContext): string | undefined {
  return value === 'me' ? ctx.userId : value
}

export const date = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date as YYYY-MM-DD')

/**
 * Free-text search, sent as typed. Kanvaro matches it literally (it escapes regex characters
 * itself since the route fixes in PR #927), so the server must not escape it a second time.
 */
export const search = () => z.string().trim().min(1).max(100)

/** A status or category name. Projects can define their own task statuses. */
export const label = () => z.string().trim().min(1).max(40)

/** `include: [...]` from a fixed list, at most once each. */
export const includeOf = <T extends readonly [string, ...string[]]>(sections: T) =>
  z.array(z.enum(sections)).max(sections.length).optional()
    .describe(`Extra sections to add: ${sections.join(', ')}. Ask only for what you need.`)

/**
 * The signed-in user's own identity, for the few Kanvaro routes that take `userId` or
 * `organizationId` in the query. The user comes from the token and the organisation from
 * Kanvaro, never from the input (identity rule 4.4); the Kanvaro client refuses those names
 * from anywhere else.
 */
export async function ownIdentity(ctx: ToolContext): Promise<{ userId: string; organizationId: string }> {
  const org = await ctx.kanvaro.get<{ id?: unknown }>('/api/organization')
  if (typeof org.id !== 'string' || org.id === '') throw new Error('Kanvaro returned no organisation id')
  return { userId: ctx.userId, organizationId: org.id }
}

/** Kanvaro's `{ success, data }` envelope → the data. Anything else is returned as it is. */
export function unwrap(body: unknown): unknown {
  if (body && typeof body === 'object' && !Array.isArray(body) && 'data' in body) return body.data
  return body
}

/**
 * Gets one item and the sections asked for, in parallel. A section Kanvaro refuses (for
 * example the team, which needs budget permission) is returned as `{ error }` instead of
 * failing the whole call. An outage, a timeout, a rate limit, an ended session or a Kanvaro
 * error fails the whole call (8.3): never a result that is partly data, partly failure.
 */
export async function withSections(
  ctx: ToolContext,
  main: string,
  sections: Readonly<Record<string, { path: string; opts?: CallOptions }>>,
  wanted: readonly string[] | undefined,
): Promise<{ data: unknown; include?: Record<string, unknown> }> {
  const names = [...new Set(wanted ?? [])]
  const [item, ...parts] = await Promise.all([
    ctx.kanvaro.get(main),
    ...names.map(name => {
      const s = sections[name]
      if (!s) return Promise.resolve({ error: 'Unknown section.' })
      return ctx.kanvaro.get(s.path, s.opts).then(unwrap, sectionError)
    }),
  ])
  const data = unwrap(item)
  if (names.length === 0) return { data }
  return { data, include: Object.fromEntries(names.map((n, i) => [n, parts[i]])) }
}


/** Kanvaro's answers about this user's access or input: a section can show these as its result. */
const SECTION_REFUSALS = new Set(['forbidden', 'not_found', 'invalid_input', 'conflict'])

function sectionError(err: unknown): { error: string } {
  if (err instanceof KanvaroError && SECTION_REFUSALS.has(err.kind)) return { error: err.message }
  throw err
}

// --- Write helpers (task 5a) ------------------------------------------------------------

/** Required free text, trimmed, at most `max` characters. */
export const text = (max: number) => z.string().trim().min(1).max(max)

/** The fields actually given (undefined dropped), so an update changes only those. */
export function given(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined))
}

/** As `given`, but refuses an update that changes nothing. */
export function needsChange(fields: Record<string, unknown>): Record<string, unknown> {
  const body = given(fields)
  if (Object.keys(body).length === 0) throw new ToolInputError('Give at least one field to change.')
  return body
}

/** A write's result: Kanvaro's saved item. */
export const saved = (body: unknown) => ({ data: unwrap(body) })

/**
 * For tools with an `action`: each action takes only its own fields. Any other field given is
 * refused (it would be ignored, or worse, sent), and missing required ones are named.
 */
export function actionFields(
  input: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[] = [],
): void {
  const action = String(input.action)
  const extra = Object.keys(input).filter(k => k !== 'action' && k !== 'id' && input[k] !== undefined && !allowed.includes(k))
  if (extra.length) throw new ToolInputError(`${action} does not take: ${extra.join(', ')}.`)
  const missing = required.filter(k => input[k] === undefined)
  if (missing.length) throw new ToolInputError(`${action} needs: ${missing.join(', ')}.`)
}
