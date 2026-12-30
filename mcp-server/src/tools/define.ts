/**
 * The shared tool wrapper (task 4.1).
 *
 * Every Kanvaro tool is declared with defineTool(). The wrapper does, in order:
 *   1. Input check   strict schema: unknown fields are refused (the field allow-list)
 *   2. Rate limit    per user: 60 reads and 20 writes a minute
 *   3. Paging        `page` and `limit` (default 25, max 100) for list tools
 *   4. Run           with a Kanvaro client bound to the user's exchanged token
 *   5. Filter        only the fields the tool lists; secrets and rates never leave
 *   6. Size cap      about 100 KB; a longer list is cut, with a note
 *   7. Audit         one entry per call: tool, target, outcome, changed field names (never values)
 *   8. Errors        plain tool errors (isError), no stack traces or Kanvaro internals
 *
 * Critical tools (wave 3) need the user's own confirmation (decision D5, confirm.ts). The first
 * round runs only the tool's `preview` (reads) and asks the client to show the user a
 * confirmation form (MCP elicitation, the 2026-07-28 multi-round-trip `input_required` result).
 * The client retries with the user's answer; the change runs only if they accepted. The AI
 * model never builds that answer. Clients that can't show the form can't run critical tools.
 *
 * Tools never see a token: the Kanvaro client gets it from the signed-in request context.
 * Kanvaro checks every permission itself; the wrapper does not repeat those checks.
 */
import type { CallToolResult, InputRequiredResult, McpServer, ServerContext, ToolAnnotations } from '@modelcontextprotocol/server'
import { inputRequired, inputResponse } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { AuditEntry, AuditLog } from '../audit.js'
import { SessionEndedError, currentSignIn, withKanvaroToken } from '../auth/context.js'
import type { HttpMethod, KanvaroClient, RequestOptions } from '../kanvaro/client.js'
import { DEFAULT_LIMIT, KanvaroError, MAX_LIMIT } from '../kanvaro/client.js'
import type { Logger } from '../log.js'
import type { Shape } from './filter.js'
import { filterResponse } from './filter.js'
import type { ConfirmationStore } from './confirm.js'
import { CODE, CONFIRM_FORM, createConfirmationStore, inputHash } from './confirm.js'
import type { RateLimiter } from './limits.js'
import { MAX_RESULT_BYTES, capSize } from './limits.js'

/** read: no changes. write: everyday changes. critical: changes that need confirmation (wave 3). */
export type ToolKind = 'read' | 'write' | 'critical'

/** Options for one Kanvaro call made by a tool (the token and request id are added for it). */
export type CallOptions = Omit<RequestOptions, 'token' | 'requestId'>

/** The Kanvaro API, as the signed-in user. Returns the response body. */
export interface UserKanvaro {
  get<T = unknown>(path: string, opts?: CallOptions): Promise<T>
  post<T = unknown>(path: string, opts?: CallOptions): Promise<T>
  put<T = unknown>(path: string, opts?: CallOptions): Promise<T>
  patch<T = unknown>(path: string, opts?: CallOptions): Promise<T>
  delete<T = unknown>(path: string, opts?: CallOptions): Promise<T>
}

export interface ToolContext {
  /** The signed-in Kanvaro user (for "my …" queries). */
  userId: string
  clientId: string
  requestId: string
  /** For list tools: the page asked for, limit already within 1–100. Pass as `paging`. */
  paging: { page: number; limit: number }
  kanvaro: UserKanvaro
  log: Logger
}

