import { NextRequest } from 'next/server'
import connectDB from '@/lib/db-config'
import {
  OAuthClientConfig,
  OAuthConfigError,
  OAuthError,
  authenticateClient,
  consumeOAuthRateLimit,
  enforceNotLockedOut,
  enforceOAuthRateLimit,
  getClientIp,
  oauthError,
  oauthJson,
  readParams,
  revokeToken,
} from '@/lib/oauth'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
  try {
    const clientIp = getClientIp(request)
    enforceNotLockedOut('clientAuthFailure', clientIp)
    enforceOAuthRateLimit('revoke', clientIp)

    const params = await readParams(request)
    enforceNotLockedOut('clientAuthFailure', clientIp)

    let client: OAuthClientConfig
    try {
      client = authenticateClient(request, params)
    } catch (err) {
      if (err instanceof OAuthError && err.error === 'invalid_client') {
        consumeOAuthRateLimit('clientAuthFailure', clientIp)
      }
      throw err
    }

    const token = params.get('token')
    if (!token?.trim()) {
      throw new OAuthError('invalid_request', 'Missing required parameter: token', 400)
    }

    await connectDB()
    await revokeToken({ client, token })

    return oauthJson({}, 200)
  } catch (error) {
    if (error instanceof OAuthError) {
      return oauthError(error.error, error.description, error.status, error.extraHeaders)
    }
    if (error instanceof OAuthConfigError) {
      return oauthError('server_error', 'OAuth server is not configured', 500)
    }
    console.error(
      'OAuth revoke error:',
      error instanceof Error ? error.message : 'Unknown error'
    )
    return oauthError('server_error', 'Internal server error', 500)
  }
}
