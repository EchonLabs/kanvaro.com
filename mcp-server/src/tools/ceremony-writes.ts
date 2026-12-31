/**
 * Everyday write tools, group B (task 5a): project setup, sprint planning, sprint events,
 * stand-ups and planning poker. Catalogue rows W3, W12–W15 (0.6).
 *
 * Security, on top of the group A rules (each action sends only its own fields, built here):
 * - Where Kanvaro checks too little, the server checks first with Kanvaro's own permission
 *   list (`requireAccess`): project statuses check no permission at all, versions only
 *   membership, sprint events only a "view" permission the team member role holds for every
 *   project (finding F18). Sprint changes also first read the sprint as the user.
 * - Sprint events are changed only through PUT (named fields); Kanvaro's PATCH saves any key
 *   it is sent, including project, sprint and facilitator (F18).
 * - Stand-up changes for yourself only where Kanvaro allows "on behalf of": `yesterday` never
 *   sends `onBehalfOf` (decision D11, same rule as time logging).
 * - Not offered: recurrence, attachments and notification settings on events; reordering
 *   categories; top-ups after a stand-up is completed; reassigning a member's work. Starting,
 *   completing or finishing anything (sprint, planning, stand-up, poker reveal) is wave 3.
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { actionFields, date, given, kanvaroId, label, needsChange, personId, resolvePerson, saved, text, unwrap } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'
import { projectOf, requireAccess, sprintProject } from './access.js'
import { SPRINT_EVENT } from './ceremonies.js'

/** Kanvaro permission names the server checks itself (see access.ts). */
const PERM = {
  projectUpdate: 'project:update',
  standupConfigure: 'standup:configure',
  sprintUpdate: 'sprint:update',
  taskAssign: 'task:assign',
  sprintEvent: 'sprint_event:view',
} as const

const people = (max: number) => z.array(personId()).max(max)
const minutes = (max: number) => z.number().int().min(0).max(max)
const me = (ids: readonly string[] | undefined, ctx: ToolContext) => ids?.map(id => resolvePerson(id, ctx)!)

// --- W3 project_setup ---------------------------------------------------------------------

const SETUP = {
  add_status: { fields: ['title', 'color'], required: ['title'], permission: PERM.projectUpdate },
  add_category: { fields: ['title'], required: ['title'], permission: PERM.projectUpdate },
  rename_category: { fields: ['key', 'title'], required: ['key', 'title'], permission: PERM.projectUpdate },
  add_version: { fields: ['name', 'version', 'description', 'releaseDate', 'isReleased'], required: ['name', 'version'], permission: PERM.projectUpdate },
  update_version: { fields: ['versionId', 'name', 'version', 'description', 'releaseDate', 'isReleased'], required: ['versionId'], permission: PERM.projectUpdate },
  add_calendar_override: { fields: ['date', 'name', 'effect', 'partialHours', 'recurringAnnually', 'memberIds'], required: ['date', 'name', 'effect'], permission: PERM.standupConfigure },
} as const

