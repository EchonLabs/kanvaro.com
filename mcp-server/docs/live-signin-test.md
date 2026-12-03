# Live test with Kanvaro's real sign-in

Run Kanvaro with Cado's sign-in page and Bashith's API fixes, this MCP server, and Claude Code
together on one Windows machine, then test as real users. Everything is local; the test
database is the 0.7 one (`kanvaro2`). Commands are for PowerShell.

| What | Where | Port |
|---|---|---|
| Kanvaro, branch `origin/fix/mcp-api-routes-clean` (feat/mcp-server + #927 + Cado's sign-in + Bashith's newest fixes) | `D:\Kanvaro\kanvaro-live` (a git worktree next to your repo; about 1–2 GB with its packages and build cache) | 3000 |
| MCP server, your branch | `D:\Kanvaro\kanvaro.com\mcp-server` | 3100 |
| Sign-in secrets (signing key, MCP client secret) | `D:\Kanvaro\kanvaro-live-secrets` (outside every repository) | |
| MongoDB | local | 27017 |

To test only what is merged, use `origin/feat/mcp-server` instead of the fix branch in step 1.

## 1. Get Kanvaro's code

```powershell
cd D:\Kanvaro\kanvaro.com
git fetch origin
git worktree add D:\Kanvaro\kanvaro-live origin/fix/mcp-api-routes-clean
```

## 2. Install Kanvaro and give it your local settings

```powershell
cd D:\Kanvaro\kanvaro-live
npm ci
Copy-Item D:\Kanvaro\kanvaro.com\config.json D:\Kanvaro\kanvaro-live\config.json
Copy-Item D:\Kanvaro\kanvaro.com\.env.local D:\Kanvaro\kanvaro-live\.env.local
```

`config.json` points Kanvaro at the local test database. Never commit it from the worktree.

## 3. Set up the sign-in between Kanvaro and the MCP server

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/setup-live-signin.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets
```

This creates the signing key and the MCP server's client secret (never printed), adds the
sign-in settings to Kanvaro's `.env.local`, and writes `mcp-server\.env`. Safe to run again.

## 4. Start Kanvaro (terminal 1, leave it running)

```powershell
cd D:\Kanvaro\kanvaro-live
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
git worktree remove --force D:\Kanvaro\kanvaro-live
Remove-Item -Recurse -Force D:\Kanvaro\kanvaro-live, D:\Kanvaro\kanvaro-live-secrets -ErrorAction SilentlyContinue
Remove-Item D:\Kanvaro\kanvaro.com\mcp-server\.env
```

`clean-live-leftovers.mjs` removes what a live-test run left behind when it was stopped
partway (each test removes its own data only when it finishes), and with `--sessions` ends every
Claude sign-in session in the test Kanvaro. Without `--yes` it only shows what it would remove.
The second `Remove-Item` catches an empty `D:\Kanvaro\kanvaro-live` folder that `git worktree remove`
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

---

# Live test in Claude in the browser (claude.ai)

claude.ai's connectors run on Anthropic's servers, so they must reach both Kanvaro's sign-in and
the MCP server over **public HTTPS**. Until the server is deployed (8.5), two temporary
Cloudflare tunnels give your local Kanvaro and MCP server public `https://…trycloudflare.com`
addresses while they run.

**Safety first.** While the tunnels run, your local Kanvaro is reachable from the internet. Use
Bashith's branch (`origin/fix/mcp-api-routes-clean`: F32 and the other leaks fixed), only the
test data, and stop the tunnels as soon as you're done.

Do steps 1–2 and 5 of the Claude Code guide above first (Kanvaro code in `D:\Kanvaro\kanvaro-live` on the
fix branch, packages installed, your settings copied, test data present).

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

Each prints a line like `https://random-words.trycloudflare.com`. The first is Kanvaro's public
address, the second the MCP server's. They change every time the tunnels start.

## B3. Point the sign-in at those addresses

```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
node tools/setup-live-signin.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets --kanvaro-url https://<kanvaro address> --mcp-url https://<mcp address>
```

This also allows claude.ai's return address (`https://claude.ai/api/mcp/auth_callback`) in
Kanvaro's sign-in. Run it again with the new addresses whenever the tunnels restart.

## B4. Start Kanvaro and the MCP server (terminals 3 and 4)

```powershell
cd D:\Kanvaro\kanvaro-live
npm run dev
```
```powershell
cd D:\Kanvaro\kanvaro.com\mcp-server
npm run dev
```

Check in the browser:
- `https://<kanvaro address>/.well-known/oauth-authorization-server` shows JSON whose `issuer` is
  the Kanvaro address;
- `https://<mcp address>/.well-known/oauth-protected-resource` shows JSON naming the Kanvaro
  address as its authorization server.

## B5. Add the connector in claude.ai

1. claude.ai → **Settings → Connectors → Add custom connector**. (On a Team or Enterprise plan an
   owner may have to add or allow it.)
2. Name `Kanvaro (test)`, URL `https://<mcp address>/mcp`.
3. Under **Advanced settings**, OAuth Client ID `kanvaro-claude-code`; leave the secret empty.
4. **Add**, then **Connect**. Kanvaro's login opens: sign in as a test user
   (`mcp-server\tools\.test-users.json`), approve, and you return to claude.ai.
5. In a new chat, turn the connector on (the tools / connectors menu under the message box).

## B6. What to try

The same as step 8 above. The one new question: when you ask for a critical change ("Delete the
task 'Live test'"), does claude.ai show the confirmation form? If it doesn't, the change is
refused and nothing changes (as in the VS Code extension). The audit log shows which:

```powershell
mongosh "mongodb://localhost:27017/kanvaro_mcp_dev" --eval "db.audit_log.find().sort({at:-1}).limit(20)"
```

`confirm_requested` then `confirmed` = the form worked; `confirm_unsupported` = claude.ai can't
show forms; `confirm_declined` without your answer = it couldn't show this one.

## B7. Clean up (straight away)

1. In claude.ai, remove the connector (Settings → Connectors).
2. Ctrl+C in all four terminals (tunnels first).
3. Back to local-only settings and remove what the test left:
   ```powershell
   cd D:\Kanvaro\kanvaro.com\mcp-server
   node tools/setup-live-signin.mjs D:\Kanvaro\kanvaro-live D:\Kanvaro\kanvaro-live-secrets
   node tools/clean-live-leftovers.mjs --yes --sessions
   ```
4. Then step 10 of the Claude Code guide if you're done with the worktree.

| Symptom | Fix |
|---|---|
| claude.ai: "couldn't connect" before any login | The MCP tunnel or server is down, or the connector URL lacks `/mcp` |
| Kanvaro says the return address isn't allowed | Step B3 not run with the current addresses, or Kanvaro not restarted after it |
| Login works but claude.ai shows an error afterwards | Kanvaro's address changed (tunnel restarted): redo B3 and B4, reconnect |
| Every tool call fails with "unavailable" | The MCP server can't reach Kanvaro locally: check terminal 3 is running |
| No Advanced settings / client ID field | claude.ai then tries automatic client registration, which Kanvaro doesn't offer: tell me what you see |
