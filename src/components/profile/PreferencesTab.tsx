'use client'

import { useEffect, useState } from 'react'
import { Laptop, Moon, PanelLeft, Sun } from 'lucide-react'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { FieldHint, ProfileCard, fieldLabelClass, type ProfileFormData, type ThemeChoice } from './shared'

interface PreferencesTabProps {
  formData: ProfileFormData
  onChange: (patch: Partial<ProfileFormData>) => void
  /** The live theme, shared with the header switcher. */
  theme: ThemeChoice | undefined
  onThemeChange: (theme: ThemeChoice) => void
}

const THEME_OPTIONS = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Laptop }
] as const

export function PreferencesTab({ formData, onChange, theme, onThemeChange }: PreferencesTabProps) {
  // next-themes only knows the theme after mount; until then nothing is shown as selected.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  return (
    <div className="space-y-5">
      <ProfileCard title="Appearance">
        <fieldset>
          <legend className="sr-only">Theme</legend>
          <div className="grid grid-cols-3 gap-3">
            {THEME_OPTIONS.map(({ value, label, Icon }) => {
              const active = mounted && theme === value
              return (
                <label
                  key={value}
                  className={cn(
                    'relative flex flex-col items-center gap-2.5 py-4 px-3 min-h-[44px] rounded-[var(--apple-radius-md)] border cursor-pointer apple-transition',
                    'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--apple-system-blue)] has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background',
                    active
                      ? 'border-[var(--apple-system-blue)] bg-[var(--apple-system-blue)]/10 shadow-[0_0_0_1px_var(--apple-system-blue)]'
                      : 'border-[var(--apple-separator)] hover:bg-[var(--apple-quaternary-fill)]'
                  )}
                >
                  <input
                    type="radio"
                    name="theme"
                    value={value}
                    checked={active}
                    onChange={() => onThemeChange(value)}
                    className="sr-only"
                  />
                  <Icon
                    className={cn('h-5 w-5', active ? 'text-[var(--apple-system-blue)]' : 'text-[var(--apple-secondary-label)]')}
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span className="text-[13px] font-medium text-[var(--apple-label)]">{label}</span>
                </label>
              )
            })}
          </div>
        </fieldset>
        <div className="mt-3">
          <FieldHint>Applies right away and stays in sync with the theme buttons in the top bar.</FieldHint>
        </div>
      </ProfileCard>

      <ProfileCard title="Date & time" description="Applied across the app, including time entries and logs, once you save.">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="dateFormat" className={fieldLabelClass}>Date format</Label>
            <Select value={formData.dateFormat} onValueChange={(value) => onChange({ dateFormat: value })}>
              <SelectTrigger id="dateFormat">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="MM/DD/YYYY">MM/DD/YYYY (US)</SelectItem>
                <SelectItem value="DD/MM/YYYY">DD/MM/YYYY (EU)</SelectItem>
                <SelectItem value="YYYY-MM-DD">YYYY-MM-DD (ISO)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="timeFormat" className={fieldLabelClass}>Time format</Label>
            <Select
              value={formData.timeFormat}
              onValueChange={(value: '12h' | '24h') => onChange({ timeFormat: value })}
            >
              <SelectTrigger id="timeFormat">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="12h">12-hour (AM/PM)</SelectItem>
                <SelectItem value="24h">24-hour</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </ProfileCard>

      <ProfileCard title="Layout">
        <div className="flex items-center justify-between gap-4 rounded-[var(--apple-radius-sm)] px-4 py-3 bg-[var(--apple-quaternary-fill)]">
          <div className="flex items-center gap-3 min-w-0">
            <PanelLeft className="h-4 w-4 shrink-0 text-[var(--apple-secondary-label)]" strokeWidth={1.5} aria-hidden="true" />
            <label htmlFor="sidebarCollapsed" className="min-w-0 cursor-pointer">
              <span className="block text-[14px] font-medium text-[var(--apple-label)]">Collapsed sidebar</span>
              <span className="block text-[12px] text-[var(--apple-secondary-label)]">Start with the sidebar collapsed</span>
            </label>
          </div>
          <Switch
            id="sidebarCollapsed"
            checked={formData.sidebarCollapsed}
            onCheckedChange={(checked) => onChange({ sidebarCollapsed: checked })}
          />
        </div>
      </ProfileCard>
    </div>
  )
}
