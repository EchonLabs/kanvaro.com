import type { Metadata, Viewport } from 'next'
// import { Inter } from 'next/font/google'
import './globals.css'
import 'swagger-ui-react/swagger-ui.css'
import { ThemeProvider } from '@/components/theme-provider'
import { PermissionProvider } from '@/lib/permissions/permission-context'
import { ToastProviderWrapper } from '@/components/providers/ToastProviderWrapper'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider } from '@/contexts/AuthContext'
import { SessionTimeoutWrapper } from '@/components/auth/SessionTimeoutWrapper'
import { AccentThemeInitializer } from '@/components/providers/AccentThemeInitializer'
import { AppShell } from '@/components/layout/AppShell'

// Use system fonts for better reliability
const fontClass = "font-sans"

export const metadata: Metadata = {
  title: 'Kanvaro - Project Management Solution',
  description: 'Self-hosted project management solution for modern teams',
  icons: {
    icon: '/favicon.svg',
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // Android keyboards otherwise resize the visual viewport on open, which fires a
  // visualViewport `resize` event mid-interaction. Radix's Select (popper positioning)
  // mistakes that for the trigger scrolling out of view and auto-closes the dropdown —
  // this is what broke project/task selection on Android. Overlaying keeps the viewport
  // stable so the keyboard no longer trips that logic.
  interactiveWidget: 'overlays-content',
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  // Server-side fetch to hydrate permissions early
  let initialPermissions: any = null
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_APP_URL ?? ''}/api/auth/permissions`, {
      // Ensure we don't cache user-scoped permissions
      cache: 'no-store',
      // Next.js server fetch will forward cookies automatically for same-origin URLs
    })
    if (res.ok) {
      initialPermissions = await res.json()
    }
  } catch (_) {
    // Silently ignore; client will fall back to fetching
  }

  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${fontClass} antialiased overflow-y-hidden`} suppressHydrationWarning>
        <AccentThemeInitializer />
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <ToastProviderWrapper>
            <TooltipProvider>
              <AuthProvider>
                <PermissionProvider initialPermissions={initialPermissions}>
                  <SessionTimeoutWrapper>
                    <AppShell>{children}</AppShell>
                  </SessionTimeoutWrapper>
                </PermissionProvider>
              </AuthProvider>
            </TooltipProvider>
          </ToastProviderWrapper>
        </ThemeProvider>
      </body>
    </html>
  )
}
