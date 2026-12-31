/**
 * Critical write tools, group A (task 5b): sprint, stand-up and poker lifecycles.
 * Catalogue row C3, sprint_lifecycle:
 *   start              planned → active; tasks get today's start date
 *   complete           active → completed; unfinished tasks go to another sprint or the backlog
 *   finish_planning    closes planning: the sprint becomes Planned, estimates are frozen, and the
 *                      stand-up schedule is generated
 *   waive_planning     waives blocking planning checks, with a justification (admin only)
 *   remove_waiver      removes that waiver
 *   generate_standups  (re)generates the stand-up schedule
 *
 * Every call needs the user's confirmation in the client (decision D5, define.ts). The sprint is
 * read as the user first; the server checks project access and the permission
 * (`requireAccess`). On complete, the sprint the unfinished tasks move to must be in the same
 * project: Kanvaro checks only the organisation, so they could be moved into another project's
 * sprint (F26). Not offered: Kanvaro's schedule "reconcile" (an operator repair that can cancel
 * stand-ups).
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { actionFields, date, given, kanvaroId, personId, unwrap } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'
import { projectOf, requireAccess } from './access.js'

type Item = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const day = (v: unknown) => str(v).slice(0, 10)
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`
const projectName = (s: Item) => (s.project && typeof s.project === 'object' && 'name' in s.project ? ` in ${str(s.project.name)}` : '')
const describe_ = (s: Item) => `sprint "${str(s.name) || 'untitled'}"${projectName(s)}`

/** Planning check ids: blocking (PC-n) and advisory (PA-n). */
const CHECK_ID = /^P[A-Z]-\d+$/
const FINISHED = new Set(['done', 'cancelled', 'completed'])

const ACTIONS = {
  start: { fields: [], permission: 'sprint:start', path: 'start', method: 'POST' },
  complete: { fields: ['moveToSprintId'], permission: 'sprint:complete', path: 'complete', method: 'POST' },
  finish_planning: { fields: ['acknowledgedCheckIds'], permission: 'sprint:update', path: 'planning-session/complete', method: 'POST' },
  waive_planning: { fields: ['waivedCheckIds', 'justification', 'expiresOn'], permission: 'standup:planning_waiver', path: 'planning-waiver', method: 'POST' },
  remove_waiver: { fields: [], permission: 'standup:planning_waiver', path: 'planning-waiver', method: 'DELETE' },
  generate_standups: { fields: [], permission: 'standup:generate', path: 'standups/generate', method: 'POST' },
} as const
type Action = keyof typeof ACTIONS
const REQUIRED: Partial<Record<Action, string[]>> = { waive_planning: ['waivedCheckIds', 'justification'] }

interface Input {
  id: string
  action: Action
  moveToSprintId?: string
  acknowledgedCheckIds?: string[]
  waivedCheckIds?: string[]
  justification?: string
  expiresOn?: string
}

/** How many of the sprint's tasks are unfinished (from Kanvaro's task list, first 100). */
async function unfinishedTasks(ctx: ToolContext, sprintId: string): Promise<{ count: number; atLeast: boolean }> {
  const r = await ctx.kanvaro.get<{ data?: Item[]; pagination?: { total?: unknown } }>('/api/tasks', { query: { sprint: sprintId }, paging: { page: 1, limit: 100 } })
  const tasks = Array.isArray(r.data) ? r.data : []
  const total = typeof r.pagination?.total === 'number' ? r.pagination.total : tasks.length
  return { count: tasks.filter(t => !FINISHED.has(str(t.status))).length, atLeast: total > tasks.length }
}