const projectSetup = defineTool({
  name: 'project_setup',
  title: 'Set up a project',
  description: descriptionOf('project_setup'),
  kind: 'write',
  input: {
    id: kanvaroId().describe('The project.'),
    action: z.enum(Object.keys(SETUP) as [keyof typeof SETUP, ...(keyof typeof SETUP)[]]),
    title: text(50).optional().describe('add_status, add_category, rename_category: the name.'),
    color: z.string().regex(/^#[0-9a-f]{6}$/i, 'must be a colour like #3b82f6').optional().describe('add_status.'),
    key: z.string().regex(/^[a-z0-9_-]{1,60}$/, 'must be a category key').optional().describe('rename_category: the category key (project_get include task_categories).'),
    versionId: kanvaroId().optional().describe('update_version.'),
    name: text(100).optional().describe('add_version, update_version, add_calendar_override.'),
    version: text(40).optional().describe('add_version, update_version: e.g. 2.1.0.'),
    description: text(2000).optional(),
    releaseDate: date().optional(),
    isReleased: z.boolean().optional(),
    date: date().optional().describe('add_calendar_override: the day.'),
    effect: z.enum(['non_working', 'observed_as_working']).optional(),
    partialHours: z.number().min(0.25).max(24).optional().describe('add_calendar_override: a partial day, with the hours worked.'),
    recurringAnnually: z.boolean().optional(),
    memberIds: people(100).optional().describe('add_calendar_override: only these people (user ids or "me"); leave out for everyone.'),
  },
  filter: { data: true },
  target: i => `project:${i.id}`,
  run: async (i, ctx) => {
    const a = SETUP[i.action]
    actionFields(i, a.fields, a.required)
    await requireAccess(ctx, i.id, a.permission)
    const p = (...rest: string[]) => apiPath('projects', i.id, ...rest)
    const version = { name: i.name, version: i.version, description: i.description, releaseDate: i.releaseDate, isReleased: i.isReleased }
    switch (i.action) {
      case 'add_status':
        return saved(await ctx.kanvaro.post(p('statuses'), { body: given({ title: i.title, color: i.color }) }))
      case 'add_category':
        return saved(await ctx.kanvaro.post(p('task-categories'), { body: { title: i.title } }))
      case 'rename_category':
        return saved(await ctx.kanvaro.patch(p('task-categories'), { body: { key: i.key, title: i.title } }))
      case 'add_version':
        return saved(await ctx.kanvaro.post(p('versions'), { body: given(version) }))
      case 'update_version':
        return saved(await ctx.kanvaro.put(p('versions', i.versionId!), { body: needsChange(version) }))
      case 'add_calendar_override':
        return saved(await ctx.kanvaro.post(p('working-calendar', 'overrides'), {
          body: given({
            date: i.date, name: i.name, effect: i.effect,
            isPartialDay: i.partialHours === undefined ? undefined : true, hoursIfPartial: i.partialHours,
            recurringAnnually: i.recurringAnnually, appliesToMemberIds: me(i.memberIds, ctx),
          }),
        }))
    }
  },
})

// --- W12 sprint_planning ------------------------------------------------------------------

const PLANNING = {
  open: { fields: ['facilitatorId', 'participantIds'], required: [] },
  update: { fields: ['sprintGoal', 'notes', 'participantIds', 'acknowledgedCheckIds'], required: [] },
  assign: { fields: ['assignments', 'addToSprintTeam'], required: ['assignments'] },
} as const

const sprintPlanning = defineTool({
  name: 'sprint_planning',
  title: 'Plan a sprint',
  description: descriptionOf('sprint_planning'),
  kind: 'write',
  input: {
    id: kanvaroId().describe('The sprint.'),
    action: z.enum(['open', 'update', 'assign']),
    facilitatorId: personId().optional().describe('open: who runs planning (default you).'),
    participantIds: people(50).optional().describe('open, update: who takes part (user ids or "me").'),
    sprintGoal: text(500).optional(),
    notes: text(5000).optional(),
    acknowledgedCheckIds: z.array(z.string().regex(/^PA-\d+$/, 'must be an advisory check id like PA-3')).max(50).optional()
      .describe('update: advisory checklist items you accept (sprint_get include planning_checklist).'),
    assignments: z.array(z.object({
      taskId: kanvaroId(),
      assigneeId: personId().nullable().describe('A user id, "me", or null to unassign.'),
    }).strict()).min(1).max(100).optional().describe('assign: one owner per task.'),
    addToSprintTeam: z.boolean().optional().describe('assign: add assignees who are on the project but not the sprint team.'),
  },
  filter: { data: true },
  target: i => `sprint:${i.id}`,
  run: async (i, ctx) => {
    const a = PLANNING[i.action]
    actionFields(i, a.fields, a.required)
    const project = await sprintProject(ctx, i.id)
    const path = apiPath('sprints', i.id, 'planning-session')
    if (i.action === 'open') {
      await requireAccess(ctx, project, PERM.sprintUpdate)
      return saved(await ctx.kanvaro.post(path, { body: given({ facilitatorId: resolvePerson(i.facilitatorId, ctx), participantIds: me(i.participantIds, ctx) }) }))
    }
    if (i.action === 'update') {
      const body = needsChange({ sprintGoal: i.sprintGoal, notes: i.notes, participantIds: me(i.participantIds, ctx), acknowledgedCheckIds: i.acknowledgedCheckIds })
      await requireAccess(ctx, project, PERM.sprintUpdate)
      return saved(await ctx.kanvaro.patch(path, { body }))
    }
    await requireAccess(ctx, project, PERM.sprintUpdate, PERM.taskAssign)
    const assignments = i.assignments!.map(x => ({ taskId: x.taskId, assigneeId: x.assigneeId === null ? null : resolvePerson(x.assigneeId, ctx) }))
    return saved(await ctx.kanvaro.post(apiPath('sprints', i.id, 'planning-session', 'assignments'), { body: given({ assignments, addToSprintTeam: i.addToSprintTeam }) }))
  },
})

// --- W13 sprint_event_save ----------------------------------------------------------------

const EVENT_CREATE = ['projectId', 'sprintId', 'eventType', 'title', 'description', 'scheduledDate', 'startTime', 'endTime', 'duration', 'location', 'meetingLink', 'attendeeIds']
const EVENT_UPDATE = ['title', 'description', 'scheduledDate', 'startTime', 'endTime', 'actualDate', 'duration', 'location', 'meetingLink', 'attendeeIds', 'status', 'outcomes']
const time = () => z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time as HH:mm')

const sprintEventSave = defineTool({
  name: 'sprint_event_save',
  title: 'Create or update a sprint event',
  description: descriptionOf('sprint_event_save'),
  kind: 'write',
  input: {
    id: kanvaroId().optional().describe('Update this event. Leave out to create one.'),
    projectId: kanvaroId().optional().describe('To create.'),
    sprintId: kanvaroId().optional().describe('To create: a sprint of that project.'),
    eventType: z.enum(['planning', 'review', 'retrospective', 'daily_standup', 'demo', 'other']).optional().describe('To create.'),
    title: text(200).optional(),
    description: text(5000).optional(),
    scheduledDate: date().optional(),
    startTime: time().optional(),
    endTime: time().optional(),
    duration: z.number().int().min(15).max(480).optional().describe('Minutes, 15–480.'),
    location: text(200).optional(),
    meetingLink: z.string().url().max(500).refine(u => u.startsWith('https://'), 'must be an https:// link').optional(),
    attendeeIds: people(100).optional().describe('User ids or "me". You are always added.'),
    status: z.enum(['scheduled', 'in_progress', 'completed', 'cancelled']).optional().describe('Update only.'),
    actualDate: date().optional().describe('Update only: when it really happened.'),
    outcomes: z.object({
      decisions: z.array(text(500)).max(50).optional(),
      notes: text(10_000).optional(),
      actionItems: z.array(z.object({
        description: text(500),
        assigneeId: personId(),
        dueDate: date(),
        status: z.enum(['pending', 'in_progress', 'completed']).optional(),
      }).strict()).max(50).optional(),
    }).strict().optional().describe('Update only: what the event decided.'),
  },
  filter: SPRINT_EVENT,
  target: i => (i.id ? `sprint_event:${i.id}` : i.projectId ? `project:${i.projectId}` : undefined),
  run: async (i, ctx) => {
    if (i.startTime && i.endTime && i.startTime >= i.endTime) throw new ToolInputError('startTime must be before endTime.')
    const common = {
      title: i.title, description: i.description, scheduledDate: i.scheduledDate, startTime: i.startTime, endTime: i.endTime,
      duration: i.duration, location: i.location, meetingLink: i.meetingLink, attendees: me(i.attendeeIds, ctx),
    }
    if (!i.id) {
      actionFields({ ...i, action: 'create' }, EVENT_CREATE, ['projectId', 'sprintId', 'eventType', 'title', 'scheduledDate', 'duration'])
      await requireAccess(ctx, i.projectId!, PERM.sprintEvent)
      return ctx.kanvaro.post('/api/sprint-events', { body: given({ ...common, projectId: i.projectId, sprintId: i.sprintId, eventType: i.eventType }) })
    }
    actionFields({ ...i, action: 'update' }, EVENT_UPDATE)
    // Reading it first: someone who can't see the event (or its project) gets "not found".
    const path = apiPath('sprint-events', 'view-sprint-event', i.id)
    const event = await ctx.kanvaro.get(path)
    await requireAccess(ctx, projectOf(event), PERM.sprintEvent)
    // Kanvaro replaces the whole outcomes object, so the parts not given are sent back as they are.
    const outcomes = i.outcomes && keptOutcomes((unwrap(event) as Item | undefined)?.outcomes, {
      decisions: i.outcomes.decisions, notes: i.outcomes.notes,
      actionItems: i.outcomes.actionItems?.map(a => given({ description: a.description, assignedTo: resolvePerson(a.assigneeId, ctx), dueDate: a.dueDate, status: a.status })),
    })
    const body = needsChange({ ...common, status: i.status, actualDate: i.actualDate, outcomes })
    return ctx.kanvaro.put(path, { body })
  },
})

type Item = Record<string, unknown>
const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && '_id' in v ? String(v._id) : '')

