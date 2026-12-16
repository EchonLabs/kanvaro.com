import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export type ThemeChoice = 'light' | 'dark' | 'system'

export interface UserProfile {
  _id: string
  firstName: string
  lastName: string
  memberId: string
  email: string
  role: string
  avatar?: string
  timezone: string
  language: string
  currency: string
  preferences: {
    theme: ThemeChoice
    sidebarCollapsed: boolean
    dateFormat: string
    timeFormat: '12h' | '24h'
    notifications: NotificationPrefs
  }
}

export interface NotificationPrefs {
  email: boolean
  inApp: boolean
  push: boolean
  taskReminders: boolean
  projectUpdates: boolean
  teamActivity: boolean
}

/** Everything the floating Save bar saves. Theme is not here: it applies and saves instantly. */
export interface ProfileFormData {
  firstName: string
  lastName: string
  language: string
  dateFormat: string
  timeFormat: '12h' | '24h'
  sidebarCollapsed: boolean
  notifications: NotificationPrefs
}

export type ProfileTabId = 'personal' | 'preferences' | 'notifications' | 'security'

/** Fields that belong to each tab, used for per-tab "unsaved" markers and the save summary. */
export const TAB_FIELDS: Record<Exclude<ProfileTabId, 'security'>, (keyof ProfileFormData)[]> = {
  personal: ['firstName', 'lastName', 'language'],
  preferences: ['dateFormat', 'timeFormat', 'sidebarCollapsed'],
  notifications: ['notifications']
}

interface ProfileCardProps {
  title: string
  description?: string
  children: ReactNode
  className?: string
}

/** A titled settings card. The title is a real h2 so screen-reader users can jump between sections. */
export function ProfileCard({ title, description, children, className }: ProfileCardProps) {
  return (
    <section
      className={cn(
        'rounded-[var(--apple-radius-lg)] border border-[var(--apple-separator)] bg-card shadow-sm',
        className
      )}
    >
      <div className="px-5 pt-5 pb-3">
        <h2 className="text-[13px] font-semibold uppercase tracking-[0.07em] text-[var(--apple-secondary-label)]">
          {title}
        </h2>
        {description && <p className="mt-1 text-[13px] text-[var(--apple-secondary-label)]">{description}</p>}
      </div>
      <div className="px-5 pb-5">{children}</div>
    </section>
  )
}

/** Helper text under a field. 12px and the secondary label: the tertiary label fails contrast (DESIGN.md). */
export function FieldHint({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="text-[12px] text-[var(--apple-secondary-label)]">
      {children}
    </p>
  )
}

export const fieldLabelClass = 'text-[13px] font-medium text-[var(--apple-label)]'
