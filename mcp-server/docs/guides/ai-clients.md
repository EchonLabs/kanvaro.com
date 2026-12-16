# Testing from AI clients

How to connect each AI app to the [Docker rehearsal](../../deploy/README.md) and what is known about
it. Start the rehearsal first: `<MCP address>` below is the one `node deploy/rehearsal.mjs status`
prints, and it changes on every `up`.

| Client | Can connect | Confirmation form (critical changes) | Result so far |
|---|---|---|---|
| Claude Code, terminal | Yes | Yes | Tested: sign-in, reads, writes, confirm and decline ([8.7](../phase-8/8.7-demo.md)) |
| Claude Code, VS Code extension | Yes | No: declines by itself | Critical changes refused, nothing changed |
| claude.ai | Yes, custom connector | Not known | No result recorded yet |
| Claude Desktop | Yes, same connector as claude.ai | Not known | No result recorded yet |
| ChatGPT | Only Business and Enterprise/Edu | Not known | Not tested: needs a paid workspace |
| Gemini | Yes, in the US only | No | 10 Dec 2026: signed in; deleting a task refused, nothing changed |
| Antigravity | Yes | Not known | Kanvaro accepts its sign-in addresses; no result recorded yet |

Without the form, reads and everyday writes still work; the 12 critical tools refuse (decision
[D5](../phase-0/0.4-decision-record.md)). Make those changes in Claude Code or in Kanvaro.

**Test only:** every client here shares Claude Code's client ID, and the rehearsal allows all their
callback addresses. Don't copy that list to production: there each client gets its own ID.

## Claude Code (in a terminal, not the VS Code extension)

1. Connect (first remove an entry left from an earlier run, if any):
   ```powershell
   claude mcp remove --scope user kanvaro-rehearsal
   claude mcp add --scope user --transport http --client-id kanvaro-claude-code --callback-port 33418 kanvaro-rehearsal https://<MCP address>/mcp
   claude
   ```
2. In Claude Code: `/mcp` → `kanvaro-rehearsal` → **Authenticate**. The browser opens Kanvaro's
   login at the Kanvaro address: sign in as a test user (`mcp-server\tools\.test-users.json`),
   approve, return to Claude Code.
3. Try the table in [the live test guide, A8](live-signin-test.md#a8-what-to-try):
   reads, a write, refusals per role, a delete with the confirmation form (decline once, then
   confirm), approving your own time (refused).
4. To switch user: `/mcp` → `kanvaro-rehearsal` → **Clear authentication**, log out of Kanvaro in
   the browser (or a private window), **Authenticate** again.

## claude.ai (browser)

1. Settings → Connectors → **Add custom connector**: URL `https://<MCP address>/mcp` (it must end
   with `/mcp`), Advanced settings → OAuth Client ID `kanvaro-claude-code`, secret empty.
2. **Connect**, sign in at Kanvaro as a test user, approve.
3. In a new chat, turn the connector on and try the same table. Note whether a critical change
   shows a confirmation form ([the audit log](../../deploy/README.md#3-check-the-audit-log) says which).

## Claude Desktop (Windows or Mac app)

Claude Desktop uses the same connectors as claude.ai (they belong to your Claude account), and
signs in through claude.ai's callback address, which Kanvaro already allows. The free plan allows
one custom connector.

1. If you added the connector in [claude.ai](#claudeai-browser) with the **current** MCP address, it is
   already there: Claude Desktop → Settings → Connectors shows it. Otherwise add it there:
   **Add custom connector**, URL `https://<MCP address>/mcp`, Advanced settings → OAuth Client ID
   `kanvaro-claude-code`, secret empty.
2. **Connect**: the browser opens Kanvaro's sign-in. Sign in as a test user and approve; the app
   picks the connection up.
3. In a new chat, turn the connector on (the tools button under the message box) and try the same
   table. Whether Claude Desktop shows the confirmation form for critical changes is not yet
   known: check [the audit log](../../deploy/README.md#3-check-the-audit-log) after a delete.

After `up` gives new addresses, edit the connector's URL or remove and re-add it.

## ChatGPT (browser)

Needs a **ChatGPT Business or Enterprise/Edu** account, as a workspace admin or owner (or a member
an Enterprise admin allowed). Free, Go, Plus and Pro can't add custom MCP servers.

1. ChatGPT on the web: open https://chatgpt.com/plugins → **+** → **Add custom MCP server**.
2. Name `Kanvaro rehearsal`; Server URL `https://<MCP address>/mcp`; authentication **OAuth**,
   client ID `kanvaro-claude-code`, secret empty. ChatGPT shows the callback address it will use:
   it must be `https://chatgpt.com/connector_platform_oauth_redirect` (the only ChatGPT address
   Kanvaro allows here). Accept the risk warning → **Create as a plugin**.
3. Sign in at Kanvaro as a test user, approve, and try the same table in a chat with the app on.
   ChatGPT asks its own confirmation before writes. Whether it shows the MCP confirmation form for
   critical changes is unknown: check [the audit log](../../deploy/README.md#3-check-the-audit-log).

Test only: ChatGPT shares Claude Code's client ID here. In production it gets its own.

## Gemini (browser, free)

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
   try the same table. Critical changes are refused and nothing changes: Gemini can't show the
   confirmation form (seen on 10 Dec 2026, deleting a task).

Test only: Gemini shares Claude Code's client ID here. In production it gets its own. Remove
its callback address from the compose file when you're done.

## Antigravity (Google's agent app, IDE and CLI; free plan)

Antigravity signs in with a fixed client ID. The app and CLI return to
`https://antigravity.google/oauth-callback`; the IDE (built on VS Code) returns through VS Code's
relay `https://vscode.dev/redirect`, or, if that fails, a local callback
`http://127.0.0.1:33418/`. The rehearsal allows all three. If Kanvaro still says "redirect_uri does
not match", copy `redirect_uri=` from the address bar, decode it, and add it to the compose file as
in [Gemini](#gemini-browser-free) step 4. The relay is shared by every VS Code-based editor, so it is for testing only,
never production.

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
   critical changes is not documented: check [the audit log](../../deploy/README.md#3-check-the-audit-log) after a delete.

After `up` gives new addresses, update `serverUrl`. Remove the entry when you're done.
