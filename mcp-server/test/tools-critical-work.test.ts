/**
 * Task 5b, C1 part 1: delete_item for tasks, stories, epics, sprints, comments and task links,
 * against a fake Kanvaro API, with the test playing the user in the confirmation form. The point
 * of each test: what the user is shown, that nothing is deleted without their confirmation, and
 * the server's own access check (F22).
 */
import { describe, expect, it } from 'vitest'
import { criticalWorkTools } from '../src/tools/critical-work.js'
import type { Reply, Sent } from './helpers/tools.js'
import { ID, harness, ok } from './helpers/tools.js'

const PROJECT = '6650f1c2a9e4b3d2c1f00a99'
const OTHER = '6650f1c2a9e4b3d2c1f00b22'
const COMMENT = '6650f1c2a9e4b3d2c1f00c44'
const alpha = { _id: PROJECT, name: 'Alpha' }

type Perms = { globalPermissions?: string[]; projectPermissions?: Record<string, string[]>; accessibleProjects?: string[] }
const member = (...perms: string[]): Perms => ({ globalPermissions: [], projectPermissions: { [PROJECT]: perms }, accessibleProjects: [PROJECT] })

function kanvaro(perms: Perms, extra: (path: string, method: string) => Reply | undefined = () => undefined) {
  return harness((path, method) => {
    const r = extra(path, method)
    if (r) return r
    if (path === '/api/auth/permissions') return ok(perms)
    if (method === 'GET' && path === `/api/tasks/${OTHER}`) return ok({ success: true, data: { _id: OTHER, displayId: '4.7', title: 'Payment page', project: alpha } })
    if (method === 'GET' && path.startsWith('/api/tasks/')) {
      return ok({ success: true, data: { _id: ID, displayId: '4.3', title: 'Fix login', project: alpha, comments: [{ _id: COMMENT, content: '<p>Looks <b>good</b> to me</p>', author: { _id: OTHER, firstName: 'Bo', lastName: 'Lee' } }, { _id: 'c2', content: 'x' }] } })
    }
    if (method === 'GET' && path.startsWith('/api/stories/')) return ok({ success: true, data: { _id: ID, title: 'Reset password', project: alpha } })
    if (method === 'GET' && path.startsWith('/api/sprints/')) return ok({ success: true, data: { _id: ID, name: 'Sprint 14', status: 'planning', startDate: '2026-12-01T00:00:00.000Z', endDate: '2026-12-14T00:00:00.000Z', project: alpha } })
    return ok({ success: true })
  })
}
const deletes = (h: { sent: Sent[] }) => h.sent.filter(r => r.method === 'DELETE')

