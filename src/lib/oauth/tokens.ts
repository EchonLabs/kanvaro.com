import crypto from 'node:crypto'
import fs from 'node:fs'
import jwt, { JwtPayload } from 'jsonwebtoken'
import {
  ACCESS_TOKEN_TTL,
  OAuthConfigError,
  SCOPE,
  getIssuer,
  getMcpResource,
} from './config'

export function base64url(buf: Buffer): string {
  return buf.toString('base64url')
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex')
}

export function randomToken(): string {
  return base64url(crypto.randomBytes(32))
}

export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0 || a.length % 2 !== 0) {
    return false
  }
  if (!/^[0-9a-fA-F]+$/.test(a) || !/^[0-9a-fA-F]+$/.test(b)) {
    return false
  }
  const bufA = Buffer.from(a.toLowerCase(), 'hex')
  const bufB = Buffer.from(b.toLowerCase(), 'hex')
  if (bufA.length !== bufB.length) {
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) {
    return false
  }
  if (!/^[A-Za-z0-9\-_]{43,128}$/.test(challenge)) {
    return false
  }
  const computed = base64url(crypto.createHash('sha256').update(verifier, 'ascii').digest())
  const bufComputed = Buffer.from(computed, 'utf8')
  const bufChallenge = Buffer.from(challenge, 'utf8')
  if (bufComputed.length !== bufChallenge.length) {
    return false
  }
  return crypto.timingSafeEqual(bufComputed, bufChallenge)
}

export interface PublicJwk {
  kty: string
  crv: string
  x: string
  y: string
  kid: string
  use: 'sig'
  alg: 'ES256'
}

export interface McpAccessTokenPayload extends JwtPayload {
  sub: string
  client_id: string
  scope: string
  sid?: string
  jti: string
  iss: string
  aud: string
  exp: number
  iat: number
}

type KeySourceMeta =
  | {
      kind: 'file'
      filePath: string
      mtimeMs: number
      ctimeMs: number
      ino: number
      size: number
    }
  | {
      kind: 'inline'
      rawEnv: string
    }

interface CachedVerificationKey {
  source: KeySourceMeta
  publicKey: crypto.KeyObject
  publicJwk: PublicJwk
  kid: string
}

interface CachedSigningKey extends CachedVerificationKey {
  privateKey: crypto.KeyObject
}

let cachedKey: CachedSigningKey | null = null
let cachedPreviousKey: CachedVerificationKey | null = null
let warnedMissingPreviousKeyPath: string | null = null

function isSameFileSource(
  source: KeySourceMeta,
  filePath: string,
  stat: fs.Stats
): boolean {
  return (
    source.kind === 'file' &&
    source.filePath === filePath &&
    source.mtimeMs === stat.mtimeMs &&
    source.ctimeMs === stat.ctimeMs &&
    source.ino === stat.ino &&
    source.size === stat.size
  )
}

function buildPublicJwk(
  publicKey: crypto.KeyObject,
  invalidMessage = 'OAuth signing key invalid'
): { publicJwk: PublicJwk; kid: string } {
  if (
    publicKey.asymmetricKeyType !== 'ec' ||
    publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
  ) {
    throw new OAuthConfigError(invalidMessage)
  }

  const jwk = publicKey.export({ format: 'jwk' }) as {
    kty?: string
    crv?: string
    x?: string
    y?: string
  }

  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) {
    throw new OAuthConfigError(invalidMessage)
  }

  // RFC 7638 JWK thumbprint for EC key: keys in exact lexicographical order with no whitespace
  const thumbprintInput = `{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`
  const kid = base64url(crypto.createHash('sha256').update(thumbprintInput, 'utf8').digest())

  const publicJwk: PublicJwk = {
    kty: 'EC',
    crv: 'P-256',
    x: jwk.x,
    y: jwk.y,
    kid,
    use: 'sig',
    alg: 'ES256',
  }

  return { publicJwk, kid }
}

function parseSigningKey(rawPem: string, source: KeySourceMeta): CachedSigningKey {
  let privateKey: crypto.KeyObject
  try {
    privateKey = crypto.createPrivateKey(rawPem)
  } catch {
    throw new OAuthConfigError('OAuth signing key invalid')
  }

  if (
    privateKey.asymmetricKeyType !== 'ec' ||
    privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
  ) {
    throw new OAuthConfigError('OAuth signing key invalid')
  }

  const publicKey = crypto.createPublicKey(privateKey)
  const { publicJwk, kid } = buildPublicJwk(publicKey, 'OAuth signing key invalid')

  return { source, privateKey, publicKey, publicJwk, kid }
}

function parseVerificationKey(rawPem: string, source: KeySourceMeta): CachedVerificationKey {
  let publicKey: crypto.KeyObject
  try {
    publicKey = crypto.createPublicKey(rawPem)
  } catch {
    throw new OAuthConfigError('OAuth previous signing key invalid')
  }

  const { publicJwk, kid } = buildPublicJwk(publicKey, 'OAuth previous signing key invalid')
  return { source, publicKey, publicJwk, kid }
}

