/**
 * Critical write tools, group B (task 5b): who works on a project, and its settings.
 * Catalogue row C6, project_team:
 *   add_member      add someone to the team, optionally with a project role
 *   remove_member   take them off the team (and their project role)
 *   set_client      set or clear the project's client (who can then see it)
 *   set_settings    time tracking, manual time, expenses, approval of time
 *   set_capacity    a member's daily hours on this project (stand-ups)
 *
 * Every call needs the user's confirmation in the client (decision D5, define.ts). The project
 * (and the person) are read as the user first; the server checks project access and the
 * permission (`requireAccess`).
 *
 * Security: members are added and removed only through Kanvaro's team routes. Kanvaro's project
 * update also takes a whole `teamMembers` list (rates included) and a `budget` with just
 * `project:update`; a project manager without budget permission can set member rates that way
 * (finding F27). This tool never sends either. Rates and budgets are finance (C8). The project's
 * creator can't be removed (Kanvaro's rule, checked here first).
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { actionFields, date, given, kanvaroId, personId, resolvePerson, unwrap } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'
import { requireAccess } from './access.js'

type Item = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && '_id' in v ? String(v._id) : '')

const PROJECT_ROLES = ['project_manager', 'project_member', 'project_viewer', 'project_client', 'project_account_manager', 'project_qa_lead', 'project_tester'] as const
const ROLE_NOTE: Partial<Record<(typeof PROJECT_ROLES)[number], string>> = {
  project_manager: ' As project manager they can then manage the team, its settings and sprints.',
  project_account_manager: ' As account manager they can then see the project\'s finances.',
}
const SETTINGS = ['allowTimeTracking', 'allowManualTimeSubmission', 'allowExpenseTracking', 'requireApproval'] as const
const SETTING_TEXT: Record<(typeof SETTINGS)[number], [string, string]> = {
  allowTimeTracking: ['allow time tracking', 'stop time tracking (nobody can log time on it)'],
  allowManualTimeSubmission: ['allow manual time entries', 'stop manual time entries'],
  allowExpenseTracking: ['allow expenses', 'stop expenses'],
  requireApproval: ['require approval of logged time', 'stop requiring approval of logged time'],
}

const ACTIONS = {
  add_member: { fields: ['memberId', 'role'], required: ['memberId'], permission: 'project:manage_team' },
  remove_member: { fields: ['memberId'], required: ['memberId'], permission: 'project:manage_team' },
  set_client: { fields: ['clientId'], required: ['clientId'], permission: 'project:update' },
  set_settings: { fields: ['settings'], required: ['settings'], permission: 'project:update' },
  set_capacity: { fields: ['memberId', 'dailyHours', 'effectiveFrom'], required: ['memberId', 'dailyHours'], permission: 'standup:configure' },
} as const
type Action = keyof typeof ACTIONS

interface Input {
  id: string
  action: Action
  memberId?: string
  role?: (typeof PROJECT_ROLES)[number]
  clientId?: string | null
  settings?: Partial<Record<(typeof SETTINGS)[number], boolean>>
  dailyHours?: number
  effectiveFrom?: string
}

type Request = { method: 'POST' | 'PUT' | 'DELETE'; path: string; query?: Record<string, string>; body?: Record<string, unknown> }

/** A person's name, read as the user (someone they can't see is "not found"). */
async function personName(ctx: ToolContext, id: string): Promise<string> {
  const u = unwrap(await ctx.kanvaro.get(apiPath('users', id))) as Item
  return [str(u.firstName), str(u.lastName)].filter(Boolean).join(' ') || str(u.email) || 'this person'
}

const teamIds = (p: Item) => new Set((Array.isArray(p.teamMembers) ? (p.teamMembers as unknown[]) : []).map(m => idOf(m && typeof m === 'object' && 'memberId' in m ? m.memberId : m)))

