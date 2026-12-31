import { OAuthConfigError } from './config'

export const DEFAULT_TRUSTED_PROXY_HOPS = 1
export const MAX_TRUSTED_PROXY_HOPS = 10

export const DEFAULT_EXCHANGE_RATE_LIMIT = 120
export const MAX_EXCHANGE_RATE_LIMIT = 5_000

export function getTrustedProxyHops(): number {
  const raw = process.env.OAUTH_TRUSTED_PROXY_HOPS?.trim()
  if (!raw) {
    return DEFAULT_TRUSTED_PROXY_HOPS
  }
  if (!/^\d+$/.test(raw) || Number(raw) > MAX_TRUSTED_PROXY_HOPS) {
    throw new OAuthConfigError(
      `OAUTH_TRUSTED_PROXY_HOPS must be a whole number from 0 to ${MAX_TRUSTED_PROXY_HOPS}`
    )
  }
  return Number(raw)
}

export function getExchangeRateLimitMax(): number {
  const raw = process.env.OAUTH_EXCHANGE_RATE_LIMIT?.trim()
  if (!raw) {
    return DEFAULT_EXCHANGE_RATE_LIMIT
  }
  if (!/^\d+$/.test(raw)) {
    throw new OAuthConfigError(
      `OAUTH_EXCHANGE_RATE_LIMIT must be a whole number between 1 and ${MAX_EXCHANGE_RATE_LIMIT}`
    )
  }
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_EXCHANGE_RATE_LIMIT) {
    throw new OAuthConfigError(
      `OAUTH_EXCHANGE_RATE_LIMIT must be a whole number between 1 and ${MAX_EXCHANGE_RATE_LIMIT}`
    )
  }
  return parsed
}

/**
 * Eagerly validates optional OAuth rate-limit environment variables at Node
 * server startup so typos fail at boot rather than on the first live request.
 * Uses zero Node builtins so `instrumentation.ts` remains Edge-compile safe.
 */
export function validateOAuthRateLimitConfig(): void {
  getTrustedProxyHops()
  getExchangeRateLimitMax()
}
