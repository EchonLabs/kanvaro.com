/**
 * Project working calendar (spec §17.3).
 *
 * Named `working-calendar` rather than `calendar` because `/api/calendar`
 * already serves the task and sprint event feed — a different concern entirely.
 *
 *   GET  /api/projects/:id/working-calendar   the calendar plus coverage warning
 *   PUT  /api/projects/:id/working-calendar   working week, hours, timezone, subscriptions
 */
import { NextRequest } from 'next/server'

import { HolidaySet } from '@/models/HolidaySet'
import { Organization } from '@/models/Organization'
import { WorkingCalendar } from '@/models/WorkingCalendar'
import { Permission } from '@/lib/permissions/permission-definitions'
import { recordAudit, auditSnapshot } from '@/lib/standup/audit'
import { isValidTimezone } from '@/lib/standup/calendar-dates'
import { checkHolidayCoverage } from '@/lib/standup/calendar-service'
import { StandupError } from '@/lib/standup/errors'
import { resolveInheritedSettings } from '@/lib/standup/effective-calendar'
import { hoursToMinutes, minutesToHours } from '@/lib/standup/minutes'
import { notifyCalendarChangeSafely } from '@/lib/standup/notifications'
import {
  previewHolidaySubscriptionChange,
  previewWorkingWeekChange
} from '@/lib/standup/preview-impact'
import { ok, readJson, withStandupPermission } from '@/lib/standup/route-helpers'
import mongoose from 'mongoose'

const AUDITED_FIELDS = [
  'workingDaysOfWeek',
  'standardMinutesPerDay',
  'timezone',
  'subscribedHolidaySets'
] as const

export const GET = withStandupPermission(
  { permission: Permission.STANDUP_VIEW, projectIdParam: 'id' },
  async (_request, { projectId, organizationId }) => {
    let calendar = await WorkingCalendar.findOne({ project: projectId, scope: 'project' }).lean()

    // A project that has never been configured inherits the organisation's
    // working week. Returned as a preview with `inherited: true` rather than
    // written, so nothing is persisted until the PM actually saves.
    let inherited = false
    if (!calendar) {
      inherited = true
      const [orgCalendar, organization] = await Promise.all([
        WorkingCalendar.findOne({ organization: organizationId, scope: 'organization' }).lean(),
        Organization.findById(organizationId).select('timezone').lean()
      ])

      // The org calendar's zone is seeded once and goes stale when Global
      // Settings changes, so the inherited zone and day length are resolved
      // by the same rule the working-day resolver uses
      // (`loadEffectiveCalendarSettings`), from the two documents just read.
      const effective = resolveInheritedSettings(
        (organization as any)?.timezone,
        orgCalendar as any
      )

      calendar = {
        ...((orgCalendar as any) ?? {
          workingDaysOfWeek: [1, 2, 3, 4, 5],
          subscribedHolidaySets: [],
          overrides: []
        }),
        timezone: effective.timezone,
        standardMinutesPerDay: effective.standardMinutesPerDay
      }
    }

    const sets = await HolidaySet.find({ organization: organizationId, isActive: true })
      .select('name description countryCode')
      .lean()

    const coverageWarning = projectId
      ? await checkHolidayCoverage(projectId, isoToday(), isoOneYearOut())
      : null

    return ok({
      inherited,
      calendar: serialiseCalendar(calendar),
      availableHolidaySets: sets.map((set: any) => ({
        id: set._id.toString(),
        name: set.name,
        description: set.description,
        countryCode: set.countryCode
      })),
      coverageWarning
    })
  }
)

interface UpdateBody {
  workingDaysOfWeek: number[]
  standardHoursPerDay: number
  timezone: string
  subscribedHolidaySetIds: string[]
}