/** The event's outcomes with the given parts laid over them; nothing given is cleared. */
function keptOutcomes(current: unknown, change: { decisions?: unknown; notes?: unknown; actionItems?: unknown }): Record<string, unknown> {
  const now = (current && typeof current === 'object' ? current : {}) as Item
  const items = Array.isArray(now.actionItems)
    ? (now.actionItems as Item[]).map(a => given({ description: a.description, assignedTo: idOf(a.assignedTo) || undefined, dueDate: a.dueDate, status: a.status }))
    : undefined
  return given({
    decisions: change.decisions ?? now.decisions, notes: change.notes ?? now.notes, actionItems: change.actionItems ?? items,
    velocity: now.velocity, capacity: now.capacity,
  })
}

// --- W14 standup_update -------------------------------------------------------------------

const STANDUP = {
  allocate: { fields: ['memberId', 'taskId', 'plannedMinutes', 'note', 'pairedDeliberately', 'selfSelect'], required: ['memberId', 'taskId'], versioned: true },
  update_allocation: { fields: ['allocationId', 'plannedMinutes', 'isBlocked', 'blockedNote', 'excludedFromCapacity', 'excludeReason', 'note', 'pairedDeliberately'], required: ['allocationId'], versioned: true },
  attendance: { fields: ['memberId', 'state', 'partialMinutes', 'reason', 'note'], required: ['memberId', 'state'], versioned: true },
  raise_blocker: { fields: ['taskId', 'description', 'blockerType', 'severity'], required: ['description', 'blockerType', 'severity'], versioned: false },
  update_blocker: { fields: ['blockerId', 'ownerId', 'targetResolutionDate', 'severity', 'blockerStatus', 'resolutionNote'], required: ['blockerId'], versioned: false },
  carry_forward_note: { fields: ['itemId', 'note'], required: ['itemId', 'note'], versioned: false },
  yesterday: { fields: ['taskIds', 'status', 'note', 'loggedMinutes'], required: ['taskIds'], versioned: true },
  revise_estimate: { fields: ['allocationId', 'remainingMinutes', 'revisionReason', 'detail', 'notStartedReason'], required: ['allocationId'], versioned: true },
} as const

