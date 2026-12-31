import crypto from 'node:crypto'
import { NextRequest } from 'next/server'
import { OAuthConfigError, TOKEN_EXCHANGE_GRANT } from '../config'
import { OAuthError } from '../service'
import {
  MAX_RATE_LIMIT_BUCKETS,
  consumeOAuthRateLimit,
  enforceNotLockedOut,
  enforceOAuthRateLimit,
  getClientIp,
  getRateLimitConfig,
  normalizeIp,
  peekOAuthRateLimit,
  resetOAuthRateLimitsForTests,
  validateOAuthRateLimitConfig,
} from '../rate-limit'

jest.mock('@/lib/db-config', () => jest.fn().mockResolvedValue(undefined))
jest.mock('@/models/OAuthAuthorizationCode', () => ({ OAuthAuthorizationCode: {} }))
jest.mock('@/models/OAuthRefreshToken', () => ({
  OAuthRefreshToken: { findOne: jest.fn().mockResolvedValue(null), exists: jest.fn().mockResolvedValue(null) },
}))
jest.mock('@/models/User', () => ({ User: { findById: jest.fn().mockResolvedValue(null) } }))

import { POST as tokenPost } from '@/app/api/oauth/token/route'
import { POST as revokePost } from '@/app/api/oauth/revoke/route'

const ORIGINAL_ENV = { ...process.env }

function makeRequest(
  url: string,
  opts: {
    headers?: Record<string, string>
    body?: string | ReadableStream<Uint8Array>
    ip?: string
  } = {}
): NextRequest {
  const init: RequestInit & { duplex?: 'half' } = {
    method: 'POST',
    headers: opts.headers,
    body: opts.body as BodyInit | undefined,
    ...(opts.body instanceof ReadableStream ? { duplex: 'half' as const } : {}),
  }
  const req = new NextRequest(url, init as any)
  if (opts.ip !== undefined) {
    Object.defineProperty(req, 'ip', { value: opts.ip, configurable: true })
  }
  return req
}

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV }
  delete process.env.OAUTH_TRUSTED_PROXY_HOPS
  delete process.env.OAUTH_EXCHANGE_RATE_LIMIT
  resetOAuthRateLimitsForTests()
})

afterAll(() => {
  process.env = ORIGINAL_ENV
})

describe('normalizeIp', () => {
  it('normalizes IPv4 and strips ports', () => {
    expect(normalizeIp(' 203.0.113.5 ')).toBe('203.0.113.5')
    expect(normalizeIp('203.0.113.5:54321')).toBe('203.0.113.5')
  })

  it('collapses IPv6 addresses in the same /64 into one key and preserves ::1', () => {
    expect(normalizeIp('::1')).toBe('::1')
    expect(normalizeIp('[::1]:8443')).toBe('::1')
    const hostA = normalizeIp('2001:db8:abcd:0012:1111:2222:3333:4444')
    const hostB = normalizeIp('[2001:db8:abcd:12::9999]:443')
    expect(hostA).toBe('2001:db8:abcd:12::/64')
    expect(hostB).toBe(hostA)
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80:0:0:0::/64')
  })

  it('converts IPv4-mapped IPv6 addresses to IPv4', () => {
    expect(normalizeIp('::ffff:203.0.113.9')).toBe('203.0.113.9')
  })

  it('returns null for empty, invalid, or oversized values', () => {
    expect(normalizeIp('')).toBeNull()
    expect(normalizeIp('not-an-ip')).toBeNull()
    expect(normalizeIp('999.999.999.999')).toBeNull()
    expect(normalizeIp('1'.repeat(200))).toBeNull()
  })
})