export interface ToolSpec<S extends z.ZodRawShape> {
  /** snake_case, e.g. "tasks_list". */
  name: string
  title: string
  /** What it does, when to use it, one example input, what it cannot do (4.2). */
  description: string
  kind: ToolKind
  /** The only fields the tool accepts. `page` and `limit` are added when `paged` is set. */
  input: S
  paged?: boolean
  /** The fields the tool returns (everything else is dropped). */
  filter: Shape
  /** Keep rates and budgets (finance tools and financial reports only). */
  allowRates?: boolean | ((input: z.infer<z.ZodObject<S>>) => boolean)
  /** What the call acts on, for the audit log, e.g. `task:${input.id}`. */
  target?: (input: z.infer<z.ZodObject<S>>) => string | undefined
  run: (input: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<unknown>
  /**
   * Critical tools only (and required for them): reads the current state as the user and says
   * in a sentence or two what the change will do, e.g. "Delete task PRJ-42 'Fix login' and its
   * 3 comments." It must not change anything.
   */
  preview?: (input: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<string>
}

/** Shared services every tool call uses (one set per server process). */
export interface ToolRuntime {
  kanvaro: KanvaroClient
  audit: AuditLog
  limiter: RateLimiter
  log: Logger
  maxResultBytes?: number
  /** Pending confirmation codes (one store per process; a default one is used if left out). */
  confirmations?: ConfirmationStore
  /** Whether audit entries can be written now (8.3). Left out: assumed yes (tests). */
  auditReady?: () => Promise<boolean>
}

/** What one call can ask of the user, from the MCP request (critical tools only use it). */
export interface AskUser {
  /** The client declared form elicitation on this request (protocol 2026-07-28). */
  canAsk: boolean
  /** On a retried call: the user's answers, as the client sent them (untrusted). */
  inputResponses?: Record<string, unknown>
  /** On a retried call: the state this server handed out on the first round (untrusted). */
  requestState?: unknown
}

/** A tool result, or (critical tools) a request for the user's confirmation. */
export type ToolResult = CallToolResult | InputRequiredResult

/** A defined tool, ready to register. */
export interface Tool {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly kind: ToolKind
  readonly schema: z.ZodObject<z.ZodRawShape>
  readonly annotations: ToolAnnotations
  call(args: unknown, runtime: ToolRuntime, ask?: AskUser): Promise<ToolResult>
}

/** A problem with the input that the schema can't express. The message is shown as is. */
export class ToolInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolInputError'
  }
}

/** A Kanvaro (MongoDB) id. */
export const kanvaroId = () => z.string().regex(/^[0-9a-f]{24}$/i, 'must be a Kanvaro id (24 hexadecimal characters)')

const PAGING = {
  page: z.number().int().min(1).max(10_000).optional().describe('Page number, from 1 (default 1).'),
  limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`Items per page, 1–${MAX_LIMIT} (default ${DEFAULT_LIMIT}).`),
}

const ANNOTATIONS: Record<ToolKind, ToolAnnotations> = {
  read: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  write: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  critical: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
}

const NAME = /^[a-z][a-z0-9_]{0,63}$/
const NOT_AUDITED_FIELDS = new Set(['id', 'page', 'limit'])
/** Longest confirmation summary shown; a longer change is refused, never shown cut. */
export const MAX_SUMMARY = 4000

let processConfirmations: ConfirmationStore | undefined
const confirmationsOf = (rt: ToolRuntime) => rt.confirmations ?? (processConfirmations ??= createConfirmationStore())

