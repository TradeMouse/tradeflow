# Tradeflow

Tradeflow is an Android-first, voice-first work-order assistant for contractors and field crews.

It helps a worker capture job details quickly, turn voice notes into an editable draft, and send a customer-ready estimate while keeping delivery status visible.

## What The App Does

- Creates quick job drafts from a simple intake flow.
- Captures voice notes and images from mobile.
- Sends audio/text through backend transcription and structured extraction.
- Builds an editable draft (customer, phone, email, address, scope, line items, and message).
- Supports explicit voice-edit commands for labor rate, customer contact fields, scope, follow-up notes, customer message text, and line items while preserving manual draft edits.
- Supports an organization-defined default labor rate that pre-fills new quick drafts and capture-driven drafts.
- Supports approve-and-send with persisted delivery metadata.
- Supports tokenized customer estimate sign-off links after send and records approval metadata.
- Supports offline queueing, retry, and conflict handling for mobile sync.
- Uses managed backend defaults with admin-gated advanced backend profile controls.

## Current Architecture

- `apps/mobile/`: React Native/Expo Android client.
- `apps/backend/`: Node backend APIs for auth, jobs, media, providers, observability, and hosted deployment.
- `apps/web/`: browser demo/client shell.
- `packages/core/`: shared domain model and use-cases used across clients.
- `tests/`: backend, mobile, provider-contract, persistence, and reliability coverage.

## Architecture Diagrams

### System topology

```mermaid
flowchart LR
  Mobile["apps/mobile (Expo Android client)"]
  Web["apps/web (browser client)"]
  Core["packages/core (domain + use-cases)"]
  Backend["apps/backend (Node API + orchestration)"]
  Hosted["GCP VM + Caddy\napi.tradeflow-llc.com"]
  Providers["Provider APIs (Deepgram + OpenAI)"]
  Storage["Backend storage (snapshot/journal)"]
  Metrics["Observability (/metrics, logs, reliability reports)"]

  Mobile --> Backend
  Web --> Backend
  Mobile --> Hosted
  Hosted --> Backend
  Mobile -. imports .-> Core
  Web -. imports .-> Core
  Backend --> Providers
  Backend --> Storage
  Backend --> Metrics
```

### Runtime processing flow

```mermaid
flowchart TD
  A["Create quick draft"] --> B["Capture voice + optional photos"]
  B --> C["Upload media to backend (POST /api/media)"]
  C --> D["Backend persists staged job and delivery metadata"]
  D --> E["Normalize voice audio and transcribe (POST /api/providers/transcribe)"]
  E --> F["Set status: extracting"]
  F --> G["Extract structure with provider schema validation (POST /api/providers/extract)"]
  G --> H["Persist editable review draft"]
  H --> I["Approve (PUT /api/jobs/:id)"]
  I --> J["Send (POST /api/jobs/:id/send)"]
  J --> K["Delivery metadata visible in UI"]
```

## Technical Details

### Core workflow/state model

- Shared domain logic lives in `packages/core/src/domain.js` and `packages/core/src/use-cases.js`.
- Primary lifecycle states: `draft -> recording_added -> transcribing -> extracting -> ready_for_review -> approved`.
- Server-side status transitions are enforced by backend APIs.

### Backend API surface

- Health and readiness:
  - `GET /health`
  - `GET /health/ready`
- Auth/session:
  - `POST /api/auth/sign-in`
  - `POST /api/auth/refresh`
- Jobs:
  - `GET /api/jobs`
  - `PUT /api/jobs/:id`
  - `POST /api/jobs/:id/send`
- Customer sign-off:
  - `GET /api/customer-signoffs?token=...`
  - `POST /api/customer-signoffs?token=...`
  - `GET /api/public/customer-signoffs/:token`
  - `POST /api/public/customer-signoffs/:token/approve`
  - Public sign-off page route: `/signoff` (legacy `/customer-signoff` alias retained)
- Media and providers:
  - `POST /api/media`
  - `POST /api/providers/transcribe`
  - `POST /api/providers/extract`
- Observability:
  - `GET /metrics` (auth-protected)

### Auth and multi-tenant boundaries

- Endpoints are scoped by bearer auth + org context.
- Session tokens are supported (with refresh); static bearer tokens remain for controlled/admin compatibility paths.
- Cross-org access is rejected in integration coverage.

### Provider pipeline

- Transcription: Deepgram path with validated output contract and deterministic fallback behavior.
- Extraction: OpenAI structured output path with schema normalization and guarded fallback behavior.
- Android audio captures are normalized server-side so `.m4a` uploads are treated as `audio/mp4` before transcription.
- Strict provider controls:
  - `TRADEFLOW_PROVIDER_STRICT_MODE`
  - `TRADEFLOW_PROVIDER_URL_STRICT_MODE`
  - `TRADEFLOW_PROVIDER_ALLOWED_HOSTS`
  - `TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP`

### Persistence and durability

- Backend storage modes:
  - `snapshot` (default)
  - `journal` (WAL + compaction)
- Strict durability gate:
  - `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE=true` enables fail-closed write behavior on persistence degradation.
- Journal controls:
  - `TRADEFLOW_BACKEND_STORAGE_LOG_FILE`
  - `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS`
  - `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES`

### Mobile offline and sync behavior

