import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { isPublicApiRequest } from '@/lib/security/public-api-routes'

// Pages that should redirect to /dashboard when the user is logged in
const PUBLIC_ONLY_PATHS = ['/', '/landing', '/login', '/forgot-password', '/reset-password', '/verify-otp']

// Path prefixes that require authentication
const PROTECTED_PREFIXES = [
  '/dashboard',
  '/kanban',
  '/backlog',
  '/epics',
  '/calendar',
  '/activity',
  '/notifications',
  '/preferences',
  '/profile',
  '/modules',
  '/feedback',
  // App-shell routes (see SHELL_PREFIXES in components/layout/AppShell.tsx). `/docs` is
  // left out: `/docs/public/*` is public.
  '/projects',
  '/tasks',
  '/sprints',
  '/stories',
  '/settings',
  '/security',
  '/team',
  '/reports',
  '/time-tracking',
  '/test-management',
  '/my',
  '/resource-allocation',
  '/sprint-events',
  '/docs/templates',
  // Internal docs (deployment, monitoring, developer guides) need sign-in;
  // /docs/public stays open. /api/docs applies the same rule to its data.
  '/docs/internal',
]

function isAuthenticated(request: NextRequest): boolean {
  return (
    !!request.cookies.get('accessToken')?.value ||
    !!request.cookies.get('refreshToken')?.value
  )
}

function isPublicOnlyPath(pathname: string): boolean {
  return PUBLIC_ONLY_PATHS.some(
    (p) => pathname === p || pathname.startsWith(p + '?')
  )
}

function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'))
}

function hasBearerToken(request: NextRequest): boolean {
  const authorization = request.headers.get('authorization') || ''
  return /^Bearer\s+\S+/.test(authorization)
}

// Safety net only: checks that credentials are present; routes still verify them.
function guardApi(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl
  const method = request.method === 'HEAD' ? 'GET' : request.method
  if (
    method === 'OPTIONS' ||
    isAuthenticated(request) ||
    hasBearerToken(request) ||
    isPublicApiRequest(pathname, method)
  ) {
    return NextResponse.next()
  }
  return NextResponse.json({ error: 'No authentication tokens' }, { status: 401 })
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return guardApi(request)
  }

  const authed = isAuthenticated(request)

  // Redirect authenticated users away from public-only pages
  if (authed && isPublicOnlyPath(pathname)) {
    const url = request.nextUrl.clone()
    url.pathname = '/dashboard'
    return NextResponse.redirect(url)
  }

  // Redirect unauthenticated users away from protected pages
  if (!authed && isProtectedPath(pathname)) {
    const url = request.nextUrl.clone()
    const returnTo = encodeURIComponent(pathname + request.nextUrl.search)
    url.pathname = '/login'
    url.search = `?returnTo=${returnTo}`
    return NextResponse.redirect(url)
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon|api/|robots\\.txt|sw\\.js|openapi\\.json|avatars|uploads|set-landing-images\\.html).*)',
    '/api/:path*',
  ],
}
