/**
 * Task 5a, group B: project setup, sprint planning, sprint events, stand-ups and poker, against
 * a fake Kanvaro API. The point of each test: what reaches Kanvaro (each action's own fields
 * only), and the server's own checks where Kanvaro checks too little (F18).
 */
import { describe, expect, it } from 'vitest'
import { ceremonyWriteTools } from '../src/tools/ceremony-writes.js'
import type { Reply, Sent } from './helpers/tools.js'
import { ID, ME, harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const OTHER = '6650f1c2a9e4b3d2c1f00b22'
const TASK = '6650f1c2a9e4b3d2c1f00c33'

type Perms = { globalPermissions?: string[]; projectPermissions?: Record<string, string[]>; accessibleProjects?: string[] }
const member = (...perms: string[]): Perms => ({ globalPermissions: [], projectPermissions: { [PROJECT]: perms }, accessibleProjects: [PROJECT] })

/** A fake Kanvaro: the user's permissions, a sprint, an event and a stand-up in PROJECT. */
function kanvaro(perms: Perms, extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (path === '/api/auth/permissions') return ok(perms)
    if (method === 'GET' && path.startsWith('/api/sprints/')) return ok({ success: true, data: { _id: ID, project: { _id: PROJECT, name: 'Alpha' } } })
    if (method === 'GET' && path.startsWith('/api/sprint-events/')) return ok({ _id: ID, title: 'Retro', project: { _id: PROJECT } })
    if (method === 'GET' && path.startsWith('/api/standups/')) return ok({ success: true, data: { standup: { id: ID, version: 7 } } })
    return ok({ success: true, data: { _id: 'new' } })
  })
}
const writes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method !== 'GET')

