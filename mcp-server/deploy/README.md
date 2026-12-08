# Deployment rehearsal (Docker + Cloudflare tunnels)

Runs the whole stack in Docker on one machine, the way the Contabo VPS will (task 8.5):

```
               internet (HTTPS)
       ┌──────────────┴──────────────┐
 tunnel-kanvaro                 tunnel-mcp         Cloudflare quick tunnels (https://…trycloudflare.com)
       │                              │
   kanvaro :3000  ◄── internal ──  mcp :3100       Kanvaro's image, the MCP server's image (production mode)
       │                              │
     redis                        mongodb          Kanvaro's data (db "kanvaro") and the MCP audit log (db "kanvaro_mcp")
```

Kanvaro is built from a clean export of a branch (default `origin/fix/mcp-api-routes-clean`:
the sign-in plus the security fixes). The MCP server runs exactly as in production: secrets
from files, HTTPS addresses, Kanvaro reached over the internal network. The local test data is
copied into the rehearsal's own database, so your local Kanvaro is never touched.

**Test data only.** While it runs, Kanvaro and the MCP server are reachable from the internet.
Stop it (`down`) when you're done.

## Needs

- Docker Desktop running, git, Node (in `mcp-server`: `npm ci` once).
- Your local Kanvaro's `config.json` in the repository root (organisation and setup state).
- Local MongoDB with the test data (`kanvaro2`, see [0.7 test instance](../docs/phase-0/0.7-test-instance.md))
  for the first copy. A different source: set `SOURCE_MONGODB_URI` (for example a restored QA copy).

## Use (from `mcp-server`)

```powershell
node deploy/rehearsal.mjs up          # build, start, print the addresses and how to connect
node deploy/rehearsal.mjs status      # what runs, and the current addresses
node deploy/rehearsal.mjs down        # stop; data and secrets kept
node deploy/rehearsal.mjs reset       # stop and remove everything it made
```

`up` options: `--branch origin/<branch>` builds another Kanvaro branch (for example
`origin/feat/mcp-server` once the fixes are merged); `--copy-data` copies the test data again
(it is copied automatically the first time). The first `up` builds both images and takes several
minutes; later ones are quick.

`up` prints the Kanvaro and MCP addresses, the `claude mcp add` command for Claude Code, the
claude.ai connector settings, and the command to run the live tests against the rehearsal.
**The tunnel addresses change on every `up`**: reconnect Claude Code / claude.ai with the new
ones (`claude mcp remove --scope user kanvaro-rehearsal`, then the new `add`).

## What it creates (all git-ignored)

| Path | Holds |
|---|---|
| `deploy/.secrets/` | Kanvaro's signing key, the MCP client secret, JWT secrets, the database address, Kanvaro's `config.json` for the rehearsal |
| `deploy/.env` | The current tunnel addresses and the values Compose passes in |
| `deploy/.build/` | The exported Kanvaro source |
| Docker | Containers and network `kanvaro-rehearsal`, volume `kanvaro-rehearsal_mongodb_data`, images `kanvaro-rehearsal-kanvaro` and `kanvaro-mcp-server` |

`reset` removes all of it. MongoDB is published on `localhost:27018` (this machine only) for the
data copy, live tests and `mongosh`.

## Differences from the real VPS

| Rehearsal | VPS |
|---|---|
| Quick tunnels: random addresses, new on every start, no account | A named tunnel or a reverse proxy with fixed addresses (`kanvaro.<domain>`, `mcp.<domain>`) and real certificates |
| One MongoDB, no passwords | MongoDB with users: the MCP server's user limited to `kanvaro_mcp` (see the MCP README) |
| Secrets generated here | Secrets created on the VPS, readable only by root, never copied around |
| Test data | Real data, backed up |

## If something goes wrong

| Symptom | Fix |
|---|---|
| "Docker is not running" | Start Docker Desktop |
| "No address from tunnel-…" | Cloudflare didn't hand out an address: `docker compose -f deploy/docker-compose.yml logs tunnel-kanvaro`, then `up` again |
| "Kanvaro sign-in did not come up" | `docker compose -f deploy/docker-compose.yml logs kanvaro` (a build or config.json problem) |
| "MCP server did not come up" | `docker compose -f deploy/docker-compose.yml logs mcp` (it names any missing or wrong setting) |
| Sign-in works, then claude.ai or Claude Code errors | The addresses changed (`up` again): reconnect with the new ones |
