'use client'

import { useState, useEffect, startTransition } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import Link from 'next/link'
import { useTheme } from 'next-themes'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/Button'
import { OrganizationLogo } from '@/components/ui/OrganizationLogo'
import { useOrganization } from '@/hooks/useOrganization'
import { PermissionGate } from '@/lib/permissions/permission-components'
import { Permission } from '@/lib/permissions/permission-definitions'
import { 
  ChevronLeft, 
  ChevronRight,
  LayoutDashboard,
  FolderOpen,
  CheckSquare,
  Users,
  Clock,
  BarChart,
  Settings,
  List,
  Columns,
  Calendar,
  User,
  Zap,
  Rocket,
  Shield,
  Play,
  Bell,
  DollarSign,
  Sliders,
  LogOut,
  BookOpen,
  TestTube,
  TestTube2,
  ClipboardList,
  PlayCircle,
  FileText,
  Bug,
  Target,
  Activity,
  BarChart3
} from 'lucide-react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/Popover'
import { ConfirmationModal } from '@/components/ui/ConfirmationModal'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { usePermissions } from '@/lib/permissions/permission-context'
import { isNavPathActive, isTopLevelNavActive } from '@/lib/nav-active'
import packageJson from '../../../package.json'
import { requestLeave } from '@/lib/leave-guard'

interface SidebarProps {
  collapsed: boolean
  onToggle: () => void
}

