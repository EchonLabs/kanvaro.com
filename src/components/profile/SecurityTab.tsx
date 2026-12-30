'use client'

import { useEffect, useId, useState } from 'react'
import Link from 'next/link'
import { Check, Circle, Eye, EyeOff, Key, Loader2, Monitor, Shield } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { FieldHint, ProfileCard, fieldLabelClass } from './shared'

interface PasswordData {
  currentPassword: string
  newPassword: string
  confirmPassword: string
}

interface SecurityTabProps {
  changing: boolean
  onChangePassword: (data: PasswordData) => Promise<{ success: boolean; error?: string }>
}

const MIN_LENGTH = 8

/** "Chrome on Windows" from the user-agent string. Falls back to a plain label. */
function describeDevice(userAgent: string): string {
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /OPR\//.test(userAgent)
      ? 'Opera'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Chrome\//.test(userAgent)
          ? 'Chrome'
          : /Safari\//.test(userAgent)
            ? 'Safari'
            : ''
  const system = /Windows/.test(userAgent)
    ? 'Windows'
    : /Android/.test(userAgent)
      ? 'Android'
      : /iPhone|iPad|iPod/.test(userAgent)
        ? 'iOS'
        : /Mac OS X|Macintosh/.test(userAgent)
          ? 'macOS'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : ''
  if (browser && system) return `${browser} on ${system}`
  return browser || system || 'This browser'
}

interface PasswordFieldProps {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  autoComplete: 'current-password' | 'new-password'
  invalid?: boolean
  describedBy?: string
}

function PasswordField({ id, label, value, onChange, autoComplete, invalid, describedBy }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false)
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className={fieldLabelClass}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className="pr-11"
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          aria-pressed={visible}
          className="absolute right-1 top-1/2 -translate-y-1/2 h-8 w-8 flex items-center justify-center rounded-md text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--apple-system-blue)] apple-transition"
        >
          {visible ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
    </div>
  )
}

export function SecurityTab({ changing, onChangePassword }: SecurityTabProps) {
  const [data, setData] = useState<PasswordData>({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [serverError, setServerError] = useState('')
  const [device, setDevice] = useState('This browser')
  const ruleId = useId()
  const matchId = useId()

  useEffect(() => {
    setDevice(describeDevice(window.navigator.userAgent))
  }, [])

  const longEnough = data.newPassword.length >= MIN_LENGTH
  const mismatch = data.confirmPassword.length > 0 && data.confirmPassword !== data.newPassword
  const canSubmit =
    !changing && data.currentPassword.length > 0 && longEnough && data.confirmPassword === data.newPassword

  const update = (patch: Partial<PasswordData>) => {
    setServerError('')
    setData((prev) => ({ ...prev, ...patch }))
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!canSubmit) return
    const result = await onChangePassword(data)
    if (result.success) {
      setData({ currentPassword: '', newPassword: '', confirmPassword: '' })
      setServerError('')
    } else {
      setServerError(result.error || 'Could not change your password.')
    }
  }

  return (
    <div className="space-y-5">
      <ProfileCard title="Change password" description={`Use at least ${MIN_LENGTH} characters.`}>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <PasswordField
            id="currentPassword"
            label="Current password"
            value={data.currentPassword}
            onChange={(value) => update({ currentPassword: value })}
            autoComplete="current-password"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <PasswordField
                id="newPassword"
                label="New password"
                value={data.newPassword}
                onChange={(value) => update({ newPassword: value })}
                autoComplete="new-password"
                describedBy={ruleId}
              />
              <p
                id={ruleId}
                className={cn(
                  'flex items-center gap-1.5 text-[12px]',
                  longEnough ? 'text-[var(--apple-system-green-text)]' : 'text-[var(--apple-secondary-label)]'
                )}
              >
                {longEnough ? (
                  <Check className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <Circle className="h-3 w-3" aria-hidden="true" />
                )}
                {MIN_LENGTH}+ characters{longEnough ? ' (met)' : ''}
              </p>
            </div>

            <div className="space-y-1.5">
              <PasswordField
                id="confirmPassword"
                label="Confirm new password"
                value={data.confirmPassword}
                onChange={(value) => update({ confirmPassword: value })}
                autoComplete="new-password"
                invalid={mismatch}
                describedBy={mismatch ? matchId : undefined}
              />
              {mismatch && (
                <p id={matchId} className="text-[12px] text-[var(--apple-system-red-text)]">
                  Passwords do not match.
                </p>
              )}
            </div>
          </div>

          {serverError && (
            <Alert variant="destructive">
              <AlertDescription>{serverError}</AlertDescription>
            </Alert>
          )}

          <div className="flex justify-end pt-1">
            <Button type="submit" disabled={!canSubmit} className="gap-2 h-11 sm:h-9">
              {changing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Changing…
                </>
              ) : (
                <>
                  <Key className="h-4 w-4" aria-hidden="true" />
                  Change password
                </>
              )}
            </Button>
          </div>
        </form>
      </ProfileCard>

      <ProfileCard title="Two-factor authentication">
        <div className="flex items-start gap-3">
          <Shield className="h-4 w-4 mt-0.5 shrink-0 text-[var(--apple-secondary-label)]" strokeWidth={1.5} aria-hidden="true" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-[14px] font-medium text-[var(--apple-label)]">
              Extra sign-in verification
              <Badge variant="secondary">Coming soon</Badge>
            </div>
            <FieldHint>
              Two-factor authentication is not available yet. Your account is protected by your password until it is.
            </FieldHint>
          </div>
        </div>
      </ProfileCard>

      <ProfileCard title="Active sessions">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-[var(--apple-radius-sm)] px-4 py-3 bg-[var(--apple-quaternary-fill)]">
          <div className="flex items-center gap-3 min-w-0">
            <Monitor className="h-4 w-4 shrink-0 text-[var(--apple-secondary-label)]" strokeWidth={1.5} aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-[var(--apple-label)]">{device}</p>
              <p className="flex items-center gap-1.5 text-[12px] text-[var(--apple-secondary-label)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--apple-system-green)]" aria-hidden="true" />
                This device, signed in now
              </p>
            </div>
          </div>
          <Button asChild variant="outline" size="sm" className="h-11 sm:h-8 shrink-0">
            <Link href="/security?section=sessions">Manage sessions</Link>
          </Button>
        </div>
      </ProfileCard>
    </div>
  )
}
