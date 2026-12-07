import net from 'node:net'
import { NextRequest } from 'next/server'
import {
  DEFAULT_EXCHANGE_RATE_LIMIT,
  getExchangeRateLimitMax,
  getTrustedProxyHops,
  validateOAuthRateLimitConfig,
} from './rate-limit-config'
import { OAuthError } from './service'

export { validateOAuthRateLimitConfig }

export type OAuthRateLimitScope =
  | 'authorize'
  | 'token'
  | 'exchange'
  | 'revoke'
  | 'clientAuthFailure'

export interface RateLimitConfig {
  windowMs: number
  max: number
}

export interface RateLimitResult {
  allowed: boolean
  remaining: number
  retryAfterSec: number
}

const DEFAULT_OAUTH_RATE_LIMITS: Record<OAuthRateLimitScope, RateLimitConfig> = {
  authorize: { windowMs: 60_000, max: 30 },
  token: { windowMs: 60_000, max: 20 },
  exchange: { windowMs: 60_000, max: DEFAULT_EXCHANGE_RATE_LIMIT },
  revoke: { windowMs: 60_000, max: 20 },
  clientAuthFailure: { windowMs: 60_000, max: 10 },
}

export const MAX_RATE_LIMIT_BUCKETS = 10_000
const MAX_IP_LENGTH = 128
const UNKNOWN_IP_WARN_INTERVAL_MS = 60_000

const buckets: Record<OAuthRateLimitScope, Map<string, number[]>> = {
  authorize: new Map(),
  token: new Map(),
  exchange: new Map(),
  revoke: new Map(),
  clientAuthFailure: new Map(),
}

let lastUnknownIpSeenWarnAtMs: Partial<Record<OAuthRateLimitScope, number>> = {}
let lastUnknownIpBlockedWarnAtMs: Partial<Record<OAuthRateLimitScope, number>> = {}

export function getRateLimitConfig(scope: OAuthRateLimitScope): RateLimitConfig {
  const base = DEFAULT_OAUTH_RATE_LIMITS[scope]
  if (scope === 'exchange') {
    return { windowMs: base.windowMs, max: getExchangeRateLimitMax() }
  }
  return base
}

function toIpv6Prefix(canonical: string): string {
  if (canonical === '::1') {
    return '::1'
  }
  const [head, tail] = canonical.split('::')
  const left = head ? head.split(':') : []
  const right = tail ? tail.split(':') : []
  const zeros = new Array<string>(8 - left.length - right.length).fill('0')
  return `${[...left, ...zeros, ...right].slice(0, 4).join(':')}::/64`
}

export function normalizeIp(raw: string): string | null {
  const candidate = raw.trim()
  if (!candidate || candidate.length > MAX_IP_LENGTH) {
    return null
  }

  // Strip optional brackets and :port (e.g. [2001:db8::1]:443 or 1.2.3.4:5678)
  const match =
    /^\[([^\]]+)\](?::\d{1,5})?$/.exec(candidate) ??
    /^(\d+\.\d+\.\d+\.\d+):\d{1,5}$/.exec(candidate)
  const address = (match ? match[1] : candidate).split('%')[0]

  const version = net.isIP(address)
  if (version === 4) return address
  if (version !== 6) return null

  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1)
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical)
  if (mapped) {
    const hi = Number.parseInt(mapped[1], 16)
    const lo = Number.parseInt(mapped[2], 16)
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  }

  return toIpv6Prefix(canonical)
}

export function getClientIp(request: NextRequest): string {
  const directIp = (request as NextRequest & { ip?: string }).ip
  if (directIp) {
    const ip = normalizeIp(directIp)
    if (ip) return ip
  }

  const trustedHops = getTrustedProxyHops()
  if (trustedHops > 0) {
    const forwardedFor = request.headers.get('x-forwarded-for')
    if (forwardedFor) {
      const hops = forwardedFor
        .split(',')
        .map((h) => h.trim())
        .filter(Boolean)
      const clientHop = hops[hops.length - trustedHops]
      const ip = clientHop ? normalizeIp(clientHop) : null
      if (ip) return ip
    } else if (trustedHops === 1) {
      const realIp = request.headers.get('x-real-ip')
      const ip = realIp ? normalizeIp(realIp) : null
      if (ip) return ip
    }
  }

  return 'unknown'
}

function pruneTimestamps(timestamps: number[], windowMs: number, nowMs: number): void {
  const cutoff = nowMs - windowMs
  let expiredCount = 0
  while (expiredCount < timestamps.length && timestamps[expiredCount] <= cutoff) {
    expiredCount++
  }
  if (expiredCount > 0) {
    timestamps.splice(0, expiredCount)
  }
}

function evictIfFull(scope: OAuthRateLimitScope, nowMs: number): void {
  const map = buckets[scope]
  if (map.size < MAX_RATE_LIMIT_BUCKETS) {
    return
  }

  const windowMs = getRateLimitConfig(scope).windowMs
  map.forEach((timestamps, key) => {
    pruneTimestamps(timestamps, windowMs, nowMs)
    if (timestamps.length === 0) {
      map.delete(key)
    }
  })

  const target = Math.floor(MAX_RATE_LIMIT_BUCKETS * 0.9)
  while (map.size > target) {
    const oldestKey = map.keys().next().value
    if (oldestKey === undefined) break
    map.delete(oldestKey)
  }
}

