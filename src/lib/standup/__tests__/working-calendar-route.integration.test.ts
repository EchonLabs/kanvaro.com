/**
 * `GET /api/projects/:id/working-calendar` — the inherited preview.
 *
 * A project without a calendar of its own is shown the organisation's working
 * week, with the zone and day length resolved by the same rule the working-day
 * resolver uses (`resolveInheritedSettings`): the organisation's zone wins over
 * the org calendar's, which is seeded once and can go stale.
 *
 * The permission wrapper and the holiday-coverage check are stubbed; what is
 * under test is how the handler builds the preview from the stored documents.
 */
import { NextRequest } from 'next/server'

import { Organization } from '@/models/Organization'
import { WorkingCalendar } from '@/models/WorkingCalendar'

import { ids, useMongo } from './helpers/mongo'

const { organization, project } = ids

jest.mock('@/lib/standup/route-helpers', () => {
  const actual = jest.requireActual('@/lib/standup/route-helpers')
  return {
    ...actual,
    withStandupPermission: (_config: any, handler: any) => async (request: NextRequest) =>
      handler(request, {
        projectId: String(mockProject),
        organizationId: String(mockOrganization),
        userId: 'user-1'
      })
  }
})

jest.mock('@/lib/standup/calendar-service', () => ({
  checkHolidayCoverage: jest.fn().mockResolvedValue(null)
}))

const mockProject = project
const mockOrganization = organization

const get = async () => {
  const { GET } = require('@/app/api/projects/[id]/working-calendar/route')
  const response = await GET(new NextRequest('http://localhost/x'), { params: { id: String(project) } })
  expect(response.status).toBe(200)
  return (await response.json()).data
}

describe('GET /api/projects/:id/working-calendar — inherited preview', () => {
  useMongo()

  it('uses the organisation zone over a stale org calendar zone, keeping its working week', async () => {
    await Organization.create({ _id: organization, name: 'Kanvaro', timezone: 'Asia/Colombo' })
    await WorkingCalendar.create({
      scope: 'organization',
      organization,
      timezone: 'UTC',
      workingDaysOfWeek: [0, 1, 2, 3, 4],
      standardMinutesPerDay: 420
    })

    const data = await get()

    expect(data.inherited).toBe(true)
    expect(data.calendar).toMatchObject({
      timezone: 'Asia/Colombo',
      workingDaysOfWeek: [0, 1, 2, 3, 4],
      standardMinutesPerDay: 420
    })
  })

  it('falls back to a Monday–Friday, eight-hour week in the org zone when there is no org calendar', async () => {
    await Organization.create({ _id: organization, name: 'Kanvaro', timezone: 'Europe/London' })

    const data = await get()

    expect(data.inherited).toBe(true)
    expect(data.calendar).toMatchObject({
      timezone: 'Europe/London',
      workingDaysOfWeek: [1, 2, 3, 4, 5],
      standardMinutesPerDay: 480,
      subscribedHolidaySetIds: [],
      overrides: []
    })
  })

  it('returns the project calendar as stored when the project has one', async () => {
    await Organization.create({ _id: organization, name: 'Kanvaro', timezone: 'Asia/Colombo' })
    await WorkingCalendar.create({
      scope: 'project',
      organization,
      project,
      timezone: 'America/New_York',
      standardMinutesPerDay: 360
    })

    const data = await get()

    expect(data.inherited).toBe(false)
    expect(data.calendar).toMatchObject({ timezone: 'America/New_York', standardMinutesPerDay: 360 })
  })
})
