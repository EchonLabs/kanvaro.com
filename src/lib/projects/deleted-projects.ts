import { Types } from 'mongoose'
import { Project } from '@/models/Project'

/**
 * Projects are soft deleted (`is_deleted: true`, F22). Their tasks, stories,
 * epics and sprints stay in the database so a delete can be undone, but must
 * not show up in lists. Members lose access on their own (permissions only
 * load live projects); callers with a view-all permission query by
 * organisation, so those lists add this filter.
 */
export async function deletedProjectIds(organizationId: unknown): Promise<Types.ObjectId[]> {
  if (!organizationId) return []
  const rows = await Project.find({ organization: organizationId, is_deleted: true }).select('_id').lean()
  return rows.map((row: any) => row._id as Types.ObjectId)
}

/**
 * Adds "not in a deleted project" to a Mongo filter, alongside whatever
 * project condition it already has. Mutates and returns `filter`.
 */
export async function hideDeletedProjects<T extends Record<string, any>>(
  filter: T,
  organizationId: unknown,
  field = 'project'
): Promise<T> {
  const ids = await deletedProjectIds(organizationId)
  if (ids.length > 0) {
    const and = Array.isArray(filter.$and) ? filter.$and : []
    ;(filter as any).$and = [...and, { [field]: { $nin: ids } }]
  }
  return filter
}
