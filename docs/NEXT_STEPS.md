# NEXT STEPS

Updated: 2026-05-15
Project root: `C:\Users\Nick\Documents\tradeflow`

## Goal

Ship iOS + Android clients without rewriting core business logic by preserving the current domain/use-case/adapter architecture and moving authority to backend services.

## Progress update (2026-05-15)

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
- In progress: provider endpoints are wired (`/api/providers/transcribe`, `/api/providers/extract`) with schema validation + deterministic fallback; remaining work is production credential rollout, strict-mode cutover readiness checks, and non-demo contract/latency validation.
- In progress: Phase 2 closure remains in review; storage-upgrade verification is complete and journal startup rewrite remediation is now in place.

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

- Replace browser-authoritative storage with server-backed persistence.
- Add auth and org scoping on all job read/write endpoints.
- Enforce server-side status transition rules (`draft -> ... -> approved`).
- Keep client transcript scrubbing and add server-side privacy policy enforcement.
- Done when:
  - Canonical job state lives server-side.
  - Cross-org data access is denied and tested.
  - Browser/mobile local state is cache/queue only.

### 4) Phase 3: Real providers (transcription + extraction)

- Implement production transcription and extraction paths in backend adapters.
- Keep current provider-ready fallback behavior as resilience path.
- Enforce strict structured extraction schema validation before persistence.
- Done when:
  - Live provider path is default.
  - Invalid provider output is rejected or downgraded safely.
  - Contract tests cover valid, malformed, and timeout/error scenarios.

### 5) Phase 4: Mobile capture + approve/send flow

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
4. Connect real transcription and structured extraction providers behind backend endpoints. `In Progress` (Deepgram + OpenAI Structured Outputs wiring complete; strict-mode hardening complete; remaining: live credential rollout and production validation.)
5. Move persistence authority from HTTP fallback cache behavior to durable backend job storage implementation. `In Progress` (queue/sync, durability, transcript policy, encryption-at-rest, key-ring rotation migration, strict persistence write gating, `/health/ready` controls, journal storage upgrade, and journal startup rewrite remediation are complete; verification passed after remediation; remaining: final reviewer sign-off to close Phase 2).

