# NEXT STEPS

Updated: 2026-05-14
Project root: `C:\Users\Nick\Documents\tradeflow`

## P0 (next delivery-critical work)

### 1) Real provider integrations (transcription + structured extraction)

- Wire production providers behind server-side endpoints (do not expose provider secrets in browser code).
- Keep existing adapter contracts in `src/adapters.js` so fallback behavior remains intact.
- Add environment-based provider selection for local/staging/prod.
- Done when:
  - Voice-note processing calls live provider paths by default.
  - Provider failures degrade cleanly to existing fallback adapters.
  - Contract tests cover valid, malformed, and error responses.

### 2) Server-backed persistence and authoritative workflow state

- Add a backend job store and move repository authority from browser-only storage to server APIs.
- Keep transcript scrubbing/privacy policy explicit at the persistence boundary.
- Enforce valid status transitions server-side (`draft -> ... -> approved`).
- Done when:
  - Jobs survive browser/device loss.
  - Browser storage is cache-only (or removed) for canonical records.
  - Server rejects invalid/tampered status or payload updates.

### 3) Auth and organization scoping

- Add authentication and tenant/org scoping to every job read/write.
- Ensure user-to-org membership checks gate API access.
- Done when:
  - Every persisted record has org ownership metadata.
  - Cross-org access attempts are denied and tested.

### 4) Send channel implementation after approve

- Replace `ApproveAndSendJobUseCase` status-only behavior with real outbound dispatch (SMS/email/provider API).
- Capture send attempts, delivery status, and retry-safe idempotency keys.
- Done when:
  - Approve action triggers a tracked outbound message.
  - Failures surface actionable status in UI and logs.

## P1 (hardening and scale-up)

### 1) CI evolution

- Extend `.github/workflows/node-tests.yml` beyond basic unit/integration execution.
- Add checks for lint/style, coverage thresholds, and security/static analysis.
- Add a matrix for supported Node versions and fail-fast reporting for adapter/provider contract tests.
- Done when:
  - PRs block on quality + security gates.
  - CI output clearly separates unit, integration, and provider-contract failures.

### 2) Operational readiness for provider + send paths

- Add structured logging, request correlation IDs, and basic metrics (provider latency, fallback rate, send success rate).
- Add runbooks for degraded mode (provider outage, storage outage, send outage).
- Done when:
  - On-call can identify and triage failures from logs/metrics without local reproduction.
