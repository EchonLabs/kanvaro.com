/**
 * Finds finished tasks with similar wording, to show as examples next to the
 * suggested range (Implementation Guide section 5.4).
 *
 * The list is evidence only: it does not change the range. In the accuracy
 * test, ranges built from similar wording were 8% less accurate than ranges
 * built from the task type, so the type sets the number and these tasks just
 * let the person see what the history looks like.
 *
 * Uses the text index the Task model already has on title and description.
 */
import { Types } from 'mongoose'

import { Task } from '@/models/Task'

/** How many similar tasks the panel shows. */
export const SIMILAR_TASK_LIMIT = 5

export interface SimilarTask {
  taskId: string
  displayId: string
  title: string
}

export interface FindSimilarTasksInput {
  organizationId: string
  projectId: string
  /** The new task's title. Nothing is searched when it has no words. */
  title: string
  /** Ids of the project's finished tasks (from `loadProjectHistory`). Only these can match. */
  historyTaskIds: readonly string[]
  /** The task being edited, so it never matches itself. */
  excludeTaskId?: string
}

export async function findSimilarTasks(input: FindSimilarTasksInput): Promise<SimilarTask[]> {
  const search = input.title.trim()
  if (!search) return []
  if (!Types.ObjectId.isValid(input.organizationId) || !Types.ObjectId.isValid(input.projectId)) return []

  const candidates = input.historyTaskIds
    .filter((id) => id !== input.excludeTaskId && Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id))
  if (candidates.length === 0) return []

  const rows = await Task.find(
    {
      organization: new Types.ObjectId(input.organizationId),
      project: new Types.ObjectId(input.projectId),
      _id: { $in: candidates },
      $text: { $search: search }
    },
    { score: { $meta: 'textScore' }, title: 1, displayId: 1 }
  )
    .sort({ score: { $meta: 'textScore' } })
    .limit(SIMILAR_TASK_LIMIT)
    .lean<Array<{ _id: Types.ObjectId; title?: string; displayId?: string }>>()

  return rows.map((row) => ({
    taskId: String(row._id),
    displayId: row.displayId || '',
    title: row.title || ''
  }))
}
