'use client'

import { useCallback } from 'react'
import { useTheme } from 'next-themes'

export type ThemeChoice = 'light' | 'dark' | 'system'

/**
 * One theme control for the whole app. The header switcher and the Profile
 * Appearance picker both use it, so they always agree. The choice is applied
 * immediately (next-themes) and saved to the account in the background.
 *
 * `onSaveError` lets the caller tell the user the account copy was not saved;
 * the theme itself is still applied on this device.
 */
export function usePersistedTheme(onSaveError?: () => void) {
  const { theme, setTheme: applyTheme } = useTheme()

  const setTheme = useCallback(
    (next: ThemeChoice) => {
      applyTheme(next)
      fetch('/api/settings/user', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: next })
      })
        .then((response) => {
          if (!response.ok) throw new Error('theme save failed')
        })
        .catch(() => onSaveError?.())
    },
    [applyTheme, onSaveError]
  )

  return { theme: theme as ThemeChoice | undefined, setTheme }
}
