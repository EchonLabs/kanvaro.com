# Live test with Kanvaro's real sign-in

> To test the way it will be deployed (everything in Docker, the server in production mode, behind
> HTTPS tunnels), use the [deployment rehearsal](../../deploy/README.md) instead: one command starts it
> all, and its README has the full test procedure. This guide runs everything with `npm run dev`.

Run Kanvaro (with its sign-in page and the security fixes) and this MCP server together on one
Windows machine, then use them as real test users from **Claude Code** (part A) or **Claude in the
browser, claude.ai** (part B). Everything runs locally against a test database. Commands are for
PowerShell.

**Paths.** The examples assume the repository at `D:\Kanvaro\kanvaro.com`, with the test copy of
Kanvaro and its secrets in folders next to it. If your repository lives elsewhere, replace
`D:\Kanvaro` with its parent folder throughout.

| What | Where | Port |
|---|---|---|
| Kanvaro, from the branch with the sign-in and the security fixes (see step A1) | `D:\Kanvaro\kanvaro-live`: a git worktree next to the repository, 1–2 GB with its packages and build cache | 3000 |
| MCP server | `D:\Kanvaro\kanvaro.com\mcp-server`, on `feat/mcp-server` (or a branch based on it) | 3100 |
| Sign-in secrets (Kanvaro's signing key, the MCP server's client secret) | `D:\Kanvaro\kanvaro-live-secrets`, outside every repository | |
| MongoDB | local; Kanvaro's test database `kanvaro2`, the MCP audit log `kanvaro_mcp_dev` | 27017 |

## Before you start

- **Node 24** (`.nvmrc`), **git**, and **MongoDB** running locally.
- A **working local Kanvaro setup**: the repository's `config.json` pointing at your local
  database and a `.env.local` (with `JWT_SECRET`). Step A2 copies both into the test copy.
- In `mcp-server`, packages installed (`npm ci`) once.
- **Never commit** `config.json` with local values, `.env`, `.env.local`, or anything in
  `mcp-server/tools/.test-*.json`: all are local only (the last two are git-ignored).

---

# Part A: Claude Code

## A1. Get Kanvaro's code

```powershell
cd D:\Kanvaro\kanvaro.com
git fetch origin
git worktree add D:\Kanvaro\kanvaro-live origin/feat/mcp-server
```