export function defineTool<S extends z.ZodRawShape>(spec: ToolSpec<S>): Tool {
  if (!NAME.test(spec.name)) throw new Error(`tool name "${spec.name}" must be snake_case`)
  if (spec.paged && ('page' in spec.input || 'limit' in spec.input)) {
    throw new Error(`tool "${spec.name}": page and limit are added by the wrapper`)
  }
  const critical = spec.kind === 'critical'
  if (critical !== (spec.preview !== undefined)) throw new Error(`tool "${spec.name}": critical tools, and only they, need a preview`)
  const schema = z.object({ ...spec.input, ...(spec.paged ? PAGING : {}) }).strict()

  async function call(args: unknown, rt: ToolRuntime, ask?: AskUser): Promise<ToolResult> {
    const signIn = currentSignIn()
    if (!signIn) {
      rt.log.error({ tool: spec.name }, 'tool called outside a signed-in request')
      return failure('You are not signed in to Kanvaro. Reconnect to sign in.')
    }
    const { requestId, mcp } = signIn
    const log = rt.log.child({ requestId, userId: mcp.userId, clientId: mcp.clientId, tool: spec.name })
    const started = Date.now()
    const audit = (entry: Pick<AuditEntry, 'outcome' | 'target' | 'detail'>, limited = false) => {
      const full: AuditEntry = {
        requestId, userId: mcp.userId, clientId: mcp.clientId,
        ...(signIn.ip ? { ip: signIn.ip } : {}),
        action: spec.name, ...entry,
      }
      void (limited ? rt.audit.recordLimited(full) : rt.audit.record(full))
    }

    // 1. Input check (the SDK has checked once already; this keeps the wrapper safe on its own).
    const parsed = schema.safeParse(args ?? {})
    if (!parsed.success) {
      const message = parsed.error.issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')
      log.info({ outcome: 'refused' }, 'tool input rejected')
      audit({ outcome: 'refused', detail: 'invalid_input' }, true)
      return failure(`Invalid input — ${message}`)
    }
    const { page, limit, ...rest } = parsed.data as Record<string, unknown> & { page?: number; limit?: number }
    const input = (spec.paged ? rest : parsed.data) as z.infer<z.ZodObject<S>>
    const target = safeTarget(spec, input)
    const fields = spec.kind === 'read' ? undefined : changedFields(parsed.data)
    // A critical tool's first round only reads (the preview), so it counts as a read.
    const previewing = critical && ask?.requestState === undefined

    // 2. Rate limit.
    const wait = rt.limiter.take(mcp.userId, spec.kind === 'read' || previewing ? 'read' : 'write')
    if (wait > 0) {
      log.warn({ outcome: 'refused' }, 'tool rate limited')
      audit({ outcome: 'refused', ...(target ? { target } : {}), detail: 'rate_limited' }, true)
      return failure(`Too many ${spec.kind === 'read' ? 'requests' : 'changes'} in a minute. Try again in ${wait} seconds.`)
    }

    // Fail closed (8.3): nothing runs that could not be recorded in the audit log.
    if (rt.auditReady && !(await rt.auditReady())) {
      log.error({ outcome: 'failed' }, 'audit log unavailable: tool refused')
      return failure('This server cannot record what it does right now, so it is not running Kanvaro tools. Nothing was read or changed. Try again in a minute.')
    }

    // 3. Paging.
    const paging = {
      page: page ?? 1,
      limit: Math.min(MAX_LIMIT, Math.max(1, limit ?? DEFAULT_LIMIT)),
    }

    try {
      const ctx: ToolContext = { userId: mcp.userId, clientId: mcp.clientId, requestId, paging, kanvaro: userKanvaro(rt.kanvaro, requestId), log }

      // Critical tools: the user confirms in the client's own form before anything changes (D5).
      if (critical) {
        const refuse = (code: string, message: string) => {
          log.info({ outcome: 'refused', code }, 'critical change not confirmed')
          audit({ outcome: 'refused', ...(target ? { target } : {}), detail: joinDetail(code, fields) })
          return failure(message)
        }
        if (!ask?.canAsk) {
          return refuse('confirm_unsupported', 'This change needs your confirmation in a form shown by your MCP client, and this client cannot show one (MCP elicitation). Nothing was changed. Use Claude Code, or make the change in Kanvaro.')
        }
        const key = { userId: mcp.userId, clientId: mcp.clientId, tool: spec.name, input: inputHash(input) }
        if (previewing) {
          const summary = await spec.preview!(input, ctx)
          // Never cut the summary: the change runs on the whole input, so the user must see all of it.
          if (summary.length > MAX_SUMMARY) {
            return refuse('confirm_too_long', 'This change is too large to show in one confirmation form. Nothing was changed. Split it into smaller changes.')
          }
          const { code } = confirmationsOf(rt).issue(key)
          log.info({ outcome: 'ok', ms: Date.now() - started }, 'confirmation requested')
          audit({ outcome: 'ok', ...(target ? { target } : {}), detail: joinDetail('confirm_requested', fields) })
          // The state is only a random handle to this pending change, kept here; nothing in it is trusted.
          return inputRequired({
            inputRequests: { confirm: inputRequired.elicit({ message: `${summary}\n\nMake this change? Nothing has changed yet.`, requestedSchema: CONFIRM_FORM }) },
            requestState: code,
          })
        }
        // The retry: the handle must be one issued for exactly this user, client, tool and input, once.
        const state = ask.requestState
        if (typeof state !== 'string' || !CODE.test(state) || !confirmationsOf(rt).redeem(key, state)) {
          return refuse('confirm_invalid', 'This confirmation has expired or does not match the change. Nothing was changed. Ask again to see the change and confirm it.')
        }
        const answer = inputResponse(ask.inputResponses, 'confirm')
        if (answer.kind !== 'elicit' || answer.action !== 'accept' || answer.content?.confirm !== true) {
          return refuse('confirm_declined', 'You did not confirm the change, so nothing was changed.')
        }
      }

      // 4. Run.
      const data = await spec.run(input, ctx)

      // 5. Filter, 6. size cap.
      const allowRates = typeof spec.allowRates === 'function' ? spec.allowRates(input) : spec.allowRates === true
      const filtered = filterResponse(data, spec.filter, { allowRates })
      const capped = capSize(filtered ?? null, rt.maxResultBytes ?? MAX_RESULT_BYTES)
      if (!capped) {
        log.info({ outcome: 'refused', ms: Date.now() - started }, 'tool result too large')
        audit({ outcome: 'refused', ...(target ? { target } : {}), detail: joinDetail('too_large', fields) })
        return failure('The result is too large to return. Narrow the request (filters, a smaller limit).')
      }

      // 7. Audit.
      log.info({ outcome: 'ok', ms: Date.now() - started, ...(capped.truncated ? { truncated: capped.truncated } : {}) }, 'tool call')
      audit({ outcome: 'ok', ...(target ? { target } : {}), ...(fields ? { detail: joinDetail(critical ? 'confirmed' : undefined, fields) } : {}) })

      const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(capped.value) }]
      if (capped.truncated) {
        const { shown, total } = capped.truncated
        content.push({ type: 'text', text: `Only the first ${shown} of ${total} items fit in one result. Ask again with a smaller limit (for example ${shown}) or narrower filters to see the rest.` })
      }
      return { content }
    } catch (err) {
      // 8. Errors.
      const { message, outcome, code } = describeError(err, requestId)
      if (outcome === 'error') log.error({ err, outcome, ms: Date.now() - started }, 'tool call failed')
      else log.info({ outcome, code, ms: Date.now() - started }, 'tool call refused')
      audit({ outcome, ...(target ? { target } : {}), detail: joinDetail(code, fields) })
      return failure(message)
    }
  }

  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    kind: spec.kind,
    schema,
    annotations: ANNOTATIONS[spec.kind],
    call,
  }
}

