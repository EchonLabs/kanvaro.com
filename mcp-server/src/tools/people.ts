/**
 * Read tools, groups 5 and 6 (task 4.3): people and search. Catalogue rows R22 and `search`.
 * Both were waiting for Kanvaro fixes F1 (members returned reset codes) and F4 (search
 * answered signed-out callers); PR #927 fixes both. Kanvaro checks every permission.
 */
import { z } from 'zod'
import type { Tool } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { PRIORITIES, kanvaroId, label, personId, resolvePerson, search, unwrap } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'

const ROLES = ['admin', 'human_resource', 'project_manager', 'team_member', 'client', 'viewer', 'qa_engineer', 'tester'] as const

const peopleList = defineTool({
  name: 'people_list',
  title: 'People',
  description: descriptionOf('people_list'),
  kind: 'read',
  paged: true,
  input: {
    id: kanvaroId().optional().describe('One person. Leave out to list people.'),
    search: search().optional().describe('Name or email.'),
    role: z.enum(ROLES).optional(),
    status: z.enum(['active', 'inactive']).optional(),
  },
  // Each person is only id, name, email and role: never rates, contact or HR details.
  filter: { data: 'user', pagination: true },
  target: i => (i.id ? `user:${i.id}` : undefined),
  run: async (i, ctx) => {
    if (i.id) {
      if (i.search || i.role || i.status) throw new ToolInputError('Give either a person id or filters, not both.')
      return { data: await ctx.kanvaro.get(apiPath('users', i.id)) }
    }
    const body = unwrap(await ctx.kanvaro.get('/api/members', { query: { search: i.search, role: i.role, status: i.status }, paging: ctx.paging })) as
      { members?: unknown; pagination?: unknown } | undefined
    // Not the pending invitations Kanvaro adds: they belong to the people admin tools.
    return { data: body?.members ?? [], pagination: body?.pagination }
  },
})

const SEARCH_TYPES = ['project', 'task', 'story', 'epic', 'sprint', 'user', 'documentation'] as const
const SEARCH_MAX = 50 // Kanvaro's own ceiling

const searchTool = defineTool({
  name: 'search',
  title: 'Search',
  description: descriptionOf('search'),
  kind: 'read',
  paged: true,
  input: {
    search: search().min(2).describe('Words to find. A project number (12) or task id (12.3) finds that item.'),
    type: z.enum(SEARCH_TYPES).optional(),
    projectId: kanvaroId().optional(),
    status: label().optional(),
    priority: z.enum(PRIORITIES).optional(),
    assigneeId: personId().optional().describe('A user id, or "me".'),
  },
  filter: {
    results: { id: true, title: true, description: true, type: true, url: true, score: true, highlights: true, metadata: true },
    total: true,
    page: true,
    limit: true,
  },
  run: async (i, ctx) => {
    const limit = Math.min(ctx.paging.limit, SEARCH_MAX)
    const body = await ctx.kanvaro.get<Record<string, unknown>>('/api/search', {
      query: {
        q: i.search, type: i.type, project: i.projectId, status: i.status, priority: i.priority,
        assignee: resolvePerson(i.assigneeId, ctx), limit, offset: (ctx.paging.page - 1) * limit,
      },
    })
    return { results: body.results ?? [], total: body.total, page: ctx.paging.page, limit }
  },
})

export const peopleTools: readonly Tool[] = [peopleList, searchTool]
