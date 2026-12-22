export interface ProjectCreatorSummary {
  _id: string | null
  firstName: string
  lastName: string
  email: string
  avatar?: string
  deleted?: boolean
}

/**
 * Projects keep the id of the user who created them. If that user was later
 * removed, `populate('createdBy')` yields null. Return a placeholder flagged
 * `deleted` so API consumers never have to null-check the creator.
 *
 * @param populated the populated `createdBy` value (user object or null)
 * @param originalId the stored id, e.g. `project.populated('createdBy')`
 */
export function resolveProjectCreator<T extends Record<string, any>>(
  populated: T | null | undefined,
  originalId?: unknown
): (T & { deleted?: boolean }) | ProjectCreatorSummary {
  if (populated && typeof populated === 'object' && 'firstName' in populated) {
    return populated
  }
  return {
    _id: originalId ? String(originalId) : null,
    firstName: 'Deleted',
    lastName: 'user',
    email: '',
    deleted: true,
  }
}