describe('group B write tools', () => {
  it('registers 5 write tools, none read-only, none destructive', () => {
    expect(ceremonyWriteTools.map(t => t.name)).toEqual(['project_setup', 'sprint_planning', 'sprint_event_save', 'standup_update', 'poker'])
    for (const t of ceremonyWriteTools) expect(t.annotations, t.name).toMatchObject({ readOnlyHint: false, destructiveHint: false })
  })

  it('each action takes only its own fields; anything else is refused before calling Kanvaro', async () => {
    const h = kanvaro(member('project:update', 'sprint:update', 'task:assign', 'sprint_event:view'))
    for (const [name, args, text] of [
      ['project_setup', { id: PROJECT, action: 'add_status', title: 'Review', versionId: OTHER }, 'add_status does not take: versionId.'],
      ['project_setup', { id: PROJECT, action: 'add_version', name: 'Spring' }, 'add_version needs: version.'],
      ['sprint_planning', { id: ID, action: 'open', sprintGoal: 'x' }, 'open does not take: sprintGoal.'],
      ['standup_update', { id: ID, action: 'yesterday', taskIds: [TASK], status: 'done', memberId: OTHER }, 'yesterday does not take: memberId.'],
      ['poker', { action: 'vote', sessionId: ID, taskId: TASK, card: 5, taskIds: [TASK] }, 'vote does not take: taskIds.'],
      ['sprint_event_save', { id: ID, projectId: PROJECT }, 'update does not take: projectId.'],
      ['sprint_event_save', { projectId: PROJECT, sprintId: OTHER, eventType: 'review', title: 'R', scheduledDate: '2026-12-14', duration: 30, status: 'completed' }, 'create does not take: status.'],
    ] as const) {
      expect((await h.call(name, args)).text, `${name} ${args.action ?? ''}`).toBe(text)
    }
    expect(h.sent).toHaveLength(0)
  })

  it('refuses fields no tool has: never sent "on behalf of", raw keys, or Kanvaro\'s own names', async () => {
    const h = kanvaro(member('standup:run'))
    for (const [name, args] of [
      ['standup_update', { id: ID, action: 'yesterday', taskIds: [TASK], status: 'done', onBehalfOf: OTHER }],
      ['sprint_event_save', { id: ID, facilitator: OTHER }],
      ['sprint_event_save', { id: ID, attachments: [] }],
      ['project_setup', { id: PROJECT, action: 'add_category', title: 'QA', categories: ['a'] }],
      ['poker', { action: 'create', sprintId: ID, taskIds: [TASK], organizationId: OTHER }],
    ] as const) {
      expect((await h.call(name, args)).result.isError, name).toBe(true)
    }
    expect(h.sent).toHaveLength(0)
  })

  describe('project_setup (W3)', () => {
    it('add_status needs project:update for that project: Kanvaro\'s own route checks none (F18)', async () => {
      const viewer = kanvaro(member('project:read'))
      expect((await viewer.call('project_setup', { id: PROJECT, action: 'add_status', title: 'Review' })).text)
        .toBe('You do not have permission to do this in Kanvaro.')
      expect(writes(viewer)).toHaveLength(0)

      const pm = kanvaro(member('project:update'))
      await pm.call('project_setup', { id: PROJECT, action: 'add_status', title: 'Review', color: '#3b82f6' })
      expect(writes(pm)).toEqual([{ method: 'POST', path: `/api/projects/${PROJECT}/statuses`, body: { title: 'Review', color: '#3b82f6' } }])
    })

    it('a project you cannot access is "not found", even with the permission organisation-wide', async () => {
      const h = kanvaro({ globalPermissions: ['project:update'], projectPermissions: {}, accessibleProjects: [OTHER] })
      expect((await h.call('project_setup', { id: PROJECT, action: 'add_category', title: 'QA' })).text).toBe('Not found, or you do not have access to it.')
      expect(writes(h)).toHaveLength(0)
    })

    it('versions need project:update too (Kanvaro lets any member, viewer included)', async () => {
      const h = kanvaro(member('project:update'))
      await h.call('project_setup', { id: PROJECT, action: 'add_version', name: 'Spring', version: '2.1.0', releaseDate: '2027-03-15' })
      await h.call('project_setup', { id: PROJECT, action: 'update_version', versionId: OTHER, isReleased: true })
      expect(writes(h)).toEqual([
        { method: 'POST', path: `/api/projects/${PROJECT}/versions`, body: { name: 'Spring', version: '2.1.0', releaseDate: '2027-03-15' } },
        { method: 'PUT', path: `/api/projects/${PROJECT}/versions/${OTHER}`, body: { isReleased: true } },
      ])
      expect((await h.call('project_setup', { id: PROJECT, action: 'update_version', versionId: OTHER })).text).toBe('Give at least one field to change.')
    })

    it('rename_category sends key and title only (never a reorder list); overrides need standup:configure', async () => {
      const h = kanvaro(member('project:update', 'standup:configure'))
      await h.call('project_setup', { id: PROJECT, action: 'rename_category', key: 'dev', title: 'Development' })
      await h.call('project_setup', { id: PROJECT, action: 'add_calendar_override', date: '2026-12-25', name: 'Christmas', effect: 'non_working', partialHours: 4, memberIds: ['me'] })
      expect(writes(h).map(r => r.body)).toEqual([
        { key: 'dev', title: 'Development' },
        { date: '2026-12-25', name: 'Christmas', effect: 'non_working', isPartialDay: true, hoursIfPartial: 4, appliesToMemberIds: [ME] },
      ])
      const noConfigure = kanvaro(member('project:update'))
      expect((await noConfigure.call('project_setup', { id: PROJECT, action: 'add_calendar_override', date: '2026-12-25', name: 'Christmas', effect: 'non_working' })).result.isError).toBe(true)
      expect(writes(noConfigure)).toHaveLength(0)
    })
  })

  describe('sprint_planning (W12) and poker (W15)', () => {
    it('reads the sprint first, then checks sprint:update in its project', async () => {
      const h = kanvaro(member('sprint:view'))
      expect((await h.call('sprint_planning', { id: ID, action: 'open' })).text).toBe('You do not have permission to do this in Kanvaro.')
      expect(h.sent.map(r => r.path)).toEqual([`/api/sprints/${ID}`, '/api/auth/permissions'])
    })

    it('a sprint you cannot read is refused before anything is written', async () => {
      const h = kanvaro(member('sprint:update'), (path, method) => (method === 'GET' && path.startsWith('/api/sprints/') ? { status: 404, body: { error: 'Sprint not found' } } : undefined))
      expect((await h.call('poker', { action: 'create', sprintId: ID, taskIds: [TASK] })).text).toBe('Not found, or you do not have access to it.')
      expect(writes(h)).toHaveLength(0)
    })

    it('assign needs task:assign as well, and sends { taskId, assigneeId } with "me" resolved', async () => {
      const noAssign = kanvaro(member('sprint:update'))
      expect((await noAssign.call('sprint_planning', { id: ID, action: 'assign', assignments: [{ taskId: TASK, assigneeId: 'me' }] })).result.isError).toBe(true)
      expect(writes(noAssign)).toHaveLength(0)

      const h = kanvaro(member('sprint:update', 'task:assign'))
      await h.call('sprint_planning', { id: ID, action: 'assign', assignments: [{ taskId: TASK, assigneeId: 'me' }, { taskId: OTHER, assigneeId: null }] })
      await h.call('sprint_planning', { id: ID, action: 'update', sprintGoal: 'Password reset', acknowledgedCheckIds: ['PA-2'] })
      expect(writes(h)).toEqual([
        { method: 'POST', path: `/api/sprints/${ID}/planning-session/assignments`, body: { assignments: [{ taskId: TASK, assigneeId: ME }, { taskId: OTHER, assigneeId: null }] } },
        { method: 'PATCH', path: `/api/sprints/${ID}/planning-session`, body: { sprintGoal: 'Password reset', acknowledgedCheckIds: ['PA-2'] } },
      ])
    })

    it('poker: create sends only its fields; a vote sends only the card (Kanvaro checks you are a participant)', async () => {
      const h = kanvaro(member('sprint:update'))
      await h.call('poker', { action: 'create', sprintId: ID, taskIds: [TASK], deckType: 'fibonacci', participantIds: ['me', OTHER] })
      await h.call('poker', { action: 'vote', sessionId: OTHER, taskId: TASK, card: 5 })
      expect(writes(h)).toEqual([
        { method: 'POST', path: `/api/sprints/${ID}/poker-sessions`, body: { taskIds: [TASK], deckType: 'fibonacci', participantIds: [ME, OTHER] } },
        { method: 'POST', path: `/api/poker-sessions/${OTHER}/tasks/${TASK}/vote`, body: { card: 5 } },
      ])
      expect(h.sent.filter(r => r.path === '/api/auth/permissions')).toHaveLength(1) // the vote needs no extra check
    })
  })

  describe('sprint_event_save (W13)', () => {
    const create = { projectId: PROJECT, sprintId: ID, eventType: 'retrospective', title: 'Retro', scheduledDate: '2026-12-14', startTime: '15:00', duration: 60, attendeeIds: ['me'] }

    it('create: the team member role\'s organisation-wide "view" permission is not enough without project access (F18)', async () => {
      const h = kanvaro({ globalPermissions: ['sprint_event:view'], projectPermissions: {}, accessibleProjects: [OTHER] })
      expect((await h.call('sprint_event_save', create)).text).toBe('Not found, or you do not have access to it.')
      expect(writes(h)).toHaveLength(0)
    })

    it('create sends Kanvaro\'s names; never recurrence, attachments or notification settings', async () => {
      const h = kanvaro(member('sprint_event:view'))
      await h.call('sprint_event_save', create)
      expect(writes(h)).toEqual([{
        method: 'POST', path: '/api/sprint-events',
        body: { projectId: PROJECT, sprintId: ID, eventType: 'retrospective', title: 'Retro', scheduledDate: '2026-12-14', startTime: '15:00', duration: 60, attendees: [ME] },
      }])
    })

    it('update: reads the event, checks its project, then PUTs named fields (never PATCH, which saves any key)', async () => {
      const h = kanvaro(member('sprint_event:view'))
      await h.call('sprint_event_save', { id: OTHER, status: 'completed', outcomes: { decisions: ['Ship Friday'], actionItems: [{ description: 'Fix CI', assigneeId: 'me', dueDate: '2026-12-20' }] } })
      expect(h.sent.map(r => `${r.method} ${r.path}`)).toEqual([`GET /api/sprint-events/view-sprint-event/${OTHER}`, 'GET /api/auth/permissions', `PUT /api/sprint-events/view-sprint-event/${OTHER}`])
      expect(writes(h)[0]?.body).toEqual({ status: 'completed', outcomes: { decisions: ['Ship Friday'], actionItems: [{ description: 'Fix CI', assignedTo: ME, dueDate: '2026-12-20' }] } })
    })

    it('update: outcome parts not given are sent back as they are (Kanvaro replaces the whole object)', async () => {
      const event = { _id: OTHER, project: { _id: PROJECT }, outcomes: { decisions: ['Ship Friday'], notes: 'Old notes', velocity: 21,
        actionItems: [{ _id: 'a1', description: 'Fix CI', assignedTo: { _id: ME, firstName: 'Me' }, dueDate: '2026-12-20T00:00:00.000Z', status: 'pending' }] } }
      const h = kanvaro(member('sprint_event:view'), (path, method) => (method === 'GET' && path.startsWith('/api/sprint-events/') ? ok(event) : undefined))
      await h.call('sprint_event_save', { id: OTHER, outcomes: { notes: 'Went well' } })
      expect(writes(h)[0]?.body).toEqual({ outcomes: { decisions: ['Ship Friday'], notes: 'Went well', velocity: 21,
        actionItems: [{ description: 'Fix CI', assignedTo: ME, dueDate: '2026-12-20T00:00:00.000Z', status: 'pending' }] } })
    })

    it('meeting links must be https; times must be in order', async () => {
      const h = kanvaro(member('sprint_event:view'))
      expect((await h.call('sprint_event_save', { ...create, meetingLink: 'javascript:alert(1)' })).result.isError).toBe(true)
      expect((await h.call('sprint_event_save', { ...create, meetingLink: 'http://meet.example.com/x' })).result.isError).toBe(true)
      expect((await h.call('sprint_event_save', { ...create, startTime: '16:00', endTime: '15:00' })).text).toBe('startTime must be before endTime.')
      expect(h.sent).toHaveLength(0)
    })
  })

  describe('standup_update (W14)', () => {
    it('versioned changes send the version just read, in X-Standup-Version', async () => {
      const h = kanvaro(member())
      await h.call('standup_update', { id: ID, action: 'attendance', memberId: 'me', state: 'partial', partialMinutes: 240 })
      expect(h.sent.map(r => `${r.method} ${r.path}`)).toEqual([`GET /api/standups/${ID}`, `PATCH /api/standups/${ID}/attendance`])
      expect(h.sent[1]?.body).toEqual({ memberId: ME, state: 'partial', partialMinutes: 240 })
      expect(h.headers[1]?.['X-Standup-Version']).toBe('7')
    })

    it('yesterday: your own rows only; never "on behalf of"', async () => {
      const h = kanvaro(member())
      await h.call('standup_update', { id: ID, action: 'yesterday', taskIds: [TASK], status: 'done', loggedMinutes: 90 })
      expect(writes(h)).toEqual([{ method: 'PATCH', path: `/api/standups/${ID}/yesterday`, body: { taskIds: [TASK], status: 'done', loggedMinutes: 90 } }])
      expect((await h.call('standup_update', { id: ID, action: 'yesterday', taskIds: [TASK, OTHER], loggedMinutes: 90 })).text).toBe('loggedMinutes applies to one task.')
    })

    it('blockers and carry-forward notes: Kanvaro\'s names, scoped to this stand-up, no version read', async () => {
      const h = kanvaro(member())
      await h.call('standup_update', { id: ID, action: 'raise_blocker', taskId: TASK, description: 'Waiting for keys', blockerType: 'external_party', severity: 'high' })
      await h.call('standup_update', { id: ID, action: 'update_blocker', blockerId: OTHER, blockerStatus: 'resolved', resolutionNote: 'Keys arrived today', ownerId: 'me' })
      await h.call('standup_update', { id: ID, action: 'carry_forward_note', itemId: OTHER, note: 'Still waiting' })
      expect(h.sent).toEqual([
        { method: 'POST', path: `/api/standups/${ID}/blockers`, body: { taskId: TASK, description: 'Waiting for keys', blockerType: 'external_party', severity: 'high' } },
        { method: 'PATCH', path: `/api/standups/${ID}/blockers/${OTHER}`, body: { owner: ME, status: 'resolved', resolutionNote: 'Keys arrived today' } },
        { method: 'POST', path: `/api/carry-forward/${OTHER}/note`, body: { text: 'Still waiting', standupId: ID } },
      ])
    })

    it('revise_estimate: a new estimate with a reason, or why it did not start, not both', async () => {
      const h = kanvaro(member())
      await h.call('standup_update', { id: ID, action: 'revise_estimate', allocationId: OTHER, remainingMinutes: 180, revisionReason: 'scope_grew' })
      expect(writes(h)[0]).toEqual({ method: 'POST', path: `/api/standups/${ID}/variance/${OTHER}`, body: { newRemainingMinutes: 180, reason: 'scope_grew' } })
      expect((await h.call('standup_update', { id: ID, action: 'revise_estimate', allocationId: OTHER, remainingMinutes: 1, notStartedReason: 'Was off sick' })).text)
        .toBe('Give either remainingMinutes (with revisionReason) or notStartedReason.')
      expect((await h.call('standup_update', { id: ID, action: 'revise_estimate', allocationId: OTHER, remainingMinutes: 1 })).text).toBe('A new estimate needs a revisionReason.')
    })

    it('Kanvaro\'s stand-up refusals ({ error: { code, message } }) are passed on in plain words', async () => {
      const h = kanvaro(member(), (path, method) => (method === 'POST' && path.endsWith('/allocations')
        ? { status: 422, body: { error: { code: 'VALIDATION_FAILED', message: 'You can only add work to your own day.' } } }
        : undefined))
      const { text } = await h.call('standup_update', { id: ID, action: 'allocate', memberId: OTHER, taskId: TASK, plannedMinutes: 120 })
      expect(text).toBe('Kanvaro rejected the request as invalid. You can only add work to your own day.')
    })
  })
})
