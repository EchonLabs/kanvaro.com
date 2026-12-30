/** Regression tests: aggregate() $match stages must cast string IDs to ObjectIds. */
import mongoose, { Types } from 'mongoose'
import { useMongo } from '@/lib/standup/__tests__/helpers/mongo'

let currentUser: any
jest.mock('@/lib/db-config', () => ({ __esModule: true, default: jest.fn(async () => mongoose), connectDB: jest.fn(async () => mongoose) }))
jest.mock('@/lib/auth-utils', () => ({ authenticateUser: jest.fn(async () => ({ user: currentUser })) }))
jest.mock('@/lib/permissions/permission-utils', () => ({ hasPermission: jest.fn(async () => true) }))
jest.mock('@/lib/permissions/test-permission-helper', () => ({ hasTestPermission: jest.fn(async () => true) }))

import { GET as financialGET } from '../reports/financial/route'
import { GET as timeReportsGET } from '../time-tracking/reports/route'
import { GET as testProjectReportGET } from '../test-reports/project/[id]/route'
import { GET as testPlanReportGET } from '../test-reports/test-plan/[id]/route'
import '@/models/registry'

const id = () => new Types.ObjectId()
const now = new Date()
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000)

async function json(res: Response) {
  const body = await res.json()
  expect(res.status).toBe(200)
  return body
}

describe('aggregations match on ObjectIds, not strings', () => {
  useMongo()

  const org = id(), me = id(), project = id()

  beforeEach(async () => {
    const db = mongoose.connection.db!
    await db.collection('users').insertOne({ _id: me, firstName: 'Me', lastName: 'Me', email: 'me@x.io', organization: org, role: 'admin', isActive: true })
    await db.collection('projects').insertOne({
      _id: project, organization: org, name: 'P', projectNumber: 1, status: 'active', createdBy: me,
      teamMembers: [], projectRoles: [], budget: { total: 1000, lastUpdated: now }, createdAt: now, updatedAt: now,
    })
    currentUser = { id: me.toString(), organization: org.toString(), email: 'me@x.io', role: 'admin' }
  })

  it('financial report: revenue counts project income', async () => {
    await mongoose.connection.db!.collection('projectincomes').insertMany([
      { _id: id(), project, organization: org, category: 'invoice', description: 'a', utilizableBudget: 500, paidStatus: 'paid', addedBy: me, createdAt: now, updatedAt: now },
      { _id: id(), project, organization: org, category: 'consulting', description: 'b', utilizableBudget: 250, paidStatus: 'paid', addedBy: me, createdAt: now, updatedAt: now },
    ])
    const body = await json(await financialGET({ url: 'http://localhost/api/reports/financial' } as any))
    const data = body.data ?? body
    expect(data.overview.totalRevenue).toBe(750)
    expect(data.revenueSources.map((s: any) => s.amount).sort()).toEqual([250, 500])
  })

  it('time-tracking summary report: totals approved entries', async () => {
    const entry = (over: object) => ({
      _id: id(), organization: org, user: me, project, description: 'w', startTime: hoursAgo(5), endTime: hoursAgo(4),
      duration: 60, isBillable: true, hourlyRate: 60, status: 'completed', isApproved: true, isReject: false,
      createdAt: now, updatedAt: now, ...over,
    })
    await mongoose.connection.db!.collection('timeentries').insertMany([
      entry({ duration: 90 }),
      entry({ duration: 30, isBillable: false }),
      entry({ duration: 999, isApproved: false }), // not approved: excluded
    ])
    const q = `organizationId=${org}&userId=${me}&projectId=${project}&reportType=summary`
    const body = await json(await timeReportsGET({ url: `http://localhost/api/time-tracking/reports?${q}` } as any))
    expect(body.summary.totalEntries).toBe(2)
    expect(body.summary.totalDuration).toBe(120)
    expect(body.summary.billableDuration).toBe(90)
  })

  it('time-tracking reports: a malformed id is a 400, not a 500', async () => {
    // organizationId now comes from the session, so use an id the route still reads from the query.
    const res = await timeReportsGET({ url: `http://localhost/api/time-tracking/reports?projectId=not-an-id` } as any)
    expect(res.status).toBe(400)
  })

  it('test reports: project and test-plan breakdowns count their test cases and executions', async () => {
    const db = mongoose.connection.db!
    const plan = id(), caseA = id(), caseB = id()
    await db.collection('testcases').insertMany([
      { _id: caseA, project, organization: org, title: 'A', category: 'functional', priority: 'high', automationStatus: 'automated', isActive: true, createdBy: me, createdAt: now, updatedAt: now },
      { _id: caseB, project, organization: org, title: 'B', category: 'functional', priority: 'low', automationStatus: 'manual', isActive: true, createdBy: me, createdAt: now, updatedAt: now },
    ])
    await db.collection('testplans').insertOne({ _id: plan, project, organization: org, name: 'Plan', testCases: [caseA, caseB], isActive: true, createdBy: me, createdAt: now, updatedAt: now })
    await db.collection('testexecutions').insertMany([
      { _id: id(), project, organization: org, testPlan: plan, testCase: caseA, status: 'passed', executedBy: me, executedAt: hoursAgo(2), createdAt: now, updatedAt: now },
      { _id: id(), project, organization: org, testPlan: plan, testCase: caseB, status: 'failed', executedBy: me, executedAt: hoursAgo(1), createdAt: now, updatedAt: now },
    ])

    const projectReport = (await json(await testProjectReportGET({} as any, { params: { id: project.toString() } }))).data
    expect(projectReport.testCasesByCategory).toEqual([{ _id: 'functional', count: 2 }])
    expect(projectReport.testCasesByPriority).toHaveLength(2)
    expect(projectReport.testCasesByAutomation).toHaveLength(2)
    expect(projectReport.executionTrends.length).toBeGreaterThan(0)

    const planReport = (await json(await testPlanReportGET({} as any, { params: { id: plan.toString() } }))).data
    expect(planReport.testCaseExecutions).toHaveLength(2)
    expect(planReport.executionTrends.length).toBeGreaterThan(0)
    expect(planReport.testerProductivity).toHaveLength(1)
  })
})
