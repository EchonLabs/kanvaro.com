// Deployment rehearsal for the Kanvaro MCP server (task 8.5): runs Kanvaro, the MCP server,
// MongoDB and Redis in Docker, each app behind its own Cloudflare quick tunnel, like the VPS.
// See README.md in this folder. Needs Docker Desktop running and git.
//
//   node deploy/rehearsal.mjs up [--branch origin/<kanvaro branch>] [--copy-data]
//   node deploy/rehearsal.mjs status
//   node deploy/rehearsal.mjs copy-data        # (again) copy the local test data into the rehearsal
//   node deploy/rehearsal.mjs down             # stop everything, keep data and secrets
//   node deploy/rehearsal.mjs reset            # stop, delete its data, secrets and build files
//
// Everything sensitive is generated into deploy/.secrets and deploy/.env (git-ignored).
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MongoClient } from 'mongodb'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '..', '..')
const secrets = path.join(here, '.secrets')
const build = path.join(here, '.build', 'kanvaro')
const envFile = path.join(here, '.env')
const DEFAULT_BRANCH = 'origin/feat/mcp-server'
const SOURCE_URI = process.env.SOURCE_MONGODB_URI ?? 'mongodb://localhost:27017/kanvaro2'
const TARGET_URI = 'mongodb://localhost:27018/kanvaro'

const [command = 'help', ...rest] = process.argv.slice(2)
const opt = name => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined }
const has = name => rest.includes(name)
const say = m => console.log(m)
const fail = m => { console.error(`\n${m}`); process.exit(1) }

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: opts.cwd ?? here, encoding: 'utf8', stdio: opts.quiet ? 'pipe' : ['ignore', 'inherit', 'inherit'], shell: false })
  if (r.status !== 0 && !opts.allowFail) fail(`Failed: ${cmd} ${args.join(' ')}${r.stderr ? `\n${r.stderr.trim()}` : ''}`)
  return r
}
const compose = (args, opts) => run('docker', ['compose', ...args], opts)

function dockerRunning() {
  if (spawnSync('docker', ['info'], { encoding: 'utf8' }).status !== 0) fail('Docker is not running: start Docker Desktop, then try again.')
}

// --- Kanvaro source: a clean export of the branch (no node_modules, no local files) ---------
function exportKanvaro(branch) {
  run('git', ['fetch', '--quiet', 'origin'], { cwd: repo })
  const sha = run('git', ['rev-parse', branch], { cwd: repo, quiet: true }).stdout.trim()
  const stamp = path.join(build, '.commit')
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === sha) return say(`Kanvaro source: ${branch} (${sha.slice(0, 8)}), already exported`)
  fs.rmSync(build, { recursive: true, force: true })
  fs.mkdirSync(build, { recursive: true })
  const tar = path.join(here, '.build', 'kanvaro.tar')
  run('git', ['archive', '--format=tar', '-o', tar, sha], { cwd: repo })
  // Relative paths: Git's tar on Windows reads "D:" as a remote host name.
  run('tar', ['-xf', path.relative(build, tar).split(path.sep).join('/')], { cwd: build })
  fs.rmSync(tar)
  fs.writeFileSync(stamp, sha)
  say(`Kanvaro source: exported ${branch} (${sha.slice(0, 8)})`)
}

