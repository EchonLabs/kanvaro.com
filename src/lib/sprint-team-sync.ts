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

/** Checks that a sprint belongs to the given organization and project. */
export async function isSprintInOrgProject(
  sprintId: string,
  organizationId: string | mongoose.Types.ObjectId,
  projectId: string | mongoose.Types.ObjectId
): Promise<boolean> {
  const isValidId = (id: unknown) => {
    const value = toIdString(id)
    return Boolean(value) && mongoose.Types.ObjectId.isValid(value)
  }
  if (!isValidId(sprintId) || !isValidId(organizationId) || !isValidId(projectId)) return false
  const sprint = await Sprint.exists({ _id: sprintId, organization: organizationId, project: projectId })
  return Boolean(sprint)
}

/** Adds members to an active sprint's teamMembers and upcoming standups (org-scoped). */
export async function syncSprintTeamMembers(
  sprintId: string,
  memberIds: Array<string | mongoose.Types.ObjectId>,
  organizationId: string | mongoose.Types.ObjectId
): Promise<void> {
  if (!sprintId || !mongoose.Types.ObjectId.isValid(sprintId)) return
  if (!organizationId || !mongoose.Types.ObjectId.isValid(toIdString(organizationId))) return

  const validMemberIds = Array.from(
    new Set(memberIds.map((id) => toIdString(id)).filter((id) => Boolean(id) && mongoose.Types.ObjectId.isValid(id)))
  ).map((id) => new mongoose.Types.ObjectId(id))

  if (validMemberIds.length === 0) return

  const result = await Sprint.updateOne(
    { _id: sprintId, organization: organizationId, status: { $nin: ['completed', 'cancelled'] } },
    { $addToSet: { teamMembers: { $each: validMemberIds } } }
  )

  // Skip completed/cancelled sprints; matchedCount repairs missed standups
  if (result.matchedCount > 0) {
    await Standup.updateMany(
      { sprint: sprintId, organization: organizationId, status: { $in: ['Scheduled', 'Ready'] } },
      { $addToSet: { expectedAttendees: { $each: validMemberIds } } }
    )
  }
}

/** Adds org-scoped task assignees to Sprint.teamMembers and upcoming standups. */
export async function syncSprintTeamFromTasks(
  taskIds: Array<string | mongoose.Types.ObjectId>,
  organizationId: string | mongoose.Types.ObjectId
): Promise<void> {
  if (!taskIds || taskIds.length === 0) return

  const tasks = (await Task.find({ _id: { $in: taskIds }, organization: organizationId, sprint: { $ne: null } })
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
    await syncSprintTeamMembers(sprintId, Array.from(assignees), organizationId)
  }
}
