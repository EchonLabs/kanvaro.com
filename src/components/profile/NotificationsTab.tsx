'use client'

import type { LucideIcon } from 'lucide-react'
import { Clock, FolderKanban, Mail, Monitor, Smartphone, Users } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { ProfileCard, type NotificationPrefs } from './shared'

interface NotificationsTabProps {
  notifications: NotificationPrefs
  onToggle: (key: keyof NotificationPrefs, checked: boolean) => void
}

interface Row {
  key: keyof NotificationPrefs
  label: string
  desc: string
  Icon: LucideIcon
}

const CHANNELS: Row[] = [
  { key: 'email', label: 'Email', desc: 'Receive notifications by email', Icon: Mail },
  { key: 'inApp', label: 'In-app', desc: 'Show notifications inside Kanvaro', Icon: Monitor },
  { key: 'push', label: 'Browser push', desc: 'Ask this browser to show notifications', Icon: Smartphone }
]

const ACTIVITY: Row[] = [
  { key: 'taskReminders', label: 'Task reminders', desc: 'Get reminded about upcoming deadlines', Icon: Clock },
  { key: 'projectUpdates', label: 'Project updates', desc: 'Know when a project changes status', Icon: FolderKanban },
  { key: 'teamActivity', label: 'Team activity', desc: 'Updates on what your teammates do', Icon: Users }
]

function NotificationRow({ row, checked, onToggle }: { row: Row; checked: boolean; onToggle: NotificationsTabProps['onToggle'] }) {
  const id = `notify-${row.key}`
  return (
    <div className="flex items-center justify-between gap-4 p-3.5 rounded-[var(--apple-radius-sm)] hover:bg-[var(--apple-quaternary-fill)] apple-transition">
      <label htmlFor={id} className="flex items-center gap-3 min-w-0 flex-1 cursor-pointer">
        <row.Icon className="h-4 w-4 shrink-0 text-[var(--apple-secondary-label)]" strokeWidth={1.5} aria-hidden="true" />
        <span className="min-w-0">
          <span className="block text-[14px] font-medium text-[var(--apple-label)]">{row.label}</span>
          <span className="block text-[12px] text-[var(--apple-secondary-label)]">{row.desc}</span>
        </span>
      </label>
      <Switch id={id} checked={checked} onCheckedChange={(value) => onToggle(row.key, value)} />
    </div>
  )
}

export function NotificationsTab({ notifications, onToggle }: NotificationsTabProps) {
  return (
    <div className="space-y-5">
      <ProfileCard title="Where to notify me">
        <div className="space-y-1">
          {CHANNELS.map((row) => (
            <NotificationRow key={row.key} row={row} checked={notifications[row.key]} onToggle={onToggle} />
          ))}
        </div>
      </ProfileCard>

      <ProfileCard title="What to notify me about">
        <div className="space-y-1">
          {ACTIVITY.map((row) => (
            <NotificationRow key={row.key} row={row} checked={notifications[row.key]} onToggle={onToggle} />
          ))}
        </div>
      </ProfileCard>
    </div>
  )
}