function maybeWarnUnknownIpSeen(scope: OAuthRateLimitScope, clientIp: string, nowMs: number): void {
  if (clientIp !== 'unknown' || scope === 'exchange') {
    return
  }
  const lastAt = lastUnknownIpSeenWarnAtMs[scope]
  if (lastAt === undefined || nowMs - lastAt >= UNKNOWN_IP_WARN_INTERVAL_MS) {
    lastUnknownIpSeenWarnAtMs[scope] = nowMs
    console.warn(
      `OAuth request received with 'unknown' client IP on scope '${scope}'; check reverse-proxy headers and OAUTH_TRUSTED_PROXY_HOPS`
    )
  }
}

function maybeWarnUnknownIpBlocked(scope: OAuthRateLimitScope, clientIp: string, nowMs: number): void {
  if (scope !== 'exchange' && clientIp !== 'unknown') {
    return
  }
  const lastAt = lastUnknownIpBlockedWarnAtMs[scope]
  if (lastAt === undefined || nowMs - lastAt >= UNKNOWN_IP_WARN_INTERVAL_MS) {
    lastUnknownIpBlockedWarnAtMs[scope] = nowMs
    if (scope === 'exchange') {
      console.warn(
        "OAuth rate limit reached on scope 'exchange'; consider raising OAUTH_EXCHANGE_RATE_LIMIT if active MCP user count exceeded the limit"
      )
    } else {
      console.warn(
        `OAuth rate limit reached for 'unknown' client IP on scope '${scope}'; check reverse-proxy headers and OAUTH_TRUSTED_PROXY_HOPS`
      )
    }
  }
}

export function createRateLimitError(retryAfterSec: number): OAuthError {
  return new OAuthError(
    'temporarily_unavailable',
    'Too many requests. Please retry later.',
    429,
    { 'Retry-After': String(Math.max(1, retryAfterSec)) }
  )
}

export function peekOAuthRateLimit(
  scope: OAuthRateLimitScope,
  clientIp: string,
  nowMs = Date.now()
): RateLimitResult {
  const config = getRateLimitConfig(scope)
  const map = buckets[scope]
  const timestamps = map.get(clientIp)

  if (!timestamps) {
    return { allowed: true, remaining: config.max, retryAfterSec: 0 }
  }

  pruneTimestamps(timestamps, config.windowMs, nowMs)
  if (timestamps.length === 0) {
    map.delete(clientIp)
    return { allowed: true, remaining: config.max, retryAfterSec: 0 }
  }

  map.delete(clientIp)
  map.set(clientIp, timestamps)

  if (timestamps.length >= config.max) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((timestamps[0] + config.windowMs - nowMs) / 1000)
    )
    maybeWarnUnknownIpBlocked(scope, clientIp, nowMs)
    return { allowed: false, remaining: 0, retryAfterSec }
  }

  return {
    allowed: true,
    remaining: config.max - timestamps.length,
    retryAfterSec: 0,
  }
}

export function consumeOAuthRateLimit(
  scope: OAuthRateLimitScope,
  clientIp: string,
  nowMs = Date.now()
): RateLimitResult {
  maybeWarnUnknownIpSeen(scope, clientIp, nowMs)

  const config = getRateLimitConfig(scope)
  const map = buckets[scope]
  let timestamps = map.get(clientIp)

  if (timestamps) {
    pruneTimestamps(timestamps, config.windowMs, nowMs)
    map.delete(clientIp)
    map.set(clientIp, timestamps)
  } else {
    evictIfFull(scope, nowMs)
    timestamps = []
    map.set(clientIp, timestamps)
  }

  if (timestamps.length >= config.max) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((timestamps[0] + config.windowMs - nowMs) / 1000)
    )
    maybeWarnUnknownIpBlocked(scope, clientIp, nowMs)
    return { allowed: false, remaining: 0, retryAfterSec }
  }

  timestamps.push(nowMs)
  return {
    allowed: true,
    remaining: config.max - timestamps.length,
    retryAfterSec: 0,
  }
}

export function enforceOAuthRateLimit(
  scope: OAuthRateLimitScope,
  clientIp: string,
  nowMs = Date.now()
): void {
  const result = consumeOAuthRateLimit(scope, clientIp, nowMs)
  if (!result.allowed) {
    throw createRateLimitError(result.retryAfterSec)
  }
}

export function enforceNotLockedOut(
  scope: OAuthRateLimitScope,
  clientIp: string,
  nowMs = Date.now()
): void {
  const result = peekOAuthRateLimit(scope, clientIp, nowMs)
  if (!result.allowed) {
    throw createRateLimitError(result.retryAfterSec)
  }
}

export function resetOAuthRateLimitsForTests(): void {
  for (const map of Object.values(buckets)) {
    map.clear()
  }
  lastUnknownIpSeenWarnAtMs = {}
  lastUnknownIpBlockedWarnAtMs = {}
}
