import { Project } from '@/models/Project'
import { DEFAULT_TASK_STATUS_KEYS } from '@/constants/taskStatuses'

/**
 * The status keys a task in this project may have: the project's own kanban
 * columns, or the defaults when it has none. `backlog` is a system status used
 * by the sprint and backlog flows and is always allowed. Same rule as
 * `PUT /api/tasks/{id}`.
 */
export async function allowedTaskStatuses(projectId: unknown, organizationId: unknown): Promise<Set<string>> {
  const project = (await Project.findOne({ _id: projectId, organization: organizationId })
    .select('settings.kanbanStatuses')
    .lean()) as any
  const custom = project?.settings?.kanbanStatuses
  const keys: string[] = Array.isArray(custom) && custom.length > 0
    ? custom.map((s: any) => s.key)
    : [...DEFAULT_TASK_STATUS_KEYS]
  return new Set([...keys, 'backlog'])
}