/** Checks the input and access, reads the sprint, and says what will happen. */
async function plan(i: Input, ctx: ToolContext): Promise<{ summary: string; body?: Record<string, unknown> }> {
  const a = ACTIONS[i.action]
  actionFields(i as unknown as Record<string, unknown>, [...a.fields], REQUIRED[i.action] ?? [])
  const sprint = unwrap(await ctx.kanvaro.get(apiPath('sprints', i.id))) as Item
  const project = projectOf(sprint)
  await requireAccess(ctx, project, a.permission)
  const status = str(sprint.status) || 'unknown status'
  switch (i.action) {
    case 'start': {
      // Not asking the user to confirm what Kanvaro would refuse.
      if (['active', 'completed', 'cancelled'].includes(status)) throw new ToolInputError(`This sprint is ${status}; only a planned sprint can be started.`)
      const all = await ctx.kanvaro.get<{ pagination?: { total?: unknown } }>('/api/tasks', { query: { sprint: i.id }, paging: { page: 1, limit: 1 } })
      const n = typeof all.pagination?.total === 'number' ? all.pagination.total : 0
      return { summary: `Start ${describe_(sprint)} now (${status} → active), with ${plural(n, 'task')}; their start date is set to today.` }
    }
    case 'complete': {
      if (status !== 'active') throw new ToolInputError(`This sprint is ${status}; only an active sprint can be completed.`)
      const { count, atLeast } = await unfinishedTasks(ctx, i.id)
      let where = 'to the backlog'
      if (i.moveToSprintId) {
        if (i.moveToSprintId === i.id) throw new ToolInputError('moveToSprintId must be another sprint.')
        const target = unwrap(await ctx.kanvaro.get(apiPath('sprints', i.moveToSprintId))) as Item
        // Kanvaro checks only the organisation here (F26): keep tasks in their project.
        if (projectOf(target) !== project) throw new ToolInputError('moveToSprintId must be a sprint of the same project.')
        if (['completed', 'cancelled'].includes(str(target.status))) throw new ToolInputError('moveToSprintId must be a sprint that is not completed or cancelled.')
        where = `to sprint "${str(target.name)}"`
      }
      const tasks = count ? ` Its ${atLeast ? 'at least ' : ''}${plural(count, 'unfinished task')} move ${where}.` : ' All its tasks are finished.'
      return { summary: `Complete ${describe_(sprint)} (${status} → completed).${tasks} This cannot be undone.`, body: i.moveToSprintId ? { targetSprintId: i.moveToSprintId } : {} }
    }
    case 'finish_planning': {
      // Not asking the user to confirm what Kanvaro would refuse: read the checklist first.
      const r = unwrap(await ctx.kanvaro.get(apiPath('sprints', i.id, 'planning-session', 'checklist'))) as { checklist?: { items?: Item[] } }
      const items = Array.isArray(r.checklist?.items) ? r.checklist.items : []
      const failing = (kind: string) => items.filter(c => c.kind === kind && c.passed === false)
      const blocking = failing('mandatory')
      if (blocking.length) throw new ToolInputError(`Planning cannot finish yet: ${blocking.map(c => `${str(c.checkId)} ${str(c.message)}`).join(' ')}`)
      const accepted = new Set(i.acknowledgedCheckIds ?? [])
      const open = failing('advisory').filter(c => !accepted.has(str(c.checkId)))
      if (open.length) throw new ToolInputError(`Accept these advisory warnings first (acknowledgedCheckIds): ${open.map(c => `${str(c.checkId)} ${str(c.message)}`).join(' ')}`)
      return {
        summary: `Finish planning for ${describe_(sprint)}: it becomes Planned, its task estimates are frozen, and its stand-up schedule is generated.${i.acknowledgedCheckIds?.length ? ` You accept the advisory checks ${i.acknowledgedCheckIds.join(', ')}.` : ''}`,
        body: i.acknowledgedCheckIds ? { acknowledgedCheckIds: i.acknowledgedCheckIds } : {},
      }
    }
    case 'waive_planning':
      return {
        summary: `Waive the planning checks ${i.waivedCheckIds!.join(', ')} for ${describe_(sprint)}${i.expiresOn ? ` until ${i.expiresOn}` : ''}, because: "${i.justification!}". The waiver is recorded with your name.`,
        body: { waivedCheckIds: i.waivedCheckIds, justification: i.justification, ...(i.expiresOn ? { expiresAt: i.expiresOn } : {}) },
      }
    case 'remove_waiver':
      return { summary: `Remove the planning waiver from ${describe_(sprint)}; its waived checks apply again.` }
    case 'generate_standups':
      return { summary: `Generate the stand-up schedule for ${describe_(sprint)} (${status}${day(sprint.startDate) ? `, ${day(sprint.startDate)} to ${day(sprint.endDate)}` : ''}).`, body: {} }
  }
}