// --- Secrets, kept between runs so sign-ins and data stay valid -------------------------------
function ensureSecrets() {
  fs.mkdirSync(secrets, { recursive: true })
  const file = (name, make) => {
    const p = path.join(secrets, name)
    if (!fs.existsSync(p)) fs.writeFileSync(p, make(), { mode: 0o600 })
    return fs.readFileSync(p, 'utf8').trim()
  }
  file('oauth-signing-key.pem', () => crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }))
  const clientSecret = file('mcp-client-secret', () => crypto.randomBytes(32).toString('hex'))
  file('mcp-mongodb-uri', () => 'mongodb://mongodb:27017')
  const jwt = JSON.parse(file('jwt.json', () => JSON.stringify({ access: crypto.randomBytes(48).toString('hex'), refresh: crypto.randomBytes(48).toString('hex') })))
  // Kanvaro's config.json: your local one (organisation, setup state), pointed at the rehearsal database.
  const local = path.join(repo, 'config.json')
  if (!fs.existsSync(local)) fail(`No ${local}: Kanvaro needs your local config.json (setup state and organisation).`)
  const cfg = JSON.parse(fs.readFileSync(local, 'utf8'))
  cfg.database = { ...(cfg.database ?? {}), host: 'mongodb', port: 27017, database: 'kanvaro', username: '', password: '', authSource: 'admin', ssl: false, uri: 'mongodb://mongodb:27017/kanvaro' }
  fs.writeFileSync(path.join(secrets, 'kanvaro-config.json'), JSON.stringify(cfg, null, 2))
  return { clientSecretHash: crypto.createHash('sha256').update(clientSecret).digest('hex'), jwt }
}

// --- Tunnel addresses, read from the tunnels' own logs ---------------------------------------
async function tunnelUrl(service) {
  for (let i = 0; i < 45; i++) {
    const logs = compose(['logs', '--no-color', service], { quiet: true, allowFail: true }).stdout ?? ''
    // Not api.trycloudflare.com: that is Cloudflare's own service, named when a request fails.
    const all = (logs.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g) ?? []).filter(u => u !== 'https://api.trycloudflare.com')
    if (all.length) return all.at(-1)
    if (/failed to request quick Tunnel/.test(logs) && i >= 30) {
      fail(`Cloudflare is not handing out quick tunnels right now (${service}: "failed to request quick Tunnel"). Wait 15-30 minutes and run up again; check https://www.cloudflarestatus.com.`)
    }
    await new Promise(r => setTimeout(r, 2000))
  }
  fail(`No address from ${service} after 90 s: see "docker compose -f deploy/docker-compose.yml logs ${service}".`)
}

async function waitFor(url, label, ok) {
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10_000) })
      if (await ok(r)) return say(`  ${label}: up`)
    } catch { /* not yet */ }
    await new Promise(r => setTimeout(r, 5000))
  }
  fail(`${label} did not come up at ${url} within 7 minutes: see "docker compose -f deploy/docker-compose.yml logs".`)
}

// --- Test data: copy the local test database into the rehearsal's ---------------------------
async function copyData() {
  const src = await new MongoClient(SOURCE_URI, { serverSelectionTimeoutMS: 5000 }).connect().catch(() => fail(`Cannot reach the source database ${SOURCE_URI}.`))
  const dst = await new MongoClient(TARGET_URI, { serverSelectionTimeoutMS: 20_000 }).connect().catch(() => fail('Cannot reach the rehearsal database (localhost:27018): is it running?'))
  const from = src.db(), to = dst.db()
  await to.dropDatabase()
  let docs = 0
  for (const { name } of await from.listCollections({}, { nameOnly: true }).toArray()) {
    if (name.startsWith('system.')) continue
    const cursor = from.collection(name).find({})
    let batch = []
    for await (const d of cursor) {
      batch.push(d)
      if (batch.length === 1000) { await to.collection(name).insertMany(batch, { ordered: false }); docs += batch.length; batch = [] }
    }
    if (batch.length) { await to.collection(name).insertMany(batch, { ordered: false }); docs += batch.length }
    for (const ix of await from.collection(name).indexes()) {
      if (ix.name === '_id_') continue
      const { key, v: _v, ns: _ns, ...options } = ix
      await to.collection(name).createIndex(key, options).catch(() => undefined)
    }
  }
  await src.close(); await dst.close()
  say(`Test data: copied ${docs} documents from ${SOURCE_URI} into the rehearsal database`)
}

async function databaseEmpty() {
  const c = await new MongoClient(TARGET_URI, { serverSelectionTimeoutMS: 20_000 }).connect()
  const n = (await c.db().listCollections({}, { nameOnly: true }).toArray()).length
  await c.close()
  return n === 0
}

