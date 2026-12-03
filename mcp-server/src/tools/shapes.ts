/**
 * Response shapes shared by the read tools (task 4.3): the fields each kind of Kanvaro item
 * returns to the AI. Everything not listed is dropped; secrets, reset codes and rates are
 * removed everywhere anyway (filter.ts), and people are reduced to id, name, email and role.
 *
 * Not returned on purpose: file URLs (the AI can't download them), budgets (finance_get),
 * rates (finance tools only) and internal bookkeeping (counters, estimate locks, reminders).
 */
import type { Shape } from './filter.js'

/** A shape that lists fields (so it can be extended with `...`). */
export type Fields = { readonly [key: string]: Shape }

/** A Kanvaro list response: `{ data: [...], pagination }`. */
export const listOf = (item: Shape): Shape => ({ data: item, pagination: true })

/** One item, plus the sections asked for with `include`. */
export const itemWith = (item: Shape): Shape => ({ data: item, include: true })

export const PROJECT_REF: Fields = { _id: true, name: true, projectNumber: true }
export const TITLE_REF: Fields = { _id: true, title: true, status: true }
export const SPRINT_REF: Fields = { _id: true, name: true, status: true, startDate: true, endDate: true }

export const ATTACHMENT: Fields = { _id: true, name: true, size: true, type: true, uploadedBy: 'user', uploadedAt: true }

const DATES = { startDate: true, dueDate: true, completedAt: true, createdAt: true, updatedAt: true } as const

export const PROJECT: Fields = {
  _id: true, name: true, projectNumber: true, description: true, status: true, priority: true,
  isDraft: true, archived: true, tags: true, isBillableByDefault: true,
  startDate: true, endDate: true, createdAt: true, updatedAt: true,
  createdBy: 'user', client: 'user', accountManager: 'user',
  teamMembers: { memberId: 'user' },
  progress: true,
}

export const PROJECT_DETAIL: Fields = {
  ...PROJECT,
  stats: true, externalLinks: true, versions: true, settings: true, customFields: true,
  projectRoles: { user: 'user', role: true },
  attachments: ATTACHMENT,
}

export const TASK: Fields = {
  _id: true, displayId: true, taskNumber: true, title: true, description: true,
  status: true, isCompleted: true, priority: true, type: true, category: true, labels: true,
  project: PROJECT_REF, story: TITLE_REF, epic: TITLE_REF, parentTask: TITLE_REF, sprint: SPRINT_REF,
  // Tasks store assignees as `{ user, hourlyRate }`: only the person is returned.
  assignedTo: { user: 'user' }, createdBy: 'user', assignedBy: 'user',
  storyPoints: true, estimatedHours: true, actualHours: true, totalLoggedMinutes: true,
  estimateValue: true, estimateUnit: true, remainingEstimateMinutes: true,
  isBillable: true, archived: true, subtasks: true,
  ...DATES,
}

export const COMMENT: Fields = {
  _id: true, content: true, author: 'user', parentCommentId: true, mentions: 'user',
  createdAt: true, updatedAt: true, attachments: ATTACHMENT,
}

export const TASK_DETAIL: Fields = {
  ...TASK,
  comments: COMMENT, dependencies: true, attachments: ATTACHMENT,
  linkedTestCase: true, foundInVersion: true, module: true,
}

/** Backlog entries mix tasks, stories and epics. */
export const BACKLOG_ITEM: Fields = { ...TASK, acceptanceCriteria: true, itemType: true }

export const STORY: Fields = {
  _id: true, title: true, description: true, acceptanceCriteria: true,
  status: true, priority: true, tags: true, archived: true,
  project: PROJECT_REF, epic: TITLE_REF, sprint: SPRINT_REF,
  assignedTo: 'user', createdBy: 'user',
  storyPoints: true, estimatedHours: true, actualHours: true,
  ...DATES,
}

export const EPIC: Fields = {
  _id: true, title: true, description: true, status: true, priority: true, tags: true, archived: true,
  project: PROJECT_REF, assignedTo: 'user', createdBy: 'user',
  storyPoints: true, estimatedHours: true, actualHours: true, progress: true,
  ...DATES,
}

export const SPRINT: Fields = {
  _id: true, name: true, description: true, goal: true, status: true, archived: true,
  project: PROJECT_REF, createdBy: 'user', teamMembers: 'user',
  startDate: true, endDate: true, actualStartDate: true, actualEndDate: true,
  velocity: true, plannedVelocity: true, actualVelocity: true, capacity: true, actualCapacity: true,
  progress: true, createdAt: true, updatedAt: true,
}

export const SPRINT_DETAIL: Fields = {
  ...SPRINT,
  taskSummary: true, healthWarnings: true, planningWaiver: true,
  tasks: TASK, stories: TITLE_REF, attachments: ATTACHMENT,
}