const sprintLifecycle = defineTool({
  name: 'sprint_lifecycle',
  title: 'Start, complete or plan a sprint',
  description: descriptionOf('sprint_lifecycle'),
  kind: 'critical',
  input: {
    id: kanvaroId().describe('The sprint.'),
    action: z.enum(Object.keys(ACTIONS) as [Action, ...Action[]]),
    moveToSprintId: kanvaroId().optional().describe('complete: move unfinished tasks to this sprint of the same project (default: the backlog).'),
    acknowledgedCheckIds: z.array(z.string().regex(CHECK_ID, 'must be a planning check id like PA-2')).max(50).optional().describe('finish_planning: advisory checks you accept.'),
    waivedCheckIds: z.array(z.string().regex(CHECK_ID, 'must be a planning check id like PC-3')).min(1).max(50).optional().describe('waive_planning: the blocking checks to waive.'),
    justification: z.string().trim().min(30, 'Kanvaro needs at least 30 characters explaining the waiver').max(1000).optional().describe('waive_planning: why (at least 30 characters).'),
    expiresOn: date().optional().describe('waive_planning: when the waiver ends.'),
  },
  filter: { data: true },
  target: i => `sprint:${i.id}`,
  preview: async (i, ctx) => (await plan(i, ctx)).summary,
  run: async (i, ctx) => {
    const { body } = await plan(i, ctx) // again, just before changing anything
    const a = ACTIONS[i.action]
    const path = apiPath('sprints', i.id, ...a.path.split('/'))
    const r = a.method === 'DELETE' ? await ctx.kanvaro.delete(path) : await ctx.kanvaro.post(path, { body: body ?? {} })
    return { data: unwrap(r) }
  },
})

// --- C5 poker_reveal --------------------------------------------------------------------------

/**
 * Catalogue row C5. The facilitator of a poker session reveals the votes on a task, sets its
 * estimate (which becomes the task's original estimate), or starts a new round. Kanvaro allows
 * only the facilitator, with `sprint:update`; the server checks the facilitator, the session
 * and the task first, so the user is never asked to confirm what Kanvaro would refuse.
 */
const POKER_ACTIONS = { reveal: [], finalize: ['finalValue'], revote: [] } as const
type PokerAction = keyof typeof POKER_ACTIONS

interface PokerInput { sessionId: string; taskId: string; action: PokerAction; finalValue?: number }

async function pokerPlan(i: PokerInput, ctx: ToolContext): Promise<string> {
  const fields = [...POKER_ACTIONS[i.action]]
  actionFields(i as unknown as Record<string, unknown>, ['sessionId', 'taskId', ...fields], fields)
  const r = unwrap(await ctx.kanvaro.get(apiPath('poker-sessions', i.sessionId))) as { session?: Item }
  const s = r.session ?? {}
  if (str(s.status) !== 'open') throw new ToolInputError('This poker session is closed.')
  if (str(s.facilitator) !== ctx.userId) throw new ToolInputError('Only the facilitator of this poker session can reveal votes or set estimates.')
  const entry = (Array.isArray(s.queue) ? (s.queue as Item[]) : []).find(q => str(q.task) === i.taskId)
  if (!entry) throw new ToolInputError('That task is not in this poker session.')
  if (str(entry.status) === 'estimated') throw new ToolInputError('That task has already been estimated in this session.')
  const task = `task ${[str(entry.displayId), `"${str(entry.title) || 'untitled'}"`].filter(Boolean).join(' ')}`
  switch (i.action) {
    case 'reveal': {
      const p = s.progress as { voted?: unknown; expected?: unknown } | undefined
      const count = str(s.currentTask) === i.taskId && typeof p?.voted === 'number' ? ` (${p.voted} of ${str(p.expected)} voted)` : ''
      return `Reveal the votes on ${task}${count}. Everyone in the session sees them${s.hideVoterIdentity === true ? ', without names' : ', with names'}, and voting on it stops.`
    }
    case 'finalize': {
      const unit = str(s.estimationUnit) === 'hours' ? 'hours' : 'story points'
      return `Set the estimate of ${task} to ${i.finalValue!} ${unit} from this poker round. It becomes the task's original estimate.`
    }
    case 'revote':
      if (s.allowRevote === false) throw new ToolInputError('This poker session does not allow revotes.')
      return `Start a new round of voting on ${task}; this round's votes are set aside.`
  }
}

