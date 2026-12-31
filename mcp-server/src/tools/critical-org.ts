/**
 * Critical write tools, group D (task 5b): the organisation itself. Catalogue row C12,
 * organization_admin:
 *   update_profile            name, domain, timezone, currency, language, industry, size,
 *                             notification clean-up
 *   create_holiday_set        a new, empty holiday calendar
 *   set_default_holiday_set   the calendar every project without its own follows
 *   refresh_holidays          fetch the public holidays from Kanvaro's holiday service
 *   add_holidays              add holidays to a set (up to 50 at once)
 *   update_holiday            change one holiday
 *   revoke_holiday            withdraw one (Kanvaro keeps it on record; there is no delete)
 *
 * Every call needs the user's confirmation in the client (decision D5, define.ts). Kanvaro checks
 * `organization:update` for the profile and `holiday:manage` for holidays; the server checks the
 * same first (so nobody is asked to confirm what Kanvaro would refuse), reads what will change,
 * and adds:
 * - Listed fields only, type-checked: Kanvaro's profile route saves any timezone, currency or
 *   role name it is given. The timezone must be a real one and the currency one of Kanvaro's.
 * - Holidays go only into a set that exists: Kanvaro's add route doesn't check the set (it would
 *   store holidays in a set nobody can see). Duplicates are refused before anything is sent.
 * Not offered:
 * - the holiday service API key: a secret must not be typed into an AI conversation (it would
 *   pass through the AI provider and stay in the chat history);
 * - logos (Kanvaro takes any address as the logo), the registration default role and
 *   self-registration (Kanvaro has no self-registration), and the time-tracking rules
 *   (time_admin settings, admin and HR only);
 * - `PUT settings/security`: it is the signed-in user's own sign-in security (two-factor,
 *   session length), not the organisation's, and not something to change through an AI;
 * - `PUT settings/organization` and `PUT organization/settings`: other ways to change the same
 *   profile (the first stores empty values for every field not sent; the second the logos and
 *   contact details);
 * - the CSV import: add_holidays does the same from typed rows.
 * Kanvaro's `GET settings/organization` returns the whole organisation record, mail secrets
 * included, to anyone signed in (finding F32); no tool calls it.
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { actionFields, date, kanvaroId, unwrap } from './inputs.js'
import { requireGlobal } from './access.js'
import { KanvaroError, apiPath } from '../kanvaro/client.js'

type Item = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const show = (v: unknown) => (v === undefined || v === null || v === '' ? 'not set' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : `"${str(v)}"`)
const errorText = (err: unknown) => (err instanceof KanvaroError || err instanceof ToolInputError ? err.message : 'failed')

// The choices Kanvaro's settings page offers.
const LANGUAGES = ['en', 'es', 'fr', 'de', 'it', 'pt', 'ru', 'ja', 'ko', 'zh'] as const
const INDUSTRIES = ['Technology', 'Healthcare', 'Finance', 'Education', 'Manufacturing', 'Retail', 'Consulting', 'Real Estate', 'Media', 'Non-profit', 'Other'] as const
const SIZES = ['startup', 'small', 'medium', 'enterprise'] as const
const HOLIDAY_TYPES = ['public', 'company', 'optional'] as const
/** Kanvaro's minimum (REVOKE_REASON_MIN_LENGTH). */
const REVOKE_REASON = 20
const MAX_HOLIDAYS = 50

const realTimezone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}
/** A date that exists (2027-02-30 does not). */
const realDate = (d: string) => {
  const t = new Date(`${d}T00:00:00Z`)
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d
}
const holidayDate = () => date().refine(realDate, 'must be a real date')

const HOLIDAY = z.object({
  name: z.string().trim().min(2).max(100),
  date: holidayDate(),
  type: z.enum(HOLIDAY_TYPES),
  isFullDay: z.boolean().optional().describe('Default true.'),
  minutesIfPartial: z.number().int().min(1).max(1439).optional().describe('Only for a part day: the minutes off.'),
}).strict()
type NewHoliday = z.infer<typeof HOLIDAY>

