import { NextResponse } from 'next/server'
import { resolve, sep } from 'path'
import { authenticateUser } from '@/lib/auth-utils'

/**
 * Upload types anyone may read. Organisation logos are shown on the signed-out
 * pages (sign-in, login, verify-otp, reset-password), so they stay public.
 * Everything else (avatars, attachments, documents, task images and the
 * org-scoped entity files) needs a sign-in.
 */
export const PUBLIC_UPLOAD_TYPES = ['logos']

const ORG_ID = /^[0-9a-f]{24}$/i

export function isOrgScopedUploadPath(parts: string[]): boolean {
  return ORG_ID.test(parts[0] ?? '')
}

/**
 * Joins `parts` onto `baseDir` and returns the result only if it stays inside
 * `baseDir`, so `..` or an encoded slash in a segment cannot read other files.
 */
export function resolveInsideDir(baseDir: string, ...parts: string[]): string | null {
  const base = resolve(baseDir)
  const target = resolve(base, ...parts)
  return target.startsWith(base + sep) ? target : null
}

/**
 * Decides whether the caller may read the upload at `parts`. Returns `null`
 * when allowed, otherwise the response to send. Org-scoped files must belong
 * to the caller's organisation; a mismatch answers 404 so it reveals nothing.
 */
export async function checkUploadAccess(parts: string[]): Promise<NextResponse | null> {
  if (!isOrgScopedUploadPath(parts) && PUBLIC_UPLOAD_TYPES.includes(parts[0])) {
    return null
  }

  const auth = await authenticateUser()
  if ('error' in auth) {
    return NextResponse.json({ error: auth.error }, { status: auth.status })
  }

  if (isOrgScopedUploadPath(parts) && auth.user.organization?.toLowerCase() !== parts[0].toLowerCase()) {
    return NextResponse.json({ error: 'File not found' }, { status: 404 })
  }

  return null
}

/** Shared caches may keep public logos; signed-in files stay in the browser only. */
export function uploadCacheControl(parts: string[]): string {
  return !isOrgScopedUploadPath(parts) && PUBLIC_UPLOAD_TYPES.includes(parts[0])
    ? 'public, max-age=31536000, immutable'
    : 'private, max-age=3600'
}