const pokerReveal = defineTool({
  name: 'poker_reveal',
  title: 'Reveal poker votes or set the estimate',
  description: descriptionOf('poker_reveal'),
  kind: 'critical',
  input: {
    sessionId: kanvaroId().describe('The poker session (poker_get).'),
    taskId: kanvaroId(),
    action: z.enum(['reveal', 'finalize', 'revote']),
    finalValue: z.number().gt(0).max(1000).optional().describe('finalize: the agreed estimate, in the session\'s unit.'),
  },
  filter: { data: true },
  target: i => `poker:${i.sessionId}/task:${i.taskId}`,
  preview: pokerPlan,
  run: async (i, ctx) => {
    await pokerPlan(i, ctx) // again, just before changing anything
    const base = apiPath('poker-sessions', i.sessionId, 'tasks', i.taskId)
    const r = i.action === 'reveal'
      ? await ctx.kanvaro.post(`${base}/reveal`, { body: {} })
      : await ctx.kanvaro.post(`${base}/finalize`, { body: i.action === 'revote' ? { revote: true } : { finalValue: i.finalValue } })
    return { data: unwrap(r) }
  },
})

// --- C4 standup_lifecycle -----------------------------------------------------------------------

/**
 * Catalogue row C4. Kanvaro's stand-up routes check the permission for the stand-up's project
 * (and project access) themselves; the server reads the stand-up as the user first (so one they
 * can't see is "not found"), sends the stand-up version where Kanvaro wants it, and checks the
 * minimum reason lengths so the user isn't asked to confirm what Kanvaro would refuse.
 * Not offered separately: building the carry-forward set and posting variance (completing a
 * stand-up does both).
 */
const MIN_REASON = 20
const reason = (what: string) => z.string().trim().min(MIN_REASON, `Kanvaro needs at least ${MIN_REASON} characters for ${what}`).max(2000)

const OVERRIDE_REASONS = {
  under_allocation: ['no_work_available', 'blocked_capacity', 'skills_mismatch', 'awaiting_dependency', 'training_or_ceremony', 'support_rota', 'part_day_unrecorded', 'onboarding', 'deliberate_buffer', 'other'],
  over_allocation: ['member_agreed_overtime', 'estimates_conservative', 'catching_up_debt', 'critical_deadline', 'task_will_split', 'other'],
  skip_reestimate: ['owner_unavailable', 'needs_investigation', 'awaiting_dependency', 'will_split_task', 'other'],
  duplicate_allocation: ['deliberate_pairing', 'handover_in_progress', 'review_or_qa', 'other'],
  complete_with_absent_facilitator_role: ['no_work_available', 'blocked_capacity', 'skills_mismatch', 'awaiting_dependency', 'training_or_ceremony', 'support_rota', 'part_day_unrecorded', 'onboarding', 'deliberate_buffer', 'other'],
} as const
type OverrideType = keyof typeof OVERRIDE_REASONS
/** The completion check each override type covers (Kanvaro's OVERRIDE_TABLE). */
const OVERRIDE_CHECK: Record<string, string | undefined> = { under_allocation: 'CC-1', over_allocation: 'CC-6', skip_reestimate: 'CC-3', duplicate_allocation: 'CC-10' }