/** Checks the input and access, reads the project (and person), and says what will happen. */
async function plan(i: Input, ctx: ToolContext): Promise<{ summary: string; request: Request }> {
  const a = ACTIONS[i.action]
  actionFields(i as unknown as Record<string, unknown>, [...a.fields], [...a.required])
  const project = unwrap(await ctx.kanvaro.get(apiPath('projects', i.id))) as Item
  await requireAccess(ctx, i.id, a.permission)
  const name = `"${str(project.name) || 'untitled'}"`
  const member = resolvePerson(i.memberId, ctx)
  switch (i.action) {
    case 'add_member': {
      if (teamIds(project).has(member!)) throw new ToolInputError('That person is already on the project team.')
      const who = await personName(ctx, member!)
      const as = i.role ? ` as ${i.role.replace(/^project_/, '').replace(/_/g, ' ')}` : ''
      return {
        summary: `Add ${who} to project ${name}'s team${as}. They can then see the project and its work.${(i.role && ROLE_NOTE[i.role]) ?? ''}`,
        request: { method: 'POST', path: apiPath('projects', i.id, 'team'), body: given({ memberId: member, role: i.role }) },
      }
    }
    case 'remove_member': {
      if (!teamIds(project).has(member!)) throw new ToolInputError('That person is not on the project team.')
      if (idOf(project.createdBy) === member) throw new ToolInputError('The project\'s creator cannot be removed from its team.')
      const who = await personName(ctx, member!)
      return {
        summary: `Remove ${who} from project ${name}'s team, with their project role. They lose access to the project; tasks assigned to them stay assigned.`,
        request: { method: 'DELETE', path: apiPath('projects', i.id, 'team'), query: { memberId: member! } },
      }
    }
    case 'set_client': {
      if (i.clientId === null) {
        return { summary: `Remove the client from project ${name}. They no longer see it as its client.`, request: { method: 'PUT', path: apiPath('projects', i.id), body: { clients: [] } } }
      }
      const who = await personName(ctx, i.clientId!)
      return { summary: `Make ${who} the client of project ${name}. A client can see the project.`, request: { method: 'PUT', path: apiPath('projects', i.id), body: { clients: [i.clientId] } } }
    }
    case 'set_settings': {
      const changes = SETTINGS.filter(k => i.settings![k] !== undefined)
      if (!changes.length) throw new ToolInputError('Give at least one setting to change.')
      const list = changes.map(k => SETTING_TEXT[k][i.settings![k] ? 0 : 1]).join(', ')
      return { summary: `For project ${name}: ${list}.`, request: { method: 'PUT', path: apiPath('projects', i.id), body: { settings: given(Object.fromEntries(changes.map(k => [k, i.settings![k]]))) } } }
    }
    case 'set_capacity': {
      // Kanvaro doesn't check the person is on the team.
      if (!teamIds(project).has(member!)) throw new ToolInputError('That person is not on the project team.')
      const who = await personName(ctx, member!)
      return {
        summary: `Set ${who}'s capacity on project ${name} to ${i.dailyHours!} hours a day${i.effectiveFrom ? ` from ${i.effectiveFrom}` : ' from today'}. Stand-up allocations and capacity checks use it.`,
        request: { method: 'PUT', path: apiPath('projects', i.id, 'member-capacity'), body: given({ memberId: member, dailyCapacityHours: i.dailyHours, effectiveFrom: i.effectiveFrom }) },
      }
    }
  }
}

const projectTeam = defineTool({
  name: 'project_team',
  title: 'Change a project\'s team or settings',
  description: descriptionOf('project_team'),
  kind: 'critical',
  input: {
    id: kanvaroId().describe('The project.'),
    action: z.enum(Object.keys(ACTIONS) as [Action, ...Action[]]),
    memberId: personId().optional().describe('add_member, remove_member, set_capacity: a user id, or "me".'),
    role: z.enum(PROJECT_ROLES).optional().describe('add_member: their role in this project.'),
    clientId: kanvaroId().nullable().optional().describe('set_client: the client user, or null to clear.'),
    settings: z.object({
      allowTimeTracking: z.boolean().optional(),
      allowManualTimeSubmission: z.boolean().optional(),
      allowExpenseTracking: z.boolean().optional(),
      requireApproval: z.boolean().optional().describe('Logged time needs approval.'),
    }).strict().optional(),
    dailyHours: z.number().min(0).max(24).optional().describe('set_capacity: hours a day on this project.'),
    effectiveFrom: date().optional().describe('set_capacity: from this day (default today).'),
  },
  filter: { data: true },
  target: i => `project:${i.id}`,
  preview: async (i, ctx) => (await plan(i, ctx)).summary,
  run: async (i, ctx) => {
    const { request: r } = await plan(i, ctx) // again, just before changing anything
    const res = r.method === 'POST' ? await ctx.kanvaro.post(r.path, { body: r.body })
      : r.method === 'PUT' ? await ctx.kanvaro.put(r.path, { body: r.body })
      : await ctx.kanvaro.delete(r.path, { query: r.query })
    return { data: unwrap(res) }
  },
})

// --- C7 project_config ------------------------------------------------------------------------