export const PUT = withStandupPermission(
  { permission: Permission.STANDUP_CONFIGURE, projectIdParam: 'id' },
  async (request, { projectId, organizationId, userId }) => {
    const body = await readJson<Partial<UpdateBody>>(request)

    // F28: this replaced the whole calendar, so a client sending only the
    // working days reset standard hours to 8 and dropped every holiday
    // subscription. Fields not sent now keep their stored value.
    const before = await WorkingCalendar.findOne({ project: projectId, scope: 'project' }).lean()
    const stored: any = before ?? {}
    if (body.workingDaysOfWeek === undefined) body.workingDaysOfWeek = stored.workingDaysOfWeek
    if (body.timezone === undefined) body.timezone = stored.timezone
    if (body.subscribedHolidaySetIds === undefined) {
      body.subscribedHolidaySetIds = (stored.subscribedHolidaySets ?? []).map((id: any) => id.toString())
    }

    if (
      body.standardHoursPerDay !== undefined &&
      (typeof body.standardHoursPerDay !== 'number' || !(body.standardHoursPerDay > 0) || body.standardHoursPerDay > 24)
    ) {
      throw new StandupError('VALIDATION_FAILED', 'Standard hours per day must be more than 0 and at most 24.')
    }

    if (
      Array.isArray(body.workingDaysOfWeek) &&
      body.workingDaysOfWeek.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
    ) {
      throw new StandupError('VALIDATION_FAILED', 'Working days must be numbers from 0 (Sunday) to 6.')
    }

    const holidaySetIds = Array.isArray(body.subscribedHolidaySetIds) ? body.subscribedHolidaySetIds.map(String) : null
    if (!holidaySetIds) {
      throw new StandupError('VALIDATION_FAILED', 'Holiday calendars must be a list.')
    }
    if (holidaySetIds.length > 0) {
      const valid = holidaySetIds.every((id) => mongoose.Types.ObjectId.isValid(id))
      const found = valid
        ? await HolidaySet.countDocuments({ _id: { $in: holidaySetIds }, organization: organizationId })
        : 0
      if (found !== new Set(holidaySetIds).size) {
        throw new StandupError('VALIDATION_FAILED', 'One of those holiday calendars does not exist.')
      }
    }

    if (!Array.isArray(body.workingDaysOfWeek) || body.workingDaysOfWeek.length === 0) {
      throw new StandupError(
        'VALIDATION_FAILED',
        'Select at least one working day of the week.'
      )
    }

    if (!body.timezone || !isValidTimezone(body.timezone)) {
      throw new StandupError(
        'VALIDATION_FAILED',
        `"${body.timezone}" is not a recognised timezone.`
      )
    }

    const standardMinutesPerDay = body.standardHoursPerDay !== undefined
      ? hoursToMinutes(body.standardHoursPerDay)
      : (stored.standardMinutesPerDay ?? hoursToMinutes(8))

    // Work out the consequences of a working-week change *before* saving, so the
    // CAL-15 notification can name them. Only computed when the week actually
    // changed — a timezone or hours edit does not move any stand-up date.
    const weekChanged =
      !!before &&
      JSON.stringify((before as any).workingDaysOfWeek ?? []) !==
        JSON.stringify(body.workingDaysOfWeek)

    const weekImpact = weekChanged
      ? await previewWorkingWeekChange(
          projectId!,
          { workingDaysOfWeek: body.workingDaysOfWeek },
          { from: isoToday(), to: isoOneYearOut() }
        )
      : null

    // Same reasoning as the working-week check above, extended to holiday
    // subscriptions — subscribing to (or dropping) a calendar can create or
    // erase stand-up dates just as surely as changing the working week can,
    // and previously got no impact check or CAL-15 notification at all.
    // Order-insensitive: only the *set* of subscribed calendars matters.
    const beforeHolidaySetIds = ((before as any)?.subscribedHolidaySets ?? [])
      .map((id: any) => id.toString())
      .sort()
    const afterHolidaySetIds = [...(body.subscribedHolidaySetIds ?? [])].sort()
    const holidaysChanged =
      !!before && JSON.stringify(beforeHolidaySetIds) !== JSON.stringify(afterHolidaySetIds)

    const holidayImpact = holidaysChanged
      ? await previewHolidaySubscriptionChange(
          projectId!,
          { subscribedHolidaySetIds: body.subscribedHolidaySetIds ?? [] },
          { from: isoToday(), to: isoOneYearOut() }
        )
      : null

    const calendar = await WorkingCalendar.findOneAndUpdate(
      { project: projectId, scope: 'project' },
      {
        $set: {
          scope: 'project',
          organization: organizationId,
          project: projectId,
          workingDaysOfWeek: body.workingDaysOfWeek,
          standardMinutesPerDay,
          timezone: body.timezone,
          subscribedHolidaySets: body.subscribedHolidaySetIds ?? []
        },
        // Preserve existing overrides — this endpoint owns layers 1 and 2 only.
        $setOnInsert: { overrides: [] }
      },
      { new: true, upsert: true, runValidators: true }
    ).lean()

    await recordAudit({
      actor: { type: 'user', userId },
      organizationId,
      projectId,
      action: 'working_calendar_updated',
      entityType: 'working_calendar',
      entityId: (calendar as any)._id.toString(),
      before: auditSnapshot(before as any, AUDITED_FIELDS),
      after: auditSnapshot(calendar as any, AUDITED_FIELDS)
    })

    if (weekImpact) {
      // CAL-15 — one notification covering every date the new week moved.
      await notifyCalendarChangeSafely({
        projectId: projectId!,
        organizationId,
        recipientIds: [userId],
        items: weekImpact.items,
        changeLabel: 'The working week for this project changed.'
      })
    }

    if (holidayImpact) {
      await notifyCalendarChangeSafely({
        projectId: projectId!,
        organizationId,
        recipientIds: [userId],
        items: holidayImpact.items,
        changeLabel: 'The holiday calendars subscribed to this project changed.'
      })
    }

    return ok({
      calendar: serialiseCalendar(calendar),
      impactSummary: weekImpact?.summary ?? null,
      affectedStandups: weekImpact?.items ?? [],
      holidayImpactSummary: holidayImpact?.summary ?? null,
      affectedByHolidayChange: holidayImpact?.items ?? []
    })
  }
)

function serialiseCalendar(calendar: any) {
  return {
    id: calendar._id?.toString(),
    workingDaysOfWeek: calendar.workingDaysOfWeek ?? [1, 2, 3, 4, 5],
    standardMinutesPerDay: calendar.standardMinutesPerDay ?? 480,
    // `Hours` fields are a read-only display convenience (§17.1); minutes are
    // the contract.
    standardHoursPerDay: minutesToHours(calendar.standardMinutesPerDay ?? 480),
    timezone: calendar.timezone ?? 'UTC',
    subscribedHolidaySetIds: (calendar.subscribedHolidaySets ?? []).map((id: any) =>
      id.toString()
    ),
    overrides: (calendar.overrides ?? []).map((override: any) => ({
      id: override._id?.toString(),
      date: override.date,
      name: override.name,
      effect: override.effect,
      isPartialDay: override.isPartialDay === true,
      minutesIfPartial: override.minutesIfPartial,
      recurringAnnually: override.recurringAnnually === true,
      appliesToMemberIds: (override.appliesToMemberIds ?? []).map((id: any) => id.toString())
    }))
  }
}

const isoToday = () => new Date().toISOString().slice(0, 10)

const isoOneYearOut = () => {
  const date = new Date()
  date.setUTCFullYear(date.getUTCFullYear() + 1)
  return date.toISOString().slice(0, 10)
}