const STANDUP_ACTIONS = {
  start: { fields: [], required: [], versioned: true, path: ['start'] },
  complete: { fields: ['notes'], required: [], versioned: true, path: ['complete'] },
  reopen: { fields: ['reason'], required: ['reason'], versioned: true, path: ['reopen'] },
  backfill: { fields: ['notes', 'attendance', 'acknowledgedChecks'], required: [], versioned: false, path: ['backfill'] },
  override: { fields: ['overrideType', 'reasonCode', 'justification', 'memberIds', 'taskIds', 'gapMinutes', 'memberAcknowledged'], required: ['overrideType', 'reasonCode', 'justification'], versioned: false, path: ['overrides'] },
  write_off_debt: { fields: ['memberId', 'minutes', 'reason'], required: ['memberId', 'minutes', 'reason'], versioned: true, path: ['debt'] },
  resolve_carry_forward: { fields: ['itemId', 'resolution', 'comment'], required: ['itemId', 'resolution'], versioned: false, path: [] },
  sprint_close_task: { fields: ['taskId', 'disposition', 'note'], required: ['taskId', 'disposition'], versioned: true, path: [] },
} as const
type StandupAction = keyof typeof STANDUP_ACTIONS

interface StandupInput {
  id: string
  action: StandupAction
  notes?: string
  reason?: string
  attendance?: { memberId: string; state: string; partialMinutes?: number }[]
  acknowledgedChecks?: { checkId: string; justification: string; memberAcknowledged?: boolean }[]
  overrideType?: OverrideType
  reasonCode?: string
  justification?: string
  memberIds?: string[]
  taskIds?: string[]
  gapMinutes?: number
  memberAcknowledged?: boolean
  memberId?: string
  minutes?: number
  itemId?: string
  resolution?: string
  comment?: string
  taskId?: string
  disposition?: string
  note?: string
}

const me_ = (id: string | undefined, ctx: ToolContext) => (id === 'me' ? ctx.userId : id)

