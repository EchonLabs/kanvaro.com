/**
 * Critical write tools, group B (task 5b): other people's time. Catalogue row C9, time_admin:
 *   approve, reject   time entries (never your own)
 *   log_for           log time for someone else
 *   edit_for          change someone else's entry
 *   delete_entry      delete an entry
 *   settings          the organisation's time-tracking rules
 *
 * Decision D11: recording, changing or approving other people's time is for admin and HR only,
 * with confirmation; everyone's own time is time_log. The server checks the role first (from
 * Kanvaro's own permission answer), then reads each entry as the user (Kanvaro shows only the
 * entries they may see), then Kanvaro checks its own permission.
 *
 * Security, on top of Kanvaro's checks:
 * - Kanvaro's approve route has no scope: anyone with the approve permission can approve any
 *   entry by id, including their own (finding F30). Here each entry is read first and your own
 *   are refused.
 * - The approver sent to Kanvaro is always the signed-in user.
 * - Times are checked as for time_log (F19); `duration` and rates are never sent.
 * - Settings: listed fields only, type-checked; not the default hourly rate (finance) or the raw
 *   rounding and notification objects.
 * Not offered: stopping someone else's timer (Kanvaro's route forwards the caller's cookie to the
 * timer route, which now acts on the caller, F30) and bulk upload.
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { actionFields, given, kanvaroId, unwrap } from './inputs.js'
import { KanvaroError, apiPath } from '../kanvaro/client.js'
import { checkTimes, taskInProject } from './other-writes.js'

type Item = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && '_id' in v ? String(v._id) : '')
const personName = (p: unknown) => (p && typeof p === 'object' ? [str((p as Item).firstName), str((p as Item).lastName)].filter(Boolean).join(' ') || str((p as Item).email) : '') || 'someone'
const hours = (minutes: unknown) => (typeof minutes === 'number' ? `${Math.round(minutes / 6) / 10}h` : '?h')

/** Kanvaro's roles allowed to act on anyone's time (its UNRESTRICTED_TIME_LOG_ROLES). */
const TIME_ADMINS = new Set(['admin', 'super_admin', 'human_resource'])

/** D11: admin and HR only, from Kanvaro's own answer about the signed-in user. */
async function requireTimeAdmin(ctx: ToolContext): Promise<void> {
  const p = await ctx.kanvaro.get<{ userRole?: unknown }>('/api/auth/permissions')
  if (!TIME_ADMINS.has(str(p.userRole))) {
    throw new KanvaroError('forbidden', 'Only admins and HR can manage other people\'s time. Use time_log for your own.')
  }
}

/** One entry, read as the user: someone they may not see is "not found". */
async function readEntry(ctx: ToolContext, id: string): Promise<Item> {
  const r = await ctx.kanvaro.get<{ timeEntry?: Item }>(apiPath('time-tracking', 'entries', id))
  if (!r.timeEntry) throw new KanvaroError('not_found')
  return r.timeEntry
}

/** "Bo Lee, 2h on 2026-12-01 (Alpha)" */
const describeEntry = (e: Item) => `${personName(e.user)}, ${hours(e.duration)} on ${str(e.startTime).slice(0, 10)}${e.project && typeof e.project === 'object' ? ` (${str((e.project as Item).name)})` : ''}`
const approvalState = (e: Item) => (e.approvedBy ? (e.isReject === true ? `rejected by ${personName(e.approvedBy)}` : `approved by ${personName(e.approvedBy)}`) : '')

const SETTINGS = {
  allowTimeTracking: 'time tracking on', allowManualTimeSubmission: 'manual entries allowed', allowMembersToAddTimeLogs: 'members may add manual entries',
  requireApproval: 'logged time needs approval', allowBillableTime: 'billable time allowed', maxDailyHours: 'max hours a day', maxWeeklyHours: 'max hours a week',
  maxSessionHours: 'max hours a session', allowOvertime: 'overtime allowed', requireDescription: 'description required', requireCategory: 'category required',
  allowFutureTime: 'future time allowed', allowPastTime: 'past time allowed', pastTimeLimitDays: 'past time limit (days)', disableTimeLogEditing: 'editing logged time turned off',
  timeLogEditMode: 'edit window', timeLogEditDays: 'edit window (days)', timeLogEditDayOfMonth: 'edit window (day of month)',
} as const

