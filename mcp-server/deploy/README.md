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

Kanvaro is built from a clean export of a branch (default `origin/feat/mcp-server`:
the sign-in plus all the API fixes). The MCP server runs exactly as in production: secrets
from files, HTTPS addresses, Kanvaro reached over the internal network. The local test data is
copied into the rehearsal's own database, so your local Kanvaro is never touched.

**Test data only.** While it runs, Kanvaro and the MCP server are reachable from the internet.
Stop it (`down`) when you're done.

## Needs

- Docker Desktop running, git, Node (in `mcp-server`: `npm ci` once).
- Your local Kanvaro's `config.json` in the repository root (organisation and setup state).
- Local MongoDB with the test data (`kanvaro2`, see [0.7 test instance](../docs/phase-0/0.7-test-instance.md))
  for the first copy. A different source: set `SOURCE_MONGODB_URI` (for example a restored QA copy).

## Commands (from `mcp-server`)

```powershell
node deploy/rehearsal.mjs up          # build, start, print the addresses and how to connect
node deploy/rehearsal.mjs status      # what runs, and the current addresses
node deploy/rehearsal.mjs copy-data   # replace the rehearsal's data with a fresh copy
node deploy/rehearsal.mjs down        # stop; data and secrets kept
node deploy/rehearsal.mjs reset       # stop and remove everything it made
```

`up` options: `--branch origin/<branch>` builds another Kanvaro branch (for example
a fix branch before it is merged); `--copy-data` copies the test data again
(it is copied automatically the first time). The first `up` builds both images (about 15–20
minutes); later ones reuse them and take a minute or two.

**The tunnel addresses change on every `up`.** Quick tunnels also die when the PC sleeps: keep it
awake while testing (Windows Settings → System → Power → Screen and sleep: Never, while plugged
in), and if it slept, run `up` again and reconnect.

## Testing with it, step by step

### 1. Start

1. Start Docker Desktop and wait until it says "Engine running".
2. Make sure local MongoDB is running (the first `up` copies the test data from it).
3. In a terminal:
   ```powershell
   cd D:\Kanvaro\kanvaro.com\mcp-server
   node deploy/rehearsal.mjs up
   ```
4. Wait for `Rehearsal running` and note the two addresses it prints:
   - **Kanvaro**: `https://<words>.trycloudflare.com` (open it: Kanvaro's login page)
   - **MCP server**: `https://<other words>.trycloudflare.com/mcp`

   It also prints every command below, already filled in with these addresses.

### 2. Test from an AI client

Step by step for each one, and what is known so far: [Testing from AI clients](../docs/guides/ai-clients.md)
(Claude Code, claude.ai, Claude Desktop, ChatGPT, Gemini, Antigravity).

### 3. Check the audit log

What the MCP server recorded (who, what, outcome; never values), newest first:

```powershell
mongosh "mongodb://localhost:27018/kanvaro_mcp" --eval "db.audit_log.find().sort({at:-1}).limit(20)"
```

`confirm_requested` then `confirmed` = a critical change confirmed in the form;
`confirm_unsupported` = the client said it can't show forms, so nothing changed;
`confirm_too_long` = the change was too large to show in one form, so nothing changed;
`confirm_declined` = the form was declined (without your answer: the client claimed forms but didn't
show this one); `refused` = stopped before anything changed.

### 4. Run the automated live tests

Every tool as all nine test users, one file at a time (about 25 minutes; keep the PC awake):

```powershell
$env:KANVARO_URL='https://<Kanvaro address>'; $env:MONGODB_URI='mongodb://localhost:27018/kanvaro'; node tools/run-live.mjs
```

Each file prints `pass` or `FAIL`; logs with each tool's role table are in `mcp-server\.live-logs`.
If it stops with "Kanvaro login returned no answer", the tunnels died (sleep): run `up` again,
then rerun from the file it names with the new Kanvaro address:
`node tools/run-live.mjs <file> …`.

Close that terminal afterwards, or clear the two settings
(`Remove-Item Env:KANVARO_URL, Env:MONGODB_URI`), so later local runs don't use the rehearsal.

### 5. Finish

1. Remove what a stopped test run left in the rehearsal's database, and end its sign-in sessions:
   ```powershell
   $env:MONGODB_URI='mongodb://localhost:27018/kanvaro'; node tools/clean-live-leftovers.mjs --yes --sessions; Remove-Item Env:MONGODB_URI
   ```
2. Disconnect: `claude mcp remove --scope user kanvaro-rehearsal`, remove the connector in
   claude.ai (this also removes it from Claude Desktop), delete the app in ChatGPT, remove the
   custom app in Gemini (Settings → Connected Apps), and remove `kanvaro-rehearsal` from Antigravity's `mcp_config.json`.
3. Stop the rehearsal (it's on the internet while it runs):
   ```powershell
   node deploy/rehearsal.mjs down     # keep it for next time
   node deploy/rehearsal.mjs reset    # or remove everything it made
   ```

### Testing another data set (for example QA)

Restore that data into a local MongoDB database first, then:

```powershell
$env:SOURCE_MONGODB_URI='mongodb://localhost:27017/<database>'; node deploy/rehearsal.mjs copy-data; Remove-Item Env:SOURCE_MONGODB_URI
```

`config.json` (organisation and setup state) must match that data. The test users and the
automated live tests need the 0.7 test data (`tools/.test-users.json`, `tools/.test-data.json`);
with other data, test by hand as that data's users. `copy-data` replaces everything in the
rehearsal's Kanvaro database.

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
| Secrets generated here | Secrets created on the VPS, readable only by the container's user (uid 1000), never copied around ([8.6 runbook](../docs/phase-8/8.6-runbook.md#start)) |
| Test data | Real data, backed up |

## If something goes wrong

| Symptom | Fix |
|---|---|
| "Docker is not running" | Start Docker Desktop |
| "No address from tunnel-…" | Cloudflare didn't hand out an address: `docker compose -f deploy/docker-compose.yml logs tunnel-kanvaro`, then `up` again |
| "Kanvaro sign-in did not come up" | `docker compose -f deploy/docker-compose.yml logs kanvaro` (a build or config.json problem) |
| "MCP server did not come up" | `docker compose -f deploy/docker-compose.yml logs mcp` (it names any missing or wrong setting) |
| Sign-in works, then claude.ai or Claude Code errors | The addresses changed (`up` again): reconnect with the new ones |
| Live tests stop: "Kanvaro login returned no answer" / `ENOTFOUND …trycloudflare.com` | The tunnels died (the PC slept): `up` again, rerun from that file with the new address |
| Cloudflare page "Tunnel not found" or 530 | Same: the tunnel is gone; `up` again |
| claude.ai: "Connecting to the server: 404" | The connector URL lacks `/mcp` |
| Port 27018 in use | Another rehearsal or MongoDB on it: `node deploy/rehearsal.mjs down`, or stop that MongoDB |
