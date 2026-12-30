/**
 * Loads a project's finished tasks for the estimate assistant
 * (Implementation Guide section 5.3).
 *
 * A history task is a task in a "done" column with completed time logged on
 * it. Its real time is the sum of those entries, and its first guess comes
 * from `findFirstGuess`.
 *
 * **Archived tasks are included.** Completing a sprint archives its finished
 * tasks (`src/app/api/sprints/[id]/complete/route.ts`), so they are most of
 * the history: 2,289 of the 2,621 finished tasks in production. Skipping them
 * left 205 usable tasks instead of 1,856.
 *
 * **Only completed time entries count,** the same rule as
 * `loadTotalLoggedOnTasks`: a running timer is not finished work.
 */
import { Types } from 'mongoose'

import { resolveTaskStatusCategory } from '@/constants/taskStatuses'
import { cache } from '@/lib/redis'
import { Project } from '@/models/Project'
import { Task } from '@/models/Task'
import { TaskActivity } from '@/models/TaskActivity'
import { TimeEntry } from '@/models/TimeEntry'

import { findFirstGuess, type FirstGuessSources } from './first-guess'
import type { HistoryTask } from './suggest'

/** How long a project's history stays cached. A task finished since then shows up within this time. */
export const HISTORY_CACHE_SECONDS = 600

export interface ProjectHistoryTask extends HistoryTask {
  /** When the task finished, as an ISO string: `completedAt`, or else the end of its last time entry. */
  finishedAt: string
}

interface LeanProject {
  settings?: { kanbanStatuses?: Array<{ key: string; category?: any }> }
}

interface LeanTask {
  _id: Types.ObjectId
  type?: string
  status: string
  estimatedHours?: number
  estimateGuesses?: FirstGuessSources['estimateGuesses']
  completedAt?: Date
}

/**
 * The project's finished tasks, oldest first. Cached for ten minutes.
 *
 * The cache stores JSON, so everything returned is plain strings and numbers.
 * If Redis is down, `cache` runs the query directly.
 */
export function loadProjectHistory(organizationId: string, projectId: string): Promise<ProjectHistoryTask[]> {
  return cache(`f12:history:${organizationId}:${projectId}`, HISTORY_CACHE_SECONDS, () =>
    buildProjectHistory(organizationId, projectId)
  )
}

/** Same as `loadProjectHistory`, without the cache. */
export async function buildProjectHistory(organizationId: string, projectId: string): Promise<ProjectHistoryTask[]> {
  // A bad id matches nothing rather than throwing: a stale id should give no
  // history, not a 500.
  if (!Types.ObjectId.isValid(organizationId) || !Types.ObjectId.isValid(projectId)) return []
  const organization = new Types.ObjectId(organizationId)
  const project = new Types.ObjectId(projectId)

  const projectDoc = await Project.findOne({ _id: project, organization })
    .select('settings.kanbanStatuses')
    .lean<LeanProject>()
  if (!projectDoc) return []
  const statuses = projectDoc.settings?.kanbanStatuses

  const tasks = await Task.find({ organization, project })
    .select('type status estimatedHours estimateGuesses completedAt')
    .lean<LeanTask[]>()
  const done = tasks.filter((task) => resolveTaskStatusCategory(task.status, statuses) === 'done')
  if (done.length === 0) return []

  const doneIds = done.map((task) => task._id)

  // One pass for both the total time and the end of the last entry.
  const timeRows: Array<{ _id: Types.ObjectId; minutes: number; lastEnd: Date | null }> = await TimeEntry.aggregate([
    { $match: { organization, task: { $in: doneIds }, status: 'completed' } },
    {
      $group: {
        _id: '$task',
        minutes: { $sum: '$duration' },
        lastEnd: { $max: { $ifNull: ['$endTime', '$startTime'] } }
      }
    }
  ])
  const time: Record<string, { minutes: number; lastEnd: Date | null }> = {}
  timeRows.forEach((row) => {
    time[String(row._id)] = { minutes: Math.round(row.minutes || 0), lastEnd: row.lastEnd }
  })

  // One query for every task's estimate changes, not one per task.
  const activityRows = await TaskActivity.find({
    organization,
    task: { $in: doneIds },
    action: 'estimated_hours_changed'
  })
    .select('task createdAt oldValue newValue')
    .lean<Array<{ task: Types.ObjectId; createdAt: Date; oldValue?: string; newValue?: string }>>()
  const activities: Record<string, NonNullable<FirstGuessSources['estimateActivities']>[number][]> = {}
  activityRows.forEach((row) => {
    const key = String(row.task)
    ;(activities[key] = activities[key] || []).push(row)
  })

  const history: ProjectHistoryTask[] = []
  done.forEach((task) => {
    const id = String(task._id)
    const logged = time[id]
    if (!logged || logged.minutes <= 0) return

    const finished = task.completedAt || logged.lastEnd
    const guess = findFirstGuess({
      estimateGuesses: task.estimateGuesses,
      estimateActivities: activities[id],
      estimatedHours: task.estimatedHours
    })

    history.push({
      taskId: id,
      type: task.type || '',
      loggedMinutes: logged.minutes,
      firstGuessMinutes: guess ? guess.minutes : null,
      loggedMinutesAtGuess: guess ? guess.loggedMinutesAtGuess : 0,
      finishedAt: finished ? new Date(finished).toISOString() : ''
    })
  })

  return history.sort((a, b) => a.finishedAt.localeCompare(b.finishedAt))
}