describe('getClientIp & proxy hops', () => {
  it('prefers direct request.ip when populated', () => {
    const req = makeRequest('http://localhost/api/oauth/token', {
      ip: '198.51.100.7',
      headers: { 'x-forwarded-for': '203.0.113.1' },
    })
    expect(getClientIp(req)).toBe('198.51.100.7')
  })

  it('ignores spoofed left-side X-Forwarded-For entries with default 1 trusted hop', () => {
    const req = makeRequest('http://localhost/api/oauth/token', {
      headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.42' },
    })
    expect(getClientIp(req)).toBe('203.0.113.42')
  })

  it('selects the right hop when OAUTH_TRUSTED_PROXY_HOPS=2', () => {
    process.env.OAUTH_TRUSTED_PROXY_HOPS = '2'
    const req = makeRequest('http://localhost/api/oauth/token', {
      headers: { 'x-forwarded-for': '1.1.1.1, 198.51.100.25, 10.0.0.2' },
    })
    expect(getClientIp(req)).toBe('198.51.100.25')
  })

  it('falls back to "unknown" when X-Forwarded-For has fewer hops than OAUTH_TRUSTED_PROXY_HOPS', () => {
    process.env.OAUTH_TRUSTED_PROXY_HOPS = '2'
    const req = makeRequest('http://localhost/api/oauth/token', {
      headers: { 'x-forwarded-for': '203.0.113.42' },
    })
    expect(getClientIp(req)).toBe('unknown')
  })

  it('ignores proxy headers completely when OAUTH_TRUSTED_PROXY_HOPS=0', () => {
    process.env.OAUTH_TRUSTED_PROXY_HOPS = '0'
    const req = makeRequest('http://localhost/api/oauth/token', {
      headers: { 'x-forwarded-for': '203.0.113.42', 'x-real-ip': '203.0.113.42' },
    })
    expect(getClientIp(req)).toBe('unknown')
  })

  it('falls back to X-Real-IP when trusted hops is 1 and X-Forwarded-For is absent', () => {
    const req = makeRequest('http://localhost/api/oauth/token', {
      headers: { 'x-real-ip': '203.0.113.88' },
    })
    expect(getClientIp(req)).toBe('203.0.113.88')
  })

  it('falls back to "unknown" when no IP or proxy headers exist', () => {
    const req = makeRequest('http://localhost/api/oauth/token')
    expect(getClientIp(req)).toBe('unknown')
  })

  it('collapses IPv4-mapped IPv6 addresses in X-Forwarded-For to IPv4', () => {
    const req = makeRequest('http://localhost/api/oauth/token', {
      headers: { 'x-forwarded-for': '::ffff:203.0.113.9' },
    })
    expect(getClientIp(req)).toBe('203.0.113.9')
  })

  it('throws OAuthConfigError when OAUTH_TRUSTED_PROXY_HOPS is invalid', () => {
    process.env.OAUTH_TRUSTED_PROXY_HOPS = '99'
    const req = makeRequest('http://localhost/api/oauth/token')
    expect(() => getClientIp(req)).toThrow(OAuthConfigError)
  })
})

