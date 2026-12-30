/**
 * Everyday write tools, group A (task 5a): projects, tasks, stories, epics and sprints.
 * Catalogue rows W1, W2, W4–W11 (0.6). Kanvaro checks every permission.
 *
 * Each tool sends only its own listed fields, built here field by field: several Kanvaro routes
 * save what they receive, so this allow-list is the protection (plan 5a). Never sent: project
 * on an update, displayId, organization, createdBy, archived, rates, budgets, team or settings
 * (those are critical writes, wave 3), and sprint status (the lifecycle tool).
 */
import { z } from 'zod'
import type { Tool, ToolContext } from './define.js'
import { ToolInputError, defineTool } from './define.js'
import { descriptionOf } from './descriptions.js'
import { PRIORITIES, date, given, kanvaroId, label, needsChange, personId, resolvePerson, saved, text, unwrap } from './inputs.js'
import { apiPath } from '../kanvaro/client.js'
import { EPIC, PROJECT_DETAIL, SPRINT, STORY, TASK_DETAIL } from './shapes.js'

const PROJECT_STATUSES = ['draft', 'planning', 'active', 'on_hold', 'completed', 'cancelled'] as const
const TASK_TYPES = ['bug', 'feature', 'improvement', 'task', 'subtask'] as const
const ITEM_STATUSES = ['backlog', 'todo', 'inprogress', 'done', 'cancelled'] as const // stories and epics

const tags = () => z.array(text(40)).max(20)

/** Task assignees: user ids or "me" → Kanvaro's `[{ user }]` (never a rate). */
function assignees(ids: readonly string[] | undefined, ctx: ToolContext) {
  return ids?.map(id => ({ user: resolvePerson(id, ctx)! }))
}

/**
 * Before creating something in a project, read the project as the user: someone who can't see
 * it gets "not found". Kanvaro's create routes for tasks and epics don't check project
 * membership (finding F17), so without this a non-member could add items to any project.
 */
export async function canSeeProject(ctx: ToolContext, projectId: string): Promise<void> {
  await ctx.kanvaro.get(apiPath('projects', projectId))
}

// --- Projects (W1, W2) ------------------------------------------------------------------

const projectFields = {
  description: text(5000).optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  startDate: date().optional(),
  endDate: date().optional(),
  tags: tags().optional(),
  isDraft: z.boolean().optional(),
}

const projectCreate = defineTool({
  name: 'project_create',
  title: 'Create a project',
  description: descriptionOf('project_create'),
  kind: 'write',
  input: {
    name: text(200),
    ...projectFields,
    isBillableByDefault: z.boolean().optional(),
  },
  filter: { data: PROJECT_DETAIL },
  run: async (i, ctx) => {
    if (!i.isDraft && !i.startDate) throw new ToolInputError('A project needs a startDate (or isDraft: true).')
    return saved(await ctx.kanvaro.post('/api/projects', { body: given(i) }))
  },
})

const projectUpdate = defineTool({
  name: 'project_update',
  title: 'Update a project',
  description: descriptionOf('project_update'),
  kind: 'write',
  input: {
    id: kanvaroId(),
    name: text(200).optional(),
    ...projectFields,
    externalLinks: z.object({
      figma: z.array(z.string().url().max(500)).max(20).optional(),
      documentation: z.array(z.string().url().max(500)).max(20).optional(),
    }).strict().optional(),
  },
  filter: { data: PROJECT_DETAIL },
  target: i => `project:${i.id}`,
  run: async ({ id, ...fields }, ctx) => {
    // Kanvaro replaces both link lists at once and empties one left out, so that one is kept as it is.
    const links = fields.externalLinks
    if (links && (links.figma === undefined || links.documentation === undefined)) {
      const now = ((unwrap(await ctx.kanvaro.get(apiPath('projects', id))) as { externalLinks?: { figma?: unknown; documentation?: unknown } } | undefined)?.externalLinks) ?? {}
      const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      fields.externalLinks = { figma: links.figma ?? list(now.figma), documentation: links.documentation ?? list(now.documentation) }
    }
    return saved(await ctx.kanvaro.put(apiPath('projects', id), { body: needsChange(fields) }))
  },
})

// --- Tasks (W4–W8) ----------------------------------------------------------------------

export const taskFields = {
  description: text(10000).optional(),
  type: z.enum(TASK_TYPES).optional(),
  status: label().optional().describe('A status of the project, e.g. todo, in_progress, done.'),
  priority: z.enum(PRIORITIES).optional(),
  assigneeIds: z.array(personId()).max(20).optional().describe('User ids, or "me".'),
  dueDate: date().optional(),
  estimatedHours: z.number().min(0).max(10_000).optional(),
  storyPoints: z.number().min(0).max(1000).optional(),
  labels: tags().optional(),
  storyId: kanvaroId().optional(),
  epicId: kanvaroId().optional(),
  parentTaskId: kanvaroId().optional(),
  isBillable: z.boolean().optional(),
}

