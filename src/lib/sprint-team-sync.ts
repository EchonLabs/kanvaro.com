import mongoose from 'mongoose'
import { Sprint } from '@/models/Sprint'
import { Standup } from '@/models/Standup'
import { Task } from '@/models/Task'
import { toIdString } from '@/lib/utils'

/** Extracts unique assignee IDs from a task including its subtasks. */
function assigneeIdsOfTask(task: any): string[] {
  const ids: string[] = (task?.assignedTo ?? []).map((entry: any) => toIdString(entry?.user ?? entry))
  for (const subtask of task?.subtasks ?? []) {
    ids.push(toIdString(subtask?.assignedTo))
    for (const nested of subtask?.subtasks ?? []) {
      ids.push(toIdString(nested?.assignedTo))
    }
  }
  return ids.filter((id) => Boolean(id) && mongoose.Types.ObjectId.isValid(id))
}

/** Adds members to an active Sprint's teamMembers and upcoming standups. */
export async function syncSprintTeamMembers(
  sprintId: string,
  memberIds: Array<string | mongoose.Types.ObjectId>
): Promise<void> {
  if (!sprintId || !mongoose.Types.ObjectId.isValid(sprintId)) return

  const validMemberIds = Array.from(
    new Set(memberIds.map((id) => toIdString(id)).filter((id) => Boolean(id) && mongoose.Types.ObjectId.isValid(id)))
  ).map((id) => new mongoose.Types.ObjectId(id))

  if (validMemberIds.length === 0) return

  const result = await Sprint.updateOne(
    { _id: sprintId, status: { $nin: ['completed', 'cancelled'] } },
    { $addToSet: { teamMembers: { $each: validMemberIds } } }
  )

  // Skip completed/cancelled sprints; matchedCount repairs missed standups
  if (result.matchedCount > 0) {
    await Standup.updateMany(
      { sprint: sprintId, status: { $in: ['Scheduled', 'Ready'] } },
      { $addToSet: { expectedAttendees: { $each: validMemberIds } } }
    )
  }
}

/**
 * Adds task assignees to Sprint.teamMembers and upcoming standups.
 */
export async function syncSprintTeamFromTasks(taskIds: Array<string | mongoose.Types.ObjectId>): Promise<void> {
  if (!taskIds || taskIds.length === 0) return

  const tasks = (await Task.find({ _id: { $in: taskIds }, sprint: { $ne: null } })
    .select('sprint assignedTo subtasks')
    .lean()) as any[]

  const assigneesBySprint = new Map<string, Set<string>>()
  for (const task of tasks) {
    const sprintId = toIdString(task.sprint)
    if (!sprintId) continue
    const set = assigneesBySprint.get(sprintId) ?? new Set<string>()
    assigneeIdsOfTask(task).forEach((id) => set.add(id))
    assigneesBySprint.set(sprintId, set)
  }

  for (const [sprintId, assignees] of Array.from(assigneesBySprint.entries())) {
    if (assignees.size === 0) continue
    await syncSprintTeamMembers(sprintId, Array.from(assignees))
  }
}