const ACTIONS = {
  approve: { fields: ['entryIds'], required: ['entryIds'] },
  reject: { fields: ['entryIds'], required: ['entryIds'] },
  log_for: { fields: ['memberId', 'projectId', 'taskId', 'start', 'end', 'description', 'isBillable', 'category', 'notes'], required: ['memberId', 'projectId', 'start', 'end', 'description'] },
  edit_for: { fields: ['entryId', 'start', 'end', 'description', 'isBillable', 'category', 'notes'], required: ['entryId'] },
  delete_entry: { fields: ['entryId'], required: ['entryId'] },
  settings: { fields: ['settings'], required: ['settings'] },
} as const
type Action = keyof typeof ACTIONS

interface Input {
  action: Action
  entryIds?: string[]
  entryId?: string
  memberId?: string
  projectId?: string
  taskId?: string
  start?: string
  end?: string
  description?: string
  isBillable?: boolean
  category?: string
  notes?: string
  settings?: Record<string, unknown>
}

type Request = { method: 'POST' | 'PUT' | 'DELETE'; path: string; body?: Record<string, unknown>; bodyUserId?: string }

async function plan(i: Input, ctx: ToolContext): Promise<{ summary: string; request: Request }> {
  const a = ACTIONS[i.action]
  actionFields(i as unknown as Record<string, unknown>, [...a.fields], [...a.required])
  await requireTimeAdmin(ctx)
  switch (i.action) {
    case 'approve':
    case 'reject': {
      if (new Set(i.entryIds).size !== i.entryIds!.length) throw new ToolInputError('Each entry may appear only once.')
      const entries: Item[] = []
      for (const id of i.entryIds!) entries.push(await readEntry(ctx, id))
      // Kanvaro would let you approve your own time (F30).
      if (entries.some(e => idOf(e.user) === ctx.userId)) throw new ToolInputError('You cannot approve or reject your own time; someone else must.')
      const total = entries.reduce((n, e) => n + (typeof e.duration === 'number' ? e.duration : 0), 0)
      const already = entries.filter(e => e.approvedBy).map(e => `${describeEntry(e)} is already ${approvalState(e)}`)
      const verb = i.action === 'approve' ? 'Approve' : 'Reject'
      return {
        summary: `${verb} ${entries.length} time ${entries.length === 1 ? 'entry' : 'entries'} (${hours(total)} in all): ${entries.map(describeEntry).join('; ')}.${already.length ? ` Note: ${already.join('; ')}.` : ''} Recorded with your name.`,
        request: { method: 'POST', path: '/api/time-tracking/approve', body: { timeEntryIds: i.entryIds, approvedBy: ctx.userId, action: i.action } },
      }
    }
    case 'log_for': {
      if (i.memberId === ctx.userId) throw new ToolInputError('For your own time, use time_log.')
      checkTimes(new Date(i.start!), new Date(i.end!))
      const user = unwrap(await ctx.kanvaro.get(apiPath('users', i.memberId!))) as Item
      const project = unwrap(await ctx.kanvaro.get(apiPath('projects', i.projectId!))) as Item
      await taskInProject(ctx, i.taskId, i.projectId!)
      const minutes = (new Date(i.end!).getTime() - new Date(i.start!).getTime()) / 60_000
      return {
        summary: `Log ${hours(minutes)} for ${personName(user)} on project "${str(project.name)}", ${i.start!.slice(0, 16).replace('T', ' ')} to ${i.end!.slice(11, 16)}: "${i.description!}". It is recorded as entered by you.`,
        request: { method: 'POST', path: '/api/time-tracking/entries', bodyUserId: i.memberId, body: given({ projectId: i.projectId, taskId: i.taskId, startTime: i.start, endTime: i.end, description: i.description, isBillable: i.isBillable, category: i.category, notes: i.notes }) },
      }
    }
    case 'edit_for': {
      const e = await readEntry(ctx, i.entryId!)
      if (idOf(e.user) === ctx.userId) throw new ToolInputError('For your own entries, use time_log.')
      const body = given({ startTime: i.start, endTime: i.end, description: i.description, isBillable: i.isBillable, category: i.category, notes: i.notes })
      if (!Object.keys(body).length) throw new ToolInputError('Give at least one field to change.')
      if (i.start || i.end) checkTimes(new Date(i.start ?? str(e.startTime)), new Date(i.end ?? str(e.endTime)))
      const state = approvalState(e)
      return {
        summary: `Change ${describeEntry(e)}: ${Object.keys(body).map(k => k.replace('Time', ' time')).join(', ')}.${state ? ` It was ${state}; it stays so.` : ''}`,
        request: { method: 'PUT', path: apiPath('time-tracking', 'entries', i.entryId!), body },
      }
    }
    case 'delete_entry': {
      const e = await readEntry(ctx, i.entryId!)
      // As for approving and editing: your own time is changed by someone else (F30).
      if (idOf(e.user) === ctx.userId) throw new ToolInputError('You cannot delete your own time entry here; another admin or HR must.')
      const state = approvalState(e)
      return { summary: `Delete the time entry ${describeEntry(e)}${state ? `, ${state}` : ''}. This cannot be undone.`, request: { method: 'DELETE', path: apiPath('time-tracking', 'entries', i.entryId!) } }
    }
    case 'settings': {
      const wanted = given(i.settings!)
      if (!Object.keys(wanted).length) throw new ToolInputError('Give at least one setting to change.')
      const current = unwrap(await ctx.kanvaro.get('/api/time-tracking/settings')) as Item
      const now = (current.settings && typeof current.settings === 'object' ? current.settings : current) as Item
      const show = (v: unknown) => (v === undefined || v === null ? 'not set' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : str(v))
      const list = Object.entries(wanted).map(([k, v]) => `${SETTINGS[k as keyof typeof SETTINGS] ?? k} ${show(now[k])} → ${show(v)}`).join('; ')
      return { summary: `Change the organisation's time-tracking rules: ${list}. They apply to every project without its own rules.`, request: { method: 'PUT', path: '/api/time-tracking/settings', body: { settings: wanted } } }
    }
  }
}