const ACTIONS = {
  update_profile: { fields: ['name', 'domain', 'timezone', 'currency', 'language', 'industry', 'size', 'notificationRetentionDays', 'notificationAutoCleanup'], required: [] },
  create_holiday_set: { fields: ['name', 'description', 'countryCode'], required: ['name'] },
  set_default_holiday_set: { fields: ['holidaySetId'], required: ['holidaySetId'] },
  refresh_holidays: { fields: [], required: [] },
  add_holidays: { fields: ['holidaySetId', 'holidays'], required: ['holidaySetId', 'holidays'] },
  update_holiday: { fields: ['holidaySetId', 'holidayId', 'name', 'date', 'type', 'isFullDay', 'minutesIfPartial'], required: ['holidaySetId', 'holidayId'] },
  revoke_holiday: { fields: ['holidaySetId', 'holidayId', 'reason'], required: ['holidaySetId', 'holidayId', 'reason'] },
} as const
type Action = keyof typeof ACTIONS

interface Input {
  action: Action
  name?: string
  domain?: string
  timezone?: string
  currency?: string
  language?: (typeof LANGUAGES)[number]
  industry?: (typeof INDUSTRIES)[number]
  size?: (typeof SIZES)[number]
  notificationRetentionDays?: number
  notificationAutoCleanup?: boolean
  description?: string
  countryCode?: string
  holidaySetId?: string
  holidays?: NewHoliday[]
  holidayId?: string
  date?: string
  type?: (typeof HOLIDAY_TYPES)[number]
  isFullDay?: boolean
  minutesIfPartial?: number
  reason?: string
}

type Request = { method: 'POST' | 'PUT' | 'PATCH'; path: string; body?: Record<string, unknown> }
type Plan = { summary: string; request?: Request; holidays?: NewHoliday[] }

/** The organisation's holiday sets and which one is the default, read as the user. */
async function holidaySets(ctx: ToolContext): Promise<{ sets: Item[]; defaultId: string }> {
  const r = unwrap(await ctx.kanvaro.get('/api/organization/holiday-sets')) as { holidaySets?: Item[]; defaultHolidaySetId?: unknown }
  return { sets: Array.isArray(r.holidaySets) ? r.holidaySets : [], defaultId: str(r.defaultHolidaySetId) }
}

async function holidaySet(ctx: ToolContext, id: string): Promise<{ set: Item; defaultId: string }> {
  const { sets, defaultId } = await holidaySets(ctx)
  const set = sets.find(s => str(s.id) === id)
  if (!set) throw new ToolInputError('That holiday set does not exist (organization_get holidays).')
  return { set, defaultId }
}

async function holidaysOf(ctx: ToolContext, setId: string): Promise<Item[]> {
  const r = unwrap(await ctx.kanvaro.get(apiPath('organization', 'holiday-sets', setId, 'holidays'))) as { holidays?: Item[] }
  return Array.isArray(r.holidays) ? r.holidays : []
}

/** "Tamil Thai Pongal Day on 2027-01-14 (public, full day)" */
const holidayText = (h: { name?: unknown; date?: unknown; type?: unknown; isFullDay?: unknown; minutesIfPartial?: unknown }) =>
  `${str(h.name)} on ${str(h.date)} (${str(h.type)}, ${h.isFullDay === false ? `${str(h.minutesIfPartial) || '?'} minutes off` : 'full day'})`
const setText = (s: Item) => `"${str(s.name)}" (${str(s.holidayCount) || '0'} holidays)`

/** A part day needs its minutes; a full day has none. */
function checkDay(h: { isFullDay?: boolean; minutesIfPartial?: number }, label: string): void {
  if (h.isFullDay === false && h.minutesIfPartial === undefined) throw new ToolInputError(`${label}: a part day needs minutesIfPartial.`)
  if (h.isFullDay !== false && h.minutesIfPartial !== undefined) throw new ToolInputError(`${label}: minutesIfPartial is only for a part day (isFullDay false).`)
}

const PROFILE_LABELS: Record<string, string> = {
  name: 'name', domain: 'domain', timezone: 'timezone', currency: 'currency', language: 'language', industry: 'industry', size: 'size',
  notificationRetentionDays: 'notifications kept (days)', notificationAutoCleanup: 'old notifications cleaned up',
}

