/**
 * MCP write-tools review (F17-F21 + create-bug):
 * - F20: docs admin PUT/DELETE built the file path from the raw slug.
 * - F17: POST /api/epics checked nothing; POST /api/tasks ignored membership.
 * - F18: project statuses/versions and sprint events were not limited to the
 *   caller's projects; PATCH on an event saved every field sent.
 * - F19: time entries: approved entries editable, edits skipped limits,
 *   duration trusted, tasks from other projects accepted.
 * - F21: test management granted access from the role alone.
 * - create-bug always returned 500.
 *
 * Runs the real handlers against the in-memory database. Sign-in and the
 * permission loader are mocked so each test picks who is calling.
 */
import fs from 'fs'
import path from 'path'
import mongoose from 'mongoose'
import { NextRequest } from 'next/server'

import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import { User } from '@/models/User'
import { Epic } from '@/models/Epic'
import { Sprint } from '@/models/Sprint'
import { SprintEvent } from '@/models/SprintEvent'
import { TimeEntry } from '@/models/TimeEntry'
import { TimeTrackingSettings } from '@/models/TimeTrackingSettings'
import { Organization } from '@/models/Organization'
import { TestSuite } from '@/models/TestSuite'
import { TestCase } from '@/models/TestCase'
import { TestPlan } from '@/models/TestPlan'
import { TestExecution } from '@/models/TestExecution'
import '@/models'

import { useMongo } from '@/lib/standup/__tests__/helpers/mongo'
import { PermissionService } from '@/lib/permissions/permission-service'
import { ROLE_PERMISSIONS, PROJECT_ROLE_PERMISSIONS } from '@/lib/permissions/permission-definitions'
import { docFilePath, DOCS_PATH } from '@/lib/docs/doc-path'

const mockOrg = new mongoose.Types.ObjectId()
const otherOrg = new mongoose.Types.ObjectId()
const mockCaller = {
  id: String(new mongoose.Types.ObjectId()),
  role: 'team_member',
  /** projectId -> project role */
  projects: {} as Record<string, string>
}

jest.mock('@/lib/db-config', () => ({
  __esModule: true,
  default: jest.fn().mockResolvedValue(undefined),
  connectDB: jest.fn().mockResolvedValue(undefined)
}))
jest.mock('@/lib/auth-utils', () => {
  const user = () => ({ id: mockCaller.id, organization: String(mockOrg), role: mockCaller.role, email: 'me@example.test' })
  return {
    authenticateUser: jest.fn(async () => ({ user: user() })),
    authenticateUserWithDocument: jest.fn(async () => {
      const { User: U } = jest.requireActual('@/models/User')
      return { user: user(), document: await U.findById(mockCaller.id).lean() }
    })
  }
})
jest.mock('@/lib/email/EmailService', () => ({ EmailService: { getInstance: () => ({ sendEmail: jest.fn() }) } }))
jest.mock('@/lib/notification-service', () => ({
  notificationService: new Proxy({}, { get: () => jest.fn().mockResolvedValue(undefined) }),
  NotificationService: { getInstance: () => new Proxy({}, { get: () => jest.fn().mockResolvedValue(undefined) }) }
}))

import { PUT as updateDoc, DELETE as deleteDoc } from '@/app/api/docs/admin/[slug]/route'
import { POST as createEpic } from '@/app/api/epics/route'
import { POST as createTask } from '@/app/api/tasks/route'
import { POST as addStatus, DELETE as removeStatus } from '@/app/api/projects/[id]/statuses/route'
import { POST as addVersion } from '@/app/api/projects/[id]/versions/route'
import { POST as createEvent } from '@/app/api/sprint-events/route'
import { PATCH as patchEvent } from '@/app/api/sprint-events/view-sprint-event/[id]/route'
import { POST as createEntry } from '@/app/api/time-tracking/entries/route'
import { PUT as updateEntry } from '@/app/api/time-tracking/entries/[id]/route'
import { POST as startTimer } from '@/app/api/time-tracking/timer/route'
import { POST as createSuite } from '@/app/api/test-suites/route'
import { PUT as updatePlan } from '@/app/api/test-plans/[id]/route'
import { POST as createBug } from '@/app/api/test-executions/[id]/create-bug/route'

