// Runs the live tests (test/live/*.live.test.ts) one file at a time, each with its own log, against a
// local Kanvaro with the 0.7 test data. Before each file it checks that Kanvaro's login works and
// stops if it doesn't (the dev server has lost its database connection: restart it, then rerun
// from the file it stopped at). Works from PowerShell, CMD or Git Bash:
//
//   node tools/run-live.mjs                      # every live file; logs in .live-logs/
//   node tools/run-live.mjs tools-team tools-roles     # only these (a name or a path)
//
// Env: KANVARO_URL (default http://localhost:3000). Credentials come from the git-ignored
// tools/.test-users.json. The tests themselves refuse any database that is not local.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
process.chdir(root)
const BASE = (process.env.KANVARO_URL ?? 'http://localhost:3000').replace(/\/$/, '')
const OUT = '.live-logs'
fs.mkdirSync(OUT, { recursive: true })

const files = process.argv.slice(2).length
  ? process.argv.slice(2).map(a => `test/live/${path.basename(a).replace(/\.live\.test\.ts$/, '')}.live.test.ts`)
  : fs.readdirSync('test/live').filter(f => f.endsWith('.live.test.ts')).sort().map(f => `test/live/${f}`)
const missing = files.filter(f => !fs.existsSync(f))
if (missing.length) {
  console.error(`No such live test: ${missing.join(', ')}`)
  process.exit(2)
}

let creds
try {
  creds = JSON.parse(fs.readFileSync('tools/.test-users.json', 'utf8')).users.admin
} catch {
  console.error('No tools/.test-users.json: run the seed first (docs/phase-0/0.7-test-instance.md).')
  process.exit(2)
}

async function loginStatus() {
  try {
    const r = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: creds.email, password: creds.password }),
      signal: AbortSignal.timeout(30_000),
    })
    return String(r.status)
  } catch {
    return 'no answer'
  }
}

let failed = 0
for (const file of files) {
  const name = path.basename(file, '.live.test.ts')
  const login = await loginStatus()
  if (login !== '200') {
    console.log(`STOPPED before ${name}: Kanvaro login returned ${login} at ${BASE}. Restart Kanvaro, then rerun from this file.`)
    process.exit(3)
  }
  const run = spawnSync(process.execPath, ['scripts/vitest.mjs', 'run', '--silent=false', file], {
    env: { ...process.env, KANVARO_LIVE: '1', KANVARO_URL: BASE },
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  })
  const log = `${run.stdout ?? ''}${run.stderr ?? ''}`
  fs.writeFileSync(path.join(OUT, `${name}.log`), log)
  const ok = run.status === 0
  if (!ok) failed++
  const plain = log.replace(/\x1b\[[0-9;]*m/g, '')
  const tests = (plain.match(/^\s*Tests\s+.*$/m)?.[0] ?? '').trim()
  console.log(`${name}: ${ok ? 'pass' : 'FAIL'}  ${tests}`)
}
console.log(`done: ${files.length} files, ${failed} failed. Logs (with each tool's role table) in ${OUT}/`)
process.exit(failed ? 1 : 0)
