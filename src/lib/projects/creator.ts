import { resolveUserRef } from '@/lib/users/deleted-user'

export type { UserRef as ProjectCreatorSummary } from '@/lib/users/deleted-user'

/**
 * Projects keep the id of the user who created them. If that user was later
 * removed, `populate('createdBy')` yields null. Return a placeholder flagged
 * `deleted` so API consumers never have to null-check the creator.
 */
export const resolveProjectCreator = resolveUserRef
