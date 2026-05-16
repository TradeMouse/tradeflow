# NEXT STEPS

Updated: 2026-05-16
Project root: `C:\Users\Nick\Documents\tradeflow`

## Goal

Ship iOS + Android clients without rewriting core business logic by preserving the current domain/use-case/adapter architecture and moving authority to backend services.

## Progress update (2026-05-16)

- Completed (initial slice): scaffolded `apps/mobile/` and `apps/backend/`.
- Completed (initial slice): extracted shared domain/use-cases into `packages/core/` with web compatibility re-exports.
- Completed (initial slice): stood up backend authority baseline with auth + org scoping and wired optional HTTP repository mode in web app.
- Completed (initial slice): switched web composition to HTTP-first repository mode with explicit browser/local override support and added backend-authoritative fallback guardrail tests.
- Completed (follow-up slice): hardened HTTP repository fallback semantics to queue failed saves and flush them before canonical backend reads/writes when connectivity returns.
- Completed (follow-up slice): hardened backend file-store durability with atomic snapshot writes and corrupt-store quarantine/recovery behavior.
- Completed (follow-up slice): enforced backend transcript persistence policy (default scrubbed, explicit `store` opt-in) with integration coverage.
- Completed (follow-up slice): implemented provider strict mode hardening via `TRADEFLOW_PROVIDER_STRICT_MODE` (fail-closed provider behavior for production rollout).
- Completed (follow-up slice): implemented key-rotation migration controls via `TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING` (decrypt with previous keys, re-encrypt with primary key on durable writes).
- Completed (follow-up slice): documented backend encryption-at-rest operations (`TRADEFLOW_BACKEND_ENCRYPTION_KEY`, key-ring behavior, `enc_v1` marker, and decrypt-failure redaction semantics).
- Completed (Phase 2 control slice): added `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE` fail-closed write gating for degraded durability and added `GET /health/ready` strict-readiness behavior.
- Completed (verification slice): strict persistence/readiness tests passed (`backend-provider-endpoints.integration`: 17/17, `http-job-repository`: 6/6, full suite: 54/54).
- Completed (Phase 2 storage-upgrade slice): introduced selectable backend storage mode with `TRADEFLOW_BACKEND_STORAGE_MODE` (`snapshot` default, optional `journal`), `TRADEFLOW_BACKEND_STORAGE_LOG_FILE`, and compaction controls (`TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS`, `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES`).
- Completed (Phase 2 closure): reviewer gate approved after startup rewrite remediation, with post-remediation verification passing (`backend-provider-endpoints.integration`: 24/24, full suite: 61/61).
- Completed (Phase 3 hardening slice): added provider readiness metadata to `GET /health`, updated `GET /health/ready` to gate strict provider + strict persistence readiness, and hardened production auth (`NODE_ENV=production`) to remove dev-token fallback when `TRADEFLOW_AUTH_TOKENS` is missing/invalid.
- Completed (Phase 3 canary gate): strict live-provider canary passed on 2026-05-16 (`/health/ready=true`, `transcribe=200` with `meta.reason=validated_deepgram_output`, `extract=200` with `meta.reason=validated_openai_output`, and authenticated `PUT /api/jobs/:id` draft->recording_added persisted `true` with reason `durable`).
- Completed (Phase 3 SLO definition slice): added provider SLO/error-budget plan and measurement script (`docs/PHASE3_PROVIDER_SLO.md`, `npm run provider:slo-probe`).
- Completed (Phase 3 contract expansion slice): added production-like contract cases for strict empty-transcript/error handling, wrapped extraction payloads, and noisy transcript context integrity (`tests/provider-phase3-contract.test.js`).
- Completed (Phase 3 SLO sign-off run): larger-sample live probe passed (`sample size 40`, `40/40` success on both transcription and extraction, p95 transcribe `1187.04ms`, p95 extract `2810.61ms`).
- Completed (Phase 3 provider rollout): provider endpoints are wired (`/api/providers/transcribe`, `/api/providers/extract`) with schema validation + deterministic fallback; Step 1 URL safety policy controls, Step 2 dry-run/checklist artifacts, strict live canary, SLO plan, expanded contract coverage, and larger-sample live SLO evidence are complete (`node --test tests/*.test.js`: 82/82).
- Completed (Phase 4 slice 1): added authenticated backend send endpoint `POST /api/jobs/:id/send` with delivery persistence + idempotency semantics and integration coverage.
- Completed (Phase 4 slice 1): wired mobile foundation approve/send flow to execute real backend send path (approve via `PUT /api/jobs/:id`, then outbound send via `POST /api/jobs/:id/send`) and added mobile API contract tests.

## P0 (delivery-critical)