/** Shared input names → Kanvaro's task fields. */
export function taskBody(i: Partial<Record<keyof typeof taskFields | 'title' | 'category' | 'sprintId', unknown>>, ctx: ToolContext) {
  return given({
    title: i.title, description: i.description, type: i.type, status: i.status, priority: i.priority,
    category: i.category, assignedTo: assignees(i.assigneeIds as string[] | undefined, ctx),
    dueDate: i.dueDate, estimatedHours: i.estimatedHours, storyPoints: i.storyPoints, labels: i.labels,
    story: i.storyId, epic: i.epicId, parentTask: i.parentTaskId, sprint: i.sprintId, isBillable: i.isBillable,
  })
}

const taskCreate = defineTool({
  name: 'task_create',
  title: 'Create a task',
  description: descriptionOf('task_create'),
  kind: 'write',
  input: {
    projectId: kanvaroId(),
    title: text(300),
    category: label().describe('A task category of the project (see project_get include task_categories).'),
    ...taskFields,
  },
  filter: { data: TASK_DETAIL },
  target: i => `project:${i.projectId}`,
  run: async (i, ctx) => {
    await canSeeProject(ctx, i.projectId)
    return saved(await ctx.kanvaro.post('/api/tasks', { body: { project: i.projectId, ...taskBody(i, ctx) } }))
  },
})

const taskUpdate = defineTool({
  name: 'task_update',
  title: 'Update a task',
  description: descriptionOf('task_update'),
  kind: 'write',
  input: {
    id: kanvaroId(),
    title: text(300).optional(),
    category: label().optional(),
    sprintId: kanvaroId().optional().describe('Move the task into this sprint.'),
    ...taskFields,
  },
  filter: { data: TASK_DETAIL },
  target: i => `task:${i.id}`,
  run: async ({ id, ...fields }, ctx) => {
    const body = taskBody(fields, ctx)
    if (Object.keys(body).length === 0) throw new ToolInputError('Give at least one field to change.')
    return saved(await ctx.kanvaro.put(apiPath('tasks', id), { body }))
  },
})

const taskEstimate = defineTool({
  name: 'task_estimate',
  title: 'Estimate a task',
  description: descriptionOf('task_estimate'),
  kind: 'write',
  input: {
    id: kanvaroId(),
    value: z.number().min(0).max(10_000),
    unit: z.enum(['story_points', 'hours']),
    method: z.enum(['manual', 'poker']).optional(),
    reason: text(500).optional(),
  },
  filter: { data: TASK_DETAIL },
  target: i => `task:${i.id}`,
  run: async ({ id, ...body }, ctx) => saved(await ctx.kanvaro.post(apiPath('tasks', id, 'estimate'), { body: given(body) })),
})

const taskComment = defineTool({
  name: 'task_comment',
  title: 'Comment on a task',
  description: descriptionOf('task_comment'),
  kind: 'write',
  input: {
    id: kanvaroId().describe('The task.'),
    content: text(5000),
    commentId: kanvaroId().optional().describe('Edit this comment (your own) instead of adding one.'),
    parentCommentId: kanvaroId().optional().describe('Reply to this comment.'),
    mentionIds: z.array(personId()).max(20).optional().describe('People to mention: user ids, or "me".'),
  },
  filter: { data: true },
  target: i => `task:${i.id}`,
  run: async (i, ctx) => {
    const path = apiPath('tasks', i.id, 'comments')
    if (i.commentId) {
      if (i.parentCommentId || i.mentionIds) throw new ToolInputError('An edit changes only the content.')
      return saved(await ctx.kanvaro.patch(path, { body: { commentId: i.commentId, content: i.content } }))
    }
    const mentions = i.mentionIds?.map(m => resolvePerson(m, ctx))
    return saved(await ctx.kanvaro.post(path, { body: given({ content: i.content, parentCommentId: i.parentCommentId, mentions }) }))
  },
})

const taskLink = defineTool({
  name: 'task_link',
  title: 'Link two tasks',
  description: descriptionOf('task_link'),
  kind: 'write',
  input: {
    id: kanvaroId().describe('The task.'),
    targetTaskId: kanvaroId(),
    relationship: z.enum(['blocked_by', 'blocking']).describe('blocked_by: this task waits for the target. blocking: the target waits for this task.'),
  },
  filter: { data: true },
  target: i => `task:${i.id}`,
  run: async ({ id, ...body }, ctx) => {
    if (body.targetTaskId === id) throw new ToolInputError('A task cannot depend on itself.')
    return saved(await ctx.kanvaro.post(apiPath('tasks', id, 'dependencies'), { body }))
  },
})

// --- Stories, epics, sprints (W9–W11): create without id, update with id ----------------

/** Create (no id: the create fields are required) or update (id: at least one field). */
async function save(ctx: ToolContext, route: string, id: string | undefined, body: Record<string, unknown>, required: readonly string[]) {
  if (id) return saved(await ctx.kanvaro.put(apiPath(route, id), { body: needsChange(body) }))
  const missing = required.filter(k => body[k] === undefined)
  if (missing.length) throw new ToolInputError(`To create, give: ${missing.join(', ')}.`)
  await canSeeProject(ctx, body.project as string)
  return saved(await ctx.kanvaro.post(`/api/${route}`, { body: given(body) }))
}