const navigationItems = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    icon: LayoutDashboard,
    path: '/dashboard',
    permission: Permission.PROJECT_READ
  },
  {
    id: 'projects',
    label: 'Projects',
    icon: FolderOpen,
    path: '/projects',
    permission: Permission.PROJECT_READ,
    children: [
      {
        id: 'projects-list',
        label: 'All Projects',
        icon: List,
        path: '/projects',
        permission: Permission.PROJECT_READ
      },
      {
        id: 'projects-kanban',
        label: 'Kanban Board',
        icon: Columns,
        path: '/kanban',
        permission: Permission.KANBAN_READ
      },
      {
        id: 'projects-calendar',
        label: 'Calendar View',
        icon: Calendar,
        path: '/calendar',
        permission: Permission.CALENDAR_READ
      }
    ]
  },
  {
    id: 'tasks',
    label: 'Tasks',
    icon: CheckSquare,
    path: '/tasks',
    permission: Permission.TASK_READ,
    children: [
      {
        id: 'tasks-my',
        label: 'My Tasks',
        icon: User,
        path: '/tasks',
        permission: Permission.TASK_READ
      },
      {
        id: 'tasks-backlog',
        label: 'Backlog',
        icon: List,
        path: '/backlog',
        permission: Permission.BACKLOG_READ
      },
      {
        id: 'tasks-user-stories',
        label: 'User Stories',
        icon: BookOpen,
        path: '/stories',
        permission: Permission.STORY_READ
      },
      {
        id: 'tasks-epics',
        label: 'Epics',
        icon: Columns,
        path: '/epics',
        permission: Permission.EPIC_VIEW
      },
    ]
  },
  {
    id: 'standup',
    label: 'Sprint Management',
    icon: Rocket,
    path: '/sprints',
    children: [
      {
        id: 'standup-sprints',
        label: 'Sprints',
        icon: Zap,
        path: '/sprints',
        permission: Permission.SPRINT_VIEW
      },
      {
        id: 'standup-sprint-events',
        label: 'Sprint Events',
        icon: Calendar,
        path: '/sprint-events',
        permission: Permission.SPRINT_EVENT_VIEW
      },
      {
        // No `permission` gate: STANDUP_VIEW is deliberately never granted at
        // the org-wide role level (see Role.TEAM_MEMBER in
        // permission-definitions.ts) — it is only ever handed out per
        // project, via PROJECT_MEMBER. PermissionGate checks org-wide
        // `globalPermissions` when it isn't given a projectId, and this is a
        // cross-project nav item with no single project to scope it to — so
        // gating it on STANDUP_VIEW hid it from every plain team member, the
        // exact audience this screen is for. The destination page already
        // resolves per-user server-side and shows an explanatory empty state
        // when there is nothing to show, so no client-side gate is needed.
        id: 'standup-my',
        label: 'Standups',
        icon: Zap,
        path: '/my/standup'
      },
      {
        // No `permission` gate, like "Standups" above: `standup:view_analytics`
        // is mostly granted per project, so an org-wide check would hide the
        // item from the people the team view is for. It lands on a picker of
        // the caller's own sprints; the report enforces access itself.
        id: 'standup-analytics',
        label: 'Analytics',
        icon: BarChart,
        path: '/sprints/analytics'
      }
    ]
  },
  {
    id: 'team',
    label: 'Team',
    icon: Users,
    path: '/team/members',
    permission: Permission.TEAM_READ,
    children: [
      {
        id: 'team-members',
        label: 'Members',
        icon: Users,
        path: '/team/members',
        permission: Permission.TEAM_READ
      },
      {
        id: 'team-roles',
        label: 'Roles & Permissions',
        icon: Shield,
        path: '/team/roles',
        permission: Permission.USER_MANAGE_ROLES
      },
      {
        id: 'team-activity',
        label: 'Team Activity',
        icon: Activity,
        path: '/team/activity',
        permission: Permission.TEAM_VIEW_ACTIVITY
      }
    ]
  },
  {
    id: 'resource-allocation',
    label: 'Resource Allocation',
    icon: BarChart3,
    path: '/resource-allocation',
    permission: Permission.RESOURCE_ALLOCATION_VIEW
  },
  {
    id: 'time',
    label: 'Time Tracking',
    icon: Clock,
    path: '/time-tracking',
    permission: Permission.TIME_TRACKING_READ,
    children: [
      {
        id: 'time-tracker',
        label: 'Timer',
        icon: Play,
        path: '/time-tracking/timer',
        permission: Permission.TIME_TRACKING_CREATE
      },
      {
        id: 'time-logs',
        label: 'Time Logs',
        icon: Clock,
        path: '/time-tracking/logs',
        permission: Permission.TIME_TRACKING_READ
      },
      {
        id: 'time-reports',
        label: 'Reports',
        icon: BarChart,
        path: '/time-tracking/reports',
        permission: Permission.TIME_LOG_REPORT_ACCESS
      }
    ]
  },
  {
    id: 'test-management',
    label: 'Test Management',
    icon: TestTube,
    path: '/test-management',
    permission: Permission.TEST_SUITE_READ,
    children: [
      {
        id: 'test-dashboard',
        label: 'Dashboard',
        icon: Activity,
        path: '/test-management',
        permission: Permission.TEST_SUITE_READ
      },
      {
        id: 'test-suites',
        label: 'Test Suites',
        icon: TestTube2,
        path: '/test-management/suites',
        permission: Permission.TEST_SUITE_READ
      },
      {
        id: 'test-cases',
        label: 'Test Cases',
        icon: ClipboardList,
        path: '/test-management/cases',
        permission: Permission.TEST_CASE_READ
      },
      {
        id: 'test-plans',
        label: 'Test Plans',
        icon: Target,
        path: '/test-management/plans',
        permission: Permission.TEST_PLAN_READ
      },
      {
        id: 'test-executions',
        label: 'Test Executions',
        icon: PlayCircle,
        path: '/test-management/executions',
        permission: Permission.TEST_EXECUTION_READ
      },
      {
        id: 'test-reports',
        label: 'Test Reports',
        icon: FileText,
        path: '/test-management/reports',
        permission: Permission.TEST_REPORT_VIEW
      }
    ]
  },
  {
    id: 'reports',
    label: 'Reports',
    icon: BarChart,
    path: '/reports',
    permission: Permission.REPORTING_VIEW,
    children: [
      {
        id: 'reports-project',
        label: 'Project Reports',
        icon: FolderOpen,
        path: '/reports/project-reports',
        permission: Permission.REPORTING_VIEW
      },
      {
        id: 'reports-gantt',
        label: 'Gantt Chart',
        icon: Calendar,
        path: '/reports/project-reports/gantt',
        permission: Permission.REPORTING_VIEW
      },
      {
        id: 'reports-financial',
        label: 'Financial Reports',
        icon: DollarSign,
        path: '/reports/financial',
        permission: Permission.FINANCIAL_READ
      },
      {
        id: 'reports-team',
        label: 'Team Reports',
        icon: Users,
        path: '/reports/team',
        permission: Permission.REPORTING_VIEW
      }
    ]
  },
  {
    id: 'docs',
    label: 'Documentation',
    icon: BookOpen,
    path: '/docs',
    permission: Permission.DOCUMENTATION_VIEW,
    children: [
      {
        id: 'docs-internal',
        label: 'Internal Docs',
        icon: FileText,
        path: '/docs/internal',
        permission: Permission.DOCUMENTATION_VIEW
      },
      {
        id: 'docs-public',
        label: 'Public Docs',
        icon: BookOpen,
        path: '/docs/public'
        // No permission required for public docs
      },
      {
        id: 'document-templates',
        label: 'Document Templates',
        icon: FileText,
        path: '/docs/templates',
        permission: Permission.DOCUMENTATION_VIEW
      }
    ]
  },
  {
    id: 'settings',
    label: 'Settings',
    icon: Settings,
    path: '/settings',
    permission: Permission.SETTINGS_VIEW
  }
]

