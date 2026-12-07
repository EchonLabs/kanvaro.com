# Live test with Kanvaro's real sign-in

Run Kanvaro with Cado's sign-in page and Bashith's API fixes, this MCP server, and Claude Code
together on one Windows machine, then test as real users. Everything is local; the test
database is the 0.7 one (`kanvaro2`). Commands are for PowerShell.

| What | Where | Port |
|---|---|---|
| Kanvaro, branch `origin/fix/mcp-api-routes-clean` (feat/mcp-server + #927 + Cado's sign-in + Bashith's newest fixes) | `C:\kanvaro-live` (a git worktree, on C: so its `node_modules` aren't on D:) | 3000 |
| MCP server, your branch | `D:\Kanvaro\kanvaro.com\mcp-server` | 3100 |
| Sign-in secrets (signing key, MCP client secret) | `C:\kanvaro-live-secrets` (outside every repository) | |
| MongoDB | local | 27017 |

To test only what is merged, use `origin/feat/mcp-server` instead of the fix branch in step 1.

## 1. Get Kanvaro's code

```powershell
cd D:\Kanvaro\kanvaro.com
git fetch origin
git worktree add C:\kanvaro-live origin/fix/mcp-api-routes-clean
```

## 2. Install Kanvaro and give it your local settings

```powershell
cd C:\kanvaro-live
npm ci
Copy-Item D:\Kanvaro\kanvaro.com\config.json C:\kanvaro-live\config.json
Copy-Item D:\Kanvaro\kanvaro.com\.env.local C:\kanvaro-live\.env.local
```

`config.json` points Kanvaro at the local test database. Never commit it from the worktree.

## 3. Set up the sign-in between Kanvaro and the MCP server

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/setup-live-signin.mjs C:\kanvaro-live C:\kanvaro-live-secrets
```

This creates the signing key and the MCP server's client secret (never printed), adds the
sign-in settings to Kanvaro's `.env.local`, and writes `mcp-server\.env`. Safe to run again.

## 4. Start Kanvaro (terminal 1, leave it running)

```powershell
cd C:\kanvaro-live
npm run dev
```

Check in a browser: <http://localhost:3000/.well-known/oauth-authorization-server> shows JSON
with `"issuer":"http://localhost:3000"`, and <http://localhost:3000> shows the login page.

## 5. Test users and data (only if missing)

The test users and projects ("MCP Test Alpha", "MCP Test Beta") are already in `kanvaro2`.
To recreate them (with Kanvaro running):

```powershell
cd D:\Kanvaro\kanvaro.com
node mcp-server/tools/seed-test-users.cjs
node mcp-server/tools/seed-test-data.mjs
```

Their emails and passwords are in `mcp-server\tools\.test-users.json`.

## 6. Start the MCP server (terminal 2, leave it running)

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
npm run dev
```

Check: <http://localhost:3100/ready> shows `{"status":"ready","checks":{"database":"ok","kanvaro":"ok"}}`.

## 7. Connect Claude Code (terminal 3)

Use Claude Code **in a terminal**: the VS Code extension can't show the confirmation form for
critical changes. Install the command once if `claude` isn't found:

```powershell
npm install -g @anthropic-ai/claude-code
```

Then (open a new terminal after installing):

```powershell
claude mcp add --scope user --transport http --client-id kanvaro-claude-code --callback-port 33418 kanvaro-local http://localhost:3100/mcp
claude
```

In Claude Code: type `/mcp`, choose `kanvaro-local`, then **Authenticate**. The browser opens
Kanvaro's login: sign in as a test user, approve the consent page, return to Claude Code.

**To switch user:** `/mcp` → kanvaro-local → **Clear authentication**, log out of Kanvaro in the
browser (or use a private window), then **Authenticate** again.

## 8. What to try

| Sign in as | Ask Claude | Expected |
|---|---|---|
| team_member | "List my Kanvaro projects" | MCP Test Alpha only |
| team_member | "Create a task 'Live test' in MCP Test Alpha, category development" | Created |
| team_member | "Delete the task 'Live test'" | Refused before any form (team members can't delete tasks) |
| viewer | "Create a task 'Viewer test' in MCP Test Alpha" | Refused if Bashith's fix "stop viewers creating work items" works (F35); before it, this was allowed |
| admin | "What's overdue in MCP Test Alpha?" | Overdue tasks (team overview) |
| admin | "Delete the task 'Live test'" | Confirmation form in the terminal; decline once (nothing changes), then confirm (deleted) |
| admin | "Approve all of my own time entries" | Refused: your own time is approved by someone else |
| team_member | "Create a task in MCP Test Beta" | Refused as not found: not their project |
| any | `/mcp` → Clear authentication, then ask anything | Asked to sign in again |

Everything is recorded in the audit log:

```powershell
mongosh "mongodb://localhost:27017/kanvaro_mcp_dev" --eval "db.audit_log.find().sort({at:-1}).limit(20)"
```

## 9. Run the automated live tests against it (optional)

With Kanvaro and the test data in place (the MCP server needn't run):

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/run-live.mjs
```

The tests check that each tool does what Kanvaro allows, so they follow Bashith's new rules.
The read baseline (`tools-roles`) may fail where his fixes change what a role can see: that is a
change to record, not an MCP bug.

## 10. Clean up

```powershell
# Ctrl+C in terminals 1 and 2, then:
claude mcp remove --scope user kanvaro-local
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/clean-live-leftovers.mjs --yes --sessions
cd D:\Kanvaro\kanvaro.com
git worktree remove --force C:\kanvaro-live
Remove-Item -Recurse -Force C:\kanvaro-live, C:\kanvaro-live-secrets -ErrorAction SilentlyContinue
Remove-Item D:\Kanvaro\kanvaro.com\mcp-server\.env
```

`clean-live-leftovers.mjs` removes what a live-test run left behind when it was stopped
partway (each test removes its own data only when it finishes), and with `--sessions` ends every
Claude sign-in session in the test Kanvaro. Without `--yes` it only shows what it would remove.
The second `Remove-Item` catches the empty `C:\kanvaro-live` folder that `git worktree remove`
can leave on Windows.

## If something goes wrong

| Symptom | Fix |
|---|---|
| `npm run dev`: port 3000 or 3100 in use | Something else runs there: stop it (`Get-NetTCPConnection -LocalPort 3000`) |
| Login returns 500 after a while | Kanvaro's dev server lost its database connection: Ctrl+C and `npm run dev` again |
| `/ready` shows `"kanvaro":"failed"` | Start Kanvaro first (step 4) |
| Sign-in page says the return address isn't allowed | Use `--callback-port 33418` exactly as in step 7 |
| Every call fails with "unavailable" right after sign-in | Kanvaro and the MCP server have different client secrets: run step 3 again, restart both |
| The confirmation form never appears | You are in the VS Code extension: use Claude Code in a terminal |
| Signed in as the wrong user | Clear authentication, log out of Kanvaro in the browser, sign in again |