const storySave = defineTool({
  name: 'story_save',
  title: 'Create or update a story',
  description: descriptionOf('story_save'),
  kind: 'write',
  input: {
    id: kanvaroId().optional().describe('Update this story. Leave out to create one.'),
    projectId: kanvaroId().optional().describe('To create (a story never moves project).'),
    title: text(300).optional(),
    description: text(10000).optional(),
    acceptanceCriteria: z.array(text(1000)).max(50).optional(),
    epicId: kanvaroId().optional(),
    sprintId: kanvaroId().optional(),
    assigneeId: personId().optional(),
    status: z.enum(ITEM_STATUSES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    storyPoints: z.number().min(0).max(1000).optional(),
    estimatedHours: z.number().min(0).max(10_000).optional(),
    startDate: date().optional(),
    dueDate: date().optional(),
    tags: tags().optional(),
  },
  filter: { data: STORY },
  target: i => (i.id ? `story:${i.id}` : i.projectId ? `project:${i.projectId}` : undefined),
  run: (i, ctx) => {
    if (i.id && i.projectId) throw new ToolInputError('projectId is only for creating; a story never moves project.')
    return save(ctx, 'stories', i.id, {
      project: i.projectId, title: i.title, description: i.description, acceptanceCriteria: i.acceptanceCriteria,
      epic: i.epicId, sprint: i.sprintId, assignedTo: resolvePerson(i.assigneeId, ctx), status: i.status,
      priority: i.priority, storyPoints: i.storyPoints, estimatedHours: i.estimatedHours,
      startDate: i.startDate, dueDate: i.dueDate, tags: i.tags,
    }, ['project', 'title', 'storyPoints'])
  },
})

const epicSave = defineTool({
  name: 'epic_save',
  title: 'Create or update an epic',
  description: descriptionOf('epic_save'),
  kind: 'write',
  input: {
    id: kanvaroId().optional().describe('Update this epic. Leave out to create one.'),
    projectId: kanvaroId().optional().describe('To create (an epic never moves project).'),
    title: text(300).optional(),
    description: text(10000).optional(),
    assigneeId: personId().optional(),
    status: z.enum(ITEM_STATUSES).optional(),
    priority: z.enum(PRIORITIES).optional(),
    storyPoints: z.number().min(0).max(10_000).optional(),
    estimatedHours: z.number().min(0).max(100_000).optional(),
    dueDate: date().optional(),
    tags: tags().optional(),
  },
  filter: { data: EPIC },
  target: i => (i.id ? `epic:${i.id}` : i.projectId ? `project:${i.projectId}` : undefined),
  run: (i, ctx) => {
    if (i.id && i.projectId) throw new ToolInputError('projectId is only for creating; an epic never moves project.')
    const common = {
      title: i.title, description: i.description, assignedTo: resolvePerson(i.assigneeId, ctx), priority: i.priority,
      storyPoints: i.storyPoints, estimatedHours: i.estimatedHours, dueDate: i.dueDate,
    }
    // Kanvaro's create takes the tags as `labels` (and no status); its update takes `tags`.
    return i.id
      ? save(ctx, 'epics', i.id, { ...common, status: i.status, tags: i.tags }, [])
      : save(ctx, 'epics', undefined, { ...common, project: i.projectId, labels: i.tags, ...(i.status ? { status: i.status } : {}) }, ['project', 'title'])
  },
})

const sprintSave = defineTool({
  name: 'sprint_save',
  title: 'Create or update a sprint',
  description: descriptionOf('sprint_save'),
  kind: 'write',
  input: {
    id: kanvaroId().optional().describe('Update this sprint. Leave out to create one.'),
    projectId: kanvaroId().optional().describe('To create (a sprint never moves project).'),
    name: text(200).optional(),
    description: text(5000).optional(),
    goal: text(1000).optional(),
    startDate: date().optional(),
    endDate: date().optional(),
    capacity: z.number().min(0).max(100_000).optional().describe('Hours.'),
    teamMemberIds: z.array(personId()).max(100).optional().describe('The whole team: user ids, or "me".'),
  },
  filter: { data: SPRINT },
  target: i => (i.id ? `sprint:${i.id}` : i.projectId ? `project:${i.projectId}` : undefined),
  run: (i, ctx) => {
    if (i.id && i.projectId) throw new ToolInputError('projectId is only for creating; a sprint never moves project.')
    if (i.startDate && i.endDate && i.startDate > i.endDate) throw new ToolInputError('startDate must be on or before endDate.')
    return save(ctx, 'sprints', i.id, {
      project: i.projectId, name: i.name, description: i.description, goal: i.goal,
      startDate: i.startDate, endDate: i.endDate, capacity: i.capacity,
      teamMembers: i.teamMemberIds?.map(m => resolvePerson(m, ctx)),
    }, ['project', 'name', 'startDate', 'endDate'])
  },
})

export const workWriteTools: readonly Tool[] = [
  projectCreate, projectUpdate, taskCreate, taskUpdate, taskEstimate, taskComment, taskLink, storySave, epicSave, sprintSave,
]