describe('delete_item (C1, part 1)', () => {
  it('is one critical tool: destructive, confirmed by the user', () => {
    expect(criticalWorkTools.map(t => t.name)).toEqual(['delete_item'])
    expect(criticalWorkTools[0]!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
  })

  it('task: the user sees what goes; only after they confirm is it deleted', async () => {
    const h = kanvaro(member(), (path, method) => (path === '/api/auth/permissions' ? ok({ globalPermissions: ['task:delete'], projectPermissions: {}, accessibleProjects: [PROJECT] }) : method === 'DELETE' ? ok({ success: true }) : undefined))
    const r = await h.confirmed('delete_item', { type: 'task', id: ID })
    expect(r.summary).toBe('Delete task 4.3 "Fix login" in Alpha, with its 2 comments. This cannot be undone.\n\nMake this change? Nothing has changed yet.')
    expect(r.json).toEqual({ deleted: { type: 'task', id: ID } })
    expect(deletes(h)).toEqual([{ method: 'DELETE', path: `/api/tasks/${ID}` }])
    expect(h.entries.map(e => e.detail)).toEqual(['confirm_requested; fields: type', 'confirmed; fields: type'])
  })

  it('declined: nothing is deleted', async () => {
    const h = kanvaro({ globalPermissions: ['task:delete'], projectPermissions: {}, accessibleProjects: [PROJECT] })
    const r = await h.confirmed('delete_item', { type: 'task', id: ID }, 'decline')
    expect(r.text).toBe('You did not confirm the change, so nothing was changed.')
    expect(deletes(h)).toHaveLength(0)
  })

  it('F22: task:delete organisation-wide is not enough without project access; the user is not even asked', async () => {
    const h = kanvaro({ globalPermissions: ['task:delete'], projectPermissions: {}, accessibleProjects: [OTHER] })
    const r = await h.confirmed('delete_item', { type: 'task', id: ID })
    expect(r.summary).toBeUndefined()
    expect(r.text).toBe('Not found, or you do not have access to it.')
    expect(deletes(h)).toHaveLength(0)
  })

  it('a project member without task:delete is refused before being asked', async () => {
    const h = kanvaro(member('task:update'))
    expect((await h.confirmed('delete_item', { type: 'task', id: ID })).text).toBe('You do not have permission to do this in Kanvaro.')
    expect(deletes(h)).toHaveLength(0)
  })

  it('story and epic: project access is checked here, Kanvaro checks the permission or creator', async () => {
    const h = kanvaro(member())
    const r = await h.confirmed('delete_item', { type: 'story', id: ID })
    expect(r.summary).toMatch(/^Delete story "Reset password" in Alpha\. Its tasks are not deleted\. This cannot be undone\./)
    expect(deletes(h)).toEqual([{ method: 'DELETE', path: `/api/stories/${ID}` }])
  })

  it('sprint: needs sprint:delete; the summary gives its status and dates', async () => {
    const no = kanvaro(member())
    expect((await no.confirmed('delete_item', { type: 'sprint', id: ID })).text).toBe('You do not have permission to do this in Kanvaro.')
    const h = kanvaro(member('sprint:delete'))
    const r = await h.confirmed('delete_item', { type: 'sprint', id: ID })
    expect(r.summary).toMatch(/^Delete sprint "Sprint 14" in Alpha \(planning, 2026-12-01 to 2026-12-14\)\. Its tasks are not deleted\./)
    expect(deletes(h)).toEqual([{ method: 'DELETE', path: `/api/sprints/${ID}` }])
  })

  it('comment: shows the author and the text (no HTML); sends only the comment id', async () => {
    const h = kanvaro(member())
    const r = await h.confirmed('delete_item', { type: 'comment', id: ID, commentId: COMMENT })
    expect(r.summary).toMatch(/^Delete the comment by Bo Lee on task 4\.3 "Fix login": "Looks good to me"\. This cannot be undone\./)
    expect(deletes(h)).toEqual([{ method: 'DELETE', path: `/api/tasks/${ID}/comments`, body: { commentId: COMMENT } }])
    const missing = await h.confirmed('delete_item', { type: 'comment', id: ID, commentId: OTHER })
    expect(missing.text).toBe('That comment is not on this task.')
    expect(deletes(h)).toHaveLength(1)
  })

  it('dependency: names both tasks; sends the link as it was made', async () => {
    const h = kanvaro(member())
    const r = await h.confirmed('delete_item', { type: 'dependency', id: ID, targetTaskId: OTHER, relationship: 'blocked_by' })
    expect(r.summary).toMatch(/^Remove the link: task 4\.3 "Fix login" is blocked by 4\.7 "Payment page"\./)
    expect(deletes(h)).toEqual([{ method: 'DELETE', path: `/api/tasks/${ID}/dependencies`, body: { targetTaskId: OTHER, relationship: 'blocked_by' } }])
    expect((await h.confirmed('delete_item', { type: 'dependency', id: ID, targetTaskId: ID, relationship: 'blocking' })).text).toBe('A task cannot depend on itself.')
  })

  it('each type takes only its own fields, all of them', async () => {
    const h = kanvaro(member())
    for (const [args, text] of [
      [{ type: 'comment', id: ID }, 'comment needs: commentId.'],
      [{ type: 'task', id: ID, commentId: COMMENT }, 'task does not take: commentId.'],
      [{ type: 'dependency', id: ID, targetTaskId: OTHER }, 'dependency needs: relationship.'],
    ] as const) {
      expect((await h.confirmed('delete_item', args)).text, JSON.stringify(args)).toBe(text)
    }
    expect((await h.confirmed('delete_item', { type: 'project', id: ID })).result.isError).toBe(true)
    expect(h.sent).toHaveLength(0)
  })

  it('a client that cannot show the form cannot delete anything', async () => {
    const h = kanvaro({ globalPermissions: ['task:delete'], projectPermissions: {}, accessibleProjects: [PROJECT] })
    expect((await h.call('delete_item', { type: 'task', id: ID })).text).toMatch(/^This change needs your confirmation in a form/)
    expect(h.sent).toHaveLength(0)
  })
})
