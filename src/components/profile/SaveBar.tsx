'use client'

import { Loader2, Save } from 'lucide-react'
import { Button } from '@/components/ui/Button'

interface SaveBarProps {
  /** Number of changed fields across every tab. 0 hides the bar. */
  changeCount: number
  saving: boolean
  onDiscard: () => void
  onSave: () => void
}

/**
 * Floating "unsaved changes" bar. It is only mounted while there is something
 * to save, so keyboard and screen-reader users never meet invisible buttons.
 * The sr-only status region stays mounted so changes are announced politely.
 */
export function SaveBar({ changeCount, saving, onDiscard, onSave }: SaveBarProps) {
  const label = `${changeCount} unsaved ${changeCount === 1 ? 'change' : 'changes'}`

  return (
    <>
      <div role="status" aria-live="polite" className="sr-only">
        {changeCount > 0 ? label : ''}
      </div>
      {changeCount > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 w-[calc(100%-2rem)] sm:w-auto max-w-md">
          <div className="flex items-center justify-between sm:justify-start gap-2 pl-4 pr-2 py-2 rounded-full bg-card/90 backdrop-blur-xl border border-[var(--apple-separator)] shadow-[0_8px_32px_rgba(0,0,0,0.16)] dark:shadow-[0_8px_32px_rgba(0,0,0,0.55)]">
            <span className="text-[13px] text-[var(--apple-secondary-label)] whitespace-nowrap">{label}</span>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={onDiscard} disabled={saving} className="rounded-full h-11 sm:h-9 px-3">
                Discard
              </Button>
              <Button size="sm" onClick={onSave} disabled={saving} className="rounded-full h-11 sm:h-9 px-4 gap-1.5">
                {saving ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    Saving…
                  </>
                ) : (
                  <>
                    <Save className="h-3.5 w-3.5" aria-hidden="true" />
                    Save
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