describe('OAUTH_EXCHANGE_RATE_LIMIT, boot validation & unknown IP warnings', () => {
  it('accepts valid OAUTH_EXCHANGE_RATE_LIMIT values ("50" and " 50 ") and defaults to 120', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(getRateLimitConfig('exchange').max).toBe(120)

      process.env.OAUTH_EXCHANGE_RATE_LIMIT = '50'
      expect(getRateLimitConfig('exchange').max).toBe(50)

      process.env.OAUTH_EXCHANGE_RATE_LIMIT = ' 50 '
      expect(getRateLimitConfig('exchange').max).toBe(50)

      process.env.OAUTH_EXCHANGE_RATE_LIMIT = '3'
      expect(consumeOAuthRateLimit('exchange', '203.0.113.1', 1000).allowed).toBe(true)
      expect(consumeOAuthRateLimit('exchange', '203.0.113.1', 1001).allowed).toBe(true)
      expect(consumeOAuthRateLimit('exchange', '203.0.113.1', 1002).allowed).toBe(true)
      expect(consumeOAuthRateLimit('exchange', '203.0.113.1', 1003).allowed).toBe(false)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('rejects invalid OAUTH_EXCHANGE_RATE_LIMIT values ("0", "abc", "-1", "5001") and validates at boot', () => {
    expect(() => validateOAuthRateLimitConfig()).not.toThrow()

    for (const bad of ['0', 'abc', '-1', '5001', '100001']) {
      process.env.OAUTH_EXCHANGE_RATE_LIMIT = bad
      expect(() => getRateLimitConfig('exchange')).toThrow(OAuthConfigError)
      expect(() => validateOAuthRateLimitConfig()).toThrow(OAuthConfigError)
    }

    delete process.env.OAUTH_EXCHANGE_RATE_LIMIT
    process.env.OAUTH_TRUSTED_PROXY_HOPS = '-1'
    expect(() => validateOAuthRateLimitConfig()).toThrow(OAuthConfigError)
  })

  it('warns per scope on "unknown" IP seen for user-facing scopes, and warns appropriately when blocked', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // Internal Docker exchange call with 'unknown' IP does NOT emit seen-warning
      process.env.OAUTH_EXCHANGE_RATE_LIMIT = '2'
      consumeOAuthRateLimit('exchange', 'unknown', 1_000)
      consumeOAuthRateLimit('exchange', 'unknown', 1_500)
      expect(warnSpy).not.toHaveBeenCalled()

      // When exchange hits its limit under 'unknown', blocked-warning mentions OAUTH_EXCHANGE_RATE_LIMIT (not proxy headers)
      const blockedExchange = consumeOAuthRateLimit('exchange', 'unknown', 1_800)
      expect(blockedExchange.allowed).toBe(false)
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy.mock.calls[0][0]).toContain('OAUTH_EXCHANGE_RATE_LIMIT')
      expect(warnSpy.mock.calls[0][0]).not.toContain('reverse-proxy headers')

      // Also warns when exchange hits its limit under a real IP (after the 60s warning cooldown)
      consumeOAuthRateLimit('exchange', '203.0.113.99', 62_000)
      consumeOAuthRateLimit('exchange', '203.0.113.99', 62_100)
      const blockedRealIpExchange = consumeOAuthRateLimit('exchange', '203.0.113.99', 62_200)
      expect(blockedRealIpExchange.allowed).toBe(false)
      expect(warnSpy).toHaveBeenCalledTimes(2)
      expect(warnSpy.mock.calls[1][0]).toContain('OAUTH_EXCHANGE_RATE_LIMIT')
      warnSpy.mockClear()

      // User-facing scope warns immediately on first 'unknown' hit
      consumeOAuthRateLimit('token', 'unknown', 2_000)
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy.mock.calls[0][0]).toContain("OAuth request received with 'unknown' client IP on scope 'token'")

      // Repeated call on the SAME scope within 60s is throttled
      consumeOAuthRateLimit('token', 'unknown', 10_000)
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // Different user-facing scope ('authorize') has its own cooldown and still warns
      consumeOAuthRateLimit('authorize', 'unknown', 10_000)
      expect(warnSpy).toHaveBeenCalledTimes(2)
      expect(warnSpy.mock.calls[1][0]).toContain("on scope 'authorize'")

      // After 60s, 'token' warns again
      consumeOAuthRateLimit('token', 'unknown', 62_001)
      expect(warnSpy).toHaveBeenCalledTimes(3)

      // Blocked warning on user-facing scope mentions reverse-proxy headers
      const authFailureMax = getRateLimitConfig('clientAuthFailure').max
      for (let i = 0; i < authFailureMax; i++) {
        consumeOAuthRateLimit('clientAuthFailure', 'unknown', 70_000 + i)
      }
      warnSpy.mockClear()
      const blockedUserScope = consumeOAuthRateLimit('clientAuthFailure', 'unknown', 70_500)
      expect(blockedUserScope.allowed).toBe(false)
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining("OAuth rate limit reached for 'unknown' client IP on scope 'clientAuthFailure'")
      )
    } finally {
      warnSpy.mockRestore()
    }
  })
})

