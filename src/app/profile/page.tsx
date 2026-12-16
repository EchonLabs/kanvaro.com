'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Bell, RefreshCw, Settings, Shield, User, type LucideIcon } from 'lucide-react'
import { MainLayout } from '@/components/layout/MainLayout'
import { Button } from '@/components/ui/Button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useToast } from '@/components/ui/Toast'
import { PersonalTab } from '@/components/profile/PersonalTab'
import { PreferencesTab } from '@/components/profile/PreferencesTab'
import { NotificationsTab } from '@/components/profile/NotificationsTab'
import { SecurityTab } from '@/components/profile/SecurityTab'
import { SaveBar } from '@/components/profile/SaveBar'
import { ProfileSkeleton } from '@/components/profile/ProfileSkeleton'
import {
  TAB_FIELDS,
  type NotificationPrefs,
  type ProfileFormData,
  type ProfileTabId,
  type UserProfile
} from '@/components/profile/shared'
import { usePermissions } from '@/lib/permissions/permission-context'
import { Permission } from '@/lib/permissions/permission-definitions'
import { detectClientTimezone } from '@/lib/timezone'
import { useOrganization } from '@/hooks/useOrganization'
import { useProfile } from '@/hooks/useProfile'
import { usePersistedTheme } from '@/hooks/usePersistedTheme'
import { useDateTime } from '@/components/providers/DateTimeProvider'
import { useAuthContext } from '@/contexts/AuthContext'
import { cn } from '@/lib/utils'

const PROFILE_TABS: { id: ProfileTabId; label: string; icon: LucideIcon }[] = [
  { id: 'personal', label: 'Personal info', icon: User },
  { id: 'preferences', label: 'Preferences', icon: Settings },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'security', label: 'Security', icon: Shield }
]

const MAX_AVATAR_BYTES = 2 * 1024 * 1024

const EMPTY_FORM: ProfileFormData = {
  firstName: '',
  lastName: '',
  language: 'en',
  dateFormat: 'MM/DD/YYYY',
  timeFormat: '12h',
  sidebarCollapsed: false,
  notifications: {
    email: true,
    inApp: true,
    push: false,
    taskReminders: true,
    projectUpdates: true,
    teamActivity: false
  }
}

const SECTION_NAMES: Record<Exclude<ProfileTabId, 'security'>, string> = {
  personal: 'personal details',
  preferences: 'display preferences',
  notifications: 'notification settings'
}

function isTabId(value: string | null): value is ProfileTabId {
  return PROFILE_TABS.some((tab) => tab.id === value)
}

function toFormData(profile: UserProfile): ProfileFormData {
  const n = profile.preferences?.notifications
  return {
    firstName: profile.firstName || '',
    lastName: profile.lastName || '',
    language: profile.language || 'en',
    dateFormat: profile.preferences?.dateFormat || 'MM/DD/YYYY',
    timeFormat: profile.preferences?.timeFormat || '12h',
    sidebarCollapsed: profile.preferences?.sidebarCollapsed || false,
    notifications: {
      email: n?.email ?? true,
      inApp: n?.inApp ?? true,
      push: n?.push ?? false,
      taskReminders: n?.taskReminders ?? true,
      projectUpdates: n?.projectUpdates ?? true,
      teamActivity: n?.teamActivity ?? false
    }
  }
}

