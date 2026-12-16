// Removes the local live-test setup made by docs/guides/live-signin-test.md, completely and safely,
// whatever state it is in (registered or not, folder present or already deleted):
//   1. the Kanvaro test copy (git worktree): unregistered from git and its folder deleted
//      (long Windows paths included), then stale git worktree records pruned;
//   2. the sign-in secrets folder;
//   3. mcp-server/.env (written by setup-live-signin.mjs);
//   4. test leftovers and every Claude sign-in session in the test database
//      (clean-live-leftovers.mjs --yes --sessions), when MongoDB is reachable.
// Stop Kanvaro and the MCP server (Ctrl+C) first. It never touches the repository itself, your
// config.json or .env.local, or the test users and data.
//
//   node tools/remove-live-setup.mjs <kanvaro test folder> <secrets folder>
//   e.g. node tools/remove-live-setup.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [liveDir, secretsDir] = process.argv.slice(2).map(p => p && path.resolve(p))
if (!liveDir || !secretsDir) {
  console.error('Usage: node tools/remove-live-setup.mjs <kanvaro test folder> <secrets folder>')
  process.exit(2)
}
const mcpDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.resolve(mcpDir, '..')
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()

// Refuse anything that is (or contains) the repository, or a drive root.
const holds = (dir, inner) => { const rel = path.relative(dir, inner); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) }
for (const dir of [liveDir, secretsDir]) {
  if (same(dir, path.parse(dir).root) || holds(dir, repo)) {
    console.error(`Refusing to remove ${dir}: it is a drive root or holds the repository.`)
    process.exit(2)
  }
}

const git = (...args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
const removeDir = dir => {
  if (!fs.existsSync(dir)) return 'not there'
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  return fs.existsSync(dir) ? 'COULD NOT REMOVE (is something still running from it?)' : 'removed'
}

// 1. The worktree.
const listed = git('worktree', 'list', '--porcelain').stdout
  .split(/\r?\n/).filter(l => l.startsWith('worktree ')).map(l => l.slice(9))
const registered = listed.some(w => same(w, liveDir))
if (registered && fs.existsSync(liveDir)) git('worktree', 'remove', '--force', liveDir)
console.log(`test copy ${liveDir}: ${removeDir(liveDir)}${registered ? ' (unregistered from git)' : ''}`)
git('worktree', 'prune')
console.log('git worktree records: pruned')

// 2. Secrets. 3. Settings.
console.log(`secrets ${secretsDir}: ${removeDir(secretsDir)}`)
const env = path.join(mcpDir, '.env')
console.log(`mcp-server/.env: ${fs.existsSync(env) ? (fs.rmSync(env), 'removed') : 'not there'}`)

// 4. The test database.
const clean = spawnSync(process.execPath, [path.join(mcpDir, 'tools', 'clean-live-leftovers.mjs'), '--yes', '--sessions'], { encoding: 'utf8', timeout: 30_000 })
console.log(clean.status === 0 ? `test database: ${clean.stdout.trim().split('\n')[0]}` : 'test database: not cleaned (is MongoDB running?)')

console.log('\nAlso, if you added it: claude mcp remove --scope user kanvaro-local')
