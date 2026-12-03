/**
 * PR #927 follow-up review, second round (MCP read tools):
 * - F15: reporting:view and financial:read are GLOBAL permissions every role
 *   holds, so /api/reports ignored the project it was given, and
 *   /api/reports/projects and /api/reports/team showed every project and user
 *   in the database (no organisation filter) to viewers and clients.
 * - F16: GET /api/test-executions only checked access when projectId was given.
 * - F12: the template routes checked only sign-in and trusted the client's
 *   organizationId; a search also dropped the organisation filter.
 * - /api/docs returned internal docs to anyone.
 * - GET /api/projects/:id/team sent raw Mongoose documents ($__parent carried
 *   the project's budget and rates), every member's rate, and had no project
 *   access check.
 *
 * Runs the real handlers against the in-memory database. Sign-in and the
 * permission loader are mocked so each test picks who is calling.
 */
import mongoose from 'mongoose'
import { NextRequest } from 'next/server'

import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import { User } from '@/models/User'
import { TestExecution } from '@/models/TestExecution'
import { ProjectTemplate } from '@/models/ProjectTemplate'
import '@/models'

import { useMongo } from '@/lib/standup/__tests__/helpers/mongo'
import { PermissionService } from '@/lib/permissions/permission-service'
import { ROLE_PERMISSIONS } from '@/lib/permissions/permission-definitions'

const mockOrg = new mongoose.Types.ObjectId()
const otherOrg = new mongoose.Types.ObjectId()
const mockCaller = {
  id: String(new mongoose.Types.ObjectId()),
  role: 'viewer',
  projects: [] as string[],
  signedIn: true
}

jest.mock('@/lib/db-config', () => ({
  __esModule: true,
  default: jest.fn().mockResolvedValue(undefined),
  connectDB: jest.fn().mockResolvedValue(undefined)
}))
jest.mock('@/lib/auth-utils', () => ({
  authenticateUser: jest.fn(async () =>
    mockCaller.signedIn
      ? { user: { id: mockCaller.id, organization: String(mockOrg), role: mockCaller.role } }
      : { error: 'Unauthorized', status: 401 }
  )
}))

import { GET as reports } from '@/app/api/reports/route'
import { GET as projectReports } from '@/app/api/reports/projects/route'
import { GET as teamReports } from '@/app/api/reports/team/route'
import { GET as testExecutions } from '@/app/api/test-executions/route'
import { GET as listProjectTemplates, POST as createProjectTemplate } from '@/app/api/templates/projects/route'
import { POST as createTaskTemplate } from '@/app/api/templates/tasks/route'
import { GET as docs } from '@/app/api/docs/route'
import { GET as projectTeam } from '@/app/api/projects/[id]/team/route'
import { GET as getProject, PUT as updateProject } from '@/app/api/projects/[id]/route'

/** Who is calling: a global role plus the projects they are on (as project_member). */
const as = (role: string, projects: string[] = []) => {
  mockCaller.role = role
  mockCaller.projects = projects
  mockCaller.signedIn = true
}
const anonymous = () => { mockCaller.signedIn = false }

let mine: any
let notMine: any
let foreign: any
const ana = new mongoose.Types.ObjectId() // on Mine
const ben = new mongoose.Types.ObjectId() // on Not mine only
const zed = new mongoose.Types.ObjectId() // other organisation

