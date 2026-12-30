/**
 * MCP route findings F14, F18 (status tail), F22, F23, F25–F33, plus the
 * decision that viewers and clients do not create work items (Q6).
 *
 * Runs the real handlers against the in-memory database. Sign-in and the
 * permission loader are mocked so each test picks who is calling; the Q6 test
 * uses the real permission loader.
 */
import mongoose from 'mongoose'
import { NextRequest } from 'next/server'

import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import { User } from '@/models/User'
import { Sprint } from '@/models/Sprint'
import { ActivityLog } from '@/models/ActivityLog'
import { SprintEvent } from '@/models/SprintEvent'
import { TimeEntry } from '@/models/TimeEntry'
import { Organization } from '@/models/Organization'
import { BudgetEntry } from '@/models/BudgetEntry'
import { Expense } from '@/models/Expense'
import { ProjectStandupSettings } from '@/models/ProjectStandupSettings'
import { WorkingCalendar } from '@/models/WorkingCalendar'
import { TimeTrackingSettings } from '@/models/TimeTrackingSettings'
import { ActiveTimer } from '@/models/ActiveTimer'
import '@/models'

import { useMongo } from '@/lib/standup/__tests__/helpers/mongo'
import { PermissionService } from '@/lib/permissions/permission-service'
import { Permission, ROLE_PERMISSIONS, PROJECT_ROLE_PERMISSIONS } from '@/lib/permissions/permission-definitions'
import { createHoliday } from '@/lib/standup/holiday-admin'

const mockOrg = new mongoose.Types.ObjectId()
const otherOrg = new mongoose.Types.ObjectId()
const mockCaller = {
  id: String(new mongoose.Types.ObjectId()),
  role: 'team_member',
  /** projectId -> project role */
  projects: {} as Record<string, string>,
  /** When set, replaces the role's global permissions (a custom role). */
  global: null as string[] | null
}