async function plan(i: Input, ctx: ToolContext): Promise<Plan> {
  const a = ACTIONS[i.action]
  actionFields(i as unknown as Record<string, unknown>, [...a.fields], [...a.required])
  if (i.action === 'update_profile') {
    await requireGlobal(ctx, 'organization:update')
    const org = await ctx.kanvaro.get<Item>('/api/organization')
    const notes = (org.settings && typeof org.settings === 'object' ? (org.settings as Item).notifications : undefined) as Item | undefined
    const now: Record<string, unknown> = {
      name: org.name, domain: org.domain, timezone: org.timezone, currency: org.currency, language: org.language, industry: org.industry, size: org.size,
      notificationRetentionDays: notes?.retentionDays, notificationAutoCleanup: notes?.autoCleanup,
    }
    const wanted = Object.entries(PROFILE_LABELS).map(([k]) => [k, (i as unknown as Record<string, unknown>)[k]] as const).filter(([, v]) => v !== undefined)
    const changed = wanted.filter(([k, v]) => v !== now[k])
    if (!wanted.length) throw new ToolInputError('Give at least one field to change.')
    if (!changed.length) throw new ToolInputError('Nothing to change: every value given is already set.')
    const c = Object.fromEntries(changed) as Partial<Input>
    if (c.currency !== undefined) {
      const list = unwrap(await ctx.kanvaro.get('/api/currencies')) as Item[]
      if (!(Array.isArray(list) ? list : []).some(x => str(x.code) === c.currency)) throw new ToolInputError(`${c.currency} is not one of Kanvaro's currencies.`)
    }
    const effects = [
      c.timezone !== undefined && 'Kanvaro counts each working day for the time limits in this timezone.',
      c.currency !== undefined && 'Amounts already recorded are not converted.',
    ].filter(Boolean)
    const body: Record<string, unknown> = Object.fromEntries(changed.filter(([k]) => !k.startsWith('notification')))
    if (c.notificationRetentionDays !== undefined || c.notificationAutoCleanup !== undefined) {
      body.notifications = Object.fromEntries(Object.entries({ retentionDays: c.notificationRetentionDays, autoCleanup: c.notificationAutoCleanup }).filter(([, v]) => v !== undefined))
    }
    return {
      summary: `Change the organisation's profile: ${changed.map(([k, v]) => `${PROFILE_LABELS[k]} ${show(now[k])} → ${show(v)}`).join('; ')}.${effects.length ? ` ${effects.join(' ')}` : ''} Everyone in the organisation sees the change.`,
      request: { method: 'PUT', path: '/api/organization', body },
    }
  }

  await requireGlobal(ctx, 'holiday:manage')
  switch (i.action) {
    case 'create_holiday_set': {
      if (i.name!.length < 3) throw new ToolInputError('Give the holiday set a name of at least 3 characters.')
      const { sets } = await holidaySets(ctx)
      if (sets.some(s => str(s.name) === i.name)) throw new ToolInputError(`A holiday set named "${i.name!}" already exists.`)
      return {
        summary: `Create the holiday set "${i.name!}"${i.countryCode ? ` (${i.countryCode})` : ''}. It starts empty, and no project uses it until it is made the default or added to a project's calendar.`,
        request: { method: 'POST', path: '/api/organization/holiday-sets', body: { name: i.name, ...(i.description ? { description: i.description } : {}), ...(i.countryCode ? { countryCode: i.countryCode } : {}) } },
      }
    }
    case 'set_default_holiday_set': {
      const { sets, defaultId } = await holidaySets(ctx)
      const set = sets.find(s => str(s.id) === i.holidaySetId)
      if (!set) throw new ToolInputError('That holiday set does not exist (organization_get holidays).')
      if (defaultId === i.holidaySetId) throw new ToolInputError(`${setText(set)} is already the default.`)
      const before = sets.find(s => str(s.id) === defaultId)
      return {
        summary: `Make ${setText(set)} the organisation's default holiday calendar${before ? `, instead of ${setText(before)}` : ''}. Every project without its own working calendar follows it from now on.`,
        request: { method: 'PUT', path: '/api/organization/holiday-sets/default', body: { holidaySetId: i.holidaySetId } },
      }
    }
    case 'refresh_holidays': {
      const { defaultId } = await holidaySets(ctx)
      return {
        summary: `Fetch the public holidays from Kanvaro's holiday service (induwara.lk) into its own set. Holidays already there are updated; withdrawn ones stay withdrawn.${defaultId ? '' : ' No default holiday calendar is chosen yet, so this set becomes the default.'}`,
        request: { method: 'POST', path: '/api/organization/holiday-sets/refresh' },
      }
    }
    case 'add_holidays': {
      const list = i.holidays!
      list.forEach((h, n) => checkDay(h, `holidays[${n}]`))
      const key = (h: { name?: unknown; date?: unknown }) => `${str(h.date)}|${str(h.name).trim()}`
      if (new Set(list.map(key)).size !== list.length) throw new ToolInputError('The same holiday (name and date) is listed twice.')
      const { set } = await holidaySet(ctx, i.holidaySetId!)
      const existing = new Set((await holidaysOf(ctx, i.holidaySetId!)).map(key))
      const clash = list.filter(h => existing.has(key(h)))
      if (clash.length) throw new ToolInputError(`Already in this set: ${clash.map(h => `${h.name} on ${h.date}`).join('; ')}.`)
      const sorted = [...list].sort((x, y) => x.date.localeCompare(y.date))
      return {
        summary: `Add ${list.length} ${list.length === 1 ? 'holiday' : 'holidays'} to ${setText(set)}: ${sorted.map(holidayText).join('; ')}. Projects that follow this set treat these days as days off.`,
        holidays: list,
      }
    }
    case 'update_holiday':
    case 'revoke_holiday': {
      const { set } = await holidaySet(ctx, i.holidaySetId!)
      const h = (await holidaysOf(ctx, i.holidaySetId!)).find(x => str(x.id) === i.holidayId)
      if (!h) throw new ToolInputError('That holiday is not in this set (organization_get holidays with the set id).')
      if (str(h.status) === 'revoked') throw new ToolInputError(`${holidayText(h)} is already revoked.`)
      const history = 'Kanvaro refuses if a completed stand-up already counted on this day.'
      if (i.action === 'revoke_holiday') {
        if (i.reason!.length < REVOKE_REASON) throw new ToolInputError(`Give a reason of at least ${REVOKE_REASON} characters.`)
        return {
          summary: `Revoke ${holidayText(h)} in ${setText(set)}: it stays on record but no longer counts as a day off. Reason: "${i.reason!}". ${history}`,
          request: { method: 'POST', path: apiPath('organization', 'holiday-sets', i.holidaySetId!, 'holidays', i.holidayId!, 'revoke'), body: { reason: i.reason } },
        }
      }
      const fields = ['name', 'date', 'type', 'isFullDay', 'minutesIfPartial'] as const
      const changes = Object.fromEntries(fields.map(k => [k, i[k]]).filter(([k, v]) => v !== undefined && v !== h[k as string])) as Partial<NewHoliday>
      if (!Object.keys(changes).length) throw new ToolInputError('Nothing to change: give a new name, date, type or part-day minutes.')
      const fullDay = changes.isFullDay ?? (h.isFullDay !== false)
      checkDay({ isFullDay: fullDay, minutesIfPartial: changes.minutesIfPartial ?? (fullDay || typeof h.minutesIfPartial !== 'number' ? undefined : h.minutesIfPartial) }, 'update_holiday')
      const dayChanges = changes.date !== undefined || changes.type !== undefined || changes.isFullDay !== undefined
      return {
        summary: `Change ${holidayText(h)} in ${setText(set)}: ${Object.entries(changes).map(([k, v]) => `${k} ${show(h[k])} → ${show(v)}`).join('; ')}.${dayChanges ? ` ${history}` : ''}`,
        request: { method: 'PATCH', path: apiPath('organization', 'holiday-sets', i.holidaySetId!, 'holidays', i.holidayId!), body: changes },
      }
    }
  }
}