const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const

const standupUpdate = defineTool({
  name: 'standup_update',
  title: 'Update a stand-up',
  description: descriptionOf('standup_update'),
  kind: 'write',
  input: {
    id: kanvaroId().describe('The stand-up.'),
    action: z.enum(Object.keys(STANDUP) as [keyof typeof STANDUP, ...(keyof typeof STANDUP)[]]),
    memberId: personId().optional().describe('allocate, attendance: user id or "me".'),
    taskId: kanvaroId().optional(),
    taskIds: z.array(kanvaroId()).min(1).max(50).optional().describe('yesterday: your tasks to update.'),
    allocationId: kanvaroId().optional(),
    blockerId: kanvaroId().optional(),
    itemId: kanvaroId().optional().describe('carry_forward_note: the carried-forward item.'),
    plannedMinutes: minutes(1440).optional(),
    partialMinutes: minutes(1440).optional().describe('attendance partial: minutes available today.'),
    loggedMinutes: minutes(1440).optional().describe('yesterday: minutes worked (one task only).'),
    remainingMinutes: minutes(100_000).optional().describe('revise_estimate: the new remaining estimate.'),
    state: z.enum(['present', 'absent_planned', 'absent_unplanned', 'partial']).optional(),
    status: label().optional().describe('yesterday: the tasks\' new status.'),
    blockerStatus: z.enum(['open', 'in_progress', 'resolved', 'wont_resolve']).optional(),
    blockerType: z.enum(['dependency', 'external_party', 'technical', 'resource', 'decision_needed', 'environment', 'other']).optional(),
    severity: z.enum(SEVERITIES).optional(),
    revisionReason: z.enum(['underestimated', 'scope_grew', 'unexpected_complexity', 'rework_required', 'blocked_time_lost', 'interrupted_by_other_work', 'dependency_late', 'other']).optional(),
    ownerId: personId().optional().describe('update_blocker: who resolves it.'),
    targetResolutionDate: date().optional(),
    description: text(2000).optional().describe('raise_blocker: what is blocked and why.'),
    note: text(2000).optional(),
    reason: text(500).optional().describe('attendance: why absent.'),
    detail: text(2000).optional(),
    notStartedReason: text(1000).optional().describe('revise_estimate: why planned work did not start (instead of a new estimate).'),
    resolutionNote: text(2000).optional().describe('update_blocker: needed (10+ characters) to resolve.'),
    blockedNote: text(1000).optional(),
    excludeReason: text(500).optional(),
    isBlocked: z.boolean().optional(),
    excludedFromCapacity: z.boolean().optional(),
    pairedDeliberately: z.boolean().optional(),
    selfSelect: z.boolean().optional(),
  },
  filter: { data: true },
  target: i => `standup:${i.id}`,
  run: async (i, ctx) => {
    const a = STANDUP[i.action]
    actionFields(i, a.fields, a.required)
    const s = (...rest: string[]) => apiPath('standups', i.id, ...rest)
    // Changes that Kanvaro checks against the stand-up's version carry the one just read.
    const version = a.versioned ? { standupVersion: await standupVersion(ctx, i.id) } : {}
    switch (i.action) {
      case 'allocate':
        return saved(await ctx.kanvaro.post(s('allocations'), { ...version, body: given({ memberId: resolvePerson(i.memberId, ctx), taskId: i.taskId, plannedMinutes: i.plannedMinutes, note: i.note, pairedDeliberately: i.pairedDeliberately, selfSelect: i.selfSelect }) }))
      case 'update_allocation':
        return saved(await ctx.kanvaro.patch(s('allocations', i.allocationId!), {
          ...version,
          body: needsChange({ plannedMinutes: i.plannedMinutes, isBlocked: i.isBlocked, blockedNote: i.blockedNote, excludedFromCapacity: i.excludedFromCapacity, excludeReason: i.excludeReason, note: i.note, pairedDeliberately: i.pairedDeliberately }),
        }))
      case 'attendance':
        if ((i.state === 'partial') !== (i.partialMinutes !== undefined)) throw new ToolInputError('partialMinutes goes with state partial, and only with it.')
        return saved(await ctx.kanvaro.patch(s('attendance'), { ...version, body: given({ memberId: resolvePerson(i.memberId, ctx), state: i.state, partialMinutes: i.partialMinutes, reason: i.reason, note: i.note }) }))
      case 'raise_blocker':
        return saved(await ctx.kanvaro.post(s('blockers'), { body: given({ taskId: i.taskId, description: i.description, blockerType: i.blockerType, severity: i.severity }) }))
      case 'update_blocker':
        return saved(await ctx.kanvaro.patch(s('blockers', i.blockerId!), {
          body: needsChange({ owner: resolvePerson(i.ownerId, ctx), targetResolutionDate: i.targetResolutionDate, severity: i.severity, status: i.blockerStatus, resolutionNote: i.resolutionNote }),
        }))
      case 'carry_forward_note':
        return saved(await ctx.kanvaro.post(apiPath('carry-forward', i.itemId!, 'note'), { body: { text: i.note, standupId: i.id } }))
      case 'yesterday':
        if (i.status === undefined && i.note === undefined && i.loggedMinutes === undefined) throw new ToolInputError('Give a status, note or loggedMinutes.')
        if (i.loggedMinutes !== undefined && i.taskIds!.length !== 1) throw new ToolInputError('loggedMinutes applies to one task.')
        // Never `onBehalfOf`: your own rows only (D11).
        return saved(await ctx.kanvaro.patch(s('yesterday'), { ...version, body: given({ taskIds: i.taskIds, status: i.status, note: i.note, loggedMinutes: i.loggedMinutes }) }))
      case 'revise_estimate': {
        const notStarted = i.notStartedReason !== undefined
        if (notStarted === (i.remainingMinutes !== undefined)) throw new ToolInputError('Give either remainingMinutes (with revisionReason) or notStartedReason.')
        if (!notStarted && !i.revisionReason) throw new ToolInputError('A new estimate needs a revisionReason.')
        const body = notStarted
          ? { notStartedReason: i.notStartedReason }
          : given({ newRemainingMinutes: i.remainingMinutes, reason: i.revisionReason, detail: i.detail })
        return saved(await ctx.kanvaro.post(s('variance', i.allocationId!), { ...version, body }))
      }
    }
  },
})

