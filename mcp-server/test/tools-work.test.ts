/**
 * Task 4.3, group 1: projects, tasks, stories, epics and sprints. Each tool against a fake
 * Kanvaro API: the route and query it sends, "me", sections, and what it returns.
 */
import { describe, expect, it } from 'vitest'
import { workTools } from '../src/tools/work.js'
import { ID, ME, harness, kanvaroUser, ok } from './helpers/tools.js'


describe('group 1 read tools', () => {
  it('registers 11 read-only tools', () => {
    expect(workTools.map(t => t.name)).toEqual([
      'projects_list', 'project_get', 'project_tasks', 'tasks_list', 'task_get',
      'stories_list', 'story_get', 'epics_list', 'epic_get', 'sprints_list', 'sprint_get',
    ])
    for (const t of workTools) expect(t.annotations.readOnlyHint, t.name).toBe(true)
  })

  it('projects_list: filters, paging, and only the listed fields', async () => {
    const h = harness(() => ok({
      success: true,
      data: [{ _id: ID, name: 'Alpha', status: 'active', budget: { total: 9000 }, memberRates: [{ hourlyRate: 80 }], createdBy: kanvaroUser, teamMembers: [{ memberId: kanvaroUser, hourlyRate: 50 }], progress: { completionPercentage: 40 } }],
      pagination: { page: 1, limit: 25, total: 1 },
    }))
    const { json } = await h.call('projects_list', { status: 'active', search: 'alp' })
    expect(h.calls[0]?.pathname).toBe('/api/projects')
    expect(h.calls[0]?.search).toBe('?search=alp&status=active&page=1&limit=25')
    const user = { id: ME, name: 'Ana Silva', email: 'ana@x', role: 'team_member' }
    expect(json).toEqual({
      data: [{ _id: ID, name: 'Alpha', status: 'active', createdBy: user, teamMembers: [{ memberId: user }], progress: { completionPercentage: 40 } }],
      pagination: { page: 1, limit: 25, total: 1 },
    })
  })

  it('project_get: adds the sections asked for; a refused section does not fail the call', async () => {
    const h = harness(path => {
      if (path.endsWith('/team')) return { status: 403, body: { error: 'Insufficient permissions' } }
      if (path.endsWith('/statuses')) return ok({ success: true, data: [{ key: 'todo', name: 'To do' }] })
      if (path.endsWith('/working-days')) return ok({ success: true, data: { days: 5 } })
      return ok({ success: true, data: { _id: ID, name: 'Alpha', budget: { total: 1 } } })
    })
    const { json } = await h.call('project_get', { id: ID, include: ['team', 'statuses', 'working_days'], from: '2026-12-01', to: '2026-12-07' })
    expect(h.calls.map(u => u.pathname + u.search).sort()).toEqual([
      `/api/projects/${ID}`, `/api/projects/${ID}/statuses`, `/api/projects/${ID}/team`,
      `/api/projects/${ID}/working-calendar/working-days?from=2026-12-01&to=2026-12-07`,
    ])
    expect(json).toEqual({
      data: { _id: ID, name: 'Alpha' },
      include: {
        team: { error: 'You do not have permission to do this in Kanvaro. Insufficient permissions.' },
        statuses: [{ key: 'todo', name: 'To do' }],
        working_days: { days: 5 },
      },
    })
    expect(h.entries[0]).toMatchObject({ action: 'project_get', target: `project:${ID}`, outcome: 'ok' })
  })

  it('project_get without include makes one call', async () => {
    const h = harness(() => ok({ success: true, data: { _id: ID } }))
    expect((await h.call('project_get', { id: ID })).json).toEqual({ data: { _id: ID } })
    expect(h.calls).toHaveLength(1)
  })

  it('tasks_list: translates the shared input names to Kanvaro\'s, "me" from the token', async () => {
    const h = harness(() => ok({ success: true, data: [], pagination: {} }))
    await h.call('tasks_list', { projectId: ID, sprintId: ID, status: 'in_progress', assigneeId: 'me', createdById: ID, dueFrom: '2026-12-01', dueTo: '2026-12-07', search: 'login', limit: 10, page: 3 })
    const q = Object.fromEntries(h.calls[0]?.searchParams ?? [])
    expect(h.calls[0]?.pathname).toBe('/api/tasks')
    expect(q).toEqual({ project: ID, sprint: ID, status: 'in_progress', assignedTo: ME, createdBy: ID, dueDateFrom: '2026-12-01', dueDateTo: '2026-12-07', search: 'login', page: '3', limit: '10' })
  })

  it('tasks_list: assignees are reduced to people, rates dropped', async () => {
    const h = harness(() => ok({ success: true, data: [{ _id: 't1', title: 'A', assignedTo: [{ user: kanvaroUser, hourlyRate: 50 }], remindersSent: [1], estimateLockedAt: 'x' }], pagination: {} }))
    const { json } = await h.call('tasks_list', {})
    expect(json?.data).toEqual([{ _id: 't1', title: 'A', assignedTo: [{ user: { id: ME, name: 'Ana Silva', email: 'ana@x', role: 'team_member' } }] }])
  })

  it('tasks_list view "backlog" uses the backlog route, and refuses filters it can\'t apply', async () => {
    const h = harness(() => ok({ success: true, data: [], pagination: {} }))
    await h.call('tasks_list', { view: 'backlog', projectId: ID, assigneeId: 'me' })
    expect(h.calls[0]?.pathname).toBe('/api/backlog')
    expect(h.calls[0]?.searchParams.get('assignedTo')).toBe(ME)
    const refused = await h.call('tasks_list', { view: 'backlog', sprintId: ID })
    expect(refused.result.isError).toBe(true)
    expect(refused.text).toMatch(/^The backlog view can't filter by sprintId/)
    expect(h.calls).toHaveLength(1)
  })

  it('tasks_list refuses "organizationId" and someone\'s raw "userId"', async () => {
    const h = harness(() => ok({}))
    expect((await h.call('tasks_list', { organizationId: ID })).result.isError).toBe(true)
    expect((await h.call('tasks_list', { userId: ID })).result.isError).toBe(true)
    expect((await h.call('tasks_list', { assigneeId: 'everyone' })).result.isError).toBe(true)
    expect(h.calls).toHaveLength(0)
  })

  it('task_get: comments with their authors; history by cursor', async () => {
    const h = harness(path => path.endsWith('/activities')
      ? ok({ success: true, data: [{ action: 'updated', user: kanvaroUser }], nextCursor: 'c2' })
      : ok({ success: true, data: { _id: ID, title: 'T', comments: [{ _id: 'c1', content: 'Looks good', author: kanvaroUser, attachments: [{ name: 'a.png', url: '/uploads/secret-path', size: 3 }] }] } }))
    const { json } = await h.call('task_get', { id: ID, include: ['history'], cursor: 'c1' })
    expect(h.calls.find(u => u.pathname.endsWith('/activities'))?.search).toBe('?cursor=c1&limit=25')
    expect(json).toEqual({
      data: { _id: ID, title: 'T', comments: [{ _id: 'c1', content: 'Looks good', author: { id: ME, name: 'Ana Silva', email: 'ana@x', role: 'team_member' }, attachments: [{ name: 'a.png', size: 3 }] }] },
      include: { history: [{ action: 'updated', user: { id: ME, name: 'Ana Silva', email: 'ana@x', role: 'team_member' } }] },
    })
  })

  it.each([
    ['stories_list', { projectId: ID, epicId: ID, status: 'inprogress' }, '/api/stories', { projectId: ID, epicId: ID, status: 'inprogress' }],
    ['epics_list', { projectId: ID, status: 'todo' }, '/api/epics', { project: ID, status: 'todo' }],
    ['sprints_list', { projectId: ID, status: 'active' }, '/api/sprints', { project: ID, status: 'active' }],
  ] as const)('%s sends Kanvaro\'s parameter names', async (name, args, path, query) => {
    const h = harness(() => ok({ success: true, data: [], pagination: {} }))
    await h.call(name, args)
    expect(h.calls[0]?.pathname).toBe(path)
    expect(Object.fromEntries(h.calls[0]?.searchParams ?? [])).toEqual({ ...query, page: '1', limit: '25' })
  })

  it.each([
    ['story_get', 'stories'], ['epic_get', 'epics'], ['sprint_get', 'sprints'],
  ] as const)('%s gets the item and its attachments', async (name, route) => {
    const h = harness(() => ok({ success: true, data: { _id: ID } }))
    const { json } = await h.call(name, { id: ID, include: ['attachments'] })
    expect(h.calls.map(u => u.pathname).sort()).toEqual([`/api/${route}/${ID}`, `/api/${route}/${ID}/attachments`])
    expect(json).toEqual({ data: { _id: ID }, include: { attachments: { _id: ID } } })
  })

  it('project_tasks lists the whole board', async () => {
    const h = harness(() => ok({ success: true, data: [{ _id: 't1', title: 'A', comments: [{ content: 'not in a list' }] }] }))
    expect((await h.call('project_tasks', { id: ID })).json).toEqual({ data: [{ _id: 't1', title: 'A' }] })
    expect(h.calls[0]?.pathname).toBe(`/api/projects/${ID}/tasks`)
  })

  it('a missing item is a plain "not found", whatever Kanvaro says', async () => {
    const h = harness(() => ({ status: 404, body: { error: `Task ${ID} not found in organisation` } }))
    const { result, text } = await h.call('task_get', { id: ID })
    expect(result.isError).toBe(true)
    expect(text).toBe('Not found, or you do not have access to it.')
  })
})