const organizationAdmin = defineTool({
  name: 'organization_admin',
  title: 'Organisation settings and holidays',
  description: descriptionOf('organization_admin'),
  kind: 'critical',
  input: {
    action: z.enum(Object.keys(ACTIONS) as [Action, ...Action[]]),
    name: z.string().trim().min(2).max(100).optional().describe('update_profile: the organisation\'s name. create_holiday_set: the set\'s name. update_holiday: the holiday\'s name.'),
    domain: z.string().trim().toLowerCase().max(253).regex(/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/, 'must be a domain like example.com').optional(),
    timezone: z.string().max(60).refine(realTimezone, 'must be a timezone like Asia/Colombo').optional(),
    currency: z.string().regex(/^[A-Z]{3}$/, 'must be a currency code like LKR').optional(),
    language: z.enum(LANGUAGES).optional(),
    industry: z.enum(INDUSTRIES).optional(),
    size: z.enum(SIZES).optional(),
    notificationRetentionDays: z.number().int().min(1).max(365).optional().describe('update_profile: how long notifications are kept.'),
    notificationAutoCleanup: z.boolean().optional().describe('update_profile: remove old notifications automatically.'),
    description: z.string().trim().min(1).max(500).optional().describe('create_holiday_set.'),
    countryCode: z.string().regex(/^[A-Z]{2}$/, 'must be a country code like LK').optional().describe('create_holiday_set.'),
    holidaySetId: kanvaroId().optional().describe('The holiday set (organization_get holidays).'),
    holidays: z.array(HOLIDAY).min(1).max(MAX_HOLIDAYS).optional().describe(`add_holidays: the new holidays (at most ${MAX_HOLIDAYS}).`),
    holidayId: kanvaroId().optional().describe('update_holiday, revoke_holiday.'),
    date: holidayDate().optional().describe('update_holiday.'),
    type: z.enum(HOLIDAY_TYPES).optional().describe('update_holiday.'),
    isFullDay: z.boolean().optional().describe('update_holiday.'),
    minutesIfPartial: z.number().int().min(1).max(1439).optional().describe('update_holiday: for a part day.'),
    reason: z.string().trim().min(1).max(500).optional().describe(`revoke_holiday: why (at least ${REVOKE_REASON} characters).`),
  },
  filter: { data: true, added: true, failed: true },
  target: i => (i.holidayId ? `holiday:${i.holidayId}` : i.holidaySetId ? `holiday_set:${i.holidaySetId}` : i.action === 'update_profile' ? 'organization' : 'holiday_sets'),
  preview: async (i, ctx) => (await plan(i, ctx)).summary,
  run: async (i, ctx) => {
    const p = await plan(i, ctx) // again, just before changing anything
    if (p.holidays) {
      const path = apiPath('organization', 'holiday-sets', i.holidaySetId!, 'holidays')
      const added: unknown[] = []
      const failed: { name: string; date: string; error: string }[] = []
      for (const h of p.holidays) {
        try {
          const body = { name: h.name, date: h.date, type: h.type, isFullDay: h.isFullDay !== false, ...(h.minutesIfPartial !== undefined ? { minutesIfPartial: h.minutesIfPartial } : {}) }
          const saved = unwrap(await ctx.kanvaro.post(path, { body })) as { holiday?: unknown } | undefined
          added.push(saved?.holiday ?? { name: h.name, date: h.date })
        } catch (err) {
          failed.push({ name: h.name, date: h.date, error: errorText(err) })
        }
      }
      if (!added.length) throw new ToolInputError(`No holiday was added. ${failed[0]?.error ?? ''}`.trim())
      return { added, failed }
    }
    const r = p.request!
    const opts = r.body ? { body: r.body } : {}
    const res = r.method === 'POST' ? await ctx.kanvaro.post(r.path, opts) : r.method === 'PUT' ? await ctx.kanvaro.put(r.path, opts) : await ctx.kanvaro.patch(r.path, opts)
    return { data: unwrap(res) }
  },
})

export const criticalOrgTools: readonly Tool[] = [organizationAdmin]
