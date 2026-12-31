/**
 * Task 5a, group A: project, task, story, epic and sprint writes, against a fake Kanvaro API.
 * The point of each test: exactly which fields reach Kanvaro (the allow-list), in Kanvaro's
 * names, with "me" from the token; and what comes back.
 */
import { describe, expect, it } from 'vitest'
import { workWriteTools } from '../src/tools/work-writes.js'
import type { Sent } from './helpers/tools.js'
import { ID, ME, harness, kanvaroUser, ok } from './helpers/tools.js'

const OTHER = '6650f1c2a9e4b3d2c1f00b22'
const person = { id: ME, name: 'Ana Silva', email: 'ana@x', role: 'team_member' }
const created = (body: unknown) => harness(() => ok({ success: true, data: body }))
/** The requests that change something (creates first read the project). */
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('group A write tools', () => {
  it('registers 10 write tools, none read-only, none destructive', () => {
    expect(workWriteTools.map(t => t.name)).toEqual([
      'project_create', 'project_update', 'task_create', 'task_update', 'task_estimate', 'task_comment', 'task_link', 'story_save', 'epic_save', 'sprint_save',
    ])
    for (const t of workWriteTools) expect(t.annotations, t.name).toMatchObject({ readOnlyHint: false, destructiveHint: false })
  })

  it('refuses any field not on its list, before calling Kanvaro', async () => {
    const h = created({})
    for (const [name, args] of [
      ['project_update', { id: ID, budget: { total: 1 } }],
      ['project_update', { id: ID, teamMembers: [ME] }],
      ['task_update', { id: ID, project: OTHER }],
      ['task_update', { id: ID, archived: true }],
      ['task_create', { projectId: ID, title: 'T', category: 'dev', createdBy: OTHER }],
      ['sprint_save', { id: ID, status: 'completed' }],
      ['task_create', { projectId: ID, title: 'T', category: 'dev', organizationId: OTHER }],
    ] as const) {
      expect((await h.call(name, args)).result.isError, `${name} ${Object.keys(args).join()}`).toBe(true)
    }
    expect(h.sent).toHaveLength(0)
  })

  it('project_create: needs a start date unless a draft; sends only the given fields', async () => {
    const h = created({ _id: ID, name: 'Web', budget: { total: 9000 }, createdBy: kanvaroUser })
    expect((await h.call('project_create', { name: 'Web' })).text).toBe('A project needs a startDate (or isDraft: true).')
    const { json } = await h.call('project_create', { name: 'Web', startDate: '2026-12-01', priority: 'high' })
    expect(h.sent).toEqual([{ method: 'POST', path: '/api/projects', body: { name: 'Web', startDate: '2026-12-01', priority: 'high' } }])
    expect(json).toEqual({ data: { _id: ID, name: 'Web', createdBy: person } })
  })

  it('project_update: only the fields given; nothing given is refused', async () => {
    const h = created({ _id: ID })
    await h.call('project_update', { id: ID, status: 'on_hold' })
    expect(h.sent[0]).toEqual({ method: 'PUT', path: `/api/projects/${ID}`, body: { status: 'on_hold' } })
    expect((await h.call('project_update', { id: ID })).text).toBe('Give at least one field to change.')
    expect(h.sent).toHaveLength(1)
  })

  it('project_update: sending one links list keeps the other (Kanvaro empties a list left out)', async () => {
    const h = harness((path, method) => ok({ success: true, data: method === 'GET' ? { _id: ID, externalLinks: { figma: ['https://figma.com/a'], documentation: ['https://docs.x/b'] } } : { _id: ID } }))
    await h.call('project_update', { id: ID, externalLinks: { figma: ['https://figma.com/a', 'https://figma.com/c'] } })
    expect(writes(h)).toEqual([{ method: 'PUT', path: `/api/projects/${ID}`, body: { externalLinks: { figma: ['https://figma.com/a', 'https://figma.com/c'], documentation: ['https://docs.x/b'] } } }])
    // Both lists given: no read needed.
    const both = created({ _id: ID })
    await both.call('project_update', { id: ID, externalLinks: { figma: [], documentation: ['https://docs.x/b'] } })
    expect(both.sent.map(r => r.method)).toEqual(['PUT'])
  })

  it('task_create: Kanvaro\'s names, assignees as { user } with "me" from the token, no rates', async () => {
    const h = created({ _id: ID, title: 'Fix login', assignedTo: [{ user: kanvaroUser, hourlyRate: 50 }] })
    const { json } = await h.call('task_create', { projectId: ID, title: 'Fix login', category: 'development', assigneeIds: ['me', OTHER], storyId: OTHER, dueDate: '2026-12-05' })
    expect(writes(h)[0]).toEqual({
      method: 'POST', path: '/api/tasks',
      body: { project: ID, title: 'Fix login', category: 'development', assignedTo: [{ user: ME }, { user: OTHER }], story: OTHER, dueDate: '2026-12-05' },
    })
    expect(json).toEqual({ data: { _id: ID, title: 'Fix login', assignedTo: [{ user: person }] } })
  })

  it('task_update: moves to a sprint by sprintId; never sends the project', async () => {
    const h = created({ _id: ID })
    await h.call('task_update', { id: ID, status: 'done', sprintId: OTHER })
    expect(h.sent[0]).toEqual({ method: 'PUT', path: `/api/tasks/${ID}`, body: { status: 'done', sprint: OTHER } })
  })

  it('task_comment: add with mentions ("me" resolved), or edit by commentId with content only', async () => {
    const h = created({ _id: 'c1', content: 'Hi', author: kanvaroUser })
    const { json } = await h.call('task_comment', { id: ID, content: 'Hi', mentionIds: ['me'] })
    expect(h.sent[0]).toEqual({ method: 'POST', path: `/api/tasks/${ID}/comments`, body: { content: 'Hi', mentions: [ME] } })
    expect(json).toEqual({ data: { _id: 'c1', content: 'Hi', author: person } })
    await h.call('task_comment', { id: ID, content: 'Fixed typo', commentId: OTHER })
    expect(h.sent[1]).toEqual({ method: 'PATCH', path: `/api/tasks/${ID}/comments`, body: { commentId: OTHER, content: 'Fixed typo' } })
    expect((await h.call('task_comment', { id: ID, content: 'x', commentId: OTHER, mentionIds: ['me'] })).text).toBe('An edit changes only the content.')
  })

  it('task_link and task_estimate send exactly their fields', async () => {
    const h = created({})
    await h.call('task_link', { id: ID, targetTaskId: OTHER, relationship: 'blocked_by' })
    await h.call('task_estimate', { id: ID, value: 5, unit: 'story_points', reason: 'DB change' })
    expect(h.sent).toEqual([
      { method: 'POST', path: `/api/tasks/${ID}/dependencies`, body: { targetTaskId: OTHER, relationship: 'blocked_by' } },
      { method: 'POST', path: `/api/tasks/${ID}/estimate`, body: { value: 5, unit: 'story_points', reason: 'DB change' } },
    ])
    expect((await h.call('task_link', { id: ID, targetTaskId: ID, relationship: 'blocking' })).text).toBe('A task cannot depend on itself.')
  })

  it('story_save: create needs project, title and points; update never moves project', async () => {
    const h = created({ _id: ID })
    expect((await h.call('story_save', { projectId: ID, title: 'Reset password' })).text).toBe('To create, give: storyPoints.')
    await h.call('story_save', { projectId: ID, title: 'Reset password', storyPoints: 3, assigneeId: 'me', epicId: OTHER })
    expect(writes(h)[0]).toEqual({ method: 'POST', path: '/api/stories', body: { project: ID, title: 'Reset password', storyPoints: 3, assignedTo: ME, epic: OTHER } })
    await h.call('story_save', { id: ID, status: 'done' })
    expect(writes(h)[1]).toEqual({ method: 'PUT', path: `/api/stories/${ID}`, body: { status: 'done' } })
    expect((await h.call('story_save', { id: ID, projectId: OTHER })).text).toBe('projectId is only for creating; a story never moves project.')
  })

  it('epic_save: tags go as labels on create (Kanvaro\'s name there) and as tags on update', async () => {
    const h = created({ _id: ID })
    await h.call('epic_save', { projectId: ID, title: 'Accounts', tags: ['auth'] })
    await h.call('epic_save', { id: ID, tags: ['auth', 'q1'] })
    expect(writes(h).map(r => r.body)).toEqual([{ project: ID, title: 'Accounts', labels: ['auth'] }, { tags: ['auth', 'q1'] }])
  })

  it('sprint_save: create needs project, name and dates; team as ids; no status', async () => {
    const h = created({ _id: ID, teamMembers: [kanvaroUser] })
    expect((await h.call('sprint_save', { projectId: ID, name: 'S1' })).text).toBe('To create, give: startDate, endDate.')
    expect((await h.call('sprint_save', { projectId: ID, name: 'S1', startDate: '2026-12-14', endDate: '2026-12-01' })).text).toBe('startDate must be on or before endDate.')
    const { json } = await h.call('sprint_save', { projectId: ID, name: 'S1', startDate: '2026-12-01', endDate: '2026-12-14', teamMemberIds: ['me'] })
    expect(writes(h)[0]?.body).toEqual({ project: ID, name: 'S1', startDate: '2026-12-01', endDate: '2026-12-14', teamMembers: [ME] })
    expect(json).toEqual({ data: { _id: ID, teamMembers: [person] } })
  })

  it('creates in a project the user cannot see are refused before anything is written (F17)', async () => {
    const h = harness((path, method) => (method === 'GET' ? { status: 404, body: { error: 'Project not found' } } : ok({ success: true, data: {} })))
    for (const [name, args] of [
      ['task_create', { projectId: ID, title: 'T', category: 'dev' }],
      ['story_save', { projectId: ID, title: 'S', storyPoints: 1 }],
      ['epic_save', { projectId: ID, title: 'E' }],
      ['sprint_save', { projectId: ID, name: 'S1', startDate: '2026-12-01', endDate: '2026-12-14' }],
    ] as const) {
      const { text } = await h.call(name, args)
      expect(text, name).toBe('Not found, or you do not have access to it.')
    }
    expect(h.sent.map(r => `${r.method} ${r.path}`)).toEqual(Array(4).fill(`GET /api/projects/${ID}`))
  })

  it('audits the changed field names, never their values', async () => {
    const h = created({ _id: ID })
    await h.call('task_update', { id: ID, title: 'Secret plan', status: 'done' })
    expect(h.entries[0]).toMatchObject({ action: 'task_update', target: `task:${ID}`, outcome: 'ok', detail: 'fields: status,title' })
    expect(JSON.stringify(h.entries)).not.toContain('Secret plan')
  })

  it('a write Kanvaro refuses is reported plainly', async () => {
    const h = harness(() => ({ status: 403, body: { error: 'You can only edit tasks assigned to you' } }))
    const { result, text } = await h.call('task_update', { id: ID, status: 'done' })
    expect(result.isError).toBe(true)
    expect(text).toBe('You do not have permission to do this in Kanvaro. You can only edit tasks assigned to you.')
  })
})