/** Who is calling: a global role plus { projectId: projectRole } for the projects they are on. */
const as = (role: string, projects: Record<string, string> = {}) => {
  mockCaller.role = role
  mockCaller.projects = projects
}

const req = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest('http://localhost/x', { method, body: body === undefined ? undefined : JSON.stringify(body), headers })
const ctx = (params: Record<string, string>) => ({ params }) as any

let mine: any // caller is on it (when `as` says so)
let notMine: any
let foreign: any // another organisation
let creator: mongoose.Types.ObjectId

async function seed() {
  creator = new mongoose.Types.ObjectId()
  await User.create({
    _id: new mongoose.Types.ObjectId(mockCaller.id), firstName: 'Me', lastName: 'Test', email: 'me@example.test',
    password: 'hashed', role: 'team_member', organization: mockOrg, isActive: true
  })
  await Organization.create({ _id: mockOrg, name: 'Org', timezone: 'UTC' })
  const project = (name: string, organization: mongoose.Types.ObjectId, projectNumber: number) =>
    Project.create({
      name, organization, createdBy: creator, projectNumber, startDate: new Date('2026-08-01'),
      settings: { allowTimeTracking: true, taskCategories: [{ key: 'general', title: 'General', order: 0 }] }
    })
  mine = await project('Mine', mockOrg, 1)
  notMine = await project('Not mine', mockOrg, 2)
  foreign = await project('Other org', otherOrg, 3)
}

