/**
 * API routes that can be called without a session; anything listed here is
 * reachable by anyone. Used by src/middleware.ts and the auth coverage test.
 * No imports: the middleware runs on the Edge runtime.
 */

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface PublicApiRoute {
  path: string
  methods: ApiMethod[]
  prefix?: boolean
  /** The route checks its own secret or state (cron secret, setup state). */
  selfGuarded?: boolean
  reason: string
}

export const PUBLIC_API_ROUTES: PublicApiRoute[] = [
  // Signing in and recovering an account
  { path: '/api/auth/login', methods: ['POST'], reason: 'sign in' },
  { path: '/api/auth/logout', methods: ['POST'], reason: 'clears cookies; harmless without a session' },
  { path: '/api/auth/refresh', methods: ['POST'], reason: 'reads the refresh-token cookie itself' },
  { path: '/api/auth/forgot-password', methods: ['POST'], reason: 'password reset request' },
  { path: '/api/auth/verify-otp', methods: ['POST'], reason: 'password reset code' },
  { path: '/api/auth/reset-password', methods: ['POST'], reason: 'password reset' },

  // Invitations
  { path: '/api/members/validate-invitation', methods: ['GET'], reason: 'checks an invitation token' },
  { path: '/api/members/accept', methods: ['POST'], reason: 'accepts an invitation token' },

  // First-run setup: locked or permission-only once setup is complete
  { path: '/api/setup/status', methods: ['GET'], reason: 'sign-in page checks whether setup is needed' },
  { path: '/api/setup/complete', methods: ['POST'], selfGuarded: true, reason: 'setup wizard; 403 after setup' },
  { path: '/api/setup/database/create', methods: ['POST'], selfGuarded: true, reason: 'setup wizard; 403 after setup' },
  { path: '/api/setup/database/test', methods: ['POST'], selfGuarded: true, reason: 'setup wizard; permission after setup' },
  { path: '/api/setup/email/test', methods: ['POST'], selfGuarded: true, reason: 'setup wizard; permission after setup' },
  { path: '/api/test-connection', methods: ['GET'], selfGuarded: true, reason: 'database check; open before setup, permission after' },

  // Cron jobs: no header is sent when CRON_SECRET is unset
  { path: '/api/cron/task-deadlines', methods: ['GET', 'POST'], selfGuarded: true, reason: 'cron, checks CRON_SECRET' },
  { path: '/api/cron/standup/[job]', methods: ['GET'], selfGuarded: true, reason: 'cron, checks CRON_SECRET' },
  { path: '/api/cron/timer-cleanup', methods: ['GET'], selfGuarded: true, reason: 'cron, checks CRON_SECRET' },
  { path: '/api/cron/notification-cleanup', methods: ['GET'], selfGuarded: true, reason: 'cron, checks CRON_SECRET' },
  { path: '/api/cron/event-reminders', methods: ['GET', 'POST'], selfGuarded: true, reason: 'cron, checks CRON_SECRET' },

  // Public site and reference data
  { path: '/api/health', methods: ['GET'], reason: 'health check' },
  { path: '/api/contact', methods: ['POST'], reason: 'public contact form' },
  { path: '/api/currencies', methods: ['GET'], reason: 'currency list, reference data' },
  { path: '/api/docs', methods: ['GET'], reason: 'public documentation pages' },
  { path: '/api/openapi', methods: ['GET'], reason: 'API description, also public at /openapi.json' },
  { path: '/api/landing-page/images', methods: ['GET'], reason: 'landing page images' },
  { path: '/api/feedback', methods: ['POST'], reason: 'feedback form; review whether it should need a sign-in' },

  { path: '/api/uploads/logos', methods: ['GET'], prefix: true, selfGuarded: true, reason: 'logos on signed-out pages' },
  { path: '/api/oauth', methods: ['GET', 'POST'], prefix: true, selfGuarded: true, reason: 'MCP OAuth endpoints' },
]

function patternToRegExp(route: PublicApiRoute): RegExp {
  const body = route.path
    .split('/')
    .map((segment) => {
      if (/^\[\.\.\.[^\]]+\]$/.test(segment)) return '.+'
      if (/^\[[^\]]+\]$/.test(segment)) return '[^/]+'
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('/')
  return new RegExp(`^${body}${route.prefix ? '(?:/.*)?' : ''}/?$`)
}

const MATCHERS = PUBLIC_API_ROUTES.map((route) => ({ route, re: patternToRegExp(route) }))

export function isPublicApiRequest(pathname: string, method: string): boolean {
  const m = method.toUpperCase()
  return MATCHERS.some(({ route, re }) => re.test(pathname) && (route.methods as string[]).includes(m))
}