/**
 * Catalogue row C7: a project's stand-up settings, its points-to-hours factor, and its working
 * calendar. Kanvaro checks `standup:configure` for the project; so does the server.
 * - Stand-up settings: only listed fields, each type-checked (Kanvaro takes its listed fields
 *   but checks few values); the meeting link must be https. The factor is never changed here:
 *   Kanvaro would change it without reconverting existing estimates.
 * - Points to hours: through Kanvaro's migration, which reconverts the affected tasks; the
 *   summary is Kanvaro's own preview (how many tasks, how many hours).
 * - Working calendar: Kanvaro replaces the whole calendar on each update (left-out hours reset to
 *   8, holidays to none), so the server reads it and sends it back with only the change; the
 *   summary includes Kanvaro's preview of the stand-ups affected.
 */
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const dayNames = (ns: readonly number[]) => ns.slice().sort((a, b) => a - b).map(n => DAYS[n] ?? String(n)).join(', ')

/** Stand-up setting → label. The input name is Kanvaro's, except defaultFacilitatorId. */
const STANDUP_SETTINGS: Record<string, string> = {
  enabled: 'stand-ups on', standupLocalTime: 'start time', durationMinutes: 'length (minutes)', meetingUrl: 'meeting link',
  defaultFacilitatorId: 'default facilitator', overrunPolicy: 'overrun policy', readyLeadMinutes: 'ready (minutes before)',
  reminderLeadMinutes: 'reminder (minutes before)', reopenWindowHours: 'reopen window (hours)', backfillWindowWorkingDays: 'backfill window (working days)',
  carryForwardNoteThreshold: 'carry-forward note after (days)', carryForwardEscalationThreshold: 'carry-forward escalation after (days)',
  allowSelfSelect: 'members pick their own work', allowMemberPreEdit: 'members edit their row beforehand', carryDebtBetweenSprints: 'carry estimate debt between sprints',
  crossSprintCarryForward: 'carry work forward between sprints', blockedTasksConsumeCapacity: 'blocked tasks use capacity', requireOverAllocationAck: 'over-allocation needs the member\'s agreement',
  ceremoniesConsumeCapacity: 'ceremonies use capacity', estimationUnit: 'estimation unit', underToleranceHours: 'under-allocation tolerance (hours)', overToleranceHours: 'over-allocation tolerance (hours)',
}

const CONFIG = {
  standup_settings: ['standup'],
  points_to_hours: ['pointsToHours'],
  working_calendar: ['workingDays', 'hoursPerDay', 'timezone', 'holidaySetIds'],
} as const
type ConfigAction = keyof typeof CONFIG

interface ConfigInput {
  id: string
  action: ConfigAction
  standup?: Record<string, unknown>
  pointsToHours?: number
  workingDays?: (typeof DAYS)[number][]
  hoursPerDay?: number
  timezone?: string
  holidaySetIds?: string[]
}

const show = (v: unknown) => (v === undefined || v === null || v === '' ? 'not set' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : str(v))

