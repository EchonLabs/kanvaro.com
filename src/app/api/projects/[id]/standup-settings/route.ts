/**
 * Project stand-up configuration (spec §15.3).
 *
 *   GET /api/projects/:id/standup-settings
 *   PUT /api/projects/:id/standup-settings
 *
 * Hour-valued settings are exchanged in hours (a human interface) and stored in
 * minutes (ALO-2 / DAT-2). The conversion happens here, once.
 */
import { NextRequest } from 'next/server'

import { ProjectStandupSettings, OVERRUN_POLICIES } from '@/models/ProjectStandupSettings'
import { Permission } from '@/lib/permissions/permission-definitions'
import { auditSnapshot, recordAudit } from '@/lib/standup/audit'
import { listUnattendedCeremonies } from '@/lib/standup/ceremonies'
import { StandupError } from '@/lib/standup/errors'
import { ESTIMATE_UNITS, storedProjectEstimationUnit } from '@/lib/standup/estimates'
import { hoursToMinutes, minutesToHours } from '@/lib/standup/minutes'
import { ok, readJson, withStandupPermission } from '@/lib/standup/route-helpers'

const AUDITED_FIELDS = [
  'enabled',
  'legacySprintFlow',
  'standupLocalTime',
  'durationMinutes',
  'overrunPolicy',
  'underToleranceMinutes',
  'overToleranceMinutes',
  'carryForwardNoteThreshold',
  'allowSelfSelect',
  'blockedTasksConsumeCapacity',
  'ceremoniesConsumeCapacity',
  'estimationUnit'
] as const

export const GET = withStandupPermission(
  { permission: Permission.STANDUP_VIEW, projectIdParam: 'id' },
  async (_request, { projectId, organizationId }) => {
    let settings = (await ProjectStandupSettings.findOne({ project: projectId }).lean()) as any

    if (!settings) {
      // Return schema defaults without writing — a GET must not create the
      // document; the absent case already reads as the spec defaults.
      settings = new ProjectStandupSettings({
        project: projectId,
        organization: organizationId
      }).toObject()
    }

    // DN-4: a ceremony with an empty attendee list deducts from nobody. That is
    // almost always a data problem rather than an intention, and this screen is
    // where the PM can see it — so the warning travels with the settings rather
    // than needing its own endpoint the UI would have to remember to call.
    const unattendedCeremonies =
      settings.ceremoniesConsumeCapacity === false || !projectId
        ? []
        : await listUnattendedCeremonies(projectId)

    return ok({ settings: serialise(settings), unattendedCeremonies })
  }
)

export const PUT = withStandupPermission(
  { permission: Permission.STANDUP_CONFIGURE, projectIdParam: 'id' },
  async (request, { projectId, organizationId, userId }) => {
    const body = await readJson<Record<string, any>>(request)

    if (body.overrunPolicy && !OVERRUN_POLICIES.includes(body.overrunPolicy)) {
      throw new StandupError(
        'VALIDATION_FAILED',
        `Overrun policy must be one of ${OVERRUN_POLICIES.join(', ')}.`
      )
    }

    if (body.estimationUnit !== undefined && !ESTIMATE_UNITS.includes(body.estimationUnit)) {
      throw new StandupError(
        'VALIDATION_FAILED',
        `Estimation unit must be one of ${ESTIMATE_UNITS.join(', ')}.`
      )
    }

    if (body.standupLocalTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.standupLocalTime)) {
      throw new StandupError('VALIDATION_FAILED', 'Stand-up time must be in HH:mm format.')
    }

    const update: Record<string, unknown> = {
      organization: organizationId,
      project: projectId,
      updatedBy: userId
    }

    // Straight pass-through fields.
    for (const field of [
      'enabled',
      'legacySprintFlow',
      'standupLocalTime',
      'durationMinutes',
      'readyLeadMinutes',
      'reminderLeadMinutes',
      'meetingUrl',
      'defaultFacilitator',
      'overrunPolicy',
      'carryForwardNoteThreshold',
      'carryForwardEscalationThreshold',
      'reopenWindowHours',
      'backfillWindowWorkingDays',
      'allowSelfSelect',
      'allowMemberPreEdit',
      'carryDebtBetweenSprints',
      'crossSprintCarryForward',
      'blockedTasksConsumeCapacity',
      'requireOverAllocationAck',
      'ceremoniesConsumeCapacity',
      'estimationUnit',
      'pointsToHours',
      'notificationSwitches'
    ]) {
      if (body[field] !== undefined) update[field] = body[field]
    }

    // Tolerances arrive as hours from the UI and are stored as minutes.
    if (body.underToleranceHours !== undefined) {
      update.underToleranceMinutes = hoursToMinutes(body.underToleranceHours)
    }
    if (body.overToleranceHours !== undefined) {
      update.overToleranceMinutes = hoursToMinutes(body.overToleranceHours)
    }

    const before = await ProjectStandupSettings.findOne({ project: projectId }).lean()

    const settings = await ProjectStandupSettings.findOneAndUpdate(
      { project: projectId },
      { $set: update },
      { new: true, upsert: true, runValidators: true }
    ).lean()

    await recordAudit({
      actor: { type: 'user', userId },
      organizationId,
      projectId,
      action: 'working_calendar_updated',
      entityType: 'working_calendar',
      entityId: (settings as any)._id.toString(),
      before: auditSnapshot(before as any, AUDITED_FIELDS),
      after: auditSnapshot(settings as any, AUDITED_FIELDS)
    })

    return ok({ settings: serialise(settings) })
  }
)

function serialise(settings: any) {
  return {
    ...settings,
    _id: settings._id?.toString(),
    project: settings.project?.toString(),
    organization: settings.organization?.toString(),
    defaultFacilitator: settings.defaultFacilitator?.toString(),
    // Lean reads skip schema defaults, and a document saved before the unit
    // existed has none. It meant story points, so it reads as story points —
    // showing Hours here would turn an old points project into an hours one
    // the next time the PM saved any other field.
    estimationUnit: storedProjectEstimationUnit(settings),
    legacySprintFlow: settings.legacySprintFlow ?? false,
    // Read-only display conveniences (§17.1).
    underToleranceHours: minutesToHours(settings.underToleranceMinutes ?? 15),
    overToleranceHours: minutesToHours(settings.overToleranceMinutes ?? 15)
  }
}
