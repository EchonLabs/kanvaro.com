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

### 2. Test from Claude Code (in a terminal, not the VS Code extension)

1. Connect (first remove an entry left from an earlier run, if any):
   ```powershell
   claude mcp remove --scope user kanvaro-rehearsal
   claude mcp add --scope user --transport http --client-id kanvaro-claude-code --callback-port 33418 kanvaro-rehearsal https://<MCP address>/mcp
   claude
   ```
2. In Claude Code: `/mcp` → `kanvaro-rehearsal` → **Authenticate**. The browser opens Kanvaro's
   login at the Kanvaro address: sign in as a test user (`mcp-server\tools\.test-users.json`),
   approve, return to Claude Code.
3. Try the table in [the live test guide, A8](../docs/live-signin-test.md#a8-what-to-try):
   reads, a write, refusals per role, a delete with the confirmation form (decline once, then
   confirm), approving your own time (refused).
4. To switch user: `/mcp` → `kanvaro-rehearsal` → **Clear authentication**, log out of Kanvaro in
   the browser (or a private window), **Authenticate** again.

### 3. Test from claude.ai (browser)

1. Settings → Connectors → **Add custom connector**: URL `https://<MCP address>/mcp` (it must end
   with `/mcp`), Advanced settings → OAuth Client ID `kanvaro-claude-code`, secret empty.
2. **Connect**, sign in at Kanvaro as a test user, approve.
3. In a new chat, turn the connector on and try the same table. Note whether a critical change
   shows a confirmation form (the audit log in step 5 says which).

### 3a. Test from Claude Desktop (Windows or Mac app)

Claude Desktop uses the same connectors as claude.ai (they belong to your Claude account), and
signs in through claude.ai's callback address, which Kanvaro already allows. The free plan allows
one custom connector.

1. If you added the connector in claude.ai (step 3) with the **current** MCP address, it is
   already there: Claude Desktop → Settings → Connectors shows it. Otherwise add it there:
   **Add custom connector**, URL `https://<MCP address>/mcp`, Advanced settings → OAuth Client ID
   `kanvaro-claude-code`, secret empty.
2. **Connect**: the browser opens Kanvaro's sign-in. Sign in as a test user and approve; the app
   picks the connection up.
3. In a new chat, turn the connector on (the tools button under the message box) and try the same
   table. Whether Claude Desktop shows the confirmation form for critical changes is not yet
   known: check the audit log (step 5) after a delete.

After `up` gives new addresses, edit the connector's URL or remove and re-add it.

### 3b. Test from ChatGPT (browser)

Needs a **ChatGPT Business or Enterprise/Edu** account, as a workspace admin or owner (or a member
an Enterprise admin allowed). Free, Go, Plus and Pro can't add custom MCP servers.

1. ChatGPT on the web: open https://chatgpt.com/plugins → **+** → **Add custom MCP server**.
2. Name `Kanvaro rehearsal`; Server URL `https://<MCP address>/mcp`; authentication **OAuth**,
   client ID `kanvaro-claude-code`, secret empty. ChatGPT shows the callback address it will use:
   it must be `https://chatgpt.com/connector_platform_oauth_redirect` (the only ChatGPT address
   Kanvaro allows here). Accept the risk warning → **Create as a plugin**.
3. Sign in at Kanvaro as a test user, approve, and try the same table in a chat with the app on.
   ChatGPT asks its own confirmation before writes. Whether it shows the MCP confirmation form for
   critical changes is unknown: check the audit log (step 5).

Test only: ChatGPT shares Claude Code's client ID here. In production it gets its own.

### 3c. Test from Gemini (browser, free)

Needs, per Google's help page: 18 or over and **in the US**, signed in to gemini.google.com
with a **personal** Google account (not work or school), Gemini Apps History on, English. No
paid plan is listed. Outside the US the option isn't shown.

Google doesn't publish Gemini's callback address, so the first sign-in finds it:

1. gemini.google.com → **Settings** → **Connected Apps** (or **Personal Intelligence** →
   **Connected Apps**) → under "Custom apps", **Add a custom app**.
2. MCP server URL `https://<MCP address>/mcp` → **Next**. Kanvaro doesn't support self-registration,
   so next to "Advanced features" click **Show more**: client ID `kanvaro-claude-code`, secret
   empty.
3. The sign-in opens Kanvaro and stops with an error about the redirect address (Kanvaro allows
   only addresses it knows). Copy the `redirect_uri=` value from that page's address bar and
   decode it (`%3A` = `:`, `%2F` = `/`). It looks like
   `https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-<id>`, and the `<id>` belongs
   to that one custom app: remove and re-add the app in Gemini and it changes.
4. Add it to `OAUTH_CLAUDE_CODE_REDIRECT_URIS` in `deploy/docker-compose.yml` (comma-separated, exact
   `https://` address only), then restart Kanvaro alone so the tunnel addresses stay:
   ```powershell
   docker compose -f deploy/docker-compose.yml up -d kanvaro
   ```
5. In Gemini, add the app again (or reconnect), sign in at Kanvaro as a test user, approve, and
   try the same table. Check the audit log (step 5) to see whether Gemini shows the confirmation form
   for critical changes.

Test only: Gemini shares Claude Code's client ID here. In production it gets its own. Remove
its callback address from the compose file when you're done.

### 3d. Test from Antigravity (Google's agent app, IDE and CLI; free plan)

Antigravity signs in with a fixed client ID. The app and CLI return to
`https://antigravity.google/oauth-callback`; the IDE (built on VS Code) returns through VS Code's
relay `https://vscode.dev/redirect`, or, if that fails, a local callback
`http://127.0.0.1:33418/`. The rehearsal allows all three. If Kanvaro still says "redirect_uri does
not match", copy `redirect_uri=` from the address bar, decode it, and add it to the compose file as
in Gemini step 4. The relay is shared by every
VS Code-based editor, so it is for testing only, never production.

1. Open the config file `mcp_config.json` (the IDE uses `%USERPROFILE%\.gemini\antigravity\`; the
   docs also name `.gemini\config\`: use whichever the menu below opens):
   - IDE: **…** at the top of the agent panel → **MCP Servers** → **Manage MCP Servers** →
     **View raw config**;
   - App: Customizations → Installed → MCP Servers → **Copy Config File Path**;
   - CLI (`agy`): `/mcp` shows the path.
2. Add the server and save. The whole file must be this shape (if it already lists servers, add
   `kanvaro-rehearsal` inside the existing `mcpServers`):
   ```json
   {
     "mcpServers": {
       "kanvaro-rehearsal": {
         "serverUrl": "https://<MCP address>/mcp",
         "oauth": { "clientId": "kanvaro-claude-code" }
       }
     }
   }
   ```
3. Sign in: in the CLI, `/mcp` → `kanvaro-rehearsal` `[Auth Needed]` → **Authenticate** (paste the
   code back if it asks); in the IDE or app, refresh the MCP servers and authenticate when asked.
   The browser opens Kanvaro: sign in as a test user and approve.
4. In the agent chat, try the same table. Whether Antigravity shows the confirmation form for
   critical changes is not documented: check the audit log (step 5) after a delete.

After `up` gives new addresses, update `serverUrl`. Remove the entry when you're done.

### 4. Run the automated live tests

Every tool as all nine test users, one file at a time (about 25 minutes; keep the PC awake):

```powershell
$env:KANVARO_URL='https://<Kanvaro address>'; $env:MONGODB_URI='mongodb://localhost:27018/kanvaro'; node tools/run-live.mjs
```

Each file prints `pass` or `FAIL`; logs with each tool's role table are in `mcp-server\.live-logs`.
If it stops with "Kanvaro login returned no answer", the tunnels died (sleep): run `up` again,
then rerun from the file it names with the new Kanvaro address:
`node tools/run-live.mjs test/<file>.live.test.ts …`.

Close that terminal afterwards, or clear the two settings
(`Remove-Item Env:KANVARO_URL, Env:MONGODB_URI`), so later local runs don't use the rehearsal.

### 5. Check the audit log

What the MCP server recorded (who, what, outcome; never values), newest first:

```powershell
mongosh "mongodb://localhost:27018/kanvaro_mcp" --eval "db.audit_log.find().sort({at:-1}).limit(20)"
```

`confirm_requested` then `confirmed` = a critical change confirmed in the form;
`confirm_declined` = declined (or the client couldn't show it); `refused` = stopped before
anything changed.

### 6. Finish

1. Remove what a stopped test run left in the rehearsal's database, and end its sign-in sessions:
   ```powershell
   $env:MONGODB_URI='mongodb://localhost:27018/kanvaro'; node tools/clean-live-leftovers.mjs --yes --sessions; Remove-Item Env:MONGODB_URI
   ```
2. Disconnect: `claude mcp remove --scope user kanvaro-rehearsal`, remove the connector in
   claude.ai (this also removes it from Claude Desktop), delete the app in ChatGPT, remove the custom app in Gemini (Settings → Connected
   Apps), and remove `kanvaro-rehearsal` from Antigravity's `mcp_config.json`.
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
| Live tests stop: "Kanvaro login returned no answer" / `ENOTFOUND …trycloudflare.com` | The tunnels died (the PC slept): `up` again, rerun from that file with the new address |
| Cloudflare page "Tunnel not found" or 530 | Same: the tunnel is gone; `up` again |
| claude.ai: "Connecting to the server: 404" | The connector URL lacks `/mcp` |
| Port 27018 in use | Another rehearsal or MongoDB on it: `node deploy/rehearsal.mjs down`, or stop that MongoDB |