describe('sliding-window rate limiting & LRU bucket eviction', () => {
  it('allows up to max requests, does not consume on peek, blocks with Retry-After, and slides forward', () => {
    const ip = '198.51.100.10'
    const max = getRateLimitConfig('token').max // 20

    // Peek before any consumption does not consume a slot
    expect(peekOAuthRateLimit('token', ip, 9_000)).toEqual({
      allowed: true,
      remaining: max,
      retryAfterSec: 0,
    })

    for (let i = 0; i < max; i++) {
      const res = consumeOAuthRateLimit('token', ip, 10_000 + i * 100)
      expect(res.allowed).toBe(true)
      expect(res.remaining).toBe(max - 1 - i)
    }

    // Peek reports locked out with Retry-After without mutating count
    const peeked = peekOAuthRateLimit('token', ip, 20_000)
    expect(peeked).toEqual({ allowed: false, remaining: 0, retryAfterSec: 50 })

    expect(() => enforceNotLockedOut('token', ip, 20_000)).toThrow(OAuthError)
    let caught: unknown
    try {
      enforceOAuthRateLimit('token', ip, 20_000)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(OAuthError)
    const oauthErr = caught as OAuthError
    expect(oauthErr.status).toBe(429)
    expect(oauthErr.error).toBe('temporarily_unavailable')
    expect(oauthErr.extraHeaders?.['Retry-After']).toBe('50')

    // Rejected requests must not be recorded or extend the retry window
    expect(consumeOAuthRateLimit('token', ip, 25_000)).toEqual({
      allowed: false,
      remaining: 0,
      retryAfterSec: 45,
    })

    // Once the oldest timestamp (10_000) slides out past 60_000ms (at 70_000ms), 1 slot opens
    const afterSlide = consumeOAuthRateLimit('token', ip, 70_000)
    expect(afterSlide.allowed).toBe(true)
    expect(afterSlide.remaining).toBe(0)
  })

  it('evicts oldest keys (LRU) when a scope reaches 10,000 entries while preserving active recent keys', () => {
    const max = getRateLimitConfig('clientAuthFailure').max // 10

    // Fill key-0 completely and touch it again later so it becomes recently used
    for (let j = 0; j < max; j++) {
      consumeOAuthRateLimit('clientAuthFailure', 'ip-0', 10_000)
    }
    // Fill ip-1 through ip-9999 (reaching MAX_RATE_LIMIT_BUCKETS = 10_000)
    for (let i = 1; i < MAX_RATE_LIMIT_BUCKETS; i++) {
      consumeOAuthRateLimit('clientAuthFailure', `ip-${i}`, 10_000)
    }

    // Touch ip-0 via peek so it moves to the most-recently-used end of the Map
    expect(peekOAuthRateLimit('clientAuthFailure', 'ip-0', 10_500).allowed).toBe(false)

    // Inserting a 10,001st distinct IP triggers eviction of the oldest ~10% (ip-1 .. ip-1000)
    consumeOAuthRateLimit('clientAuthFailure', 'ip-overflow', 10_500)

    // ip-0 was recently touched, so its lockout state is preserved
    expect(peekOAuthRateLimit('clientAuthFailure', 'ip-0', 10_500).allowed).toBe(false)

    // ip-1 was the oldest untouched key, so it was evicted and starts fresh with full remaining quota
    expect(peekOAuthRateLimit('clientAuthFailure', 'ip-1', 10_500)).toEqual({
      allowed: true,
      remaining: max,
      retryAfterSec: 0,
    })
  })
})

describe('OAuth token & revoke route rate-limit enforcement', () => {
  const secret = 'test-mcp-client-secret-1234567890'
  const secretHash = crypto.createHash('sha256').update(secret, 'utf8').digest('hex')

  beforeEach(() => {
    process.env.OAUTH_MCP_SERVER_CLIENT_SECRET_HASH = secretHash
  })

  it('keeps token and exchange buckets separate on POST /api/oauth/token', async () => {
    const ip = '203.0.113.55'
    const tokenMax = getRateLimitConfig('token').max
    for (let i = 0; i < tokenMax; i++) {
      consumeOAuthRateLimit('token', ip)
    }

    // Normal authorization_code grant is blocked with 429
    const blockedTokenRes = await tokenPost(
      makeRequest('http://localhost/api/oauth/token', {
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': ip,
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: 'kanvaro-claude-code',
        }).toString(),
      })
    )
    expect(blockedTokenRes.status).toBe(429)
    expect(blockedTokenRes.headers.get('Retry-After')).toBeTruthy()
    expect(blockedTokenRes.headers.get('Cache-Control')).toBe('no-store')

    // Token-exchange grant from the same IP still passes rate limiting (reaches exchange validation -> 400)
    const basic = Buffer.from(`kanvaro-mcp-server:${secret}`).toString('base64')
    const exchangeRes = await tokenPost(
      makeRequest('http://localhost/api/oauth/token', {
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': ip,
          authorization: `Basic ${basic}`,
        },
        body: new URLSearchParams({
          grant_type: TOKEN_EXCHANGE_GRANT,
        }).toString(),
      })
    )
    expect(exchangeRes.status).toBe(400)
  })

  it('returns 429 with Retry-After on POST /api/oauth/token when exchange limit is exceeded', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      process.env.OAUTH_EXCHANGE_RATE_LIMIT = '1'
      const ip = '203.0.113.66'
      const basic = Buffer.from(`kanvaro-mcp-server:${secret}`).toString('base64')

      const makeExchangeReq = () =>
        makeRequest('http://localhost/api/oauth/token', {
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': ip,
            authorization: `Basic ${basic}`,
          },
          body: new URLSearchParams({
            grant_type: TOKEN_EXCHANGE_GRANT,
          }).toString(),
        })

      const first = await tokenPost(makeExchangeReq())
      expect(first.status).toBe(400) // passed rate limit, reached exchange validation

      const second = await tokenPost(makeExchangeReq())
      expect(second.status).toBe(429)
      expect(second.headers.get('Retry-After')).toBeTruthy()
      expect(second.headers.get('Cache-Control')).toBe('no-store')
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('locks out an IP after 10 clientAuthFailure attempts, including concurrent bursts across readParams', async () => {
    const ip = '203.0.113.77'
    const badBasic = Buffer.from('kanvaro-mcp-server:wrong-secret').toString('base64')

    let releaseBody!: () => void
    const delayedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        releaseBody = () => {
          controller.enqueue(
            new TextEncoder().encode(
              new URLSearchParams({ grant_type: TOKEN_EXCHANGE_GRANT }).toString()
            )
          )
          controller.close()
        }
      },
    })

    const inflightPromise = tokenPost(
      makeRequest('http://localhost/api/oauth/token', {
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': ip,
          authorization: `Basic ${badBasic}`,
        },
        body: delayedStream,
      })
    )

    const failureMax = getRateLimitConfig('clientAuthFailure').max
    for (let i = 0; i < failureMax; i++) {
      const res = await revokePost(
        makeRequest('http://localhost/api/oauth/revoke', {
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'x-forwarded-for': ip,
            authorization: `Basic ${badBasic}`,
          },
          body: new URLSearchParams({ token: 'some-token' }).toString(),
        })
      )
      expect(res.status).toBe(401)
    }

    // 11th request is rejected pre-body with 429
    const preBodyBlocked = await revokePost(
      makeRequest('http://localhost/api/oauth/revoke', {
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'x-forwarded-for': ip,
          authorization: `Basic ${badBasic}`,
        },
        body: new URLSearchParams({ token: 'some-token' }).toString(),
      })
    )
    expect(preBodyBlocked.status).toBe(429)

    // Release the slow request's body: post-readParams enforceNotLockedOut catches it before authenticateClient
    releaseBody()
    const inflightRes = await inflightPromise
    expect(inflightRes.status).toBe(429)
  })
})
