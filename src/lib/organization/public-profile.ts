import { normalizeUploadUrl } from '@/lib/file-utils'

/**
 * The organisation fields that may be sent to a browser.
 *
 * F32: `settings/organization` returned `organization.toObject()`, which holds
 * `emailConfig` (SMTP password, Azure client secret), `databaseConfig` and the
 * holiday API key. Build responses from this allow-list, never from the whole
 * document.
 */
const PUBLIC_FIELDS = [
  'name',
  'domain',
  'timezone',
  'currency',
  'language',
  'industry',
  'size',
  'logoMode',
  'createdAt',
  'updatedAt'
] as const

export function toPublicOrganization(organization: any) {
  const source = organization?.toObject ? organization.toObject() : organization || {}
  const profile: Record<string, unknown> = { _id: source._id }
  for (const field of PUBLIC_FIELDS) {
    if (source[field] !== undefined) profile[field] = source[field]
  }
  profile.logo = normalizeUploadUrl(source.logo || '')
  profile.darkLogo = normalizeUploadUrl(source.darkLogo || '')
  return profile
}