const hoursLimit = () => z.number().min(1).max(168)

const timeAdmin = defineTool({
  name: 'time_admin',
  title: 'Manage other people\'s time',
  description: descriptionOf('time_admin'),
  kind: 'critical',
  input: {
    action: z.enum(Object.keys(ACTIONS) as [Action, ...Action[]]),
    entryIds: z.array(kanvaroId()).min(1).max(50).optional().describe('approve, reject: the time entries (time_view entries).'),
    entryId: kanvaroId().optional().describe('edit_for, delete_entry.'),
    memberId: kanvaroId().optional().describe('log_for: whose time.'),
    projectId: kanvaroId().optional(),
    taskId: kanvaroId().optional().describe('A task of that project.'),
    start: z.iso.datetime({ offset: true }).optional(),
    end: z.iso.datetime({ offset: true }).optional(),
    description: z.string().trim().min(1).max(1000).optional(),
    isBillable: z.boolean().optional(),
    category: z.string().trim().min(1).max(60).optional(),
    notes: z.string().trim().min(1).max(2000).optional(),
    settings: z.object({
      allowTimeTracking: z.boolean().optional(),
      allowManualTimeSubmission: z.boolean().optional(),
      allowMembersToAddTimeLogs: z.boolean().optional(),
      requireApproval: z.boolean().optional(),
      allowBillableTime: z.boolean().optional(),
      maxDailyHours: hoursLimit().optional(),
      maxWeeklyHours: hoursLimit().optional(),
      maxSessionHours: hoursLimit().optional(),
      allowOvertime: z.boolean().optional(),
      requireDescription: z.boolean().optional(),
      requireCategory: z.boolean().optional(),
      allowFutureTime: z.boolean().optional(),
      allowPastTime: z.boolean().optional(),
      pastTimeLimitDays: z.number().int().min(0).max(365).optional(),
      disableTimeLogEditing: z.boolean().optional(),
      timeLogEditMode: z.enum(['days', 'dayOfMonth']).optional(),
      timeLogEditDays: z.number().int().min(0).max(365).optional(),
      timeLogEditDayOfMonth: z.number().int().min(1).max(31).optional(),
    }).strict().optional().describe('settings: only the rules to change.'),
  },
  filter: { data: true },
  target: i => (i.entryId ? `time_entry:${i.entryId}` : i.entryIds ? `time_entries:${i.entryIds.length}` : i.memberId ? `user:${i.memberId}` : 'time_settings'),
  preview: async (i, ctx) => (await plan(i, ctx)).summary,
  run: async (i, ctx) => {
    const { request: r } = await plan(i, ctx) // again, just before changing anything
    const opts = { body: r.body, ...(r.bodyUserId ? { bodyUserId: r.bodyUserId } : {}) }
    const res = r.method === 'POST' ? await ctx.kanvaro.post(r.path, opts) : r.method === 'PUT' ? await ctx.kanvaro.put(r.path, opts) : await ctx.kanvaro.delete(r.path)
    return { data: unwrap(res) }
  },
})

export const criticalTimeTools: readonly Tool[] = [timeAdmin]
