'use client'

import { useRef, useState } from 'react'
import { Camera, Globe, Loader2, Lock, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { GravatarAvatar } from '@/components/ui/GravatarAvatar'
import { ConfirmationModal } from '@/components/ui/ConfirmationModal'
import { FieldHint, ProfileCard, fieldLabelClass, type ProfileFormData, type UserProfile } from './shared'

interface PersonalTabProps {
  profile: UserProfile
  formData: ProfileFormData
  onChange: (patch: Partial<ProfileFormData>) => void
  canEdit: boolean
  timezone: string
  uploadingAvatar: boolean
  removingAvatar: boolean
  onUploadAvatar: (file: File) => void
  onRemoveAvatar: () => void
}

const READ_ONLY_HINT = 'Your role cannot edit these details. Ask an administrator to change them.'

export function PersonalTab({
  profile,
  formData,
  onChange,
  canEdit,
  timezone,
  uploadingAvatar,
  removingAvatar,
  onUploadAvatar,
  onRemoveAvatar
}: PersonalTabProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  // Removing a photo stores a generated initials image as a data: URL. That is not an uploaded photo.
  const hasCustomAvatar = Boolean(profile.avatar) && !profile.avatar?.startsWith('data:')
  const fullName = `${profile.firstName} ${profile.lastName}`.trim()

  return (
    <div className="space-y-5">
      {/* Identity + avatar */}
      <section className="rounded-[var(--apple-radius-lg)] border border-[var(--apple-separator)] bg-card shadow-sm p-5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-5">
          <div className="shrink-0 self-start sm:self-auto rounded-full ring-4 ring-[var(--apple-quaternary-fill)] overflow-hidden">
            <GravatarAvatar
              user={{ avatar: profile.avatar, firstName: profile.firstName, lastName: profile.lastName, email: profile.email }}
              size={80}
              className="h-20 w-20"
            />
          </div>

          <div className="flex-1 min-w-0">
            <p className="text-[19px] font-semibold text-[var(--apple-label)] leading-snug break-words">{fullName}</p>
            <p className="text-[14px] text-[var(--apple-secondary-label)] break-all">{profile.email}</p>
            {profile.memberId && (
              <p className="text-[12px] text-[var(--apple-secondary-label)] mt-0.5">Member ID: {profile.memberId}</p>
            )}
          </div>

          {canEdit && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                className="hidden"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) onUploadAvatar(file)
                  event.target.value = ''
                }}
              />
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 h-11 sm:h-8"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingAvatar || removingAvatar}
              >
                {uploadingAvatar ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {uploadingAvatar ? 'Uploading…' : hasCustomAvatar ? 'Change photo' : 'Upload photo'}
              </Button>
              {hasCustomAvatar && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 h-11 sm:h-8 text-[var(--apple-system-red-text)] hover:text-[var(--apple-system-red-text)]"
                  onClick={() => setConfirmRemove(true)}
                  disabled={uploadingAvatar || removingAvatar}
                >
                  {removingAvatar ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {removingAvatar ? 'Removing…' : 'Remove photo'}
                </Button>
              )}
            </div>
          )}
        </div>
        {canEdit && (
          <div className="mt-3">
            <FieldHint>JPG, PNG, GIF or WebP, up to 2 MB.</FieldHint>
          </div>
        )}
      </section>

      <ConfirmationModal
        isOpen={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        onConfirm={() => {
          setConfirmRemove(false)
          onRemoveAvatar()
        }}
        title="Remove profile photo?"
        description="Your photo will be replaced by your initials. You can upload a new one at any time."
        confirmText="Remove photo"
        variant="destructive"
      />

      {/* Personal details */}
      <ProfileCard title="Personal details">
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="firstName" className={fieldLabelClass}>First name</Label>
              <Input
                id="firstName"
                value={formData.firstName}
                onChange={(e) => onChange({ firstName: e.target.value })}
                autoComplete="given-name"
                disabled={!canEdit}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="lastName" className={fieldLabelClass}>Last name</Label>
              <Input
                id="lastName"
                value={formData.lastName}
                onChange={(e) => onChange({ lastName: e.target.value })}
                autoComplete="family-name"
                disabled={!canEdit}
              />
            </div>
          </div>
          {!canEdit && <FieldHint>{READ_ONLY_HINT}</FieldHint>}

          <div className="space-y-1.5">
            <Label htmlFor="email" className={fieldLabelClass}>Email address</Label>
            <div className="relative">
              <Input
                id="email"
                type="email"
                value={profile.email}
                disabled
                aria-describedby="email-hint"
                className="pr-10 cursor-not-allowed"
              />
              <Lock
                className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--apple-secondary-label)]"
                aria-hidden="true"
              />
            </div>
            <FieldHint id="email-hint">Your email is your sign-in and cannot be changed.</FieldHint>
          </div>
        </div>
      </ProfileCard>

      {/* Region and language */}
      <ProfileCard title="Region & language">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="timezone" className={fieldLabelClass}>Timezone</Label>
            <div className="relative">
              <Input
                id="timezone"
                value={timezone}
                disabled
                aria-describedby="timezone-hint"
                className="pr-10 cursor-not-allowed"
              />
              <Globe
                className="absolute right-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--apple-secondary-label)]"
                aria-hidden="true"
              />
            </div>
            <FieldHint id="timezone-hint">Detected from this device. Dates and times are shown in this timezone.</FieldHint>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="language" className={fieldLabelClass}>Language</Label>
            <Select value="en" disabled>
              <SelectTrigger id="language" aria-describedby="language-hint">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="en">English</SelectItem>
              </SelectContent>
            </Select>
            <FieldHint id="language-hint">Kanvaro is available in English for now. More languages are coming.</FieldHint>
          </div>
        </div>
      </ProfileCard>
    </div>
  )
}
