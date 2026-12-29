/**
 * Helpers for references to users that no longer exist.
 *
 * Removing a member hard-deletes their User document, but tasks, stories,
 * epics, sprint events, timers and activity rows keep the stored id.
 * `populate()` then yields null. These helpers turn that null into a
 * placeholder flagged `deleted`, so API consumers and UI code never have to
 * null-check. Safe to import from client and server code.
 */

export interface UserRef {
  _id: string | null
  firstName: string
  lastName: string
  email: string
  avatar?: string
  deleted?: boolean
}

export const DELETED_USER_LABEL = 'Deleted user'

/**
 * Return the populated user as-is, or a placeholder flagged `deleted` when the
 * populate came back empty.
 *
 * @param populated the populated value (user object, null, or a bare id)
 * @param originalId the stored id, e.g. `doc.populated('createdBy')`
 */
export function resolveUserRef<T extends Record<string, any>>(
  populated: T | null | undefined | string,
  originalId?: unknown
): T | UserRef {
  if (populated && typeof populated === 'object' && 'firstName' in populated) {
    return populated
  }
  const fallbackId =
    originalId ??
    (typeof populated === 'string' ? populated : (populated as any)?._id ?? null)
  return {
    _id: fallbackId ? String(fallbackId) : null,
    firstName: 'Deleted',
    lastName: 'user',
    email: '',
    deleted: true,
  }
}

/**
 * Mongoose `populate` transform: swap a missing user for the placeholder while
 * the stored id is still known. Without it the id is lost and a client cannot
 * tell removed users apart, or save the record again.
 */
export function keepDeletedUserId(doc: any, id: unknown) {
  return doc ?? (id ? resolveUserRef(null, id) : doc)
}

/** Display name for a possibly missing or deleted user. */
export function getDisplayName(
  user: { firstName?: string; lastName?: string; email?: string; deleted?: boolean } | null | undefined,
  fallback: string = DELETED_USER_LABEL
): string {
  if (!user || user.deleted) return fallback
  const name = `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim()
  return name || user.email || fallback
}

/**
 * Replace `null` user references at the given dotted paths with the deleted
 * placeholder, mutating and returning `obj`. Arrays are traversed
 * transparently, so `'assignedTo.user'` fixes every assignee entry.
 *
 * Only use this on paths where a user is always present (required fields such
 * as `createdBy`, or `user` inside an assignee entry). On optional fields,
 * `null` legitimately means "not set".
 */
export function normalizeDeletedUsers<T>(obj: T, paths: string[]): T {
  const visit = (node: any, keys: string[]) => {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach((item) => visit(item, keys))
      return
    }
    const [key, ...rest] = keys
    if (rest.length === 0) {
      if (key in node && node[key] === null) node[key] = resolveUserRef(null)
      return
    }
    visit(node[key], rest)
  }
  paths.forEach((path) => visit(obj, path.split('.')))
  return obj
}
