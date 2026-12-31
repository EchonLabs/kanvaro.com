import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { authenticateUserWithDocument } from '@/lib/auth-utils'
import {
  NO_STORE_HEADERS,
  OAuthConfigError,
  buildRedirect,
  consumeOAuthRateLimit,
  getClientIp,
  issueAuthorizationCode,
  validateAuthorizeRequest,
} from '@/lib/oauth'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function getMimeEssence(contentType: string | null): string {
  return (contentType ?? '').split(';')[0].trim().toLowerCase()
}

function isOriginValid(request: NextRequest, requireSameOriginProof: boolean): boolean {
  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return false
  }

  const origin = request.headers.get('origin')?.trim()
  if (origin) {
    const host = request.headers.get('host')?.trim()
    if (!host) return false
    try {
      return new URL(origin).host === host
    } catch {
      return false
    }
  }

  return !requireSameOriginProof || secFetchSite === 'same-origin'
}

export async function POST(request: NextRequest) {
  try {
    const rateLimit = consumeOAuthRateLimit('authorize', getClientIp(request))
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many authorization requests. Please wait a moment and try again.' },
        {
          status: 429,
          headers: {
            ...NO_STORE_HEADERS,
            'Retry-After': String(rateLimit.retryAfterSec),
          },
        }
      )
    }

    if (getMimeEssence(request.headers.get('content-type')) !== 'application/json') {
      return NextResponse.json(
        { error: 'Content-Type must be application/json' },
        { status: 415, headers: NO_STORE_HEADERS }
      )
    }

    if (!isOriginValid(request, false)) {
      return NextResponse.json(
        { error: 'Invalid request origin' },
        { status: 403, headers: NO_STORE_HEADERS }
      )
    }

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json(
        { error: 'Invalid JSON request body', validParams: false },
        { status: 400, headers: NO_STORE_HEADERS }
      )
    }

    const action = body.action
    if (action !== 'check' && action !== 'approve' && action !== 'deny') {
      return NextResponse.json(
        { error: 'Invalid action', validParams: false },
        { status: 400, headers: NO_STORE_HEADERS }
      )
    }

    if (action === 'approve' && !isOriginValid(request, true)) {
      return NextResponse.json(
        { error: 'Invalid request origin' },
        { status: 403, headers: NO_STORE_HEADERS }
      )
    }

    const validation = validateAuthorizeRequest({
      client_id: body.client_id,
      redirect_uri: body.redirect_uri,
      response_type: body.response_type,
      code_challenge: body.code_challenge,
      code_challenge_method: body.code_challenge_method,
      state: body.state,
      resource: body.resource,
      scope: body.scope,
    })

    if (!validation.ok) {
      if (validation.redirectable) {
        return NextResponse.json(
          {
            error: validation.error,
            validParams: false,
            redirectUrl: buildRedirect(validation.redirectUri, {
              error: validation.oauthError,
              error_description: validation.error,
              state: validation.state,
            }),
          },
          { status: 400, headers: NO_STORE_HEADERS }
        )
      }

      return NextResponse.json(
        { error: validation.error, validParams: false },
        { status: 400, headers: NO_STORE_HEADERS }
      )
    }

    if (action === 'deny') {
      return NextResponse.json(
        {
          redirectUrl: buildRedirect(validation.redirectUri, {
            error: 'access_denied',
            state: validation.state,
          }),
        },
        { status: 200, headers: NO_STORE_HEADERS }
      )
    }

    // Cookie-only: consent must come from the browser session, never from an
    // API token, or a short-lived token could be traded for a refresh token.
    // The Bearer header is ignored here, and the shared check refuses an API
    // token (`tokenUse: 'api'`) sent in the `accessToken` cookie instead.
    const auth = await authenticateUserWithDocument({ allowBearer: false })

    if ('error' in auth && auth.status >= 500) {
      return NextResponse.json(
        { error: 'Failed to process authorization request' },
        { status: 500, headers: NO_STORE_HEADERS }
      )
    }

    const user = 'error' in auth ? null : auth.document

    if (!user) {
      const cookieStore = cookies()
      cookieStore.delete('accessToken')
      cookieStore.delete('refreshToken')

      return NextResponse.json(
        { authenticated: false, validParams: true },
        { status: 401, headers: NO_STORE_HEADERS }
      )
    }

    if (action === 'check') {
      return NextResponse.json(
        {
          authenticated: true,
          client: {
            id: validation.client.id,
            name: validation.client.name,
          },
          user: {
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
          },
          resource: validation.resource,
        },
        { status: 200, headers: NO_STORE_HEADERS }
      )
    }

    const code = await issueAuthorizationCode({
      client: validation.client,
      userId: user._id.toString(),
      redirectUri: validation.redirectUri,
      codeChallenge: validation.codeChallenge,
      resource: validation.resource,
    })

    return NextResponse.json(
      {
        redirectUrl: buildRedirect(validation.redirectUri, {
          code,
          state: validation.state,
        }),
      },
      { status: 200, headers: NO_STORE_HEADERS }
    )
  } catch (error) {
    if (error instanceof OAuthConfigError) {
      return NextResponse.json(
        { error: 'OAuth server is not configured', validParams: false },
        { status: 500, headers: NO_STORE_HEADERS }
      )
    }
    console.error(
      'OAuth authorize error:',
      error instanceof Error ? error.message : 'Unknown error'
    )
    return NextResponse.json(
      { error: 'Failed to process authorization request' },
      { status: 500, headers: NO_STORE_HEADERS }
    )
  }
}
