# Codebase Simplification Log

Updated: 2026-06-24

This log records the behavior-preserving simplification pass completed after Android-first product hardening. The goal was to reduce project clutter and make future changes easier without rewriting business logic, changing runtime behavior, or moving release priorities.

## Guardrails

- Keep current domain/use-case/provider/backend/mobile logic intact.
- Prefer mechanical moves, shared helpers, and documentation cleanup over rewrites.
- Preserve Android-first release scope; iOS remains deferred by plan.
- Keep generated/local artifacts out of Git.
- Validate every slice with lint and relevant test coverage before pushing.

## Completed cleanup slices

### Step 1 - Documentation organization

Commit: `e73d1d3 docs: organize project documentation`

Changes:

- Added `docs/INDEX.md` as the top-level documentation map.
- Moved historical Phase 4 runtime evidence under `docs/evidence/phase4/`.
- Moved Phase 5 Android QA evidence under `docs/evidence/phase5/`.
- Moved historical planning docs under `docs/archive/`.
- Removed tracked generated output `apps/web/output/tradeflow-ad.mp4`.
- Added `apps/web/output/` to `.gitignore`.
- Updated references after moving docs.

Validation:

- `npm run lint` passed.
- Docs path existence check passed.

### Step 2 - Shared test helpers

Commit: `5fd02f2 test: extract shared test helpers`

Changes:

- Added reusable test helpers under `tests/helpers/`:
  - `backend-test-harness.js`
  - `encryption-test-helpers.js`
  - `http-test-helpers.js`
  - `job-fixtures.js`
- Refactored duplicated helper code out of backend, provider, HTTP repository, and mobile client tests.
- Kept production code unchanged.

Validation:

- Full test suite passed: `187/187`.
- `npm run lint` passed.

### Step 3 - Shared mobile utilities

Commit: `3208344 refactor(mobile): share utility helpers`

Changes:

- Added shared mobile utility modules:
  - `apps/mobile/src/utils/sanitize.js`
  - `apps/mobile/src/utils/session-auth.js`
- Consolidated duplicate mobile implementations of:
  - `sanitizeString`
  - `normalizeSessionAuth`
  - `resolveSessionToken`
  - `sessionAuthEquals`
- Updated mobile modules to import shared utilities.

Validation:

- Mobile-focused tests passed: `67/67`.
- Full test suite passed.
- `npm run lint` passed.

### Step 4 - Job List screen component split

Commit: `2c931ff refactor(mobile): split job list screen components`

Changes:

- Extracted presentational Job List UI into `apps/mobile/src/screens/job-list-components.js`.
- Kept state, queue conflict mapping, and alert behavior in `job-list-screen.js`.
- Split visual sections into:
  - `JobListFrame`
  - `JobListHero`
  - `ErrorBanner`
  - `QueueStatusBanner`
  - `JobCard`
  - `EmptyJobsState`

Validation:

- `npm run lint` passed.
- Mobile-focused tests passed: `67/67`.
- Full test suite passed: `187/187`.
- `git diff --check` passed.

### Step 5 - Backend auth/session module extraction

Commit: `93bfae6 refactor(backend): extract auth helpers`

Changes:

- Added `apps/backend/src/auth.js`.
- Extracted backend auth/session helpers out of `apps/backend/src/server.js`:
  - `authenticate`
  - `createSessionStore`
  - `resolveAuthTokenMap`
  - `resolveRequestedOrg`
  - `resolveRequestOrg`
  - `shouldAllowInsecureDevAuthDefaults`
- Left route handling and API behavior unchanged.

Validation:

- `npm run lint` passed.
- `npm run test:backend` passed.
- Full test suite passed: `187/187`.

### Step 6 - Backend sign-off route split and shared JSON helpers

Status: Done

Changes:

- Extracted public customer sign-off routing and support logic into `apps/backend/src/routes/public-customer-signoff.js`.
- Added shared JSON helper module `packages/core/src/json.js` and exported it from `packages/core/src/index.js`.
- Updated backend and web repositories to consume the shared clone/safeJson helpers.
- Kept backend behavior unchanged while reducing `apps/backend/src/server.js` surface area.

Validation:

- `npm.cmd run lint` passed.
- `npm.cmd test` passed: `231/231`.

### Step 7 - Backend media route extraction

Status: Done

Changes:

- Added `apps/backend/src/routes/media-api.js`.
- Moved `/api/media` upload and media read handling out of `apps/backend/src/server.js`.
- Kept media auth, org scoping, MIME validation, and file path containment checks in the new route module.
- Kept upload/read behavior and media URLs unchanged.

Validation:

- `npm.cmd run lint` passed.
- `npm.cmd test -- tests/backend-provider-endpoints.integration.test.js tests/backend-observability.test.js` passed: `64/64`.

### Step 8 - Backend job send/delivery route extraction

Status: Done

Changes:

- Added `apps/backend/src/routes/job-send.js`.
- Moved `/api/jobs/:id/send` handling out of `apps/backend/src/server.js`.
- Kept idempotency, public sign-off, persistence, and delivery telemetry behavior unchanged.
- Fixed initialization order so `publicCustomerSignOff` is created before job-send route wiring.

Validation:

- `npm.cmd run lint` passed.
- `npm.cmd run test:backend` passed: `105/105`.

## Current simplification status

Completed and pushed to `origin/main`:

1. Docs index/archive/evidence cleanup.
2. Test helper extraction.
3. Mobile shared utility extraction.
4. Job List presentational component split.
5. Backend auth/session helper extraction.
6. Backend sign-off route split and shared JSON helpers.
7. Backend media route extraction.
8. Backend job send/delivery route extraction.

These changes reduce duplication and large-file pressure while preserving current app behavior and release direction.

## Current simplification slice

Active follow-on work should stay small, test-backed, and behavior-preserving:

1. Continue splitting `apps/backend/src/server.js` into route or persistence modules.
2. Extract more mobile presentational sections from `job-detail-screen.js` and `backend-config-screen.js`.
3. Consolidate additional exact-match backend/web JSON and sanitization helpers only where semantics match.
4. Keep historical docs in `docs/archive/` or `docs/evidence/` instead of growing active runbooks.

Backend route extraction is currently focused on keeping large route handlers split out of `apps/backend/src/server.js`.

## Recommended next candidates

Future simplification should continue in small, test-backed slices:

1. Continue splitting `apps/backend/src/server.js` into route or persistence modules.
2. Extract more mobile presentational sections from `job-detail-screen.js` and `backend-config-screen.js`.
3. Consolidate additional exact-match backend/web JSON and sanitization helpers only where semantics match.
4. Keep historical docs in `docs/archive/` or `docs/evidence/` instead of growing active runbooks.

The next backend candidate should be the next remaining route or helper cluster still embedded in `apps/backend/src/server.js` if the current simplification pass continues.