export function Sidebar({ collapsed, onToggle }: SidebarProps) {
  const [expandedItems, setExpandedItems] = useState<string[]>([])
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false)
  const [mounted, setMounted] = useState(false)
  const pathname = usePathname()
  const router = useRouter()
  const { organization, loading } = useOrganization()
  const { theme, resolvedTheme } = useTheme()
  const { hasPermission } = usePermissions()

  // Ensure component is mounted before rendering conditional content
  useEffect(() => {
    setMounted(true)
  }, [])

  // Auto-expand parent sections when child pages are active
  useEffect(() => {
    const activeParentIds: string[] = []
    
    navigationItems.forEach(item => {
      if (item.children) {
        const isChildActive = item.children.some(child => isNavPathActive(pathname, child.path))
        if (isChildActive) {
          activeParentIds.push(item.id)
        }
      }
    })
    
    if (activeParentIds.length > 0) {
      setExpandedItems(prev => {
        const newExpanded = Array.from(new Set([...prev, ...activeParentIds]))
        return newExpanded
      })
    }
  }, [pathname])

  if (!mounted) return null

  const toggleExpanded = (itemId: string) => {
    setExpandedItems(prev => 
      prev.includes(itemId) 
        ? prev.filter(id => id !== itemId)
        : [...prev, itemId]
    )
  }

  const handleLogout = async () => {
    try {
      // Clear permission cache before logout
      try {
        sessionStorage.removeItem('kanvaro_permissions')
        sessionStorage.removeItem('kanvaro_permissions_timestamp')
      } catch (cacheError) {
        console.error('Error clearing permission cache:', cacheError)
      }

      const response = await fetch('/api/auth/logout', { method: 'POST' })
      if (response.ok) {
        // Clear any client-side state if needed
        router.push('/login')
      } else {
        console.error('Logout failed:', await response.text())
        // Still redirect to login even if logout API fails
        router.push('/login')
      }
    } catch (error) {
      console.error('Logout failed:', error)
      // Still redirect to login even if logout API fails
      router.push('/login')
    }
  }

  return (
    <>
    <div
      className={cn(
        'flex h-full flex-col apple-sidebar-material border-r border-[var(--apple-separator)] transition-all duration-300 ease-apple overflow-hidden',
        collapsed ? 'w-16' : 'w-64'
      )}
    >
      {/* Sidebar Header — 56px toolbar height matches main header */}
      <div className="flex h-14 items-center justify-between px-3 border-b border-[var(--apple-separator)]">
        {!collapsed && (
          <div className="flex items-center min-w-0 flex-1">
            {!mounted || loading ? (
              <div className="h-7 w-28 rounded-[var(--apple-radius-sm)] bg-[var(--apple-tertiary-fill)] animate-pulse" />
            ) : organization?.logo || organization?.darkLogo ? (
              <OrganizationLogo
                lightLogo={organization?.logo}
                darkLogo={organization?.darkLogo}
                logoMode={organization?.logoMode}
                fallbackText={organization?.name?.charAt(0) || 'K'}
                size="sm"
                className="rounded-[var(--apple-radius-sm)]"
              />
            ) : (
              <img
                src="/Kanvaro.svg"
                alt="Kanvaro"
                className="h-8 w-auto object-contain dark:brightness-0 dark:invert"
              />
            )}
          </div>
        )}

        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={onToggle}
                aria-label={collapsed ? 'Expand side menu' : 'Collapse side menu'}
                aria-expanded={!collapsed}
                className="h-7 w-7 rounded-full hover:bg-[var(--apple-quaternary-fill)] flex-shrink-0"
              >
                {collapsed ? (
                  <ChevronRight className="h-3.5 w-3.5 text-[var(--apple-secondary-label)]" />
                ) : (
                  <ChevronLeft className="h-3.5 w-3.5 text-[var(--apple-secondary-label)]" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              <p>{collapsed ? 'Expand side menu' : 'Collapse side menu'}</p>
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      {/* Navigation Items */}
      <div className="flex-1 overflow-y-auto px-2 py-3">
        <nav className="space-y-0.5">
          {navigationItems.map((item) => (
            item.permission ? (
              <PermissionGate key={item.id} permission={item.permission}>
                <NavigationItem
                  item={item}
                  collapsed={collapsed}
                  pathname={pathname}
                  expandedItems={expandedItems}
                  onToggleExpanded={toggleExpanded}
                  setExpandedItems={setExpandedItems}
                  router={router}
                />
              </PermissionGate>
            ) : (
              <NavigationItem
                key={item.id}
                item={item}
                collapsed={collapsed}
                pathname={pathname}
                expandedItems={expandedItems}
                onToggleExpanded={toggleExpanded}
                setExpandedItems={setExpandedItems}
                router={router}
              />
            )
          ))}
        </nav>
      </div>

      {/* Version + Sticky Sign Out */}
      <div className="border-t border-[var(--apple-separator)] p-2">
        {!collapsed && (
          <div className="px-2 pb-1.5 flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--apple-secondary-label)]">Version</span>
            <span className="font-apple-mono text-xs text-[var(--apple-secondary-label)]">{packageJson.version}</span>
          </div>
        )}
        <Button
          variant="ghost"
          className={cn(
            'w-full justify-start h-8 rounded-[12px] apple-transition',
            'text-[var(--apple-system-red)] hover:bg-[var(--apple-system-red)]/10 hover:text-[var(--apple-system-red)]',
            collapsed ? 'px-2' : 'px-3'
          )}
          onClick={() => setShowLogoutConfirm(true)}
        >
          <LogOut className={cn('h-4 w-4 flex-shrink-0', collapsed ? 'mx-auto' : 'mr-2')} />
          {!collapsed && <span className="text-[15px]">Sign out</span>}
        </Button>
      </div>
    </div>
    {/* Logout Confirmation Modal */}
    <ConfirmationModal
      isOpen={showLogoutConfirm}
      onClose={() => setShowLogoutConfirm(false)}
      onConfirm={handleLogout}
      title="Logout Confirmation"
      description="You are about to log out from the system. This will end your current session and you will need to log in again to access your account. Any unsaved work will be lost."
      confirmText="Logout"
      cancelText="Cancel"
      variant="destructive"
    />
    </>
  )
}

interface NavigationItemProps {
  item: any
  collapsed: boolean
  pathname: string
  expandedItems: string[]
  onToggleExpanded: (itemId: string) => void
  setExpandedItems: React.Dispatch<React.SetStateAction<string[]>>
  router: any
}

function NavigationItem({ item, collapsed, pathname, expandedItems, onToggleExpanded, setExpandedItems, router }: NavigationItemProps) {
  const isActive = isTopLevelNavActive(pathname, item)
  const hasChildren = item.children && item.children.length > 0
  const isExpanded = expandedItems.includes(item.id)
  const Icon = item.icon

  // For collapsed sidebar with children, show popover
  if (collapsed && hasChildren) {
    const popover = (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              className={cn(
                'w-full justify-center px-2 h-8 rounded-[12px] apple-transition',
                !isActive && 'text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)] hover:bg-[var(--apple-quaternary-fill)]'
              )}
              style={isActive ? { color: 'var(--apple-card-gradient)', backgroundColor: 'color-mix(in srgb, var(--apple-card-gradient) 12%, transparent)' } : undefined}
              title={item.label}
            >
              <Icon className="h-4 w-4" />
            </Button>
          </PopoverTrigger>
          <PopoverContent side="right" align="start" className="w-48 p-1 rounded-[var(--apple-radius-md)] border-[var(--apple-separator)] shadow-[0_8px_32px_rgba(0,0,0,0.12)]">
            <div className="space-y-0.5">
              <div className="px-2 py-1.5 apple-section-label border-b border-[var(--apple-separator)] mb-1">
                {item.label}
              </div>
              {item.children.map((child: any) => {
                const isChildActive = isNavPathActive(pathname, child.path)
                const link = (
                  <Button
                    variant="ghost"
                    className={cn(
                      'w-full justify-start text-[14px] h-8 rounded-[10px] apple-transition',
                      isChildActive
                        ? 'font-medium'
                        : 'text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)] hover:bg-[var(--apple-quaternary-fill)]'
                    )}
                    style={isChildActive ? { color: 'var(--apple-card-gradient)', backgroundColor: 'color-mix(in srgb, var(--apple-card-gradient) 12%, transparent)' } : undefined}
                    asChild
                  >
                    <Link href={child.path} prefetch onMouseEnter={() => router.prefetch(child.path)}>
                      <child.icon className="mr-2 h-3.5 w-3.5" />
                      {child.label}
                    </Link>
                  </Button>
                )
                // See the expanded-list branch below for why this is
                // conditional: an unconditional PermissionGate with
                // `permission={undefined}` hides the item for every role.
                return child.permission ? (
                  <PermissionGate key={child.id} permission={child.permission}>
                    {link}
                  </PermissionGate>
                ) : (
                  <div key={child.id}>{link}</div>
                )
              })}
            </div>
          </PopoverContent>
        </Popover>
    )
    // Only gate when the item actually declares a permission — an
    // unconditional PermissionGate with `permission={undefined}` hides the
    // item for every role, same pitfall as the child items below.
    return item.permission ? (
      <PermissionGate permission={item.permission}>{popover}</PermissionGate>
    ) : popover
  }

  // Regular navigation item (expanded sidebar or no children)
  const content = (
      <div className="space-y-0.5">
        <Button
          variant="ghost"
          className={cn(
            'w-full justify-start h-8 rounded-[12px] apple-transition',
            collapsed ? 'px-2' : 'px-3',
            isActive
              ? 'font-medium'
              : 'text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)] hover:bg-[var(--apple-quaternary-fill)]'
          )}
          style={isActive ? { color: 'var(--apple-card-gradient)', backgroundColor: 'color-mix(in srgb, var(--apple-card-gradient) 12%, transparent)' } : undefined}
          title={collapsed ? item.label : undefined}
          onClick={() => {
            if (hasChildren && !collapsed) {
              onToggleExpanded(item.id)
              if (!expandedItems.includes(item.id)) {
                setExpandedItems(prev => [...prev, item.id])
              }
            } else {
              requestLeave(() => startTransition(() => {
                router.push(item.path)
              }))
            }
          }}
        >
          <Icon className={cn(
            'h-4 w-4 flex-shrink-0',
            collapsed ? 'mx-auto' : 'mr-2'
          )} />
          {!collapsed && (
            <>
              <span className="flex-1 text-left text-[15px]">{item.label}</span>
              {hasChildren && (
                <ChevronRight
                  className={cn(
                    'h-3.5 w-3.5 transition-transform text-[var(--apple-tertiary-label)]',
                    isExpanded && 'rotate-90'
                  )}
                />
              )}
            </>
          )}
        </Button>

        {/* Sub-navigation */}
        {hasChildren && isExpanded && !collapsed && (
          <div className="ml-3 space-y-0.5 border-l border-[var(--apple-separator)] pl-2">
            {item.children.map((child: any) => {
              const isChildActive = isNavPathActive(pathname, child.path)
              const link = (
                <Button
                  variant="ghost"
                  className={cn(
                    'w-full justify-start text-[14px] h-7 rounded-[10px] apple-transition px-2',
                    isChildActive
                      ? 'font-medium'
                      : 'text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)] hover:bg-[var(--apple-quaternary-fill)]'
                  )}
                  style={isChildActive ? { color: 'var(--apple-card-gradient)', backgroundColor: 'color-mix(in srgb, var(--apple-card-gradient) 12%, transparent)' } : undefined}
                  asChild
                >
                  <Link
                    href={child.path}
                    prefetch
                    onMouseEnter={() => router.prefetch(child.path)}
                    onClick={() => {
                      if (!expandedItems.includes(item.id)) {
                        setExpandedItems(prev => [...prev, item.id])
                      }
                    }}
                  >
                    <child.icon className="mr-2 h-3.5 w-3.5" />
                    {child.label}
                  </Link>
                </Button>
              )
              // Only wrap in a gate when the child actually declares a
              // permission — PermissionGate's `hasPermission(undefined)`
              // resolves to false, not "unrestricted", so wrapping
              // unconditionally hid every child with no `permission` set
              // (e.g. My Stand-up) from every role, not just ungranted ones.
              return child.permission ? (
                <PermissionGate key={child.id} permission={child.permission}>
                  {link}
                </PermissionGate>
              ) : (
                <div key={child.id}>{link}</div>
              )
            })}
          </div>
        )}
      </div>
  )
  return item.permission ? (
    <PermissionGate permission={item.permission}>{content}</PermissionGate>
  ) : content
}