/** Reads the stand-up as the user (refused if they can't see it) and returns its version. */
export async function standupVersion(ctx: ToolContext, id: string): Promise<number> {
  const body = await ctx.kanvaro.get<{ data?: { standup?: { version?: unknown } } }>(apiPath('standups', id))
  const v = body.data?.standup?.version ?? 0
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new ToolInputError('Kanvaro returned no stand-up version; reload and try again.')
  return v
}

// --- W15 poker ----------------------------------------------------------------------------

const POKER = {
  create: { fields: ['sprintId', 'taskIds', 'consensusRule', 'deckType', 'estimationUnit', 'reason', 'participantIds', 'hideVoterIdentity', 'allowRevote', 'autoRevealOnAllVoted', 'excludeFacilitator'], required: ['sprintId', 'taskIds'] },
  vote: { fields: ['sessionId', 'taskId', 'card'], required: ['sessionId', 'taskId', 'card'] },
} as const

const poker = defineTool({
  name: 'poker',
  title: 'Planning poker',
  description: descriptionOf('poker'),
  kind: 'write',
  input: {
    action: z.enum(['create', 'vote']),
    sprintId: kanvaroId().optional().describe('create.'),
    taskIds: z.array(kanvaroId()).min(1).max(50).optional().describe('create: tasks of that sprint to estimate.'),
    consensusRule: z.enum(['facilitator_decides', 'unanimous', 'median', 'highest']).optional(),
    deckType: z.enum(['fibonacci', 'hours']).optional(),
    estimationUnit: z.enum(['story_points', 'hours']).optional(),
    reason: text(500).optional().describe('create: needed once the sprint is past planning.'),
    participantIds: people(50).optional().describe('create: default the sprint team.'),
    hideVoterIdentity: z.boolean().optional(),
    allowRevote: z.boolean().optional(),
    autoRevealOnAllVoted: z.boolean().optional(),
    excludeFacilitator: z.boolean().optional(),
    sessionId: kanvaroId().optional().describe('vote: the session (poker_get).'),
    taskId: kanvaroId().optional().describe('vote.'),
    card: z.union([z.string().trim().min(1).max(10), z.number().min(0).max(1000)]).optional().describe('vote: a card of the session\'s deck, e.g. 5 or "?".'),
  },
  filter: { data: true },
  target: i => (i.action === 'vote' ? (i.sessionId ? `poker:${i.sessionId}` : undefined) : (i.sprintId ? `sprint:${i.sprintId}` : undefined)),
  run: async (i, ctx) => {
    const a = POKER[i.action]
    actionFields(i, a.fields, a.required)
    if (i.action === 'vote') {
      return saved(await ctx.kanvaro.post(apiPath('poker-sessions', i.sessionId!, 'tasks', i.taskId!, 'vote'), { body: { card: i.card } }))
    }
    await requireAccess(ctx, await sprintProject(ctx, i.sprintId!), PERM.sprintUpdate)
    return saved(await ctx.kanvaro.post(apiPath('sprints', i.sprintId!, 'poker-sessions'), {
      body: given({
        taskIds: i.taskIds, consensusRule: i.consensusRule, deckType: i.deckType, estimationUnit: i.estimationUnit, reason: i.reason,
        participantIds: me(i.participantIds, ctx), hideVoterIdentity: i.hideVoterIdentity, allowRevote: i.allowRevote,
        autoRevealOnAllVoted: i.autoRevealOnAllVoted, excludeFacilitator: i.excludeFacilitator,
      }),
    }))
  },
})

export const ceremonyWriteTools: readonly Tool[] = [projectSetup, sprintPlanning, sprintEventSave, standupUpdate, poker]