/** Registers the tools on one MCP server instance. */
export function registerTools(server: McpServer, tools: readonly Tool[], runtime: ToolRuntime): void {
  const seen = new Set<string>()
  for (const tool of tools) {
    if (seen.has(tool.name)) throw new Error(`tool "${tool.name}" is defined twice`)
    seen.add(tool.name)
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.schema, annotations: tool.annotations },
      (args, ctx) => tool.call(args, runtime, askUserOf(ctx)),
    )
  }
}

/**
 * Whether this request can ask the user, and their answers on a retry. Form elicitation is
 * declared per request on the 2026-07-28 protocol (an `elicitation` capability with `form`, or
 * empty, which means form). 2025-era requests carry no such envelope here (this server keeps no
 * session), so they can't be asked.
 */
function askUserOf(ctx: ServerContext): AskUser {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined
  const caps = envelope?.['io.modelcontextprotocol/clientCapabilities'] as { elicitation?: { form?: unknown; url?: unknown } | null } | undefined
  const e = caps?.elicitation
  const canAsk = e !== undefined && e !== null && (e.form !== undefined || e.url === undefined)
  const requestState = ctx.mcpReq.requestState()
  return { canAsk, ...(ctx.mcpReq.inputResponses ? { inputResponses: ctx.mcpReq.inputResponses } : {}), ...(requestState !== undefined ? { requestState } : {}) }
}

/** The Kanvaro client as the signed-in user: token from the request context, retried once on 401. */
function userKanvaro(client: KanvaroClient, requestId: string): UserKanvaro {
  const call = <T>(method: HttpMethod, path: string, opts: CallOptions = {}): Promise<T> =>
    withKanvaroToken(token => client.request<T>(method, path, { ...opts, token, requestId })).then(r => r.data)
  return {
    get: (p, o) => call('GET', p, o),
    post: (p, o) => call('POST', p, o),
    put: (p, o) => call('PUT', p, o),
    patch: (p, o) => call('PATCH', p, o),
    delete: (p, o) => call('DELETE', p, o),
  }
}

const REFUSALS = new Set(['invalid_input', 'unauthorized', 'forbidden', 'not_found', 'conflict', 'rate_limited'])

function describeError(err: unknown, requestId: string): { message: string; outcome: 'refused' | 'error'; code: string } {
  if (err instanceof SessionEndedError) return { message: err.message, outcome: 'refused', code: 'session_ended' }
  if (err instanceof ToolInputError) return { message: err.message, outcome: 'refused', code: 'invalid_input' }
  if (err instanceof KanvaroError) {
    const code = err.status ? `${err.kind} ${err.status}` : err.kind
    const retry = err.retryAfterSeconds ? ` Try again in ${err.retryAfterSeconds} seconds.` : ''
    return { message: err.message + retry, outcome: REFUSALS.has(err.kind) ? 'refused' : 'error', code }
  }
  // A bug or an unexpected failure: no detail leaves the server.
  return { message: `Something went wrong in the Kanvaro MCP server (reference ${requestId}).`, outcome: 'error', code: 'internal' }
}

/** The names of the fields a write sends (never their values). */
function changedFields(data: Record<string, unknown>): string[] {
  return Object.keys(data).filter(k => !NOT_AUDITED_FIELDS.has(k) && data[k] !== undefined).sort()
}

function joinDetail(code: string | undefined, fields: string[] | undefined): string {
  const parts = [code, fields?.length ? `fields: ${fields.join(',')}` : undefined].filter(Boolean)
  return parts.join('; ').slice(0, 500)
}

function safeTarget<S extends z.ZodRawShape>(spec: ToolSpec<S>, input: z.infer<z.ZodObject<S>>): string | undefined {
  try {
    return spec.target?.(input)?.slice(0, 200)
  } catch {
    return undefined
  }
}

function failure(message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: message }] }
}
