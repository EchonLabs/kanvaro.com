import mongoose from 'mongoose'
import { zonedTimeToUtc } from 'date-fns-tz'
import { TimeEntry } from '@/models/TimeEntry'
import {
  getOrgLocalDateString,
  getOrgLocalTimeString,
  calendarDayDiff,
  computeEffectivePastTimeLimitDays
} from '@/lib/timeTrackingCutoff'

/**
 * The time rules a manual time entry must pass: no future time (unless
 * allowed), no entries older than the past-time limit, no session longer than
 * maxSessionHours and no day over maxDailyHours (the last two only when
 * overtime is not allowed).
 *
 * Shared by create and edit (F19): edits used to skip all of them, so an
 * entry could be created within the rules and then edited past them.
 *
 * Returns an error message, or null when the entry is within the rules.
 */
export async function checkTimeEntryLimits(args: {
  settings: any
  start: Date
  end: Date
  durationMinutes: number
  userId: string
  organizationId: string
  orgTimezone: string
  clientTimezone?: string
  /** The calendar date the client picked (YYYY-MM-DD), when it sent one. */
  startDateOnly?: string
  /** Super admin, admin and HR may log any date, past or future. */
  isUnrestrictedRole: boolean
  /** On edit: the entry itself, left out of the day's logged total. */
  excludeEntryId?: string
}): Promise<string | null> {
  const { settings, start, end, durationMinutes, userId, organizationId, orgTimezone, clientTimezone, isUnrestrictedRole } = args
  const isValidDateOnly = typeof args.startDateOnly === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.startDateOnly)

  if (!isUnrestrictedRole) {
    const now = new Date()
    if (start > now) {
      if (!settings.allowFutureTime) return 'Future time logging not allowed'
    } else {
      // Prefer the calendar date the client picked over re-deriving one from
      // the converted instant (which can land on the wrong day when the
      // browser and organisation timezones differ).
      const todayStr = getOrgLocalDateString(now, orgTimezone)
      const startDateStr = isValidDateOnly ? args.startDateOnly! : getOrgLocalDateString(start, orgTimezone)
      const daysDiff = calendarDayDiff(startDateStr, todayStr)
      if (daysDiff > 0) {
        const nowTimeStr = getOrgLocalTimeString(now, orgTimezone)
        const effectiveLimit = computeEffectivePastTimeLimitDays(settings.pastTimeLimitDays, settings.pastTimeLimitCutoffTime, nowTimeStr)
        if (daysDiff > effectiveLimit) return `Time entries older than ${effectiveLimit} day(s) are not allowed`
      }
    }
    // A start inside the allowed window can still have an end in the future.
    if (end > now && !settings.allowFutureTime) return 'Future time logging not allowed'
  }

  if (settings.allowOvertime === false && settings.maxSessionHours && durationMinutes > settings.maxSessionHours * 60) {
    return `Session duration exceeds the maximum of ${settings.maxSessionHours} ${settings.maxSessionHours === 1 ? 'hour' : 'hours'}.`
  }

  if (settings.allowOvertime === false && settings.maxDailyHours) {
    const loggedHoursForDay = async (tz: string) => {
      const entryDateStr = isValidDateOnly ? args.startDateOnly! : getOrgLocalDateString(start, tz)
      const [ey, em, ed] = entryDateStr.split('-').map(Number)
      const nextEntryDateStr = new Date(Date.UTC(ey, em - 1, ed + 1)).toISOString().slice(0, 10)
      const entryDay = zonedTimeToUtc(`${entryDateStr} 00:00:00`, tz)
      const nextDay = zonedTimeToUtc(`${nextEntryDateStr} 00:00:00`, tz)

      const match: Record<string, unknown> = {
        user: new mongoose.Types.ObjectId(userId),
        organization: new mongoose.Types.ObjectId(organizationId),
        startTime: { $gte: entryDay, $lt: nextDay }
      }
      if (args.excludeEntryId) match._id = { $ne: new mongoose.Types.ObjectId(args.excludeEntryId) }

      const daily = await TimeEntry.aggregate([{ $match: match }, { $group: { _id: null, totalDuration: { $sum: '$duration' } } }])
      return (daily.length > 0 ? daily[0].totalDuration : 0) / 60
    }

    let dailyHoursLogged = await loggedHoursForDay(orgTimezone)
    if (clientTimezone && clientTimezone !== orgTimezone) {
      try {
        Intl.DateTimeFormat('en-US', { timeZone: clientTimezone }).format()
        dailyHoursLogged = Math.min(dailyHoursLogged, await loggedHoursForDay(clientTimezone))
      } catch { }
    }

    if (dailyHoursLogged >= settings.maxDailyHours) {
      return `Daily time limit reached. You have already logged ${dailyHoursLogged.toFixed(1)} hours on this day (maximum: ${settings.maxDailyHours} hours). No more time entries can be added for this day.`
    }
    if (dailyHoursLogged + durationMinutes / 60 > settings.maxDailyHours) {
      const remainingHours = (settings.maxDailyHours - dailyHoursLogged).toFixed(1)
      return `This time entry would exceed the daily limit of ${settings.maxDailyHours} hours. You have ${remainingHours} hours remaining for this day. Please reduce the duration.`
    }
  }

  return null
}