async function configPlan(i: ConfigInput, ctx: ToolContext): Promise<{ summary: string; request: Request }> {
  const fields = [...CONFIG[i.action]]
  actionFields(i as unknown as Record<string, unknown>, fields, i.action === 'working_calendar' ? [] : fields)
  const project = unwrap(await ctx.kanvaro.get(apiPath('projects', i.id))) as Item
  await requireAccess(ctx, i.id, 'standup:configure')
  const name = `"${str(project.name) || 'untitled'}"`
  switch (i.action) {
    case 'standup_settings': {
      const wanted = given(i.standup!)
      if (!Object.keys(wanted).length) throw new ToolInputError('Give at least one setting to change.')
      if (typeof wanted.defaultFacilitatorId === 'string') {
        const facilitator = resolvePerson(wanted.defaultFacilitatorId, ctx)!
        if (!teamIds(project).has(facilitator)) throw new ToolInputError('The default facilitator must be on the project team.')
        wanted.defaultFacilitatorId = facilitator
      }
      const current = unwrap(await ctx.kanvaro.get(apiPath('projects', i.id, 'standup-settings'))) as Item
      const settings = (current.settings && typeof current.settings === 'object' ? current.settings : current) as Item
      const was = (k: string) => (k === 'defaultFacilitatorId' ? settings.defaultFacilitator : k.endsWith('ToleranceHours') ? settings[k] ?? (typeof settings[k.replace('Hours', 'Minutes')] === 'number' ? (settings[k.replace('Hours', 'Minutes')] as number) / 60 : undefined) : settings[k])
      const list = Object.entries(wanted).map(([k, v]) => `${STANDUP_SETTINGS[k] ?? k} ${show(was(k))} → ${show(v)}`).join('; ')
      const body = Object.fromEntries(Object.entries(wanted).map(([k, v]) => [k === 'defaultFacilitatorId' ? 'defaultFacilitator' : k, v]))
      return { summary: `Change project ${name}'s stand-up settings: ${list}.`, request: { method: 'PUT', path: apiPath('projects', i.id, 'standup-settings'), body } }
    }
    case 'points_to_hours': {
      const p = unwrap(await ctx.kanvaro.post(apiPath('projects', i.id, 'standup-settings', 'points-migration'), { body: { pointsToHours: i.pointsToHours } })) as { currentFactor?: unknown; affected?: Item[]; excluded?: Item[]; totalDeltaMinutes?: unknown }
      const affected = (p.affected ?? []).map(t => str(t.id)).filter(Boolean)
      const excluded = (p.excluded ?? []).length
      if (Number(p.currentFactor) === i.pointsToHours) throw new ToolInputError(`The factor is already ${String(i.pointsToHours)}.`)
      const delta = typeof p.totalDeltaMinutes === 'number' ? ` (${p.totalDeltaMinutes >= 0 ? '+' : ''}${Math.round(p.totalDeltaMinutes / 6) / 10} hours in all)` : ''
      const tasks = affected.length ? ` ${affected.length} task estimate${affected.length === 1 ? ' is' : 's are'} reconverted${delta}.` : ' No task estimates need reconverting.'
      const kept = excluded ? ` ${excluded} keep${excluded === 1 ? 's' : ''} ${excluded === 1 ? 'its' : 'their'} estimate (completed sprint or frozen).` : ''
      return {
        summary: `Change project ${name}'s points-to-hours factor from ${show(p.currentFactor)} to ${i.pointsToHours!}.${tasks}${kept}`,
        request: affected.length
          ? { method: 'PUT', path: apiPath('projects', i.id, 'standup-settings', 'points-migration'), body: { pointsToHours: i.pointsToHours, confirmedTaskIds: affected } }
          // Nothing to reconvert: Kanvaro's migration refuses an empty list, and the plain setting is then safe.
          : { method: 'PUT', path: apiPath('projects', i.id, 'standup-settings'), body: { pointsToHours: i.pointsToHours } },
      }
    }
    case 'working_calendar': {
      if (i.workingDays === undefined && i.hoursPerDay === undefined && i.timezone === undefined && i.holidaySetIds === undefined) throw new ToolInputError('Give at least one part of the calendar to change.')
      const r = unwrap(await ctx.kanvaro.get(apiPath('projects', i.id, 'working-calendar'))) as { calendar?: Item; availableHolidaySets?: Item[] }
      const cal = r.calendar ?? {}
      const before = {
        days: Array.isArray(cal.workingDaysOfWeek) ? (cal.workingDaysOfWeek as number[]) : [1, 2, 3, 4, 5],
        hours: typeof cal.standardHoursPerDay === 'number' ? cal.standardHoursPerDay : 8,
        timezone: str(cal.timezone) || 'UTC',
        holidays: Array.isArray(cal.subscribedHolidaySetIds) ? (cal.subscribedHolidaySetIds as unknown[]).map(str) : [],
      }
      const sets = new Map((r.availableHolidaySets ?? []).map(s => [str(s.id), str(s.name)]))
      const unknown = (i.holidaySetIds ?? []).filter(id => !sets.has(id))
      if (unknown.length) throw new ToolInputError(`Not a holiday set of this organisation: ${unknown.join(', ')} (project_get include working_calendar).`)
      const after = {
        days: i.workingDays ? [...new Set(i.workingDays.map(d => DAYS.indexOf(d)))].sort((a, b) => a - b) : before.days,
        hours: i.hoursPerDay ?? before.hours,
        timezone: i.timezone ?? before.timezone,
        holidays: i.holidaySetIds ?? before.holidays,
      }
      const changes: string[] = []
      const impacts: string[] = []
      const preview = async (change: Record<string, unknown>) => {
        const p = unwrap(await ctx.kanvaro.post(apiPath('projects', i.id, 'working-calendar', 'preview-impact'), { body: { change } })) as { summary?: unknown }
        if (str(p.summary)) impacts.push(str(p.summary))
      }
      if (dayNames(after.days) !== dayNames(before.days)) {
        changes.push(`working days ${dayNames(before.days)} → ${dayNames(after.days)}`)
        await preview({ kind: 'working_week', workingDaysOfWeek: after.days })
      }
      if (after.hours !== before.hours) changes.push(`hours a day ${before.hours} → ${after.hours}`)
      if (after.timezone !== before.timezone) changes.push(`timezone ${before.timezone} → ${after.timezone}`)
      if ([...after.holidays].sort().join() !== [...before.holidays].sort().join()) {
        const names = (ids: string[]) => ids.map(id => sets.get(id) ?? id).join(', ') || 'none'
        changes.push(`holiday sets ${names(before.holidays)} → ${names(after.holidays)}`)
        await preview({ kind: 'holiday_subscription', subscribedHolidaySetIds: after.holidays })
      }
      if (!changes.length) throw new ToolInputError('That is already the project\'s calendar.')
      return {
        summary: `Change project ${name}'s working calendar: ${changes.join('; ')}.${impacts.length ? ` ${impacts.join(' ')}` : ''}`,
        request: { method: 'PUT', path: apiPath('projects', i.id, 'working-calendar'), body: { workingDaysOfWeek: after.days, standardHoursPerDay: after.hours, timezone: after.timezone, subscribedHolidaySetIds: after.holidays } },
      }
    }
  }
}