export function getSigningKey(): CachedSigningKey {
  const filePath = process.env.OAUTH_SIGNING_PRIVATE_KEY_FILE?.trim()
  if (filePath) {
    try {
      const stat = fs.statSync(filePath)
      if (cachedKey && isSameFileSource(cachedKey.source, filePath, stat)) {
        return cachedKey
      }
      const rawPem = fs.readFileSync(filePath, 'utf8')
      cachedKey = parseSigningKey(rawPem, {
        kind: 'file',
        filePath,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        ino: stat.ino,
        size: stat.size,
      })
      return cachedKey
    } catch {
      if (
        cachedKey?.source.kind === 'file' &&
        cachedKey.source.filePath === filePath
      ) {
        console.warn(
          'OAuth signing key file temporarily unreadable or invalid during rotation; using cached key'
        )
        return cachedKey
      }
      throw new OAuthConfigError('OAuth signing key invalid')
    }
  }

  const inlinePem = process.env.OAUTH_SIGNING_PRIVATE_KEY?.trim()
  if (inlinePem) {
    if (
      cachedKey?.source.kind === 'inline' &&
      cachedKey.source.rawEnv === inlinePem
    ) {
      return cachedKey
    }

    cachedKey = parseSigningKey(inlinePem.replace(/\\n/g, '\n'), {
      kind: 'inline',
      rawEnv: inlinePem,
    })
    return cachedKey
  }

  throw new OAuthConfigError('OAuth signing key is not configured')
}

export function getPreviousVerificationKey(): CachedVerificationKey | null {
  const rawFilePath =
    process.env.OAUTH_PREVIOUS_SIGNING_KEY_FILE ||
    process.env.OAUTH_SIGNING_PREVIOUS_KEY_FILE
  const filePath = rawFilePath?.trim()

  if (filePath) {
    try {
      const stat = fs.statSync(filePath)
      if (cachedPreviousKey && isSameFileSource(cachedPreviousKey.source, filePath, stat)) {
        return cachedPreviousKey
      }
      const rawPem = fs.readFileSync(filePath, 'utf8')
      warnedMissingPreviousKeyPath = null
      cachedPreviousKey = parseVerificationKey(rawPem, {
        kind: 'file',
        filePath,
        mtimeMs: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
        ino: stat.ino,
        size: stat.size,
      })
      return cachedPreviousKey
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') {
        if (warnedMissingPreviousKeyPath !== filePath) {
          warnedMissingPreviousKeyPath = filePath
          console.warn(
            'OAuth previous signing key file not found; proceeding with primary signing key only'
          )
        }
      } else {
        console.warn(
          'OAuth previous signing key file empty, unreadable, or invalid; proceeding with primary signing key only'
        )
      }
      cachedPreviousKey = null
      return null
    }
  }

  const rawInline =
    process.env.OAUTH_PREVIOUS_SIGNING_KEY ||
    process.env.OAUTH_SIGNING_PREVIOUS_KEY
  const inlinePem = rawInline?.trim()

  if (inlinePem) {
    if (
      cachedPreviousKey?.source.kind === 'inline' &&
      cachedPreviousKey.source.rawEnv === inlinePem
    ) {
      return cachedPreviousKey
    }

    cachedPreviousKey = parseVerificationKey(inlinePem.replace(/\\n/g, '\n'), {
      kind: 'inline',
      rawEnv: inlinePem,
    })
    return cachedPreviousKey
  }

  cachedPreviousKey = null
  return null
}

export function getPublicJwks(): { keys: PublicJwk[] } {
  const primary = getSigningKey()
  const previous = getPreviousVerificationKey()
  if (previous && previous.kid !== primary.kid) {
    return { keys: [primary.publicJwk, previous.publicJwk] }
  }
  return { keys: [primary.publicJwk] }
}

export function signMcpAccessToken(params: {
  userId: string
  clientId: string
  resource: string
  familyId: string
}): { token: string; expiresIn: number } {
  const { privateKey, kid } = getSigningKey()
  const issuer = getIssuer()

  const token = jwt.sign(
    {
      sub: params.userId,
      client_id: params.clientId,
      scope: SCOPE,
      sid: params.familyId,
    },
    privateKey,
    {
      algorithm: 'ES256',
      keyid: kid,
      header: {
        alg: 'ES256',
        typ: 'at+jwt',
        kid,
      },
      issuer,
      audience: params.resource,
      expiresIn: ACCESS_TOKEN_TTL,
      jwtid: crypto.randomUUID(),
    }
  )

  return { token, expiresIn: ACCESS_TOKEN_TTL }
}

export function verifyMcpAccessToken(
  token: string,
  options?: { ignoreExpiration?: boolean }
): McpAccessTokenPayload {
  const primary = getSigningKey()
  const previous = getPreviousVerificationKey()
  const issuer = getIssuer()
  const resource = getMcpResource()

  const decoded = jwt.decode(token, { complete: true })
  if (!decoded || typeof decoded !== 'object' || !decoded.header) {
    throw new Error('Invalid token header')
  }

  if (decoded.header.typ !== 'at+jwt') {
    throw new Error('Invalid token typ')
  }

  let verificationKey: crypto.KeyObject | null = null
  if (decoded.header.kid === primary.kid) {
    verificationKey = primary.publicKey
  } else if (previous && decoded.header.kid === previous.kid) {
    verificationKey = previous.publicKey
  }

  if (!verificationKey) {
    throw new Error('Invalid token kid')
  }

  const verified = jwt.verify(token, verificationKey, {
    algorithms: ['ES256'],
    issuer,
    audience: resource,
    clockTolerance: 30,
    ignoreExpiration: options?.ignoreExpiration ?? false,
  })

  if (!verified || typeof verified !== 'object') {
    throw new Error('Invalid token payload')
  }

  return verified as McpAccessTokenPayload
}