/** Checks the input, reads the stand-up as the user, and says what will happen. */
async function standupPlan(i: StandupInput, ctx: ToolContext): Promise<{ summary: string; version: number; path: string; method: 'POST' | 'PATCH'; body: Record<string, unknown> }> {
  const a = STANDUP_ACTIONS[i.action]
  actionFields(i as unknown as Record<string, unknown>, [...a.fields], [...a.required])
  const r = unwrap(await ctx.kanvaro.get(apiPath('standups', i.id))) as { standup?: Item }
  const s = r.standup ?? {}
  const version = typeof s.version === 'number' ? s.version : 0
  const status = str(s.status) || 'unknown status'
  const dayNo = typeof s.displayedDayNumber === 'number' || typeof s.sprintDayNumber === 'number' ? `, day ${str(s.displayedDayNumber ?? s.sprintDayNumber)}${s.totalSprintDays ? ` of ${str(s.totalSprintDays)}` : ''}` : ''
  const which = `the stand-up of ${day(s.date) || 'unknown date'} (${status}${dayNo})`
  const at = (...rest: string[]) => apiPath('standups', i.id, ...rest)
  switch (i.action) {
    case 'start':
      return { summary: `Start ${which}. Allocations are locked for the day and the meeting is recorded as started.`, version, path: at('start'), method: 'POST', body: {} }
    case 'complete': {
      if (status === 'Missed') throw new ToolInputError('A missed stand-up cannot be completed directly; use backfill.')
      // Not asking the user to confirm what Kanvaro would refuse: read the completion checks first.
      const c = unwrap(await ctx.kanvaro.get(apiPath('standups', i.id, 'checks'))) as { canComplete?: unknown; blocking?: unknown; checks?: Item[]; overridesIssued?: Item[] }
      // Kanvaro lists issued overrides beside the checks rather than clearing them; a check with an
      // override of its type is left to Kanvaro's own completion to decide.
      const overridden = new Set((Array.isArray(c.overridesIssued) ? c.overridesIssued : []).map(o => OVERRIDE_CHECK[str(o.type)]).filter(Boolean))
      const blocking = new Set((Array.isArray(c.blocking) ? c.blocking.map(str) : []).filter(id => !overridden.has(id)))
      if (c.canComplete === false && blocking.size) {
        const failing = (Array.isArray(c.checks) ? c.checks : []).filter(x => blocking.has(str(x.checkId)))
        const list = failing.map(x => `${str(x.checkId)} ${str(x.message)}${x.overridable === true ? ' (can be overridden)' : ''}`).join(' ')
        throw new ToolInputError(`This stand-up cannot be completed yet: ${list || [...blocking].join(', ')}`)
      }
      return { summary: `Complete ${which}. Kanvaro posts the day's variance, carries unfinished work forward and writes the summary.`, version, path: at('complete'), method: 'POST', body: given({ notes: i.notes }) }
    }
    case 'reopen':
      if (status !== 'Completed') throw new ToolInputError(`Only a completed stand-up can be reopened; this one is ${status}.`)
      return { summary: `Reopen ${which}, because: "${i.reason!}". Its summary is withdrawn until it is completed again.`, version, path: at('reopen'), method: 'POST', body: { reason: i.reason } }
    case 'backfill': {
      const people = i.attendance?.length ? ` with attendance for ${i.attendance.length} ${i.attendance.length === 1 ? 'person' : 'people'}` : ''
      return {
        summary: `Backfill ${which}${people}: it is recorded as completed after the fact, and marked as backfilled.`,
        version, path: at('backfill'), method: 'POST',
        body: given({
          notes: i.notes,
          attendance: i.attendance?.map(e => given({ memberId: me_(e.memberId, ctx), state: e.state, minutes: e.partialMinutes })),
          acknowledgedChecks: i.acknowledgedChecks,
        }),
      }
    }
    case 'override': {
      const codes: readonly string[] = OVERRIDE_REASONS[i.overrideType!]
      if (!codes.includes(i.reasonCode!)) throw new ToolInputError(`For ${i.overrideType!}, reasonCode is one of: ${codes.join(', ')}.`)
      return {
        summary: `Override the ${i.overrideType!.replace(/_/g, ' ')} check on ${which} (${i.reasonCode!.replace(/_/g, ' ')}): "${i.justification!}". The override is recorded with your name and shown to admins.`,
        version, path: at('overrides'), method: 'POST',
        body: given({ type: i.overrideType, reasonCode: i.reasonCode, justification: i.justification, affectedMemberIds: i.memberIds?.map(m => me_(m, ctx)), affectedTaskIds: i.taskIds, gapMinutes: i.gapMinutes, memberAcknowledged: i.memberAcknowledged }),
      }
    }
    case 'write_off_debt':
      return { summary: `Write off ${i.minutes!} minutes of estimate debt for ${i.memberId === 'me' ? 'you' : 'one team member'} in this sprint, from ${which}, because: "${i.reason!}". This cannot be undone.`, version, path: at('debt'), method: 'POST', body: { memberId: me_(i.memberId, ctx), minutes: i.minutes, reason: i.reason } }
    case 'resolve_carry_forward':
      return { summary: `Resolve a carried-forward item as ${i.resolution!.replace(/_/g, ' ')}${i.comment ? `: "${i.comment}"` : ''}, from ${which}.`, version, path: apiPath('carry-forward', i.itemId!, 'resolve'), method: 'POST', body: given({ resolutionType: i.resolution, comment: i.comment, standupId: i.id }) }
    case 'sprint_close_task': {
      const task = unwrap(await ctx.kanvaro.get(apiPath('tasks', i.taskId!))) as Item
      const what = { finish_today: 'finish it today', descope: 'take it out of scope', move_to_next_sprint: 'move it to the next sprint', split_and_move_remainder: 'split it and move the rest to the next sprint' }[i.disposition!] ?? i.disposition!
      return { summary: `At sprint close (${which}), for task ${[str(task.displayId), `"${str(task.title)}"`].filter(Boolean).join(' ')}: ${what}.`, version, path: at('sprint-close', 'tasks', i.taskId!), method: 'PATCH', body: given({ type: i.disposition, note: i.note }) }
    }
  }
}