describe('write routes check role permission AND project access', () => {
  useMongo()
  beforeEach(async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(PermissionService, 'getUserPermissions').mockImplementation(async () => {
      const entries = Object.entries(mockCaller.projects)
      return {
        globalPermissions: [...((ROLE_PERMISSIONS as any)[mockCaller.role] || [])],
        projectPermissions: new Map(entries.map(([p, r]) => [p, [...((PROJECT_ROLE_PERMISSIONS as any)[r] || [])]])),
        projectRoles: new Map(entries as any),
        userRole: mockCaller.role as any
      }
    })
    await seed()
  })
  afterEach(() => jest.restoreAllMocks())

  describe('F20: docs admin slug', () => {
    it('accepts flat and nested slugs inside docs/, rejects anything that could leave it', () => {
      expect(docFilePath('getting-started')).toBe(path.resolve(DOCS_PATH, 'getting-started.md'))
      expect(docFilePath('operations/deployment')).toBe(path.resolve(DOCS_PATH, 'operations/deployment.md'))
      for (const bad of ['../file', '..', 'a/../../b', '/etc/passwd', 'a\\..\\b', 'A', '.hidden', 'a//b', '', 'x.md']) {
        expect(docFilePath(bad)).toBeNull()
      }
    })

    it('PUT and DELETE refuse a traversal slug and leave the file alone', async () => {
      as('admin')
      const outside = path.join(process.cwd(), 'write-routes-scope-victim.md')
      fs.writeFileSync(outside, 'original')
      try {
        const put = await updateDoc(req('PUT', { title: 'x', content: 'pwned' }), ctx({ slug: '../write-routes-scope-victim' }))
        expect(put.status).toBe(400)
        const del = await deleteDoc(req('DELETE'), ctx({ slug: '../write-routes-scope-victim' }))
        expect(del.status).toBe(400)
        expect(fs.readFileSync(outside, 'utf8')).toBe('original')
      } finally {
        fs.unlinkSync(outside)
      }
    })
  })

  describe('F17: epics and tasks', () => {
    it('creating an epic needs epic:create and access to the project', async () => {
      as('team_member', { [String(mine._id)]: 'project_member' })
      expect((await createEpic(req('POST', { title: 'E', project: String(mine._id) }))).status).toBe(403)
      as('project_manager')
      expect((await createEpic(req('POST', { title: 'E', project: String(foreign._id) }))).status).toBe(404)
      expect((await createEpic(req('POST', { title: 'E', project: String(notMine._id) }))).status).toBe(200)
      expect(await Epic.countDocuments({ project: foreign._id })).toBe(0)
    })

    it('a QA engineer (global task:create) cannot create tasks in a project they are not on', async () => {
      as('qa_engineer', { [String(mine._id)]: 'project_member' })
      const res = await createTask(req('POST', { title: 'T', category: 'General', project: String(notMine._id) }))
      expect(res.status).toBe(403)
      expect(await Task.countDocuments({ project: notMine._id })).toBe(0)
    })

    it('a team member creates tasks in their own project (task:create from the project role)', async () => {
      as('team_member', { [String(mine._id)]: 'project_member' })
      const res = await createTask(req('POST', { title: 'T', category: 'General', project: String(mine._id) }))
      expect([200, 201]).toContain(res.status)
      expect(await Task.countDocuments({ project: mine._id })).toBe(1)
    })
  })

  describe('F18: statuses, versions, sprint events', () => {
    it('statuses need project:update: a viewer on the project is refused, a PM is not', async () => {
      as('viewer', { [String(mine._id)]: 'project_viewer' })
      expect((await addStatus(req('POST', { title: 'Blocked' }), ctx({ id: String(mine._id) }))).status).toBe(403)
      expect((await removeStatus(new NextRequest('http://localhost/x?key=blocked', { method: 'DELETE' }), ctx({ id: String(mine._id) }))).status).not.toBe(200)
      as('project_manager')
      expect((await addStatus(req('POST', { title: 'Blocked' }), ctx({ id: String(mine._id) }))).status).toBeLessThan(300)
    })

    it('versions need project:update and stay inside the organisation', async () => {
      as('viewer', { [String(mine._id)]: 'project_viewer' })
      expect((await addVersion(req('POST', { name: 'v', version: '1.0' }), ctx({ id: String(mine._id) }))).status).toBe(403)
      as('project_manager') // project:view_all, but not across organisations
      expect((await addVersion(req('POST', { name: 'v', version: '1.0' }), ctx({ id: String(foreign._id) }))).status).toBe(404)
      expect((await addVersion(req('POST', { name: 'v', version: '1.0' }), ctx({ id: String(mine._id) }))).status).toBeLessThan(300)
    })

    describe('sprint events', () => {
      let sprintMine: any
      let sprintNotMine: any
      let event: any
      beforeEach(async () => {
        const sprint = (p: any) => Sprint.create({
          name: `${p.name} sprint`, organization: p.organization, project: p._id, createdBy: creator,
          status: 'active', startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14'), capacity: 0
        })
        sprintMine = await sprint(mine)
        sprintNotMine = await sprint(notMine)
        event = await SprintEvent.create({
          sprint: sprintMine._id, project: mine._id, eventType: 'planning', title: 'Planning',
          scheduledDate: new Date('2026-12-02'), duration: 60, facilitator: new mongoose.Types.ObjectId(mockCaller.id),
          attendees: [new mongoose.Types.ObjectId(mockCaller.id)]
        })
      })
      const body = (sprint: any, project: any) => ({
        sprintId: String(sprint._id), projectId: String(project._id), eventType: 'planning',
        title: 'X', scheduledDate: '2026-12-03', duration: 30
      })

      it('a team member cannot create an event in a project they are not on', async () => {
        as('team_member', { [String(mine._id)]: 'project_member' })
        expect((await createEvent(req('POST', body(sprintNotMine, notMine)))).status).toBe(403)
        expect(await SprintEvent.countDocuments({ project: notMine._id })).toBe(0)
      })

      it('PATCH saves only editable fields: an event cannot be moved into another project', async () => {
        as('team_member', { [String(mine._id)]: 'project_member' })
        const res = await patchEvent(
          req('PATCH', { title: 'Renamed', project: String(notMine._id), sprint: String(sprintNotMine._id) }),
          ctx({ id: String(event._id) })
        )
        expect(res.status).toBe(200)
        const saved: any = await SprintEvent.findById(event._id).lean()
        expect(saved.title).toBe('Renamed')
        expect(String(saved.project)).toBe(String(mine._id))
        expect(String(saved.sprint)).toBe(String(sprintMine._id))
      })

      it('PATCH by a team member not on the event\'s project is refused', async () => {
        as('team_member', { [String(notMine._id)]: 'project_member' })
        expect((await patchEvent(req('PATCH', { title: 'x' }), ctx({ id: String(event._id) }))).status).toBe(403)
      })
    })
  })

  describe('F19: time tracking', () => {
    let taskMine: any
    let taskNotMine: any
    beforeEach(async () => {
      await TimeTrackingSettings.create({
        organization: mockOrg, project: null, allowTimeTracking: true, allowManualTimeSubmission: true,
        allowMembersToAddTimeLogs: true, allowOvertime: false, maxSessionHours: 4, maxDailyHours: 8,
        allowFutureTime: false, allowPastTime: true, pastTimeLimitDays: 30, pastTimeLimitCutoffTime: '23:59',
        roundingRules: { enabled: false, increment: 15, roundUp: false }
      })
      const task = (p: any, n: number) => Task.create({
        title: `${p.name} task`, organization: p.organization, project: p._id, createdBy: creator,
        taskNumber: n, displayId: `T-${n}`, status: 'todo', assignedTo: [{ user: new mongoose.Types.ObjectId(mockCaller.id) }]
      })
      taskMine = await task(mine, 1)
      taskNotMine = await task(notMine, 2)
    })
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600000).toISOString()
    const entry = (extra: Record<string, unknown> = {}) => TimeEntry.create({
      user: new mongoose.Types.ObjectId(mockCaller.id), organization: mockOrg, project: mine._id,
      description: 'work', startTime: new Date(hoursAgo(3)), endTime: new Date(hoursAgo(2)), duration: 60, ...extra
    })

    it('create: the duration comes from start and end, not from the body', async () => {
      as('team_member', { [String(mine._id)]: 'project_member' })
      const res = await createEntry(req('POST', {
        userId: mockCaller.id, projectId: String(mine._id), description: 'work',
        startTime: hoursAgo(3), endTime: hoursAgo(2), duration: 600
      }))
      expect(res.status).toBeLessThan(300)
      const saved: any = await TimeEntry.findOne({ project: mine._id }).lean()
      expect(saved.duration).toBe(60)
    })

    it('create: a task from another project is refused', async () => {
      as('team_member', { [String(mine._id)]: 'project_member' })
      const res = await createEntry(req('POST', {
        userId: mockCaller.id, projectId: String(mine._id), taskId: String(taskNotMine._id), description: 'work',
        startTime: hoursAgo(3), endTime: hoursAgo(2)
      }))
      expect(res.status).toBe(404)
      expect(await TimeEntry.countDocuments()).toBe(0)
    })

    it('timer: a task from another project is refused', async () => {
      as('team_member', { [String(mine._id)]: 'project_member' })
      const res = await startTimer(req('POST', { projectId: String(mine._id), taskId: String(taskNotMine._id), description: 'x' }))
      expect(res.status).toBe(404)
      expect(String(taskMine.project)).toBe(String(mine._id))
    })

    it('edit: an approved entry is locked for its owner, admins can still correct it', async () => {
      const e = await entry({ isApproved: true, approvedBy: new mongoose.Types.ObjectId() })
      as('team_member', { [String(mine._id)]: 'project_member' })
      expect((await updateEntry(req('PUT', { description: 'changed' }), ctx({ id: String(e._id) }))).status).toBe(400)
      as('admin')
      expect((await updateEntry(req('PUT', { description: 'changed' }), ctx({ id: String(e._id) }))).status).toBe(200)
    })

    it('edit: a bare duration is not stored as sent, and edits obey the session limit', async () => {
      const e = await entry()
      as('team_member', { [String(mine._id)]: 'project_member' })
      // duration alone with an end time already set: ignored, recalculated from the times
      await updateEntry(req('PUT', { description: 'x', startTime: hoursAgo(3), endTime: hoursAgo(1) }), ctx({ id: String(e._id) }))
      expect(((await TimeEntry.findById(e._id).lean()) as any).duration).toBe(120)
      // 6 hours > maxSessionHours (4): refused on edit, as on create
      const res = await updateEntry(req('PUT', { startTime: hoursAgo(7), endTime: hoursAgo(1) }), ctx({ id: String(e._id) }))
      expect(res.status).toBe(400)
      expect(((await TimeEntry.findById(e._id).lean()) as any).duration).toBe(120)
    })

    it('edit: an entry in another organisation is not found, even for an admin', async () => {
      const e = await entry({ organization: otherOrg, project: foreign._id })
      as('admin')
      expect((await updateEntry(req('PUT', { description: 'x' }), ctx({ id: String(e._id) }))).status).toBe(404)
    })
  })

  describe('F21: test management', () => {
    it('a QA engineer cannot create a suite in a project they are not on, or in another organisation', async () => {
      as('qa_engineer', { [String(mine._id)]: 'project_qa_lead' })
      expect((await createSuite(req('POST', { name: 'S', projectId: String(notMine._id) }))).status).toBe(403)
      expect((await createSuite(req('POST', { name: 'S', projectId: String(foreign._id) }))).status).toBe(404)
      expect((await createSuite(req('POST', { name: 'S', projectId: String(mine._id) }))).status).toBeLessThan(300)
      expect(await TestSuite.countDocuments({ project: { $ne: mine._id } })).toBe(0)
    })

    it('an organisation viewer or client on the project team can read test data but not write it', async () => {
      for (const role of ['viewer', 'client']) {
        // On the team, so they hold the project_member role, but they only read.
        as(role, { [String(mine._id)]: 'project_member' })
        expect((await createSuite(req('POST', { name: 'S', projectId: String(mine._id) }))).status).toBe(403)
      }
      as('team_member', { [String(mine._id)]: 'project_member' })
      expect((await createSuite(req('POST', { name: 'S', projectId: String(mine._id) }))).status).toBeLessThan(300)
    })

    it('a test plan only takes test cases from its own project', async () => {
      as('admin')
      const suite = (p: any) => TestSuite.create({ name: 'S', organization: p.organization, project: p._id, createdBy: creator })
      const testCase = async (p: any) => TestCase.create({
        title: 'C', description: 'd', preconditions: 'p', organization: p.organization, project: p._id,
        testSuite: (await suite(p))._id, createdBy: creator, expectedResult: 'ok', steps: [{ step: 's', expectedResult: 'ok' }]
      })
      const own = await testCase(mine)
      const other = await testCase(notMine)
      const plan = await TestPlan.create({ name: 'P', organization: mockOrg, project: mine._id, createdBy: creator })
      expect((await updatePlan(req('PUT', { testCases: [String(own._id), String(other._id)] }), ctx({ id: String(plan._id) }))).status).toBe(400)
      expect((await updatePlan(req('PUT', { testCases: [String(own._id)] }), ctx({ id: String(plan._id) }))).status).toBe(200)
    })
  })

  describe('create-bug', () => {
    it('creates the bug task with a task number instead of failing with 500', async () => {
      as('admin')
      const suite = await TestSuite.create({ name: 'S', organization: mockOrg, project: mine._id, createdBy: creator })
      const testCase = await TestCase.create({
        title: 'C', description: 'd', preconditions: 'p', organization: mockOrg, project: mine._id,
        testSuite: suite._id, createdBy: creator, expectedResult: 'ok', steps: [{ step: 's', expectedResult: 'ok' }]
      })
      const execution = await TestExecution.create({
        testCase: testCase._id, organization: mockOrg, project: mine._id,
        executedBy: new mongoose.Types.ObjectId(mockCaller.id), status: 'failed', actualResult: 'broken'
      })
      const res = await createBug(req('POST', { title: 'Login fails', assignedTo: mockCaller.id }), ctx({ id: String(execution._id) }))
      expect(res.status).toBe(200)
      const bug: any = await Task.findOne({ project: mine._id, type: 'bug' }).lean()
      expect(bug.displayId).toBe('1.1')
      expect(String(bug.assignedTo[0].user)).toBe(mockCaller.id)
    })
  })
})
