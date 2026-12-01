/**
 * The OAuth server (feat/mcp-server) shipped its own JWT secret helper that
 * fell back to 'your-secret-key'. It must use the strict helper instead
 * (decision record F0), so OAuth access tokens can never be signed with a
 * public placeholder in production.
 */
const env = process.env as Record<string, string | undefined>
const KEYS = ['NODE_ENV', 'JWT_SECRET', 'JWT_REFRESH_SECRET', 'REFRESH_TOKEN_SECRET'] as const
const saved = Object.fromEntries(KEYS.map((k) => [k, env[k]]))

function load(vars: Partial<Record<(typeof KEYS)[number], string>>) {
  jest.resetModules()
  for (const k of KEYS) delete env[k]
  Object.assign(env, vars)
  return require('../oauth/config') as typeof import('../oauth/config')
}

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete env[k]
    else env[k] = saved[k]
  }
})

describe('OAuth uses the strict JWT secret helper', () => {
  it('re-exports the functions from lib/auth/jwt-secrets', () => {
    const oauth = load({})
    const strict = require('../auth/jwt-secrets') as typeof import('../auth/jwt-secrets')
    expect(oauth.getJwtSecret).toBe(strict.getJwtSecret)
    expect(oauth.getJwtRefreshSecret).toBe(strict.getJwtRefreshSecret)
  })

  it('refuses a placeholder access secret in production', () => {
    const oauth = load({ NODE_ENV: 'production', JWT_SECRET: 'your-secret-key' })
    expect(() => oauth.getJwtSecret()).toThrow(/placeholder/)
  })

  it('refuses a missing access secret in production', () => {
    const oauth = load({ NODE_ENV: 'production' })
    expect(() => oauth.getJwtSecret()).toThrow(/not set/)
  })
})