async function seed() {
  const creator = new mongoose.Types.ObjectId()
  for (const [_id, firstName, organization, hourlyRate] of [
    [ana, 'Ana', mockOrg, 40], [ben, 'Ben', mockOrg, 55], [zed, 'Zed', otherOrg, 70]
  ] as const) {
    await User.create({
      _id, firstName, lastName: 'Test', email: `${firstName.toLowerCase()}@example.test`,
      password: 'hashed', role: 'team_member', organization, hourlyRate, isActive: true
    })
  }

  const project = (name: string, organization: mongoose.Types.ObjectId, projectNumber: number, member: any) =>
    Project.create({
      name, organization, createdBy: creator, projectNumber, startDate: new Date('2026-08-01'),
      status: 'active',
      budget: { total: 50000, spent: 1200 },
      teamMembers: [{ memberId: member, hourlyRate: 99 }],
      memberRates: [{ user: member, hourlyRate: 99 }],
      projectRoles: [{ user: member, role: 'project_member', assignedBy: creator }]
    })
  mine = await project('Mine', mockOrg, 1, ana)
  notMine = await project('Not mine', mockOrg, 2, ben)
  foreign = await project('Other org', otherOrg, 3, zed)

  let n = 1
  for (const [p, user] of [[mine, ana], [notMine, ben], [notMine, ana], [foreign, zed]] as const) {
    await Task.create({
      title: `${p.name} task ${n}`, organization: p.organization, project: p._id, createdBy: creator,
      taskNumber: n, displayId: `T-${n++}`, status: 'done', assignedTo: [{ user }]
    })
    await TestExecution.create({
      testCase: new mongoose.Types.ObjectId(), organization: p.organization, project: p._id,
      executedBy: user, status: 'passed', actualResult: `${p.name} run`
    })
  }

  const template = (name: string, organization: mongoose.Types.ObjectId, isPublic = false) =>
    ProjectTemplate.create({
      name, organization, createdBy: creator, isPublic, category: 'general',
      template: { name, startDate: new Date('2026-08-01') }
    })
  await template('Our template', mockOrg)
  await template('Their secret template', otherOrg)
}

const get = (handler: any, url: string, ctx?: any) => handler(new NextRequest(`http://localhost${url}`), ctx)
const post = (handler: any, url: string, body: unknown) =>
  handler(new NextRequest(`http://localhost${url}`, { method: 'POST', body: JSON.stringify(body) }))

