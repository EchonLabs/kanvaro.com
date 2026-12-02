// Sets up Kanvaro's real sign-in (Cado's OAuth routes) and this MCP server to work together
// locally, for live tests and demos with Claude Code. DEVELOPMENT ONLY.
//
//   node tools/setup-live-signin.mjs <kanvaro folder> <secrets folder>
//   e.g. node tools/setup-live-signin.mjs C:\kanvaro-live C:\kanvaro-live-secrets
//
// It:
//   1. creates, in <secrets folder> (outside any repository), Kanvaro's ES256 signing key and
//      this MCP server's client secret (only if they don't exist yet);
//   2. adds the sign-in settings to <kanvaro folder>/.env.local (OAUTH_ISSUER, MCP_SERVER_RESOURCE,
//      the Claude Code return address, the key file and the secret's SHA-256 hash), replacing
//      earlier values of those settings and keeping everything else;
//   3. writes this server's settings to mcp-server/.env (git-ignored).
// No secret is printed. Kanvaro on http://localhost:3000, this server on http://localhost:3100.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [kanvaroDir, secretsDir] = process.argv.slice(2).map(p => p && path.resolve(p))
if (!kanvaroDir || !secretsDir) {
  console.error('Usage: node tools/setup-live-signin.mjs <kanvaro folder> <secrets folder>')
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
const oauth = {
  OAUTH_ISSUER: 'http://localhost:3000',
  MCP_SERVER_RESOURCE: 'http://localhost:3100/mcp',
  OAUTH_CLAUDE_CODE_REDIRECT_URIS: 'http://localhost:33418/callback',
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
  'PUBLIC_BASE_URL=http://localhost:3100',
  'KANVARO_API_BASE_URL=http://localhost:3000',
  'KANVARO_PUBLIC_URL=http://localhost:3000',
  'KANVARO_CLIENT_ID=kanvaro-mcp-server',
  `KANVARO_CLIENT_SECRET_FILE=${slash(secretFile)}`,
  'MONGODB_URI=mongodb://localhost:27017',
  'MONGODB_DB=kanvaro_mcp_dev',
  '',
].join('\n'))
console.log(`wrote the MCP server's settings ${mcpEnv}`)
console.log('\nNext: start Kanvaro (npm run dev in the Kanvaro folder), then this server (npm run dev in mcp-server).')
