/**
 * Input building blocks shared by the tools (task 4.3), following the naming rules in
 * descriptions.ts: `id`, `projectId` …, dates as YYYY-MM-DD, `search`, `include`.
 */
import { z } from 'zod'
import { KanvaroError } from '../kanvaro/client.js'
import type { CallOptions, ToolContext } from './define.js'
import { kanvaroId } from './define.js'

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
 * failing the whole call; an ended session or a bug still fails it.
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


function sectionError(err: unknown): { error: string } {
  if (err instanceof KanvaroError && err.kind !== 'unauthorized') return { error: err.message }
  throw err
}