describe('reports, test lists, templates, docs and project team are scoped to the caller', () => {
  useMongo()
  beforeEach(async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(PermissionService, 'getUserPermissions').mockImplementation(async () => ({
      globalPermissions: [...((ROLE_PERMISSIONS as any)[mockCaller.role] || [])],
      projectPermissions: new Map(mockCaller.projects.map((p) => [p, []])),
      projectRoles: new Map(mockCaller.projects.map((p) => [p, 'project_member' as any])),
      userRole: mockCaller.role as any
    }))
    await seed()
  })
  afterEach(() => jest.restoreAllMocks())

  describe('F15: GET /api/reports', () => {
    it('a viewer gets the budget report of their own project', async () => {
      as('viewer', [String(mine._id)])
      const res = await get(reports, `/api/reports?type=budget&projectId=${mine._id}`)
      expect(res.status).toBe(200)
    })

    it('a viewer and a client cannot read a project they are not on', async () => {
      for (const role of ['viewer', 'client']) {
        as(role, [String(mine._id)])
        const res = await get(reports, `/api/reports?type=budget&projectId=${notMine._id}`)
        expect(res.status).toBe(403)
      }
    })

    it('even an admin cannot read another organisation\'s project', async () => {
      as('admin')
      expect((await get(reports, `/api/reports?type=budget&projectId=${foreign._id}`)).status).toBe(404)
      expect((await get(reports, `/api/reports?type=budget&projectId=${notMine._id}`)).status).toBe(200)
    })
  })

  describe('F15: GET /api/reports/projects', () => {
    const names = async () => {
      const res = await get(projectReports, '/api/reports/projects')
      return { status: res.status, body: res.status === 200 ? await res.json() : null }
    }

    it('a viewer sees only their own projects, without member rates', async () => {
      as('viewer', [String(mine._id)])
      const { status, body } = await names()
      expect(status).toBe(200)
      expect(body.projects.map((p: any) => p.name)).toEqual(['Mine'])
      expect(body.projects[0].memberRates).toBeUndefined()
      expect(JSON.stringify(body.projects[0].teamMembers)).not.toContain('hourlyRate')
    })

    it('hides the default hourly rate without budget:handling, as the project page does', async () => {
      await Project.updateOne({ _id: mine._id }, { $set: { 'budget.defaultHourlyRate': 77 } })
      as('viewer', [String(mine._id)])
      const { body } = await names()
      expect(body.projects[0].budget.defaultHourlyRate).toBeUndefined()
      expect(body.projects[0].budget.total).toBe(50000)
      as('admin')
      const admin = await names()
      expect(admin.body.projects.find((p: any) => p.name === 'Mine').budget.defaultHourlyRate).toBe(77)
    })

    it('an admin sees their whole organisation, never another one', async () => {
      as('admin')
      const { body } = await names()
      expect(body.projects.map((p: any) => p.name).sort()).toEqual(['Mine', 'Not mine'])
    })
  })

  describe('F15: GET /api/reports/team', () => {
    const team = async () => {
      const body = await (await get(teamReports, '/api/reports/team')).json()
      return Object.fromEntries(body.members.map((m: any) => [m.firstName, m.stats.totalTasks]))
    }

    it('a viewer sees only the people on their projects and only work in those projects', async () => {
      as('viewer', [String(mine._id)])
      // Ana also has a task in "Not mine": it is not counted.
      expect(await team()).toEqual({ Ana: 1 })
    })

    it('an admin sees their organisation\'s people, never another organisation\'s', async () => {
      as('admin')
      expect(await team()).toEqual({ Ana: 2, Ben: 1 })
    })
  })

  describe('F16: GET /api/test-executions', () => {
    const runs = async (query = '') => {
      const res = await get(testExecutions, `/api/test-executions${query}`)
      return { status: res.status, runs: res.status === 200 ? (await res.json()).data.map((e: any) => e.actualResult).sort() : [] }
    }

    it('without projectId, a team member sees only executions in their projects', async () => {
      as('team_member', [String(mine._id)])
      expect(await runs()).toEqual({ status: 200, runs: ['Mine run'] })
    })

    it('a team member cannot ask for a project they are not on', async () => {
      as('team_member', [String(mine._id)])
      expect((await runs(`?projectId=${notMine._id}`)).status).toBe(403)
    })

    it('a tester (test_execution:read) still sees the whole organisation', async () => {
      as('tester')
      expect(await runs()).toEqual({ status: 200, runs: ['Mine run', 'Not mine run', 'Not mine run'] })
    })

    it('another organisation\'s project is not found', async () => {
      as('admin')
      expect((await runs(`?projectId=${foreign._id}`)).status).toBe(404)
    })
  })

  describe('F12: template routes', () => {
    const body = { name: 'T', category: 'general', template: { name: 'T', startDate: '2026-08-01' } }

    it('creating a template needs project:create / task:create', async () => {
      as('viewer')
      expect((await post(createProjectTemplate, '/api/templates/projects', body)).status).toBe(403)
      expect((await post(createTaskTemplate, '/api/templates/tasks', { ...body, template: { title: 'T' } })).status).toBe(403)
    })

    it('nobody can create a template in another organisation', async () => {
      as('admin')
      const res = await post(createProjectTemplate, '/api/templates/projects', { ...body, organizationId: String(otherOrg) })
      expect(res.status).toBe(403)
    })

    it('a template is created in the caller\'s organisation', async () => {
      as('admin')
      const res = await post(createProjectTemplate, '/api/templates/projects', body)
      expect(res.status).toBe(200)
      expect(String((await res.json()).organization)).toBe(String(mockOrg))
    })

    it('listing another organisation\'s templates is refused', async () => {
      as('viewer')
      expect((await get(listProjectTemplates, `/api/templates/projects?organizationId=${otherOrg}`)).status).toBe(403)
    })

    it('a search no longer returns other organisations\' private templates', async () => {
      as('viewer')
      const res = await get(listProjectTemplates, `/api/templates/projects?organizationId=${mockOrg}&search=template`)
      expect((await res.json()).map((t: any) => t.name)).toEqual(['Our template'])
    })
  })

  describe('/api/docs', () => {
    const visibilities = (docsList: any[]) => Array.from(new Set(docsList.map((d) => d.visibility))).sort()

    it('anonymous callers get public docs only', async () => {
      anonymous()
      const index = await (await get(docs, '/api/docs?action=index')).json()
      expect(visibilities(index.nodes)).toEqual(['public'])
      expect(Object.values(index.bySlug).every((d: any) => d.visibility === 'public')).toBe(true)
      expect((await get(docs, '/api/docs?action=filter&visibility=internal')).status).toBe(401)
      const filtered = await (await get(docs, '/api/docs?action=filter')).json()
      expect(visibilities(filtered)).toEqual(['public'])
    })

    it('signed-in users get internal docs', async () => {
      as('viewer')
      const filtered = await (await get(docs, '/api/docs?action=filter&visibility=internal')).json()
      expect(filtered.length).toBeGreaterThan(0)
      expect(visibilities(filtered)).toEqual(['internal'])
    })
  })

  describe('GET /api/projects/:id/team', () => {
    const team = (projectId: any) => get(projectTeam, `/api/projects/${projectId}/team`, { params: { id: String(projectId) } })

    it('sends plain objects: no Mongoose internals, budget or rates without budget:handling', async () => {
      as('viewer', [String(mine._id)])
      const res = await team(mine._id)
      expect(res.status).toBe(200)
      const text = await res.text()
      expect(text).not.toContain('$__')
      expect(text).not.toContain('memberRates')
      expect(text).not.toContain('hourlyRate')
      expect(text).not.toContain('50000')
    })

    it('available members leave out the current team', async () => {
      as('admin')
      const body = await (await team(mine._id)).json()
      expect(body.data.availableMembers.map((m: any) => m.firstName)).toEqual(['Ben'])
      expect(body.data.availableMembers[0].hourlyRate).toBe(55)
    })

    it('a member of the organisation who is not on the project is refused', async () => {
      as('team_member', [String(mine._id)])
      expect((await team(notMine._id)).status).toBe(403)
    })
  })

  describe('GET / PUT /api/projects/:id', () => {
    const ctx = (p: any) => ({ params: { id: String(p._id) } })
    const read = (p: any) => getProject(new NextRequest(`http://localhost/api/projects/${p._id}`), ctx(p))
    const update = (p: any, body: unknown) =>
      updateProject(new NextRequest(`http://localhost/api/projects/${p._id}`, { method: 'PUT', body: JSON.stringify(body) }), ctx(p))

    beforeEach(async () => {
      await Project.updateOne({ _id: mine._id }, { $set: { 'budget.defaultHourlyRate': 25 } })
    })

    it('hides every hourly rate from callers without budget:handling, keeps budget totals', async () => {
      as('viewer', [String(mine._id)])
      const res = await read(mine)
      expect(res.status).toBe(200)
      const text = await res.text()
      expect(text).not.toContain('hourlyRate')
      expect(text).not.toContain('billingRate')
      expect(text).not.toContain('memberRates')
      expect(text).not.toContain('defaultHourlyRate')
      expect(JSON.parse(text).data.budget.total).toBe(50000)
    })

    it('shows rates with budget:handling', async () => {
      as('admin')
      const { data } = await (await read(mine)).json()
      expect(data.teamMembers[0].hourlyRate).toBe(99)
      expect(data.teamMembers[0].memberId.hourlyRate).toBe(40)
      expect(data.budget.defaultHourlyRate).toBe(25)
    })

    it('the project\'s client can open it; someone not on it cannot', async () => {
      as('client', [String(mine._id)])
      expect((await read(mine)).status).toBe(200)
      as('team_member', [String(mine._id)])
      expect((await read(notMine)).status).toBe(403)
    })

    it('a save without budget:handling keeps stored rates instead of wiping or changing them', async () => {
      as('project_manager', [String(mine._id)])
      const res = await update(mine, {
        teamMembers: [{ memberId: String(ana), hourlyRate: 1 }, { memberId: String(ben) }],
        budget: { total: 60000, defaultHourlyRate: 0 }
      })
      expect(res.status).toBe(200)
      const saved: any = await Project.findById(mine._id).lean()
      expect(saved.teamMembers.map((m: any) => [String(m.memberId), m.hourlyRate])).toEqual([
        [String(ana), 99],
        [String(ben), undefined]
      ])
      expect(saved.budget.total).toBe(60000)
      expect(saved.budget.defaultHourlyRate).toBe(25)
    })

    it('with budget:handling, rates can still be changed', async () => {
      as('admin')
      await update(mine, { teamMembers: [{ memberId: String(ana), hourlyRate: 70 }], budget: { total: 50000, defaultHourlyRate: 30 } })
      const saved: any = await Project.findById(mine._id).lean()
      expect(saved.teamMembers[0].hourlyRate).toBe(70)
      expect(saved.budget.defaultHourlyRate).toBe(30)
    })
  })
})