function summary(kanvaroUrl, mcpUrl) {
  say(`
Rehearsal running (TEST DATA ONLY — both apps are on the internet while it runs):
  Kanvaro      ${kanvaroUrl}
  MCP server   ${mcpUrl}/mcp

Claude Code (in a terminal):
  claude mcp add --scope user --transport http --client-id kanvaro-claude-code --callback-port 33418 kanvaro-rehearsal ${mcpUrl}/mcp
  claude    then /mcp -> kanvaro-rehearsal -> Authenticate

claude.ai: Settings -> Connectors -> Add custom connector
  URL ${mcpUrl}/mcp   Advanced settings -> OAuth Client ID: kanvaro-claude-code

Test users: mcp-server/tools/.test-users.json (same passwords as your local test data).
Live tests against it (PowerShell, from mcp-server):
  $env:KANVARO_URL='${kanvaroUrl}'; $env:MONGODB_URI='${TARGET_URI}'; node tools/run-live.mjs
Stop: node deploy/rehearsal.mjs down     Remove everything: node deploy/rehearsal.mjs reset`)
}

// --- Commands ---------------------------------------------------------------------------------
if (command === 'up') {
  dockerRunning()
  exportKanvaro(opt('--branch') ?? DEFAULT_BRANCH)
  const { clientSecretHash, jwt } = ensureSecrets()
  say('Starting the database, Redis and the two tunnels…')
  compose(['up', '-d', '--wait', 'mongodb', 'redis'])
  // Fresh tunnels every time: a quick tunnel dies when the PC sleeps, and a recreated container's
  // log holds only its new address (a restarted one still shows the old, dead address).
  compose(['up', '-d', '--force-recreate', 'tunnel-kanvaro', 'tunnel-mcp'])
  if (has('--copy-data') || await databaseEmpty()) await copyData()
  const kanvaroUrl = await tunnelUrl('tunnel-kanvaro')
  const mcpUrl = await tunnelUrl('tunnel-mcp')
  fs.writeFileSync(envFile, [
    '# Written by rehearsal.mjs. Never commit.',
    `KANVARO_URL=${kanvaroUrl}`,
    `MCP_URL=${mcpUrl}`,
    `JWT_SECRET=${jwt.access}`,
    `JWT_REFRESH_SECRET=${jwt.refresh}`,
    `MCP_CLIENT_SECRET_HASH=${clientSecretHash}`,
    '',
  ].join('\n'), { mode: 0o600 })
  say(`Tunnels: Kanvaro ${kanvaroUrl}, MCP ${mcpUrl}\nBuilding and starting Kanvaro and the MCP server (the first build takes several minutes)…`)
  compose(['up', '-d', '--build', 'kanvaro', 'mcp'])
  say('Waiting for both to answer through their tunnels…')
  await waitFor(`${kanvaroUrl}/.well-known/oauth-authorization-server`, 'Kanvaro sign-in', async r => r.ok && (await r.json()).issuer === kanvaroUrl)
  await waitFor(`${mcpUrl}/ready`, 'MCP server', async r => r.ok)
  summary(kanvaroUrl, mcpUrl)
} else if (command === 'status') {
  dockerRunning()
  compose(['ps'])
  if (fs.existsSync(envFile)) {
    const env = Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/).filter(l => l.includes('=') && !l.startsWith('#')).map(l => l.split(/=(.*)/s).slice(0, 2)))
    say(`\nKanvaro ${env.KANVARO_URL}\nMCP     ${env.MCP_URL}/mcp`)
  }
} else if (command === 'copy-data') {
  dockerRunning()
  await copyData()
} else if (command === 'down') {
  dockerRunning()
  compose(['down'])
  say('Stopped. Data and secrets kept; "up" starts it again (with new tunnel addresses).')
} else if (command === 'reset') {
  dockerRunning()
  compose(['down', '--volumes', '--rmi', 'local'], { allowFail: true })
  for (const p of [secrets, path.join(here, '.build'), envFile]) fs.rmSync(p, { recursive: true, force: true })
  say('Removed the rehearsal: containers, its database, built images, secrets and settings.')
} else {
  say(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(0, 11).join('\n'))
}
