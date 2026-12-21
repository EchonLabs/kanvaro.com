# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm install --legacy-peer-deps   # CI installs with this flag
npm run dev                      # next dev (port 3000 by default; pass -p to change)
npm run build                    # next build
npm run lint                     # next lint (ESLint only; there is no Prettier config or format script)
npm run type-check               # tsc --noEmit
npm test                         # jest
npx jest path/to/file.test.ts    # one test file
npx jest -t "name of test"       # tests matching a name
npm run db:migrate | db:seed     # scripts/migrate.js, scripts/seed.js
```

CI does not run lint, type-check or tests (the workflows only install, release, build and deploy), so run `npm run type-check` and the relevant tests locally before pushing.

Jest notes (see `jest.config.js`):
- Default environment is `node`. Component tests opt in with a `/** @jest-environment jsdom */` docblock.
- Only `*.test.*` / `*.spec.*` files are suites; helpers under `__tests__/helpers/` are not.
- One shared `mongodb-memory-server` instance runs for the whole run (`jest.global-setup.js`); workers isolate by database name. The first run downloads the MongoDB binary. On a loaded machine the integration suites can hit the 30s hook timeout; rerun them with `npx jest -i <files>`.
- ESM-only dependencies must be added to `transpilePackages` in `next.config.js`; `transformIgnorePatterns` in the Jest config has no effect.

## Architecture

Next.js 14 App Router app (TypeScript, Mongoose/MongoDB, Tailwind + shadcn/ui), deployed as a Docker image. The `@/` alias maps to `src/`.

- `src/app/` holds pages and `src/app/api/**/route.ts` route handlers. Most data access goes through API routes called from client components.
- `src/models/` holds Mongoose models; `src/lib/` holds server services (notifications, email, time tracking, standup, resource allocation, cron).
- `src/instrumentation.ts` starts the background schedulers when the Next server boots: `src/lib/cron-scheduler.ts` (task deadlines, timer cleanup, event reminders, notification cleanup) and the standup job scheduler in `src/lib/standup/jobs/`.

### Runtime config and setup wizard

- Database connection and the organization id come from `config.json` in the working directory (`src/lib/config.ts`, `src/lib/db-config.ts`), written by the `/setup` wizard. `config.json` is environment-specific: do not commit local changes to it; `config.example.json` is the template.
- `src/lib/setup-guard.ts` decides whether setup is still open. Setup routes call `rejectIfSetupCompleted()` or `rejectUnlessSetupOrPermission()`; once setup is complete they are locked (connection-test routes then need the matching settings permission).
- A `GET` route handler that never reads the request, cookies or headers is pre-rendered at build time and served from cache. Add `export const dynamic = 'force-dynamic'` to any such route that must reflect live state.

### Authentication and permissions

- `src/middleware.ts` only redirects page routes based on the presence of `accessToken`/`refreshToken` cookies. It does **not** protect anything under `/api`.
- Every API route must authenticate itself. Use `authenticateUser()` / `withAuth()` from `@/lib/auth-utils` (accepts the cookie or an `Authorization: Bearer` header), or the module wrappers that do it for you: `withStandupPermission`, `withSprintPermission`, `withPokerPermission`, etc. in `src/lib/standup/route-helpers.ts`, and `withRaPermission` in `src/lib/resource-allocation/route-helpers.ts`. Intentionally public routes are limited to the login/password-reset/OTP flows, invitation validate/accept, health, docs/openapi, contact, feedback and currencies.
- Take the user and organization from the authenticated user (`user.id`, `user.organization`), never from `userId`/`organizationId` in the query string or body, and scope every query to that organization.
- Never write a request body straight into a document (`Object.assign(doc, body)`, `{ $set: updates }`, `{ ...updates }`). Copy only an explicit allow-list of fields; role changes must go through the rules in `src/lib/permissions/role-grant-policy.ts` (only admins grant admin, nobody changes their own role).
- Authorization uses `PermissionService` and the `Permission` enum in `src/lib/permissions/` (role to permission mapping in `permission-definitions.ts`). `PermissionService.getUserPermissions()` plus `hasPermissionIn()` / `canAccessProjectIn()` check several permissions against one load. Client components use the hooks/components in the same folder. Roles differ in subtle ways (for example `team_member` has `TASK_CHANGE_STATUS` but not `TASK_EDIT_*`), so check the definitions before gating UI on a permission.
- Debug routes (`/api/debug/*`) call `rejectUnlessDevAdmin()` from `src/lib/debug-guard.ts`: 404 in production, admin-only in development.
- Secrets (SMTP/Azure/database passwords) are never returned to the browser. Use `src/lib/settings/secret-mask.ts`: return the mask, and on save or test keep the stored secret only when the mask comes back for the same host and account.
- Uploaded files are served through `src/lib/uploads/upload-access.ts`: only `logos` are public; everything else needs a sign-in, and org-scoped files must belong to the caller's organization.
- Security regression tests live in `src/app/api/__tests__/` (time-tracking auth, role escalation, settings secrets, uploads). Add to them when changing auth on a route.

### Secrets and environment

- JWT secrets are read only through `src/lib/auth/jwt-secrets.ts`: `JWT_SECRET`, and `JWT_REFRESH_SECRET` (falls back to `REFRESH_TOKEN_SECRET`). In production a missing or published placeholder value throws, so login and every authenticated route return 500. Development falls back to a dev-only value with a warning.
- Cron endpoints (`/api/cron/*`) require `Authorization: Bearer <CRON_SECRET>` only when `CRON_SECRET` is set (`src/lib/standup/jobs/auth.ts`); set it on every deployed server.
- Deployed servers get their environment from the server itself: the workflows SSH in and run a deploy script that lives on the server, and pass no app secrets.

### Mongoose gotcha

`aggregate()` `$match` stages do not cast strings to `ObjectId` (unlike `find()`). Convert ids with `new Types.ObjectId(id)` in pipelines, or the match silently returns nothing.

## Branches and releases

- Branches `main`, `qa`, and `prod` each have a workflow in `.github/workflows/` that builds a Docker image and deploys it; a push to `main` deploys the dev environment. PRs target `main`; `qa` and `prod` are updated by merging `main` into them.
- `main` runs semantic-release, which bumps `package.json` and `CHANGELOG.md`, so commit messages follow Conventional Commits (`feat:`, `fix:`, `chore:`, `ci:`, `docs:` ...). Don't edit the version or changelog by hand.

## Docs

`docs/` holds feature and design docs (permission system, setup wizard, standup module, time-tracking cron, deployment). Some are aspirational; trust the code where they disagree.