jest.mock('@/lib/db-config', () => ({
  __esModule: true,
  default: jest.fn().mockResolvedValue(undefined),
  connectDB: jest.fn().mockResolvedValue(undefined),
  hasDatabaseConfig: jest.fn().mockResolvedValue(true)
}))
jest.mock('@/lib/auth-utils', () => {
  const user = () => ({ id: mockCaller.id, organization: String(mockOrg), role: mockCaller.role, email: 'me@example.test' })
  return {
    authenticateUser: jest.fn(async () => ({ user: user() })),
    getAuthenticatedUser: jest.fn(async () => user()),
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
jest.mock('@/lib/oauth', () => ({ revokeAllForUser: jest.fn().mockResolvedValue(undefined) }))

import { PUT as putOrganization } from '@/app/api/organization/route'
import { DELETE as deleteTask } from '@/app/api/tasks/[id]/route'
import { DELETE as deleteProject } from '@/app/api/projects/[id]/route'
import { PUT as putProject } from '@/app/api/projects/[id]/route'
import { GET as listTasks } from '@/app/api/tasks/route'
import { POST as bulkTasks } from '@/app/api/tasks/bulk/route'
import { POST as bulkCreateTasks } from '@/app/api/tasks/bulk-create/route'
import { POST as bulkCsvTasks } from '@/app/api/tasks/bulk-csv/route'
import { POST as createEntry } from '@/app/api/time-tracking/entries/route'
import { POST as startTimer } from '@/app/api/time-tracking/timer/route'
import { POST as approveTime } from '@/app/api/time-tracking/approve/route'
import { DELETE as deleteEntry, PUT as putEntry } from '@/app/api/time-tracking/entries/[id]/route'
import { POST as completeSprint } from '@/app/api/sprints/[id]/complete/route'
import { PATCH as patchEvent, DELETE as deleteEvent } from '@/app/api/sprint-events/view-sprint-event/[id]/route'
import { PUT as putCapacity } from '@/app/api/projects/[id]/member-capacity/route'
import { POST as createBudget } from '@/app/api/budget/route'
import { PUT as updateBudget } from '@/app/api/budget/[id]/route'
import { POST as createBurnRate } from '@/app/api/burn-rate/route'
import { POST as createExpense } from '@/app/api/projects/[id]/expenses/route'
import { DELETE as removeMember } from '@/app/api/members/route'
import { POST as inviteMember } from '@/app/api/members/invite/route'
import { POST as addComment } from '@/app/api/tasks/[id]/comments/route'
import { PUT as putStandupSettings } from '@/app/api/projects/[id]/standup-settings/route'
import { PUT as putCalendar } from '@/app/api/projects/[id]/working-calendar/route'
import { POST as addOverride } from '@/app/api/projects/[id]/working-calendar/overrides/route'
import { POST as createSprint } from '@/app/api/sprints/route'
import { GET as employeeProjects } from '@/app/api/time-tracking/hr/employee-projects/route'
import { activeProjectFilter } from '@/lib/resource-allocation/allocation-service'
import { POST as createStory } from '@/app/api/stories/route'
import { allowedTaskStatuses } from '@/lib/tasks/project-statuses'

const as = (role: string, projects: Record<string, string> = {}, global: string[] | null = null) => {
  mockCaller.role = role
  mockCaller.projects = projects
  mockCaller.global = global
}
const req = (method: string, body?: unknown, url = 'http://localhost/x') =>
  new NextRequest(url, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } })
const ctx = (params: Record<string, string>) => ({ params }) as any
const oid = () => new mongoose.Types.ObjectId()
const me = () => new mongoose.Types.ObjectId(mockCaller.id)

let mine: any
let notMine: any
let creator: mongoose.Types.ObjectId
let taskCounter = 0

const makeTask = (p: any, extra: Record<string, unknown> = {}) => {
  taskCounter += 1
  return Task.create({
    title: `${p.name} task ${taskCounter}`, organization: p.organization, project: p._id, createdBy: creator,
    taskNumber: taskCounter, displayId: `T-${taskCounter}`, status: 'todo', ...extra
  })
}

async function seed() {
  creator = oid()
  taskCounter = 0
  await User.create({
    _id: me(), firstName: 'Me', lastName: 'Test', email: 'me@example.test',
    password: 'hashed', role: 'team_member', organization: mockOrg, isActive: true
  })
  await Organization.create({
    _id: mockOrg, name: 'Org', timezone: 'UTC',
    emailConfig: { provider: 'azure', azure: { clientId: 'c', clientSecret: 'TOP-SECRET', tenantId: 't' } }
  })
  const project = (name: string, organization: mongoose.Types.ObjectId, projectNumber: number) =>
    Project.create({
      name, organization, createdBy: creator, projectNumber, startDate: new Date('2026-08-01'),
      teamMembers: [{ memberId: me() }],
      budget: { total: 1000, spent: 0, currency: 'USD', categories: { materials: 0, overhead: 0, external: 0 } },
      settings: { allowTimeTracking: true, allowExpenseTracking: true, taskCategories: [{ key: 'general', title: 'General', order: 0 }] }
    })
  mine = await project('Mine', mockOrg, 1)
  notMine = await project('Not mine', mockOrg, 2)
  await Project.updateOne({ _id: notMine._id }, { $set: { teamMembers: [] } })
}

describe('MCP findings: remaining route fixes', () => {
  useMongo()
  beforeEach(async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(PermissionService, 'getUserPermissions').mockImplementation(async () => {
      const entries = Object.entries(mockCaller.projects)
      return {
        globalPermissions: mockCaller.global ? [...mockCaller.global] as any : [...((ROLE_PERMISSIONS as any)[mockCaller.role] || [])],
        projectPermissions: new Map(entries.map(([p, r]) => [p, [...((PROJECT_ROLE_PERMISSIONS as any)[r] || [])]])),
        projectRoles: new Map(entries as any),
        userRole: mockCaller.role as any
      }
    })
    await seed()
  })
  afterEach(() => jest.restoreAllMocks())

  describe('F32 / F33: organisation settings', () => {
    it('PUT organization refuses an unknown timezone, and a non-admin cannot make new users admins', async () => {
      as('admin')
      expect((await putOrganization(req('PUT', { timezone: 'Mars/Olympus' }))).status).toBe(400)
      expect((await putOrganization(req('PUT', { currency: 'XXX1' }))).status).toBe(400)
      as('project_manager')
      expect((await putOrganization(req('PUT', { defaultUserRole: 'admin' }))).status).toBe(403)
    })

    it('a holiday cannot be added to a holiday set that does not exist', async () => {
      await expect(createHoliday({
        holidaySetId: String(oid()), organizationId: String(mockOrg), actorId: mockCaller.id,
        name: 'Ghost day', date: '2026-12-25', type: 'public' as any, isFullDay: true
      } as any)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    })
  })

  describe('F22: deleting tasks and projects', () => {
    it('a QA engineer (task:delete everywhere) cannot delete a task in a project they are not on', async () => {
      const task = await makeTask(notMine)
      as('qa_engineer', { [String(mine._id)]: 'project_qa_lead' })
      expect((await deleteTask(req('DELETE'), ctx({ id: String(task._id) }))).status).toBe(404)
      expect(await Task.exists({ _id: task._id })).toBeTruthy()
      as('admin')
      expect((await deleteTask(req('DELETE'), ctx({ id: String(task._id) }))).status).toBe(200)
    })

    it('deleting a project is a soft delete: work is kept but no longer listed', async () => {
      const task = await makeTask(mine)
      as('admin')
      expect((await deleteProject(req('DELETE'), ctx({ id: String(mine._id) }))).status).toBe(200)
      const saved: any = await Project.findById(mine._id).lean()
      expect(saved.is_deleted).toBe(true)
      expect(await Task.exists({ _id: task._id })).toBeTruthy()
      const list = await (await listTasks(req('GET', undefined, 'http://localhost/api/tasks?limit=100'))).json()
      expect(JSON.stringify(list)).not.toContain(String(task._id))
    })
  })

  describe('F25: bulk task update', () => {
    it('refuses fields outside the allow-list and the removed delete action', async () => {
      const task = await makeTask(mine)
      as('admin')
      const bad = await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { project: String(notMine._id) } }))
      expect(bad.status).toBe(400)
      const del = await bulkTasks(req('POST', { action: 'delete', taskIds: [String(task._id)] }))
      expect(del.status).toBe(400)
      expect(await Task.exists({ _id: task._id })).toBeTruthy()
    })

    it('a tester cannot update tasks they cannot open', async () => {
      const task = await makeTask(notMine)
      as('tester', { [String(mine._id)]: 'project_tester' })
      const res = await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { status: 'done' } }))
      expect(res.status).toBe(404)
    })

    it('a sprint from another project is refused; a status from the project is accepted', async () => {
      const task = await makeTask(mine)
      const otherSprint = await Sprint.create({
        name: 'S', organization: mockOrg, project: notMine._id, createdBy: creator,
        status: 'planning', startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14'), capacity: 0
      })
      as('admin')
      const crossSprint = await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { sprint: String(otherSprint._id) } }))
      expect(crossSprint.status).toBe(400)
      expect((await crossSprint.json()).error).toMatch(/own project/)
      expect((await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { status: 'not-a-column' } }))).status).toBe(400)
      expect((await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { status: 'done' } }))).status).toBe(200)
    })
  })

  describe('bulk create', () => {
    it("stores each assignee's hourly rate from their user record, not from the request", async () => {
      await User.updateOne({ _id: me() }, { $set: { hourlyRate: 55 } })
      as('admin')
      const res = await bulkCreateTasks(req('POST', [
        { title: 'Rated', project: String(mine._id), assignedTo: [{ user: mockCaller.id, hourlyRate: 9999 }] }
      ]))
      expect(res.status).toBeLessThan(300)
      const task: any = await Task.findOne({ title: 'Rated' }).lean()
      expect(task.assignedTo).toHaveLength(1)
      expect(task.assignedTo[0].hourlyRate).toBe(55)
    })

    it('accepts an assignee who is on the project only through projectRoles, refuses an outsider', async () => {
      const qaLead = oid()
      await Project.updateOne({ _id: mine._id }, { $set: { projectRoles: [{ user: qaLead, role: 'project_qa_lead' }] } })
      as('admin')
      const ok = await bulkCreateTasks(req('POST', [{ title: 'For QA', project: String(mine._id), assignedTo: [String(qaLead)] }]))
      expect(ok.status).toBeLessThan(300)
      const outsider = await bulkCreateTasks(req('POST', [{ title: 'For nobody', project: String(mine._id), assignedTo: [String(oid())] }]))
      expect(outsider.status).toBe(400)
    })
  })

  describe('bulk CSV create', () => {
    it('uses the same assignee rule as bulk create', async () => {
      const qaLead = oid()
      await Project.updateOne({ _id: mine._id }, { $set: { projectRoles: [{ user: qaLead, role: 'project_qa_lead' }] } })
      as('admin')
      const ok = await bulkCsvTasks(req('POST', { action: 'create', tasks: [{ title: 'CSV QA', project: String(mine._id), assignedTo: [{ user: String(qaLead) }] }] }))
      expect(ok.status).toBeLessThan(300)
      const outsider = await bulkCsvTasks(req('POST', { action: 'create', tasks: [{ title: 'CSV nobody', project: String(mine._id), assignedTo: [{ user: String(oid()) }] }] }))
      expect(outsider.status).toBe(400)
      expect(await Task.exists({ title: 'CSV nobody' })).toBeFalsy()
    })

    it('the creator is always the caller; assignedBy is kept only for someone in the organisation', async () => {
      const colleague = await User.create({
        firstName: 'Col', lastName: 'League', email: 'col@example.test', password: 'hashed',
        role: 'team_member', organization: mockOrg, isActive: true
      })
      const stranger = oid()
      as('admin')
      const res = await bulkCsvTasks(req('POST', { action: 'create', tasks: [
        { title: 'By colleague', project: String(mine._id), assignedBy: String(colleague._id) },
        { title: 'By stranger', project: String(mine._id), assignedBy: String(stranger) }
      ] }))
      expect(res.status).toBeLessThan(300)
      const [byColleague, byStranger]: any[] = await Promise.all([
        Task.findOne({ title: 'By colleague' }).lean(), Task.findOne({ title: 'By stranger' }).lean()
      ])
      expect(String(byColleague.createdBy)).toBe(mockCaller.id)
      expect(String(byColleague.assignedBy)).toBe(String(colleague._id))
      expect(String(byStranger.createdBy)).toBe(mockCaller.id)
      expect(byStranger.assignedBy).toBeUndefined()
    })
  })

  describe('bulk move into an older sprint without an organization field', () => {
    const legacySprint = async (project: any) => {
      const sprint = await Sprint.create({
        name: 'Legacy', organization: mockOrg, project: project._id, createdBy: creator,
        status: 'planning', startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14'), capacity: 0
      })
      await Sprint.collection.updateOne({ _id: sprint._id }, { $unset: { organization: '' } })
      return sprint
    }

    it('works when the sprint project is in the caller organisation', async () => {
      const sprint = await legacySprint(mine)
      const task = await makeTask(mine)
      as('admin')
      const res = await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { sprint: String(sprint._id) } }))
      expect(res.status).toBe(200)
      expect(((await Sprint.findById(sprint._id).lean()) as any).tasks.map(String)).toContain(String(task._id))
    })

    it('is refused when the sprint project is in another organisation', async () => {
      const foreign = await Project.create({
        name: 'Foreign', organization: otherOrg, createdBy: creator, projectNumber: 3, startDate: new Date('2026-08-01')
      })
      const sprint = await legacySprint(foreign)
      const task = await makeTask(mine)
      as('admin')
      const res = await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { sprint: String(sprint._id) } }))
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('Sprint not found')
    })
  })

  describe('bulk move keeps sprint task lists in sync', () => {
    it('moving tasks adds them to the target sprint and removes them from the old one', async () => {
      const sprint = (name: string) => Sprint.create({
        name, organization: mockOrg, project: mine._id, createdBy: creator,
        status: 'planning', startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14'), capacity: 0
      })
      const from = await sprint('From')
      const to = await sprint('To')
      const task = await makeTask(mine, { sprint: from._id })
      await Sprint.updateOne({ _id: from._id }, { $addToSet: { tasks: task._id } })
      as('admin')
      const res = await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { sprint: String(to._id), status: 'todo' } }))
      expect(res.status).toBe(200)
      const [fromAfter, toAfter]: any[] = await Promise.all([Sprint.findById(from._id).lean(), Sprint.findById(to._id).lean()])
      expect(fromAfter.tasks.map(String)).not.toContain(String(task._id))
      expect(toAfter.tasks.map(String)).toContain(String(task._id))
      // back to the backlog: removed from the sprint, added nowhere
      await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { sprint: null, status: 'backlog' } }))
      expect(((await Sprint.findById(to._id).lean()) as any).tasks.map(String)).not.toContain(String(task._id))
    })
  })

  describe('bulk move records sprint activity', () => {
    it('logs sprint_task_added for the target sprint and sprint_task_removed for the old one', async () => {
      const sprint = (name: string) => Sprint.create({
        name, organization: mockOrg, project: mine._id, createdBy: creator,
        status: 'planning', startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14'), capacity: 0
      })
      const from = await sprint('From')
      const to = await sprint('To')
      const task = await makeTask(mine, { sprint: from._id })
      await Sprint.updateOne({ _id: from._id }, { $addToSet: { tasks: task._id } })
      as('admin')
      const res = await bulkTasks(req('POST', { action: 'update', taskIds: [String(task._id)], updates: { sprint: String(to._id), status: 'todo' } }))
      expect(res.status).toBe(200)
      // Logging runs after the response, so wait for it.
      let entries: any[] = []
      for (let i = 0; i < 40 && entries.length < 2; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 25))
        entries = await ActivityLog.find({ entityType: 'sprint' }).lean()
      }
      const byAction = Object.fromEntries(entries.map((entry: any) => [entry.action, entry]))
      expect(String(byAction.sprint_task_added.entityId)).toBe(String(to._id))
      expect(byAction.sprint_task_added.entityName).toBe('To')
      expect(byAction.sprint_task_added.details.taskId).toBe(String(task._id))
      expect(String(byAction.sprint_task_removed.entityId)).toBe(String(from._id))
      expect(String(byAction.sprint_task_added.project)).toBe(String(mine._id))
    })
  })

  describe('F30: time administration', () => {
    const entry = (user: mongoose.Types.ObjectId, extra: Record<string, unknown> = {}) => TimeEntry.create({
      user, organization: mockOrg, project: mine._id, description: 'work',
      startTime: new Date(Date.now() - 3 * 3600000), endTime: new Date(Date.now() - 2 * 3600000), duration: 60, ...extra
    })

    it('nobody approves their own time; others in the organisation can be approved', async () => {
      const own = await entry(me())
      const someoneElse = await entry(oid())
      as('human_resource')
      const self = await approveTime(req('POST', { timeEntryIds: [String(own._id)], action: 'approve' }))
      expect(self.status).toBe(403)
      expect(((await TimeEntry.findById(own._id).lean()) as any).isApproved).toBeFalsy()
      const other = await approveTime(req('POST', { timeEntryIds: [String(someoneElse._id)], action: 'approve', approvedBy: mockCaller.id }))
      expect(other.status).toBe(200)
      const saved: any = await TimeEntry.findById(someoneElse._id).lean()
      expect(saved.isApproved).toBe(true)
      expect(String(saved.approvedBy)).toBe(mockCaller.id)
    })

    it('entries in another organisation are never approved', async () => {
      const foreign = await entry(oid(), { organization: otherOrg })
      as('admin')
      expect((await approveTime(req('POST', { timeEntryIds: [String(foreign._id)], action: 'approve' }))).status).toBe(403)
      expect(((await TimeEntry.findById(foreign._id).lean()) as any).isApproved).toBeFalsy()
    })

    it('an older entry can be re-saved with the same times (description only); moving its times is still limited', async () => {
      await TimeTrackingSettings.create({ organization: mockOrg, pastTimeLimitDays: 1, allowFutureTime: false })
      const start = new Date(Date.now() - 10 * 86400000)
      start.setSeconds(25, 0)
      const end = new Date(start.getTime() + 3600000)
      const old = await entry(me(), { startTime: start, endTime: end, duration: 60 })
      as('team_member')
      // The edit form re-sends start and end without seconds.
      const minute = (d: Date) => new Date(Math.floor(d.getTime() / 60000) * 60000).toISOString()
      const same = await putEntry(req('PUT', { description: 'fixed typo', startTime: minute(start), endTime: minute(end) }), ctx({ id: String(old._id) }))
      expect(same.status).toBe(200)
      expect(((await TimeEntry.findById(old._id).lean()) as any).description).toBe('fixed typo')
      const moved = await putEntry(req('PUT', { startTime: minute(new Date(start.getTime() - 3600000)), endTime: minute(end) }), ctx({ id: String(old._id) }))
      expect(moved.status).toBe(400)
    })

    it('changing the start of a running entry recomputes its duration up to now', async () => {
      const running = await entry(me(), { startTime: new Date(Date.now() - 30 * 60000), endTime: undefined, duration: 0 })
      as('team_member')
      const res = await putEntry(req('PUT', { startTime: new Date(Date.now() - 90 * 60000).toISOString() }), ctx({ id: String(running._id) }))
      expect(res.status).toBe(200)
      const saved: any = await TimeEntry.findById(running._id).lean()
      expect(saved.endTime).toBeFalsy()
      expect(saved.duration).toBeGreaterThanOrEqual(89)
      expect(saved.duration).toBeLessThanOrEqual(91)
    })

    it('no time is logged and no timer started on a deleted project', async () => {
      await Project.updateOne({ _id: mine._id }, { $set: { is_deleted: true } })
      as('admin')
      const logged = await createEntry(req('POST', {
        userId: mockCaller.id, projectId: String(mine._id), description: 'late',
        startTime: new Date(Date.now() - 2 * 3600000).toISOString(), endTime: new Date(Date.now() - 3600000).toISOString()
      }))
      expect(logged.status).toBe(403)
      const timer = await startTimer(req('POST', { projectId: String(mine._id), description: 'late' }))
      expect(timer.status).toBe(403)
      expect(await ActiveTimer.exists({ user: me() })).toBeFalsy()
    })

    it('the owner can edit and delete an entry that was approved automatically', async () => {
      // No approval needed: saved as approved, but nobody approved it.
      const own = await entry(me(), { isApproved: true })
      as('team_member', { [String(mine._id)]: 'project_member' })
      const edited = await putEntry(req('PUT', { description: 'typo fixed' }), ctx({ id: String(own._id) }))
      expect(edited.status).toBe(200)
      as('human_resource')
      expect((await deleteEntry(req('DELETE'), ctx({ id: String(own._id) }))).status).toBe(200)
    })

    it('the owner cannot edit an entry someone approved', async () => {
      const own = await entry(me(), { isApproved: true, approvedBy: oid() })
      as('team_member', { [String(mine._id)]: 'project_member' })
      const res = await putEntry(req('PUT', { description: 'changed' }), ctx({ id: String(own._id) }))
      expect(res.status).toBe(400)
      expect((await res.json()).error).toBe('Cannot modify approved time entry')
    })

    it('the owner cannot delete an approved entry', async () => {
      const own = await entry(me(), { isApproved: true, approvedBy: oid() })
      as('human_resource')
      expect((await deleteEntry(req('DELETE'), ctx({ id: String(own._id) }))).status).toBe(400)
      expect(await TimeEntry.exists({ _id: own._id })).toBeTruthy()
    })
  })

  describe('F26: completing a sprint into another project', () => {
    it('is refused', async () => {
      const sprint = (p: any, status: string) => Sprint.create({
        name: `${p.name} S`, organization: mockOrg, project: p._id, createdBy: creator,
        status, startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14'), capacity: 0
      })
      const active = await sprint(mine, 'active')
      const target = await sprint(notMine, 'planning')
      const task = await makeTask(mine, { sprint: active._id })
      as('admin')
      const res = await completeSprint(req('POST', { targetSprintId: String(target._id), selectedTaskIds: [String(task._id)] }), ctx({ id: String(active._id) }))
      expect(res.status).toBe(400)
      expect((await res.json()).error).toMatch(/same project/)
      expect(String(((await Task.findById(task._id).lean()) as any).sprint)).toBe(String(active._id))
    })
  })

  describe('F14: sprint events', () => {
    it('only the facilitator or a sprint manager changes or deletes an event', async () => {
      const sprint = await Sprint.create({
        name: 'S', organization: mockOrg, project: mine._id, createdBy: creator,
        status: 'active', startDate: new Date('2026-12-01'), endDate: new Date('2026-12-14'), capacity: 0
      })
      const event = await SprintEvent.create({
        sprint: sprint._id, project: mine._id, eventType: 'planning', title: 'Planning',
        scheduledDate: new Date('2026-12-02'), duration: 60, facilitator: oid(), attendees: [me()]
      })
      as('team_member', { [String(mine._id)]: 'project_member' })
      expect((await patchEvent(req('PATCH', { title: 'x' }), ctx({ id: String(event._id) }))).status).toBe(403)
      expect((await deleteEvent(req('DELETE'), ctx({ id: String(event._id) }))).status).toBe(403)
      as('project_manager', { [String(mine._id)]: 'project_manager' })
      expect((await patchEvent(req('PATCH', { title: 'x' }), ctx({ id: String(event._id) }))).status).toBe(200)
    })
  })

  describe('F18 tail: project statuses', () => {
    it('allows the project columns and backlog, nothing else', async () => {
      const allowed = await allowedTaskStatuses(mine._id, mockOrg)
      expect(allowed.has('backlog')).toBe(true)
      expect(allowed.has('done')).toBe(true)
      expect(allowed.has('anything at all')).toBe(false)
    })
  })

  describe('F27: project team, budget and capacity', () => {
    const custom = [Permission.PROJECT_UPDATE, Permission.PROJECT_VIEW_ALL, Permission.PROJECT_READ]

    it('project:update alone cannot change the budget or the team, but can re-send them unchanged', async () => {
      as('custom', {}, custom)
      const project: any = await Project.findById(mine._id).lean()
      const same = { budget: project.budget, teamMembers: [{ memberId: mockCaller.id }], description: 'ok' }
      expect((await putProject(req('PUT', same), ctx({ id: String(mine._id) }))).status).toBe(200)
      const budgetChange = await putProject(req('PUT', { budget: { ...project.budget, total: 999999 } }), ctx({ id: String(mine._id) }))
      expect(budgetChange.status).toBe(403)
      expect((await budgetChange.json()).error).toMatch(/budget/)
      expect((await putProject(req('PUT', { teamMembers: [{ memberId: mockCaller.id }, { memberId: String(oid()) }] }), ctx({ id: String(mine._id) }))).status).toBe(403)
      const saved: any = await Project.findById(mine._id).lean()
      expect(saved.budget.total).toBe(1000)
      expect(saved.teamMembers).toHaveLength(1)
    })

    it('a currency-only budget change is saved for financial:manage_budget, ignored (not refused) without it', async () => {
      const project: any = await Project.findById(mine._id).lean()
      // The edit form always sends the organisation currency, so this must not
      // block the rest of the edit.
      as('custom', {}, custom)
      const without = await putProject(req('PUT', { budget: { ...project.budget, currency: 'EUR' }, description: 'still saved' }), ctx({ id: String(mine._id) }))
      expect(without.status).toBe(200)
      const unchanged: any = await Project.findById(mine._id).lean()
      expect(unchanged.budget.currency).toBe('USD')
      expect(unchanged.description).toBe('still saved')
      as('custom', {}, [...custom, Permission.FINANCIAL_MANAGE_BUDGET])
      expect((await putProject(req('PUT', { budget: { ...project.budget, currency: 'EUR' } }), ctx({ id: String(mine._id) }))).status).toBe(200)
      const saved: any = await Project.findById(mine._id).lean()
      expect(saved.budget.currency).toBe('EUR')
      expect(saved.budget.total).toBe(1000)
    })

    it('project PUT ignores fields it does not handle: no soft delete, no dotted budget or team paths', async () => {
      as('custom', {}, custom)
      const id = String(mine._id)
      const res = await putProject(req('PUT', {
        is_deleted: true,
        deletedAt: new Date().toISOString(),
        deletedBy: String(oid()),
        organization: String(oid()),
        createdBy: String(oid()),
        'budget.total': 999999,
        'budget.defaultHourlyRate': 80,
        'teamMembers.0.hourlyRate': 500,
        name: 'renamed'
      }), ctx({ id }))
      expect(res.status).toBe(200)
      const saved: any = await Project.findById(mine._id).lean()
      expect(saved.name).toBe('renamed')
      expect(saved.is_deleted).not.toBe(true)
      expect(saved.deletedAt).toBeUndefined()
      expect(String(saved.organization)).toBe(String(mockOrg))
      expect(saved.budget.total).toBe(1000)
      expect(saved.budget.defaultHourlyRate).not.toBe(80)
      expect(saved.teamMembers[0]?.hourlyRate).not.toBe(500)
    })

    it('capacity is only stored for people on the team', async () => {
      as('admin')
      const outsider = await putCapacity(req('PUT', { memberId: String(oid()), dailyCapacityHours: 6 }), ctx({ id: String(mine._id) }))
      expect(outsider.status).toBe(422)
      expect(JSON.stringify(await outsider.json())).toMatch(/not on this project team/)
      const member = await putCapacity(req('PUT', { memberId: mockCaller.id, dailyCapacityHours: 6 }), ctx({ id: String(mine._id) }))
      expect(member.status).toBeLessThan(300)
    })
  })

  describe('F29: finance values', () => {
    it('budget create checks amount and category; an update without amount keeps the total', async () => {
      as('admin')
      expect((await createBudget(req('POST', { projectId: String(mine._id), amount: -5, category: 'materials' }))).status).toBe(400)
      expect((await createBudget(req('POST', { projectId: String(mine._id), amount: 5, category: 'bogus' }))).status).toBe(400)
      const created = await createBudget(req('POST', { projectId: String(mine._id), amount: 100, category: 'materials', description: 'd' }))
      expect(created.status).toBe(201)
      const entry: any = await BudgetEntry.findOne({ project: mine._id }).lean()
      const res = await updateBudget(req('PUT', { description: 'only the text' }), ctx({ id: String(entry._id) }))
      expect(res.status).toBe(200)
      const project: any = await Project.findById(mine._id).lean()
      expect(project.budget.total).toBe(1100)
    })

    it('burn rate reports missing fields as 400, not 500', async () => {
      as('admin')
      const burn = await createBurnRate(req('POST', { projectId: String(mine._id), date: '2026-12-01' }))
      expect(burn.status).toBe(400)
      expect((await burn.json()).error).toMatch(/utilization/)
    })

    it('an expense total is unit price x quantity, whatever is sent', async () => {
      as('admin')
      const res = await createExpense(req('POST', {
        name: 'Laptop', unitPrice: 10, quantity: 3, fullAmount: 99999, expenseDate: '2026-12-01', category: 'materials'
      }), ctx({ id: String(mine._id) }))
      expect(res.status).toBeLessThan(300)
      const saved: any = await Expense.findOne({ project: mine._id }).lean()
      expect(saved.fullAmount).toBe(30)
    })
  })

  describe('F31: removing a member', () => {
    it('deactivates the account instead of deleting it', async () => {
      const member = await User.create({
        firstName: 'Gone', lastName: 'Soon', email: 'gone@example.test', password: 'hashed',
        role: 'team_member', organization: mockOrg, isActive: true
      })
      as('admin')
      const res = await removeMember(req('DELETE', undefined, `http://localhost/api/members?memberId=${member._id}`))
      expect(res.status).toBe(200)
      const saved: any = await User.findById(member._id).lean()
      expect(saved).toBeTruthy()
      expect(saved.isActive).toBe(false)
    })

    it('inviting a removed member again points to reactivation instead of a generic "already exists"', async () => {
      const member = await User.create({
        firstName: 'Gone', lastName: 'Soon', email: 'gone@example.test', password: 'hashed',
        role: 'team_member', organization: mockOrg, isActive: true
      })
      as('admin')
      expect((await removeMember(req('DELETE', undefined, `http://localhost/api/members?memberId=${member._id}`))).status).toBe(200)
      const res = await inviteMember(req('POST', { email: 'gone@example.test', role: 'team_member' }))
      expect(res.status).toBe(400)
      const body = await res.json()
      expect(body.code).toBe('USER_INACTIVE')
      expect(body.error).toMatch(/Reactivate/)
      // an active member keeps the plain message
      const active = await inviteMember(req('POST', { email: 'me@example.test', role: 'team_member' }))
      expect(active.status).toBe(400)
      expect((await active.json()).error).toBe('User already exists in this organization')
      // nothing was reactivated or invited
      expect(((await User.findById(member._id).lean()) as any).isActive).toBe(false)
    })
  })

  describe('F23: comments', () => {
    it('a project member cannot comment on a task in their project that they cannot open', async () => {
      const task = await makeTask(mine)
      as('team_member', { [String(mine._id)]: 'project_member' })
      expect((await addComment(req('POST', { content: 'hi' }), ctx({ id: String(task._id) }))).status).toBe(404)
      await Task.updateOne({ _id: task._id }, { $set: { assignedTo: [{ user: me() }] } })
      expect((await addComment(req('POST', { content: 'hi' }), ctx({ id: String(task._id) }))).status).toBeLessThan(300)
    })
  })

  describe('F28: stand-up settings and calendar', () => {
    it('refuses a non-https meeting link and a factor change that would skip the points migration', async () => {
      as('admin')
      const link = await putStandupSettings(req('PUT', { meetingUrl: 'javascript:alert(1)' }), ctx({ id: String(mine._id) }))
      expect(link.status).toBe(422)
      expect(JSON.stringify(await link.json())).toMatch(/https/)
      await ProjectStandupSettings.create({ organization: mockOrg, project: mine._id, pointsToHours: 4 })
      await makeTask(mine, { estimateUnit: 'story_points', estimateValue: 3, originalEstimateMinutes: 720 })
      const factor = await putStandupSettings(req('PUT', { pointsToHours: 8 }), ctx({ id: String(mine._id) }))
      expect(factor.status).toBe(422)
      expect(JSON.stringify(await factor.json())).toMatch(/points migration/)
      expect((await putStandupSettings(req('PUT', { pointsToHours: 4, meetingUrl: 'https://meet.example.com/x' }), ctx({ id: String(mine._id) }))).status).toBe(200)
    })

    it('a calendar update keeps the fields it was not sent', async () => {
      as('admin')
      await WorkingCalendar.create({
        scope: 'project', organization: mockOrg, project: mine._id, workingDaysOfWeek: [1, 2, 3, 4, 5],
        standardMinutesPerDay: 360, timezone: 'UTC', subscribedHolidaySets: [], overrides: []
      })
      const res = await putCalendar(req('PUT', { workingDaysOfWeek: [1, 2, 3, 4] }), ctx({ id: String(mine._id) }))
      expect(res.status).toBe(200)
      const saved: any = await WorkingCalendar.findOne({ project: mine._id, scope: 'project' }).lean()
      expect(saved.standardMinutesPerDay).toBe(360)
      expect(saved.workingDaysOfWeek).toEqual([1, 2, 3, 4])
    })
  })

  describe('PR 954 review: currency', () => {
    const save = (body: Record<string, unknown>) => putOrganization(req('PUT', body))

    it.each(['MXN', 'RUB'])('accepts %s, which the settings page offers', async (currency) => {
      as('admin')
      expect((await save({ currency })).status).toBe(200)
    })

    it('saves other settings when the stored currency is unchanged but not in the list', async () => {
      await Organization.updateOne({ _id: mockOrg }, { $set: { currency: 'AWG' } })
      as('admin')
      expect((await save({ name: 'Renamed', currency: 'AWG' })).status).toBe(200)
      expect((await save({ currency: 'XXX1' })).status).toBe(400)
    })
  })

  describe('PR 954 review: deleted projects', () => {
    const remove = () => Project.updateOne({ _id: mine._id }, { $set: { is_deleted: true } })

    it('CSV import neither resolves nor creates tasks in one', async () => {
      await remove()
      as('admin')
      const resolved = await (await bulkCsvTasks(req('POST', { action: 'resolve', projectNames: ['Mine'], assigneeIdentifiers: [] }))).json()
      expect(JSON.stringify(resolved)).not.toContain(String(mine._id))
      const res = await bulkCsvTasks(req('POST', { action: 'create', tasks: [{ title: 'CSV ghost', project: String(mine._id) }] }))
      expect(res.status).toBe(404)
      expect(await Task.exists({ title: 'CSV ghost' })).toBeFalsy()
    })

    it('bulk create refuses one, even for an admin', async () => {
      await remove()
      as('admin')
      const res = await bulkCreateTasks(req('POST', [{ title: 'Bulk ghost', project: String(mine._id) }]))
      expect(res.status).toBe(404)
      expect(await Task.exists({ title: 'Bulk ghost' })).toBeFalsy()
    })

    it('no sprint is created in one', async () => {
      await remove()
      as('admin')
      const res = await createSprint(req('POST', { name: 'Ghost sprint', project: String(mine._id), startDate: '2027-01-04', endDate: '2027-01-15' }))
      expect(res.status).toBe(404)
      expect(await Sprint.exists({ name: 'Ghost sprint' })).toBeFalsy()
    })

    it('it is not offered for manual time logging', async () => {
      await remove()
      const res = await employeeProjects(req('GET', undefined, `http://localhost/x?employeeId=${mockCaller.id}`))
      const body = await res.json()
      expect(res.status).toBe(200)
      expect(body.projects.map((p: any) => p.name)).not.toContain('Mine')
    })

    it('it is not offered in resource allocation', async () => {
      await Project.updateMany({}, { $set: { status: 'active' } })
      await remove()
      const rows = await Project.find(activeProjectFilter(String(mockOrg))).lean()
      expect(rows.map((p: any) => p.name)).toEqual(['Not mine'])
    })
  })

  describe('PR 954 review: the first calendar override keeps what the project inherited', () => {
    const add = () => addOverride(req('POST', { date: '2027-03-10', name: 'Team offsite', effect: 'non_working' }), ctx({ id: String(mine._id) }))
    const own = async () => (await WorkingCalendar.findOne({ project: mine._id, scope: 'project' }).lean()) as any

    it('copies holiday sets, working days, hours and timezone', async () => {
      const holidaySet = oid()
      await Organization.updateOne({ _id: mockOrg }, { $set: { timezone: 'Asia/Colombo' } })
      await WorkingCalendar.create({
        scope: 'organization', organization: mockOrg, workingDaysOfWeek: [0, 1, 2, 3, 4],
        standardMinutesPerDay: 420, timezone: 'UTC', subscribedHolidaySets: [holidaySet], overrides: []
      })
      as('admin')
      expect((await add()).status).toBe(201)
      const calendar = await own()
      expect(calendar.subscribedHolidaySets.map(String)).toEqual([String(holidaySet)])
      expect(calendar.workingDaysOfWeek).toEqual([0, 1, 2, 3, 4])
      expect(calendar.standardMinutesPerDay).toBe(420)
      expect(calendar.timezone).toBe('Asia/Colombo')
      expect(calendar.overrides).toHaveLength(1)
    })

    it('leaves a calendar the project already has as it is', async () => {
      await WorkingCalendar.create({
        scope: 'organization', organization: mockOrg, workingDaysOfWeek: [0, 1, 2, 3, 4],
        standardMinutesPerDay: 420, timezone: 'UTC', subscribedHolidaySets: [oid()], overrides: []
      })
      await WorkingCalendar.create({
        scope: 'project', organization: mockOrg, project: mine._id, workingDaysOfWeek: [1, 2],
        standardMinutesPerDay: 360, timezone: 'UTC', subscribedHolidaySets: [], overrides: []
      })
      as('admin')
      expect((await add()).status).toBe(201)
      const calendar = await own()
      expect(calendar.workingDaysOfWeek).toEqual([1, 2])
      expect(calendar.subscribedHolidaySets).toEqual([])
      expect(calendar.overrides).toHaveLength(1)
    })
  })

  describe('Q6: viewers and clients do not create work items', () => {
    it('a viewer on the team gets no create permissions; a team member does', async () => {
      ;(PermissionService.getUserPermissions as jest.Mock).mockRestore()
      await User.updateOne({ _id: me() }, { $set: { role: 'viewer' } })
      const viewer = await PermissionService.getUserPermissions(mockCaller.id)
      expect(viewer.projectPermissions.get(String(mine._id))).not.toContain(Permission.TASK_CREATE)
      expect(viewer.projectPermissions.get(String(mine._id))).not.toContain(Permission.STORY_CREATE)
      await User.updateOne({ _id: me() }, { $set: { role: 'team_member' } })
      const member = await PermissionService.getUserPermissions(mockCaller.id)
      expect(member.projectPermissions.get(String(mine._id))).toContain(Permission.TASK_CREATE)
    })

    it('a story needs story:create in the project', async () => {
      as('viewer', { [String(mine._id)]: 'project_viewer' })
      const res = await createStory(req('POST', { title: 'S', project: String(mine._id), storyPoints: 3, acceptanceCriteria: ['a'] }))
      expect(res.status).toBe(403)
    })
  })
})