### 1) Phase 0: Platform scaffolding

- Add `apps/mobile/` app shell (React Native + Expo recommended).
- Add `apps/backend/` service (Node) for provider calls and persistence APIs.
- Add `packages/core/` for shared domain/use-case logic used by web + mobile.
- Done when:
  - Mobile app boots on iOS/Android simulators.
  - Backend service starts locally.
  - Shared core package is importable by both clients.

### 2) Phase 1: Extract shared core

- Move business logic from `apps/web/src/domain.js` and `apps/web/src/use-cases.js` to `packages/core/`.
- Keep `apps/web/src/app.js` as a composition root that imports shared core.
- Preserve adapter contracts in `apps/web/src/adapters.js`.
- Done when:
  - Web app behavior is unchanged.
  - Existing test suite still passes.
  - No duplicated business logic across web/mobile.

### 3) Phase 2: Backend authority (persistence + auth + org scoping)

Status: `Completed` (2026-05-15)

- Replace browser-authoritative storage with server-backed persistence.
- Add auth and org scoping on all job read/write endpoints.
- Enforce server-side status transition rules (`draft -> ... -> approved`).
- Keep client transcript scrubbing and add server-side privacy policy enforcement.
- Done when:
  - Canonical job state lives server-side.
  - Cross-org data access is denied and tested.
  - Browser/mobile local state is cache/queue only.

### 4) Phase 3: Real providers (transcription + extraction)

Status: `Completed` (2026-05-16)

- Implement production transcription and extraction paths in backend adapters.
- Keep current provider-ready fallback behavior as resilience path.
- Enforce strict structured extraction schema validation before persistence.
- Operational artifacts now in place: `npm run provider:dry-run` (config preflight), `npm run provider:slo-probe` (live SLO probe), `docs/PHASE3_LIVE_ROLLOUT_CHECKLIST.md` (runbook), and `docs/PHASE3_PROVIDER_SLO.md` (targets/error-budget policy).
- Completion evidence: strict canary + persistence transition pass, expanded contract coverage pass, and larger-sample SLO probe pass.
- Done when:
  - Live provider path is default.
  - Invalid provider output is rejected or downgraded safely.
  - Contract tests cover valid, malformed, and timeout/error scenarios.

### 5) Phase 4: Mobile capture + approve/send flow

Status: `In Progress` (Slice 1 completed 2026-05-16)

- Implement native mic/photo capture and permission handling in `apps/mobile/`.
- Wire mobile pipeline statuses and review/approve UX to backend APIs.
- Replace status-only approve with real outbound send channel (SMS/email).
- Done when:
  - End-to-end mobile flow works: capture -> process -> review -> approve/send.
  - Delivery status is stored and visible.
  - Retry/idempotency exists for send failures.

## P1 (hardening and release)

### 1) CI/CD evolution

- Keep `.github/workflows/node-tests.yml` as baseline.
- Add lint/type checks and coverage gates.
- Add backend test job and mobile validation job.
- Add provider contract test job and optional Node version matrix.
- Done when:
  - Every PR is blocked on quality gates.
  - CI output is segmented (core/web/backend/provider/mobile).

### 2) Reliability and operations

- Add structured logs, correlation IDs, and metrics.
- Add monitoring for fallback rates, provider latency/errors, and send success rate.
- Add runbooks for provider outages, storage degradation, and send failures.
- Done when:
  - Failures are diagnosable without local reproduction.
  - Alerts map directly to known mitigation steps.

### 3) Store readiness

- Add mobile signing/release pipeline and app metadata.
- Complete privacy/permission disclosures for microphone/photos/customer data.
- Add crash reporting and release versioning strategy.
- Done when:
  - Builds are publishable to TestFlight + Play Internal Testing.
  - Submission blockers are cleared before pilot rollout.

## Immediate execution order

1. Scaffold `apps/mobile/`, `apps/backend/`, and `packages/core/`. `Completed (initial)`
2. Move `domain` + `use-cases` into shared core and keep web green. `Completed (initial)`
3. Stand up server-backed job repository + auth/org model. `Completed (initial)`
4. Connect real transcription and structured extraction providers behind backend endpoints. `Completed` (Deepgram + OpenAI Structured Outputs wiring, strict-mode hardening, URL safety policy, dry-run preflight script, rollout checklist, strict live canary, SLO plan + probe script, expanded contract coverage, and larger-sample SLO sign-off evidence are complete.)
5. Move persistence authority from HTTP fallback cache behavior to durable backend job storage implementation. `Completed` (queue/sync, durability, transcript policy, encryption-at-rest, key-ring rotation migration, strict persistence write gating, `/health/ready` controls, journal storage upgrade, startup rewrite remediation, and reviewer sign-off are complete).