const minutes_ = (max: number) => z.number().int().min(0).max(max)
const hours_ = (max: number) => z.number().min(0).max(max)

const projectConfig = defineTool({
  name: 'project_config',
  title: 'Configure a project\'s stand-ups and calendar',
  description: descriptionOf('project_config'),
  kind: 'critical',
  input: {
    id: kanvaroId().describe('The project.'),
    action: z.enum(Object.keys(CONFIG) as [ConfigAction, ...ConfigAction[]]),
    standup: z.object({
      enabled: z.boolean().optional(),
      standupLocalTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time as HH:mm').optional(),
      durationMinutes: z.number().int().min(5).max(240).optional(),
      meetingUrl: z.string().url().max(500).refine(u => u.startsWith('https://'), 'must be an https:// link').optional(),
      defaultFacilitatorId: personId().optional(),
      overrunPolicy: z.enum(['absorb', 'reduce']).optional(),
      readyLeadMinutes: minutes_(1440).optional(),
      reminderLeadMinutes: minutes_(1440).optional(),
      reopenWindowHours: z.number().int().min(0).max(720).optional(),
      backfillWindowWorkingDays: z.number().int().min(0).max(60).optional(),
      carryForwardNoteThreshold: z.number().int().min(0).max(60).optional(),
      carryForwardEscalationThreshold: z.number().int().min(0).max(60).optional(),
      allowSelfSelect: z.boolean().optional(),
      allowMemberPreEdit: z.boolean().optional(),
      carryDebtBetweenSprints: z.boolean().optional(),
      crossSprintCarryForward: z.boolean().optional(),
      blockedTasksConsumeCapacity: z.boolean().optional(),
      requireOverAllocationAck: z.boolean().optional(),
      ceremoniesConsumeCapacity: z.boolean().optional(),
      estimationUnit: z.enum(['story_points', 'hours']).optional(),
      underToleranceHours: hours_(24).optional(),
      overToleranceHours: hours_(24).optional(),
    }).strict().optional().describe('standup_settings: only the settings to change.'),
    pointsToHours: z.number().gt(0).max(100).optional().describe('points_to_hours: hours per story point.'),
    workingDays: z.array(z.enum(DAYS)).min(1).max(7).optional().describe('working_calendar: e.g. ["mon","tue","wed","thu","fri"].'),
    hoursPerDay: z.number().gt(0).max(24).optional().describe('working_calendar: standard hours a day.'),
    timezone: z.string().regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/, 'must be an IANA timezone like Asia/Colombo').max(60).optional(),
    holidaySetIds: z.array(kanvaroId()).max(20).optional().describe('working_calendar: the holiday sets to follow (replaces the list).'),
  },
  filter: { data: true },
  target: i => `project:${i.id}`,
  preview: async (i, ctx) => (await configPlan(i, ctx)).summary,
  run: async (i, ctx) => {
    const { request: r } = await configPlan(i, ctx) // again, just before changing anything
    return { data: unwrap(await ctx.kanvaro.put(r.path, { body: r.body })) }
  },
})

export const criticalProjectTools: readonly Tool[] = [projectTeam, projectConfig]
