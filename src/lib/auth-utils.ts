import connectDB from '@/lib/db-config'
import { User } from '@/models/User'
import jwt from 'jsonwebtoken'
import { cookies, headers } from 'next/headers'
import { API_TOKEN_USE, getJwtSecret, getJwtRefreshSecret } from '@/lib/auth/jwt-secrets'

/**
 * The authenticated caller, as every route sees them.
 *
 * `id` and `organization` are **string primitives**, normalised at each
 * assignment below. They used to be assigned straight from the mongoose
 * document, where they are ObjectIds, while this interface claimed `string` —
 * so `something.toString() === userId` was false for every caller, and any
 * route that compared an id the honest way locked everybody out.
 */
export interface AuthUser {
  id: string
  organization: string
  email: string
  role: string
}

export async function withAuth(request: any, handler: (user: AuthUser) => Promise<any>) {
  const authResult = await authenticateUser()
  
  if ('error' in authResult) {
    return new Response(JSON.stringify({ error: authResult.error }), { 
      status: authResult.status,
      headers: { 'Content-Type': 'application/json' }
    })
  }

  return handler(authResult.user)
}

export async function authenticateUser(): Promise<{ user: AuthUser } | { error: string; status: number }> {
  const result = await authenticateUserWithDocument()
  return 'error' in result ? result : { user: result.user }
}

/**
 * `authenticateUser`, plus the user document it already loaded. For routes
 * that need more of the user than `AuthUser` (GET /api/auth/me), so they don't
 * load the same user a second time.
 *
 * `allowBearer: false` makes the check cookie-only: the browser session counts,
 * an `Authorization: Bearer` header is ignored. The OAuth consent endpoint uses
 * this so an API token can never approve a new authorization. That relies on
 * the cookie also refusing API tokens (the `tokenUse` claim, checked below):
 * without it, the same token could be sent as `Cookie: accessToken=…`.
 */
export async function authenticateUserWithDocument(
  options: { allowBearer?: boolean } = {}
): Promise<{ user: AuthUser; document: any } | { error: string; status: number }> {
  const { allowBearer = true } = options
  try {
    // Read both secrets first: a misconfigured production server must surface
    // here (logged, 500), not be swallowed by the token fallback logic below.
    getJwtSecret()
    getJwtRefreshSecret()

    await connectDB()

    const cookieStore = cookies()
    const headerStore = headers()
    const authorization = headerStore.get('authorization') || headerStore.get('Authorization')
    const bearerToken = allowBearer && authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : undefined

    const accessToken = cookieStore.get('accessToken')?.value
    const refreshToken = cookieStore.get('refreshToken')?.value

    // Prefer explicit Bearer token if provided (useful for Swagger UI / Postman)
    const effectiveAccessToken = bearerToken || accessToken

    // If no tokens, return unauthorized
    if (!effectiveAccessToken && !refreshToken) {
      return { error: 'No authentication tokens', status: 401 }
    }

    let userData = null
    let document: any = null

    // Try to verify access token first
    if (effectiveAccessToken) {
      try {
        const decoded = jwt.verify(effectiveAccessToken, getJwtSecret()) as any
        // An API token (from OAuth token exchange) is valid only as a Bearer
        // header. In the cookie it is treated as an invalid session token, so
        // it can't pass as a browser session.
        if (!bearerToken && decoded?.tokenUse === API_TOKEN_USE) {
          throw new Error('API token sent as the session cookie')
        }
        const user = await User.findById(decoded.userId)
        if (user && user.isActive) {
          document = user
          userData = {
            id: user._id.toString(),
            organization: user.organization?.toString(),
            email: user.email,
            role: user.role
          }
        }
      } catch (error) {
        // Access token is invalid, try refresh token
        if (refreshToken) {
          try {
            const decoded = jwt.verify(refreshToken, getJwtRefreshSecret()) as any
            const user = await User.findById(decoded.userId)
            if (user && user.isActive) {
              document = user
              // Create new access token
              const newAccessToken = jwt.sign(
                { userId: user._id, email: user.email, role: user.role },
                getJwtSecret(),
                { expiresIn: '15m' }
              )

              // Set new access token cookie
              // Only set cookies when we are using cookie-based auth.
              // If the client supplied a Bearer token, avoid mutating response cookies.
              if (!bearerToken) {
                cookieStore.set('accessToken', newAccessToken, {
                  httpOnly: true,
                  secure: process.env.NODE_ENV === 'production',
                  sameSite: 'lax',
                  maxAge: 15 * 60 // 15 minutes
                })
              }

              userData = {
                id: user._id.toString(),
                organization: user.organization?.toString(),
                email: user.email,
                role: user.role
              }
            }
          } catch (refreshError) {
            return { error: 'Invalid authentication tokens', status: 401 }
          }
        } else {
          return { error: 'Invalid access token', status: 401 }
        }
      }
    } else if (refreshToken) {
      // Only refresh token available
      try {
        const decoded = jwt.verify(refreshToken, getJwtRefreshSecret()) as any
        const user = await User.findById(decoded.userId)
        if (user && user.isActive) {
          document = user
          // Create new access token
          const newAccessToken = jwt.sign(
            { userId: user._id, email: user.email, role: user.role },
            getJwtSecret(),
            { expiresIn: '15m' }
          )

          // Set new access token cookie
          cookieStore.set('accessToken', newAccessToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            maxAge: 15 * 60 // 15 minutes
          })

          userData = {
            id: user._id.toString(),
            organization: user.organization?.toString(),
            email: user.email,
            role: user.role
          }
        }
      } catch (error) {
        return { error: 'Invalid refresh token', status: 401 }
      }
    }

    if (!userData) {
      return { error: 'User not found or inactive', status: 401 }
    }

    return { user: userData, document }
  } catch (error) {
    console.error('Authentication error:', error)
    return { error: 'Internal server error', status: 500 }
  }
}
