'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { ContentLoader } from '@/components/ui/ContentLoader'
import { useAuthContext } from '@/contexts/AuthContext'
import { usePermissionContext } from '@/lib/permissions/permission-context'
import { ShellBreadcrumbsProvider, ShellFrame, type BreadcrumbItems } from './MainLayout'

// Routes whose pages render <MainLayout>; AppShell keeps the chrome mounted across them.
const SHELL_PREFIXES = [
  '/activity', '/backlog', '/calendar', '/dashboard', '/docs/templates', '/epics',
  '/kanban', '/my', '/notifications', '/preferences', '/profile', '/projects',
  '/reports', '/resource-allocation', '/security', '/settings', '/sprint-events',
  '/sprints', '/stories', '/tasks', '/team', '/test-management', '/time-tracking',
]

function isAppShellPath(pathname: string | null): boolean {
  if (!pathname) return false
  // `/docs` uses the shell, but `/docs/public/*` and `/docs/internal/*` don't.
  if (pathname === '/docs') return true
  return SHELL_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'))
}

/** Redirects signed-out visitors on shell routes to /login; returns true while holding back the shell. */
function useShellAuthGuard(enabled: boolean): boolean {
  const { user, isLoading } = useAuthContext()
  const { error: permissionsError } = usePermissionContext()
  const router = useRouter()
  const pathname = usePathname()

  // Ignore logout transitions; reset once off the shell so Back navigation still redirects.
  const hadUser = useRef(false)
  if (user) hadUser.current = true
  else if (!enabled) hadUser.current = false

  const signedOut = enabled && !isLoading && !user && !hadUser.current

  useEffect(() => {
    if (!signedOut) return
    const returnTo = encodeURIComponent(pathname + window.location.search)
    router.replace(`/login?returnTo=${returnTo}`)
  }, [signedOut, pathname, router])

  return enabled && !user && !hadUser.current && (signedOut || (isLoading && !!permissionsError))
}

/** Mounted once in RootLayout to keep the sidebar/header alive across shell routes. */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const [breadcrumbItems, setBreadcrumbItems] = useState<BreadcrumbItems | undefined>()
  const isShellRoute = isAppShellPath(pathname)
  const redirectingToLogin = useShellAuthGuard(isShellRoute)

  if (!isShellRoute) return <>{children}</>

  if (redirectingToLogin) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <ContentLoader message="Loading..." size="lg" />
      </div>
    )
  }

  return (
    <ShellBreadcrumbsProvider value={setBreadcrumbItems}>
      <ShellFrame breadcrumbItems={breadcrumbItems} persistent>
        {children}
      </ShellFrame>
    </ShellBreadcrumbsProvider>
  )
}
