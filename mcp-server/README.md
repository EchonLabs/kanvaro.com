# Kanvaro MCP server

A separate service that lets approved applications (first: Claude Code) read and update
Kanvaro data **as the signed-in user**, through the Model Context Protocol.

- Plans: *Kanvaro MCP Server — Architecture Plan v2.0* and *Detailed Implementation Plan*.
- All documentation, by what you need: [docs/README.md](docs/README.md).

## Requirements

- Node 24 LTS (`.nvmrc`); Node ≥ 22.12 works for local development.
- MongoDB (a separate database from Kanvaro's) — from task 1.3.

## Commands

```bash
npm install
npm run dev         # run with reload (tsx)
npm run check       # typecheck + lint + tests
npm run build       # compile to dist/
npm start           # run the compiled server
```

## Tools

60 tools, all acting as the signed-in user with Kanvaro's own permission checks; the full list,
and where the server checks more than Kanvaro does, is in the
[tool catalogue](docs/phase-0/0.6-tool-catalogue.md).

- **29 read tools** (`src/tools/work.ts`, `ceremonies.ts`, `overview.ts`, `organisation.ts`,
  `people.ts`, `time.ts`, `team.ts`).
- **19 everyday writes** (`work-writes.ts`, `ceremony-writes.ts`, `other-writes.ts`).
- **12 critical writes** (`critical-*.ts`): each change is shown to the user in a confirmation
  form by the client (MCP elicitation, decision D5) and runs only if they confirm.

Results pass a response filter (`filter.ts`): no passwords, reset codes or API keys ever, and
rates only in the finance tools.

**Live tests** (`test/live/`) run each tool as all nine test users against a local
Kanvaro with the 0.7 test data, one file at a time:

```bash
node tools/run-live.mjs                                  # all of them, logs in .live-logs/
node tools/run-live.mjs tools-team                       # one file
```

Setup (users, test data, the Kanvaro version to run) is in
[0.7 test instance](docs/phase-0/0.7-test-instance.md).

**Deployment rehearsal** (Kanvaro, this server, MongoDB and Redis in Docker behind Cloudflare
tunnels, the server in production mode): [deploy/README.md](deploy/README.md), with the full test
procedure.

**Trying it as a person** (sign in through Kanvaro's real sign-in page, then use the tools from
Claude Code or from claude.ai in the browser): step-by-step in
[live-signin-test.md](docs/guides/live-signin-test.md); other AI apps are in
[ai-clients.md](docs/guides/ai-clients.md). After an interrupted run,
`node tools/clean-live-leftovers.mjs --yes` removes what the tests left behind, and
`node tools/remove-live-setup.mjs <test folder> <secrets folder>` removes the whole local test setup.

## Layout

| Path | Contents |
|---|---|
| `src/` | Server source |
| `test/` | Unit tests (vitest); `test/live/` runs against a real local Kanvaro; `test/helpers/`, `test/stub-kanvaro/` support them |
| `docs/` | Guides, decisions and reports: see its [index](docs/README.md) |
| `deploy/` | Docker deployment rehearsal |
| `tools/` | Development scripts: test data, live tests, local sign-in setup (not part of the server); `tools/phase-0/` holds the one-off research scripts |
| `scripts/vitest.mjs` | Test launcher that fixes a Windows drive-letter case problem (see the comment in the file); `npm test` uses it |

## Database

Users sign in at **Kanvaro**, which issues the tokens; this server verifies them and
exchanges them for short-lived Kanvaro API tokens kept in memory only (decision
[D10](docs/decisions/D10-token-exchange.md)). So the server stores **no user tokens** and
has no encryption key.

Its only stored data is the **audit log**, in a **separate** MongoDB database (default
`kanvaro_mcp`). No Kanvaro business data. The collection and its indexes are created at
startup; entries older than `AUDIT_RETENTION_DAYS` are deleted automatically (TTL index).

**Database user (production).** The login in `MONGODB_URI` must not be able to read
Kanvaro's database. Create a user limited to this database, for example in `mongosh`:

```js
use kanvaro_mcp
db.createUser({ user: 'kanvaro_mcp', pwd: passwordPrompt(), roles: [{ role: 'readWrite', db: 'kanvaro_mcp' }, { role: 'dbAdmin', db: 'kanvaro_mcp' }] })
```

(`dbAdmin` is needed to create indexes and change the audit TTL at startup.)

**Secrets:** only two — `MONGODB_URI` and `KANVARO_CLIENT_SECRET` (this server's client
secret at Kanvaro, used for token exchange). See `.env.example`.

**Tests** use `MONGODB_TEST_URI` (default `mongodb://localhost:27017`) and a throw-away
database per run. Without a reachable MongoDB they are skipped locally; CI sets
`REQUIRE_MONGO=1` so they fail instead.

## Relationship to Kanvaro

This package lives in the Kanvaro repository but is **not** part of Kanvaro's build:

- excluded from Kanvaro's `tsconfig.json` and Jest run;
- not in Kanvaro's Docker image: the image's final stage copies only Next's standalone
  output, which never includes this folder;
- has its own `package.json`, lockfile, Dockerfile (task 1.7) and CI job
  (`.github/workflows/mcp-server.yml`, runs only when `mcp-server/**` changes).
