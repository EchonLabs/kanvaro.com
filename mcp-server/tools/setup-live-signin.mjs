// Sets up Kanvaro's real sign-in (Cado's OAuth routes) and this MCP server to work together
// locally, for live tests and demos with Claude Code. DEVELOPMENT ONLY.
//
//   node tools/setup-live-signin.mjs <kanvaro folder> <secrets folder>
//   e.g. node tools/setup-live-signin.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets
//
// It:
//   1. creates, in <secrets folder> (outside any repository), Kanvaro's ES256 signing key and
//      this MCP server's client secret (only if they don't exist yet);
//   2. adds the sign-in settings to <kanvaro folder>/.env.local (OAUTH_ISSUER, MCP_SERVER_RESOURCE,
//      the Claude Code return address, the key file and the secret's SHA-256 hash), replacing
//      earlier values of those settings and keeping everything else;
//   3. writes this server's settings to mcp-server/.env (git-ignored).
// No secret is printed. Kanvaro on http://localhost:3000, this server on http://localhost:3100.
//
// For claude.ai in the browser (Anthropic's servers must reach both over public HTTPS), give the
// two tunnel addresses; claude.ai's return address is then allowed too:
//   node tools/setup-live-signin.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets \
//     --kanvaro-url https://<kanvaro tunnel> --mcp-url https://<mcp tunnel>
// Run it again without the two URLs to go back to local-only.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : undefined }
const publicUrl = (name, v) => {
  if (v === undefined) return undefined
  let u
  try { u = new URL(v) } catch { u = undefined }
  if (!u || u.protocol !== 'https:' || u.pathname !== '/' || u.search) {
    console.error(`${name} must be an https address with no path, e.g. https://example.trycloudflare.com`)
    process.exit(2)
  }
  return u.origin
}
const kanvaroUrl = publicUrl('--kanvaro-url', flag('--kanvaro-url'))
const mcpUrl = publicUrl('--mcp-url', flag('--mcp-url'))
if (!kanvaroUrl !== !mcpUrl) {
  console.error('Give both --kanvaro-url and --mcp-url, or neither.')
  process.exit(2)
}
const web = Boolean(kanvaroUrl)
const [kanvaroDir, secretsDir] = args.map(p => p && path.resolve(p))
if (!kanvaroDir || !secretsDir) {
  console.error('Usage: node tools/setup-live-signin.mjs <kanvaro folder> <secrets folder> [--kanvaro-url https://… --mcp-url https://…]')
  process.exit(2)
}
if (!fs.existsSync(path.join(kanvaroDir, 'package.json'))) {
  console.error(`Not a Kanvaro folder (no package.json): ${kanvaroDir}`)
  process.exit(2)
}
const mcpDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const slash = p => p.replace(/\\/g, '/')
fs.mkdirSync(secretsDir, { recursive: true })

// 1. Secrets (kept if present, so re-running doesn't sign everyone out).
const keyFile = path.join(secretsDir, 'oauth-signing-key.pem')
if (!fs.existsSync(keyFile)) {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 })
  console.log(`created the signing key        ${keyFile}`)
} else console.log(`kept the signing key           ${keyFile}`)
const secretFile = path.join(secretsDir, 'mcp-client-secret')
if (!fs.existsSync(secretFile)) {
  fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 })
  console.log(`created the MCP client secret  ${secretFile}`)
} else console.log(`kept the MCP client secret     ${secretFile}`)
const secretHash = crypto.createHash('sha256').update(fs.readFileSync(secretFile, 'utf8').trim()).digest('hex')

// 2. Kanvaro's sign-in settings.
const CLAUDE_WEB_CALLBACK = 'https://claude.ai/api/mcp/auth_callback'
const kanvaroPublic = kanvaroUrl ?? 'http://localhost:3000'
const mcpPublic = mcpUrl ?? 'http://localhost:3100'
const oauth = {
  OAUTH_ISSUER: kanvaroPublic,
  MCP_SERVER_RESOURCE: `${mcpPublic}/mcp`,
  OAUTH_CLAUDE_CODE_REDIRECT_URIS: ['http://localhost:33418/callback', ...(web ? [CLAUDE_WEB_CALLBACK] : [])].join(','),
  OAUTH_SIGNING_PRIVATE_KEY_FILE: slash(keyFile),
  OAUTH_MCP_SERVER_CLIENT_SECRET_HASH: secretHash,
}
const envLocal = path.join(kanvaroDir, '.env.local')
const kept = fs.existsSync(envLocal)
  ? fs.readFileSync(envLocal, 'utf8').split(/\r?\n/).filter(l => !Object.keys(oauth).some(k => l.startsWith(`${k}=`)) && l !== '# MCP sign-in (setup-live-signin.mjs)')
  : []
while (kept.length && kept.at(-1) === '') kept.pop()
fs.writeFileSync(envLocal, [...kept, '', '# MCP sign-in (setup-live-signin.mjs)', ...Object.entries(oauth).map(([k, v]) => `${k}=${v}`), ''].join('\n'))
console.log(`updated Kanvaro's settings      ${envLocal}`)
if (!kept.some(l => l.startsWith('JWT_SECRET='))) console.log('  note: .env.local has no JWT_SECRET yet: copy your usual Kanvaro .env.local first, then run this again')

// 3. This server's settings.
const mcpEnv = path.join(mcpDir, '.env')
fs.writeFileSync(mcpEnv, [
  '# Local live tests with Kanvaro\'s real sign-in (setup-live-signin.mjs). Never commit.',
  'NODE_ENV=development',
  'HOST=127.0.0.1',
  'PORT=3100',
  'LOG_LEVEL=info',
  `PUBLIC_BASE_URL=${mcpPublic}`,
  // Behind a tunnel, requests arrive from the tunnel program on this machine.
  `TRUST_PROXY=${web ? 'loopback' : 'false'}`,
  'KANVARO_API_BASE_URL=http://localhost:3000',
  `KANVARO_PUBLIC_URL=${kanvaroPublic}`,
  'KANVARO_CLIENT_ID=kanvaro-mcp-server',
  `KANVARO_CLIENT_SECRET_FILE=${slash(secretFile)}`,
  'MONGODB_URI=mongodb://localhost:27017',
  'MONGODB_DB=kanvaro_mcp_dev',
  '',
].join('\n'))
console.log(`wrote the MCP server's settings ${mcpEnv}`)
if (web) {
  console.log(`\nclaude.ai setup: Kanvaro ${kanvaroPublic}, MCP server ${mcpPublic}/mcp, claude.ai return address allowed.`)
  console.log(`In claude.ai add the connector ${mcpPublic}/mcp with OAuth client ID kanvaro-claude-code.`)
}
console.log('\nNext: (re)start Kanvaro (npm run dev in the Kanvaro folder), then this server (npm run dev in mcp-server).')