`feat/mcp-server` has Kanvaro's sign-in, this server and all of Bashith's API fixes (#927, #930).
To update an existing test copy later: `cd D:\Kanvaro\kanvaro-live`, `git fetch origin`, `git checkout --detach <branch>`, `npm ci`.

## A2. Install Kanvaro and copy your local settings into it

```powershell
cd D:\Kanvaro\kanvaro-live
npm ci
Copy-Item D:\Kanvaro\kanvaro.com\config.json D:\Kanvaro\kanvaro-live\config.json
Copy-Item D:\Kanvaro\kanvaro.com\.env.local D:\Kanvaro\kanvaro-live\.env.local
```

## A3. Set up the sign-in between Kanvaro and the MCP server

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/setup-live-signin.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets
```

It creates the signing key and the MCP server's client secret (never printed; kept if they
already exist), adds the sign-in settings to Kanvaro's `.env.local`, and writes `mcp-server\.env`.
Safe to run again. **Don't edit `mcp-server\.env` by hand**: this script writes it.

## A4. Start Kanvaro (terminal 1, leave it running)

```powershell
cd D:\Kanvaro\kanvaro-live
npm run dev
```

Check in a browser: <http://localhost:3000> shows the login page, and
<http://localhost:3000/.well-known/oauth-authorization-server> shows JSON with
`"issuer":"http://localhost:3000"`. A 404 there means a Kanvaro without the sign-in is running
(for example `npm run dev` in the main repository): stop it and start the one in `kanvaro-live`.

## A5. Test users and data

Create the nine test users (one per role) and the test projects "MCP Test Alpha" and "MCP Test
Beta". Skip this if `mcp-server\tools\.test-users.json` already exists and the projects are in
Kanvaro (re-running only resets the test passwords).

Needs: **Kanvaro running** (A4; the data seed goes through Kanvaro's API) and the **repository's
own packages installed** (`npm ci` in `D:\Kanvaro\kanvaro.com`: the user seed borrows `mongoose`
and `bcryptjs` from there). Otherwise you get `fetch failed … ECONNREFUSED` or
`Cannot find module 'mongoose'`.

```powershell
cd D:\Kanvaro\kanvaro.com
node mcp-server/tools/seed-test-users.cjs
node mcp-server/tools/seed-test-data.mjs
```

The users' emails and passwords are then in `mcp-server\tools\.test-users.json`. Both scripts
refuse a database that isn't local. Details: [0.7 test instance](../phase-0/0.7-test-instance.md).

## A6. Start the MCP server (terminal 2, leave it running)

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
npm run dev
```

It logs a `"listening"` line. Check: <http://localhost:3100/ready> shows
`{"status":"ready","checks":{"database":"ok","kanvaro":"ok"}}`. If it logs
`"cannot start: invalid configuration"`, run step A3.

## A7. Connect Claude Code (terminal 3)

Use Claude Code **in a terminal**: the VS Code extension can't show the confirmation form that
critical changes need. If `claude` isn't found, install it and open a new terminal:

```powershell
npm install -g @anthropic-ai/claude-code
```

Add the server (once; `claude mcp list` shows whether it's there) and start Claude Code:

```powershell
claude mcp add --scope user --transport http --client-id kanvaro-claude-code --callback-port 33418 kanvaro-local http://localhost:3100/mcp
claude
```

In Claude Code: `/mcp` → `kanvaro-local` → **Authenticate**. The browser opens Kanvaro's login:
sign in as a test user, approve the consent page, and return to Claude Code.

**To switch user:** `/mcp` → `kanvaro-local` → **Clear authentication**, log out of Kanvaro in the
browser (or use a private window), then **Authenticate** again.

## A8. What to try

| Sign in as | Ask Claude | Expected |
|---|---|---|
| team_member | "List my Kanvaro projects" | MCP Test Alpha only |
| team_member | "Create a task 'Live test' in MCP Test Alpha, category development" | Created |
| team_member | "Delete the task 'Live test'" | Refused before any form (team members can't delete tasks) |
| team_member | "Create a task in MCP Test Beta" | Refused as not found (not their project) |
| viewer | "Create a task 'Viewer test' in MCP Test Alpha" | Refused (viewers are read-only with the security fixes) |
| admin | "What's overdue in MCP Test Alpha?" | Overdue tasks (team overview) |
| admin | "Delete the task 'Live test'" | Confirmation form in the terminal: decline once (nothing changes), then confirm (deleted) |
| admin | "Approve all of my own time entries" | Refused: your own time is approved by someone else |
| any | `/mcp` → Clear authentication, then ask anything | Asked to sign in again |

Everything is recorded in the MCP audit log (who, what, outcome; never the values):

```powershell
mongosh "mongodb://localhost:27017/kanvaro_mcp_dev" --eval "db.audit_log.find().sort({at:-1}).limit(20)"
```

## A9. Automated live tests (optional)

With Kanvaro and the test data in place (the MCP server needn't run), this runs every tool as all
nine test users, one file at a time, with a log per file in `mcp-server\.live-logs`:

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/run-live.mjs
```

The tests check that each tool does exactly what Kanvaro allows, so they follow Kanvaro's rules
as they change. If a run is stopped partway (Ctrl+C), run the clean-up in A10.

## A10. Clean up

After each session:

```powershell
# Ctrl+C in terminals 1 and 2, then:
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/clean-live-leftovers.mjs --yes --sessions
```

`clean-live-leftovers.mjs` removes what a stopped test run left in the test database (only items
the tests name "MCP Test write …", "MCP Test set …" or "MCP Test day …"; never the seed data), and
with `--sessions` ends every Claude sign-in session in the test Kanvaro. Without `--yes` it only
shows what it would remove.

When you are done with live testing altogether (Kanvaro and the MCP server stopped first):

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/remove-live-setup.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets
claude mcp remove --scope user kanvaro-local
```

`remove-live-setup.mjs` removes the test copy of Kanvaro (unregisters the git worktree and deletes
its folder, long Windows paths included), the secrets folder and `mcp-server\.env`, prunes stale
git worktree records, and runs the database clean-up above. It works whatever state the setup is
in, and refuses any folder that holds the repository. **Don't delete `kanvaro-live` by hand**: git
keeps a record of the worktree, and the next `git worktree add` then fails with "missing but
already registered worktree" (fix: `git worktree prune`, or run this script).

## If something goes wrong

| Symptom | Fix |
|---|---|
| `git worktree add`: "missing but already registered worktree" | The test folder was deleted by hand: `git worktree prune`, then add it again |
| Seed: `Cannot find module 'mongoose'` | The repository's own packages are missing or broken: `npm ci` in `D:\Kanvaro\kanvaro.com` |
| `npm run dev`: port 3000 or 3100 in use | Something else runs there (`Get-NetTCPConnection -LocalPort 3000,3100 -State Listen`): stop it |
| `/.well-known/oauth-authorization-server` is 404 | A Kanvaro without the sign-in runs on 3000: start the one in `kanvaro-live` |
| MCP server: `"cannot start: invalid configuration"` | `mcp-server\.env` missing or empty: run step A3 |
| Login returns 500 after a while | Kanvaro's dev server lost its database connection: Ctrl+C and `npm run dev` again |
| `/ready` shows `"kanvaro":"failed"` | Start Kanvaro first (A4) |
| Sign-in page says the return address isn't allowed | Use `--callback-port 33418` exactly as in A7 |
| Every call fails with "unavailable" right after sign-in | Kanvaro and the MCP server have different client secrets: run A3 again, restart both |
| The confirmation form never appears | You are in the VS Code extension: use Claude Code in a terminal |
| Signed in as the wrong user | Clear authentication, log out of Kanvaro in the browser, sign in again |

---

# Part B: Claude in the browser (claude.ai)

claude.ai's connectors run on **Anthropic's servers**, so they must reach both Kanvaro's sign-in
and the MCP server over **public HTTPS**. Until the server is deployed, two temporary Cloudflare
tunnels give your local Kanvaro and MCP server public `https://…trycloudflare.com` addresses while
they run.

**Safety.** While the tunnels run, your local Kanvaro is reachable from the internet. Only expose
the Kanvaro from `kanvaro-live` (the branch with the security fixes, step A1), only with test
data, and stop the tunnels as soon as you're done. Never expose a Kanvaro started from the main
repository.

First do A1, A2 and A5 (test copy of Kanvaro, settings, test data). Don't start anything on ports
3000 or 3100 yet.

## B1. Install the tunnel program (once)

```powershell
winget install --id Cloudflare.cloudflared -e
```

Open a new terminal afterwards.

## B2. Start two tunnels (terminals 1 and 2, leave both running)

```powershell
cloudflared tunnel --url http://localhost:3000
```
```powershell
cloudflared tunnel --url http://localhost:3100
```

Each prints a box: "Your quick Tunnel has been created! Visit it at … `https://<random-words>.trycloudflare.com`".
Terminal 1's address (port 3000) is **Kanvaro's**; terminal 2's (port 3100) is the **MCP
server's**. Copy only the address (no `|`, nothing after `.com`). Opening them now shows a
Cloudflare 502 page: expected until B4. The addresses change every time a tunnel starts. Run
each tunnel once only.

## B3. Point the sign-in at those addresses

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/setup-live-signin.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets --kanvaro-url https://<Kanvaro address> --mcp-url https://<MCP address>
```

It ends with `claude.ai setup: Kanvaro https://…, MCP server https://…/mcp`, and also allows
claude.ai's return address (`https://claude.ai/api/mcp/auth_callback`) in Kanvaro's sign-in.
Run it again with the new addresses whenever a tunnel restarts.

## B4. Start Kanvaro and the MCP server (terminals 3 and 4)

```powershell
cd D:\Kanvaro\kanvaro-live
npm run dev
```
```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
npm run dev
```

If they were already running, restart both (Ctrl+C, `npm run dev`) so they read the new settings.

Check in the browser:
- `https://<Kanvaro address>` shows Kanvaro's login page;
- `https://<Kanvaro address>/.well-known/oauth-authorization-server` shows JSON whose `issuer` is
  the Kanvaro address;
- `https://<MCP address>/.well-known/oauth-protected-resource` shows JSON naming the Kanvaro
  address.

## B5. Add the connector in claude.ai

1. claude.ai → **Settings → Connectors → Add custom connector**. (On a Team or Enterprise plan an
   owner may have to add or allow it.)
2. Name: `Kanvaro (test)`. URL: **`https://<MCP address>/mcp`**. It must end with **`/mcp`**:
   without it claude.ai's check stops at "Connecting to the server: 404 Not found".
3. Under **Advanced settings**: OAuth Client ID `kanvaro-claude-code`; leave the secret empty.
4. **Add**, then **Connect**. Kanvaro's login opens: sign in as a test user
   (`mcp-server\tools\.test-users.json`), approve, and you return to claude.ai.
5. In a new chat, turn the connector on (the tools / connectors menu under the message box).

## B6. What to try

The same as A8. The one new question: when you ask for a critical change ("Delete the task 'Live
test'"), does claude.ai show the confirmation form? If it doesn't, the change is refused and
nothing changes (as in the VS Code extension). The audit log (command in A8) shows which:

| Audit `detail` | Means |
|---|---|
| `confirm_requested`, then `confirmed` | The form was shown and confirmed: works |
| `confirm_unsupported` | claude.ai declared it can't show forms |
| `confirm_requested`, then `confirm_declined` without your answer | claude.ai couldn't show this form |

## B7. Clean up (straight away)

1. In claude.ai, remove the connector (Settings → Connectors).
2. Ctrl+C in all four terminals, tunnels first.
3. Back to local-only settings, and remove what the test left:
   ```powershell
   cd D:\Kanvaro\kanvaro.com\mcp-server
   node tools/setup-live-signin.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets
   node tools/clean-live-leftovers.mjs --yes --sessions
   ```
4. When done with live testing altogether, the last block of A10.

| Symptom | Fix |
|---|---|
| claude.ai: "Connecting to the server: 404 Not found" | The connector URL lacks `/mcp` at the end |
| claude.ai: couldn't connect, or a Cloudflare 502 | The MCP tunnel or the MCP server isn't running, or the address changed |
| Kanvaro says the return address isn't allowed | B3 not run with the current addresses, or Kanvaro not restarted after it |
| Login works, then claude.ai shows an error | Kanvaro's tunnel address changed: redo B3 and B4, reconnect |
| Every tool call fails with "unavailable" | The MCP server can't reach Kanvaro on this machine: check Kanvaro is running |
| No Advanced settings / client ID field | claude.ai would try automatic client registration, which Kanvaro doesn't offer: report it to the MCP server maintainers |
