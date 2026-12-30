'use client'

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Sidebar } from './Sidebar'
import { Header } from './Header'
import { MobileMenu } from '@/components/ui/MobileMenu'
import { Breadcrumb } from '@/components/ui/Breadcrumb'
import { BreadcrumbProvider } from '@/contexts/BreadcrumbContext'
import { usePermissionContext } from '@/lib/permissions/permission-context'
import { ContentLoader } from '@/components/ui/ContentLoader'
import { DateTimeProvider } from '@/components/providers/DateTimeProvider'
import { useAuthContext } from '@/contexts/AuthContext'
import { useTimeTrackingNotifications } from '@/hooks/useTimeTrackingNotifications'
import { PokerInvitePopup } from '@/components/standup/PokerInvitePopup'

export type BreadcrumbItems = Array<{ label: string; href?: string }>

interface MainLayoutProps {
  children: React.ReactNode
  breadcrumbItems?: BreadcrumbItems
}

type SetBreadcrumbs = (items: BreadcrumbItems | undefined) => void

const ShellBreadcrumbsContext = createContext<SetBreadcrumbs | null>(null)

export function ShellBreadcrumbsProvider({ value, children }: { value: SetBreadcrumbs; children: React.ReactNode }) {
  return <ShellBreadcrumbsContext.Provider value={value}>{children}</ShellBreadcrumbsContext.Provider>
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

function usePublishBreadcrumbs(items: BreadcrumbItems | undefined): void {
  const setBreadcrumbs = useContext(ShellBreadcrumbsContext)
  const itemsKey = items ? JSON.stringify(items) : null

  useIsomorphicLayoutEffect(() => {
    if (!setBreadcrumbs || itemsKey === null) return
    setBreadcrumbs(JSON.parse(itemsKey))
    return () => setBreadcrumbs(undefined)
  }, [setBreadcrumbs, itemsKey])
}

/** Inside AppShell, forwards breadcrumbs up; elsewhere renders ShellFrame directly. */
export function MainLayout({ children, breadcrumbItems }: MainLayoutProps) {
  const insideShell = useContext(ShellBreadcrumbsContext) !== null
  usePublishBreadcrumbs(breadcrumbItems)

  if (insideShell) return <>{children}</>
  return <ShellFrame breadcrumbItems={breadcrumbItems}>{children}</ShellFrame>
}

export function ShellFrame({ children, breadcrumbItems, persistent = false }: MainLayoutProps & { persistent?: boolean }) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const { loading: permissionsLoading, error: permissionsError, permissions } = usePermissionContext()
  const { user } = useAuthContext()
  const pathname = usePathname()
  const mainRef = useRef<HTMLElement>(null)

  // A rebuilt shell reset these by itself; a kept one must do it on navigation.
  useEffect(() => {
    if (!persistent) return
    if (mainRef.current) mainRef.current.scrollTop = 0
    setMobileMenuOpen(false)
  }, [pathname, persistent])

  // Listen for time tracking notifications and show toast popups
  useTimeTrackingNotifications()

  // Load user preferences for sidebar collapsed state from auth context
  useEffect(() => {
    if (mounted && user) {
      const sidebarPreference = user.preferences?.sidebarCollapsed || false
      setSidebarCollapsed(sidebarPreference)
    }
  }, [mounted, user])

  useEffect(() => {
    setMounted(true)
  }, [])

  // This shell's only intended scroll region is `<main>` below — see the
  // `.app-shell-locked` rule in globals.css for why the document itself
  // needs to be prevented from scrolling too (a stray `#hash` anchor jump
  // could otherwise nudge `window` and leave the whole app looking
  // permanently shifted up). Scoped to this component's own mount lifetime
  // since docs/landing pages don't use MainLayout and need normal
  // document-level scrolling.
  useEffect(() => {
    document.documentElement.classList.add('app-shell-locked')
    return () => {
      document.documentElement.classList.remove('app-shell-locked')
    }
  }, [])

  if (!mounted) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <ContentLoader message="Loading..." size="lg" />
      </div>
    )
  }

  // Wait for permissions to load before rendering the layout
  // Only show loading if permissions are actually being fetched (not just initialized)
  if (permissionsLoading && !permissions) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <ContentLoader message="Loading..." size="lg" />
      </div>
    )
  }

  if (permissionsError) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="text-center">
          <p className="text-sm text-destructive">Failed to load permissions</p>
          <p className="text-xs text-muted-foreground mt-1">{permissionsError}</p>
        </div>
      </div>
    )
  }

  return (
    <DateTimeProvider>
        <div className="fixed inset-0 -z-10 bg-white dark:bg-black" />
        <div className="flex h-screen overflow-x-hidden">
        {/* Desktop Sidebar */}
        <div className="hidden lg:block flex-shrink-0">
          <Sidebar
            collapsed={sidebarCollapsed}
            onToggle={async () => {
              const newCollapsedState = !sidebarCollapsed
              setSidebarCollapsed(newCollapsedState)

              // Save preference to backend
              try {
                await fetch('/api/settings/user', {
                  method: 'PUT',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ sidebarCollapsed: newCollapsedState })
                })
              } catch (error) {
                console.error('Failed to save sidebar preference:', error)
              }
            }}
          />
        </div>

        {/* Mobile Menu */}
        <MobileMenu
          isOpen={mobileMenuOpen}
          onClose={() => setMobileMenuOpen(false)}
        />

        {/* Main Content */}
        <div className="flex flex-1 flex-col overflow-hidden min-h-0">
          {/* Header */}
          <Header onMobileMenuToggle={() => setMobileMenuOpen(true)} />

          {/* Breadcrumb */}
          <div className="mb-2">
            <BreadcrumbProvider>
              <Breadcrumb items={breadcrumbItems} />
            </BreadcrumbProvider>
          </div>

          {/* Page Content */}
          <main ref={mainRef} className="flex-1 overflow-auto p-3 sm:p-4 lg:p-6 min-h-0" style={{ scrollbarGutter: 'stable' }}>
            {/* Cap full-screen page loaders so they fit inside the persistent shell. */}
            <div className={persistent ? 'mx-auto max-w-7xl [&>.min-h-screen]:min-h-[60vh]' : 'mx-auto max-w-7xl'}>
              {children}
            </div>
          </main>
        </div>
        <PokerInvitePopup />
      </div>
    </DateTimeProvider>
  )
}