function ProfileContent() {
  const { user, isAuthenticated, isLoading: authLoading, setUser } = useAuthContext()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { organization } = useOrganization()
  const { updateProfile, changePassword, uploadAvatar } = useProfile()
  const { showToast } = useToast()
  const { setPreferences } = useDateTime()
  const { hasPermission } = usePermissions()
  const canEditProfile = hasPermission(Permission.USER_UPDATE)

  const onThemeSaveError = useCallback(() => {
    showToast({
      type: 'error',
      title: 'Theme not saved to your account',
      message: 'It is applied on this device, but could not be saved. Try again later.',
      duration: 5000
    })
  }, [showToast])
  const { theme, setTheme } = usePersistedTheme(onThemeSaveError)

  const [profile, setProfile] = useState<UserProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [formData, setFormData] = useState<ProfileFormData>(EMPTY_FORM)
  const [originalFormData, setOriginalFormData] = useState<ProfileFormData | null>(null)
  const [saving, setSaving] = useState(false)
  const [changingPassword, setChangingPassword] = useState(false)
  const [uploadingAvatar, setUploadingAvatar] = useState(false)
  const [removingAvatar, setRemovingAvatar] = useState(false)
  const [browserTimezone, setBrowserTimezone] = useState(() => detectClientTimezone())
  const resolvedTimezone = browserTimezone || 'UTC'

  const tabParam = searchParams.get('tab')
  const activeTab: ProfileTabId = isTabId(tabParam) ? tabParam : 'personal'

  const setActiveTab = useCallback(
    (tab: string) => {
      const params = new URLSearchParams(searchParams.toString())
      if (tab === 'personal') params.delete('tab')
      else params.set('tab', tab)
      const query = params.toString()
      router.replace(query ? `/profile?${query}` : '/profile', { scroll: false })
    },
    [router, searchParams]
  )

  useEffect(() => {
    if (!authLoading && !isAuthenticated) router.push('/login')
  }, [authLoading, isAuthenticated, router])

  useEffect(() => {
    setBrowserTimezone(detectClientTimezone())
  }, [])

  const fetchProfile = useCallback(async () => {
    try {
      setLoading(true)
      setLoadError('')
      const response = await fetch('/api/settings/user')
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.success || !data.data) {
        throw new Error(data?.error || 'Request failed')
      }
      const loaded = data.data as UserProfile
      const form = toFormData(loaded)
      setProfile(loaded)
      setFormData(form)
      setOriginalFormData(form)
    } catch (err) {
      console.error('Failed to fetch profile:', err)
      setLoadError('We could not load your profile.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (isAuthenticated) fetchProfile()
  }, [isAuthenticated, fetchProfile])

  // ── Dirty tracking: one model across every tab ────────────────────────────
  const changedKeys = useMemo(() => {
    if (!originalFormData) return [] as (keyof ProfileFormData)[]
    return (Object.keys(formData) as (keyof ProfileFormData)[]).filter(
      (key) => JSON.stringify(formData[key]) !== JSON.stringify(originalFormData[key])
    )
  }, [formData, originalFormData])

  const changeCount = useMemo(() => {
    if (!originalFormData) return 0
    return changedKeys.reduce((count, key) => {
      if (key !== 'notifications') return count + 1
      const current = formData.notifications
      const original = originalFormData.notifications
      return (
        count +
        (Object.keys(current) as (keyof NotificationPrefs)[]).filter((k) => current[k] !== original[k]).length
      )
    }, 0)
  }, [changedKeys, formData.notifications, originalFormData])

  const dirtyTabs = useMemo(() => {
    const dirty = new Set<ProfileTabId>()
    for (const [tab, fields] of Object.entries(TAB_FIELDS) as [Exclude<ProfileTabId, 'security'>, (keyof ProfileFormData)[]][]) {
      if (fields.some((field) => changedKeys.includes(field))) dirty.add(tab)
    }
    return dirty
  }, [changedKeys])

  // Warn before the browser tab is closed or reloaded with unsaved edits.
  useEffect(() => {
    if (changeCount === 0) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [changeCount])

  const patchForm = useCallback((patch: Partial<ProfileFormData>) => {
    setFormData((prev) => ({ ...prev, ...patch }))
  }, [])

  const handleDiscard = () => {
    if (originalFormData) setFormData(JSON.parse(JSON.stringify(originalFormData)))
  }

  const handleSave = async () => {
    if (changeCount === 0 || saving) return
    const sections = (Object.keys(SECTION_NAMES) as (keyof typeof SECTION_NAMES)[])
      .filter((tab) => dirtyTabs.has(tab))
      .map((tab) => SECTION_NAMES[tab])

    setSaving(true)
    try {
      const result = await updateProfile(formData)
      if (result.success) {
        setProfile((prev) => (prev ? { ...prev, ...result.data } : prev))
        setOriginalFormData(JSON.parse(JSON.stringify(formData)))
        setPreferences({
          dateFormat: formData.dateFormat as 'MM/DD/YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD',
          timeFormat: formData.timeFormat,
          timezone: resolvedTimezone
        })
        showToast({
          type: 'success',
          title: 'Changes saved',
          message: `Updated your ${sections.join(' and ')}.`,
          duration: 4000
        })
      } else {
        showToast({
          type: 'error',
          title: 'Could not save changes',
          message: `${result.error || 'Something went wrong.'} Your edits are still here, so you can try again.`,
          duration: 6000
        })
      }
    } finally {
      setSaving(false)
    }
  }

  // ── Notifications: asking for browser permission when Push is switched on ──
  const ensurePushPermission = async (): Promise<boolean> => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      showToast({ type: 'error', title: 'Push not supported', message: 'This browser does not support notifications.', duration: 5000 })
      return false
    }
    let permission = Notification.permission
    if (permission === 'default') permission = await Notification.requestPermission()
    if (permission !== 'granted') {
      showToast({
        type: 'error',
        title: 'Browser notifications are blocked',
        message: 'Allow notifications for this site in your browser settings, then switch Push on again.',
        duration: 6000
      })
      return false
    }
    return true
  }

  const handleNotificationToggle = async (key: keyof NotificationPrefs, checked: boolean) => {
    if (key === 'push' && checked && !(await ensurePushPermission())) return
    setFormData((prev) => ({ ...prev, notifications: { ...prev.notifications, [key]: checked } }))
  }

  // ── Avatar ────────────────────────────────────────────────────────────────
  const handleAvatarUpload = async (file: File) => {
    if (file.size > MAX_AVATAR_BYTES) {
      showToast({ type: 'error', title: 'Photo too large', message: 'Choose an image up to 2 MB.', duration: 5000 })
      return
    }
    setUploadingAvatar(true)
    try {
      const result = await uploadAvatar(file)
      if (result.success) {
        setProfile((prev) => (prev ? { ...prev, avatar: result.data?.avatar } : prev))
        if (result.data && user) setUser({ ...user, avatar: result.data.avatar })
        showToast({ type: 'success', title: 'Photo updated', message: 'Your profile photo has been changed.', duration: 4000 })
      } else {
        showToast({ type: 'error', title: 'Upload failed', message: result.error || 'Could not upload your photo.', duration: 5000 })
      }
    } finally {
      setUploadingAvatar(false)
    }
  }

  const handleRemoveAvatar = async () => {
    try {
      setRemovingAvatar(true)
      const response = await fetch('/api/profile/avatar', { method: 'DELETE' })
      const result = await response.json()
      if (result.success) {
        setProfile((prev) => (prev ? { ...prev, avatar: result.data?.avatar } : prev))
        if (result.data && user) setUser({ ...user, avatar: result.data.avatar })
        showToast({ type: 'success', title: 'Photo removed', message: 'Your profile photo has been removed.', duration: 4000 })
      } else {
        showToast({ type: 'error', title: 'Could not remove photo', message: result.error || 'Please try again.', duration: 5000 })
      }
    } catch {
      showToast({ type: 'error', title: 'Could not remove photo', message: 'Please try again.', duration: 5000 })
    } finally {
      setRemovingAvatar(false)
    }
  }

  // ── Password ──────────────────────────────────────────────────────────────
  const handlePasswordChange = async (data: { currentPassword: string; newPassword: string; confirmPassword: string }) => {
    setChangingPassword(true)
    try {
      const result = await changePassword(data)
      if (result.success) {
        showToast({ type: 'success', title: 'Password changed', message: 'Your password has been updated.', duration: 5000 })
      }
      return { success: result.success, error: result.success ? undefined : result.error }
    } finally {
      setChangingPassword(false)
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <MainLayout>
        <ProfileSkeleton />
      </MainLayout>
    )
  }

  if (loadError || !profile) {
    return (
      <MainLayout>
        <div role="alert" className="flex flex-col items-center justify-center gap-4 py-24 text-center">
          <p className="text-[17px] font-semibold text-[var(--apple-label)]">{loadError || 'We could not load your profile.'}</p>
          <p className="text-[14px] text-[var(--apple-secondary-label)]">Check your connection and try again.</p>
          <Button onClick={fetchProfile} className="gap-2">
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Try again
          </Button>
        </div>
      </MainLayout>
    )
  }

  return (
    <MainLayout>
      <div className={cn('space-y-8', changeCount > 0 && 'pb-24')}>
        <div className="flex items-center gap-3">
          <User className="h-8 w-8 flex-shrink-0 text-[var(--apple-system-blue)]" strokeWidth={1.5} aria-hidden="true" />
          <div className="flex-1 min-w-0">
            <h1 className="text-[28px] sm:text-[30px] font-bold tracking-tight text-[var(--apple-label)]">Profile</h1>
            <p className="text-[15px] text-[var(--apple-secondary-label)] mt-0.5">
              {organization
                ? `Your details, preferences and security at ${organization.name}`
                : 'Your details, preferences and security'}
            </p>
          </div>
        </div>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-8">
          <TabsList className="flex w-full h-auto items-center gap-0.5 p-0.5 rounded-full bg-[var(--apple-tertiary-fill)]">
            {PROFILE_TABS.map(({ id, label, icon: Icon }) => {
              const dirty = dirtyTabs.has(id)
              return (
                <TabsTrigger
                  key={id}
                  value={id}
                  aria-label={dirty ? `${label}, unsaved changes` : label}
                  className={cn(
                    'relative flex-1 h-11 sm:h-9 gap-1.5 px-2 sm:px-3 rounded-full text-[13px] font-medium min-w-0 apple-transition select-none',
                    'text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)] hover:bg-[var(--apple-fill)]',
                    'data-[state=active]:bg-[var(--apple-segment-selected)] data-[state=active]:text-[var(--apple-label)] data-[state=active]:shadow-sm data-[state=active]:hover:bg-[var(--apple-segment-selected)]'
                  )}
                >
                  <Icon className="h-4 w-4 sm:h-3.5 sm:w-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden sm:inline truncate">{label}</span>
                  {dirty && (
                    <span
                      className="absolute top-1.5 right-2 sm:static h-1.5 w-1.5 rounded-full bg-[var(--apple-system-blue)]"
                      aria-hidden="true"
                    />
                  )}
                </TabsTrigger>
              )
            })}
          </TabsList>

          <TabsContent value="personal" className="mt-0 view-transition-container">
            <PersonalTab
              profile={profile}
              formData={formData}
              onChange={patchForm}
              canEdit={canEditProfile}
              timezone={resolvedTimezone}
              uploadingAvatar={uploadingAvatar}
              removingAvatar={removingAvatar}
              onUploadAvatar={handleAvatarUpload}
              onRemoveAvatar={handleRemoveAvatar}
            />
          </TabsContent>

          <TabsContent value="preferences" className="mt-0 view-transition-container">
            <PreferencesTab formData={formData} onChange={patchForm} theme={theme} onThemeChange={setTheme} />
          </TabsContent>

          <TabsContent value="notifications" className="mt-0 view-transition-container">
            <NotificationsTab notifications={formData.notifications} onToggle={handleNotificationToggle} />
          </TabsContent>

          <TabsContent value="security" className="mt-0 view-transition-container">
            <SecurityTab changing={changingPassword} onChangePassword={handlePasswordChange} />
          </TabsContent>
        </Tabs>
      </div>

      <SaveBar changeCount={changeCount} saving={saving} onDiscard={handleDiscard} onSave={handleSave} />
    </MainLayout>
  )
}

export default function ProfilePage() {
  return (
    <Suspense
      fallback={
        <MainLayout>
          <ProfileSkeleton />
        </MainLayout>
      }
    >
      <ProfileContent />
    </Suspense>
  )
}