const standupLifecycle = defineTool({
  name: 'standup_lifecycle',
  title: 'Run a stand-up',
  description: descriptionOf('standup_lifecycle'),
  kind: 'critical',
  input: {
    id: kanvaroId().describe('The stand-up.'),
    action: z.enum(Object.keys(STANDUP_ACTIONS) as [StandupAction, ...StandupAction[]]),
    notes: z.string().trim().min(1).max(5000).optional().describe('complete, backfill: meeting notes.'),
    reason: reason('the reason').optional().describe('reopen, write_off_debt: why (at least 20 characters).'),
    attendance: z.array(z.object({
      memberId: personId(),
      state: z.enum(['present', 'absent_planned', 'absent_unplanned', 'partial']),
      partialMinutes: z.number().int().min(1).max(1440).optional(),
    }).strict()).max(100).optional().describe('backfill: who attended.'),
    acknowledgedChecks: z.array(z.object({
      checkId: z.string().regex(/^CC-\d+$/, 'must be a completion check id like CC-1'),
      justification: reason('a justification'),
      memberAcknowledged: z.boolean().optional(),
    }).strict()).max(20).optional().describe('backfill: completion checks you accept, each with a justification.'),
    overrideType: z.enum(Object.keys(OVERRIDE_REASONS) as [OverrideType, ...OverrideType[]]).optional(),
    reasonCode: z.string().regex(/^[a-z_]{2,40}$/).optional().describe('override: a reason code for its type.'),
    justification: reason('a justification').optional().describe('override: what actually happened (at least 20 characters).'),
    memberIds: z.array(personId()).max(50).optional().describe('override: the people it concerns.'),
    taskIds: z.array(kanvaroId()).max(50).optional().describe('override: the tasks it concerns.'),
    gapMinutes: z.number().int().min(0).max(10_000).optional(),
    memberAcknowledged: z.boolean().optional().describe('override over_allocation: the member agreed to the overtime.'),
    memberId: personId().optional().describe('write_off_debt: whose debt.'),
    minutes: z.number().int().min(1).max(100_000).optional(),
    itemId: kanvaroId().optional().describe('resolve_carry_forward: the carried-forward item.'),
    resolution: z.enum(['done', 'reassigned', 'descoped', 'sprint_end_moved', 'sprint_end_descoped', 'sprint_end_closed', 'acknowledged', 'other']).optional(),
    comment: z.string().trim().min(1).max(2000).optional(),
    taskId: kanvaroId().optional().describe('sprint_close_task: the task.'),
    disposition: z.enum(['finish_today', 'descope', 'move_to_next_sprint', 'split_and_move_remainder']).optional(),
    note: z.string().trim().min(1).max(2000).optional(),
  },
  filter: { data: true },
  target: i => `standup:${i.id}`,
  preview: async (i, ctx) => (await standupPlan(i, ctx)).summary,
  run: async (i, ctx) => {
    const p = await standupPlan(i, ctx) // again, just before changing anything, with the current version
    const opts = { body: p.body, ...(STANDUP_ACTIONS[i.action].versioned ? { standupVersion: p.version } : {}) }
    const r = p.method === 'PATCH' ? await ctx.kanvaro.patch(p.path, opts) : await ctx.kanvaro.post(p.path, opts)
    return { data: unwrap(r) }
  },
})

export const criticalCeremonyTools: readonly Tool[] = [sprintLifecycle, pokerReveal, standupLifecycle]