- Mobile queue persists pending operations for retry.
- Backoff/retry logic is implemented with conflict visibility and clear-conflict actions.
- Queue/auth context protections are implemented for Android-first rollout scope.
- Release builds default to the hosted backend URL `https://api.tradeflow-llc.com`; the Android emulator can still use the local backend path during development.

### Observability and operations

- Structured JSON logs and canonical request IDs are emitted by backend.
- HTTP/provider/send telemetry is exposed via `GET /metrics` with auth guards.
- Reliability tooling:
  - `npm run reliability:metrics-gate`
  - `npm run reliability:metrics-report`
  - `npm run reliability:metrics-trend`

### CI/testing details

- Main CI workflow: `.github/workflows/node-tests.yml`
- Quality gates include lint, syntax/type checks, coverage gate, and split suites:
  - backend
  - mobile
  - provider-contract
  - smoke matrix
- Root coverage command:
  - `npm run test:coverage`

## What We Have Completed

As of 2026-06-18:

- Phase 0-1: platform scaffolding + shared core extraction completed.
- Phase 2: backend authority completed (auth/org scoping, durable persistence modes, strict readiness gates).
- Phase 3: real provider pipeline completed (transcription + extraction adapters, strict validation, dry-run and SLO tooling).
- Phase 4: Android capture -> process -> review -> approve/send closeout completed with runtime evidence; iOS is intentionally paused.
- Phase 5 Slices A-F: Android-first product hardening completed (plain-language UX, guided setup flow, quick-draft editing, session auth, offline queue/conflict controls, admin profile controls).
- CI baseline is in place with lint/typecheck/test/coverage and split backend/mobile/provider jobs.
- Reliability and security hardening slices are implemented, including metrics gates and runbooks.
- Backend deployment is live behind Caddy on `api.tradeflow-llc.com` for Android release builds and release QA.
- Google Play first-manual-upload prerequisite is complete, and the Android internal build/release path is unblocked.
- Android voice capture compatibility is aligned end-to-end: the mobile client and backend both normalize `.m4a` recordings to `audio/mp4` before transcription.
- Customer estimate sign-off is implemented with tokenized public approval links, mobile-friendly approval UI, and worker-side visibility for approval metadata.
- Voice-edit foundation is implemented for explicit labor-rate and customer contact updates while preserving manual draft edits.
- Organization-level default labor rate can be set in the backend config screen and is used to prefill new quick drafts and voice-capture drafts.
- Customer and job history is now being surfaced in the mobile job detail view so repeat work is easier to spot before a new estimate is sent.
- Estimate items now include an optional supplier pricing browser lookup so workers can compare prices before entering a manual unit price.
- Dispatch and scheduling now live in the mobile job flow with schedule date and assignment fields plus list-screen dispatch summaries.

## What Still Needs To Be Done

- Continue reliability operations cadence (scheduled metrics snapshots + trend review).
- Capture any remaining follow-up runtime evidence where noted in phase reports.
- Re-open iOS scope after Android rollout/release stabilization (currently deferred by plan).

## Future Features We Can Add

- Fully guided first-run onboarding with less technical setup exposure.
- Customer portal enhancements and estimate history.
- Low-confidence confirmation UI for voice edits.
- Customer and CRM integrations (contacts, job history, follow-up reminders).
- Advanced dispatch optimization, calendar sync, and route-planning workflows.
- In-app payments and deposit collection.
- Tenant admin controls, audit logs, and policy packs for larger organizations.

## Quick Start

From repo root (`C:\\Users\\Nick\\Documents\\tradeflow`):

```powershell
npm run start:backend
npm run start
npm run test:coverage
npm run test:backend
npm run test:mobile
npm run test:provider-contract
```

## GitHub Pages Deployment

This repo includes a GitHub Pages workflow at `.github/workflows/github-pages.yml` that publishes the static site from `apps/web` on every `main` push.

- Hosted site source: `apps/web`
- GitHub Pages workflow file: `.github/workflows/github-pages.yml`
- Domain configured via `apps/web/CNAME` for `www.tradeflow-llc.com`
- Privacy policy URL: `https://www.tradeflow-llc.com/privacy.html`

To use it, ensure GitHub Pages is enabled in repository settings and set to deploy from the GitHub Actions workflow.

## Key Project Docs

- `docs/INDEX.md`: documentation map for active runbooks, archived plans, and evidence reports.
- `docs/NEXT_STEPS.md`: phased plan and active priorities.
- `docs/SIMPLIFICATION_LOG.md`: behavior-preserving codebase simplification history.
- `docs/POST_RELEASE_USER_FLOW_PLAN.md`: post-release UX modernization roadmap.
- `docs/POST_INITIAL_RELEASE_ROADMAP.md`: product roadmap after initial Android release.
- `docs/PHASE5_ANDROID_RELEASE_GO_NO_GO_CHECKLIST.md`: blunt Android release go/no-go checklist.
- `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md`: reliability runbooks and response workflows.
- `docs/BACKEND_HOSTING_VPS_CADDY.md`: VPS + Caddy backend hosting recipe for HTTPS mobile access.
- `docs/GCP_GITHUB_VM_DEPLOYMENT.md`: GitHub Actions to Google Cloud VM deployment setup.
- `docs/PHASE5_PLAY_FIRST_SUBMISSION_RUNBOOK.md`: Android Play first-submission runbook.
