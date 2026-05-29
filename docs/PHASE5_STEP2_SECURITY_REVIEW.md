# PHASE 5 Step 2 Security Review - Reliability Operations

Date: 2026-05-20  
Reviewer: `security` specialist  
Scope: Step 2 reliability additions for backend observability, request correlation, and operational readiness.

## Findings (Ordered by Severity)

### High

#### H-01 - `/metrics` is unauthenticated and cross-origin readable

- Evidence target (file/surface):
  - `apps/backend/src/server.js:113`-`apps/backend/src/server.js:119` exposes `GET /metrics` without auth checks.
  - `apps/backend/src/server.js:2121` sets `Access-Control-Allow-Origin: *`.
  - `tests/backend-provider-endpoints.integration.test.js:602`-`tests/backend-provider-endpoints.integration.test.js:604` validates `GET /metrics` success without auth headers.
  - `apps/backend/README.md:58` and `apps/backend/README.md:94` document auth for `/api/*` while describing `/metrics` telemetry contents.
- Risk statement:
  - Any reachable caller can enumerate internal route activity, provider fallback/error behavior, and send volume. With wildcard CORS, browser-originated requests can exfiltrate this telemetry, increasing internal data leakage and attacker reconnaissance value.
- Mitigation:
  - Require authn/authz on `/metrics` (for example service/operator token or admin scope).
  - Default to fail-closed exposure via config (for example `TRADEFLOW_METRICS_ENABLED` + bind to private interface only).
  - Remove wildcard CORS for observability endpoints (or exclude `/metrics` from CORS exposure).
  - Add integration tests that assert unauthenticated `/metrics` returns `401/403`.

### Medium

#### M-01 - Request-id trust boundary allows client-controlled trace identity

- Evidence target (file/surface):
  - `apps/backend/src/observability.js:60`-`apps/backend/src/observability.js:63` accepts inbound `x-request-id`, `x-correlation-id`, or `x-tradeflow-request-id`.
  - `apps/backend/src/server.js:73` reflects selected value to `x-tradeflow-request-id`.
  - `tests/backend-provider-endpoints.integration.test.js:539`-`tests/backend-provider-endpoints.integration.test.js:551` enforces honoring inbound request id.
- Risk statement:
  - Untrusted clients can set authoritative correlation IDs used in logs/responses, enabling trace spoofing, confusing incident timelines, and cross-system correlation abuse.
- Mitigation:
  - Always generate a server request id; store client-provided id separately as `clientRequestId`.
  - Trust external request IDs only from a verified proxy boundary.
  - Add provenance markers (for example `requestIdSource=server|proxy|client`) in logs.
  - Add tests for malformed/replayed/spoofed correlation headers and precedence rules.

#### M-02 - Structured logs lack explicit sensitive-data guardrails and regression tests

- Evidence target (file/surface):
  - `apps/backend/src/observability.js:108`-`apps/backend/src/observability.js:115` logs request metadata including `path` and `orgId`.
  - `apps/backend/src/server.js:313`-`apps/backend/src/server.js:320` logs unhandled error metadata.
  - `apps/backend/src/server.js:398`-`apps/backend/src/server.js:403`, `apps/backend/src/server.js:460`-`apps/backend/src/server.js:464`, and `apps/backend/src/server.js:629`-`apps/backend/src/server.js:634` log provider/send failure context.
  - `apps/backend/README.md:97` documents structured JSON logging, while test coverage focuses on metrics/request-id behavior (`tests/backend-provider-endpoints.integration.test.js:539`-`tests/backend-provider-endpoints.integration.test.js:614`) rather than log redaction assertions.
- Risk statement:
  - Current fields are mostly operational, but without an enforced log schema/redaction policy, future changes can unintentionally leak tenant or sensitive request context into centralized logs and incident threads.
- Mitigation:
  - Define a strict logging schema (allowlist only); explicitly ban transcript/customer/message/auth fields.
  - Normalize logged paths to route patterns only; avoid raw path segments where possible.
  - Add automated tests that assert sensitive payload fields never appear in log events.
  - Add a redaction helper gate for all `observability.log(...)` calls.

#### M-03 - Metrics key cardinality can be abused through unbounded unknown route patterns

- Evidence target (file/surface):
  - `apps/backend/src/observability.js:249` returns raw `normalizedPath` for unknown routes.
  - `apps/backend/src/observability.js:93`-`apps/backend/src/observability.js:96` uses route key as map key and creates buckets dynamically.
- Risk statement:
  - High-cardinality path spraying can grow in-memory metrics state and degrade service stability, while also polluting telemetry quality.
- Mitigation:
  - Bucket unknown paths into a constant label (for example `/unknown`).
  - Enforce cardinality limits/eviction for route keys.
  - Add abuse tests that send randomized paths and verify bounded memory/cardinality behavior.

### Low

#### L-01 - Operational runbook safety for Step 2 incidents is incomplete

- Evidence target (file/surface):
  - `docs/NEXT_STEPS.md:220` still lists runbooks for provider outages, storage degradation, and send failures as pending.
  - `docs/archive/phase3/PHASE3_LIVE_ROLLOUT_CHECKLIST.md:98` asks operators to capture failing payload metadata but does not define redaction/sanitization requirements.
  - `apps/backend/README.md:143`-`apps/backend/README.md:146` gives credential bootstrap basics but no incident comms hygiene checklist.
- Risk statement:
  - During active incidents, operators may copy sensitive payload/context into chat, tickets, or shell history without a consistent safety protocol.
- Mitigation:
  - Publish dedicated incident runbooks for: provider outage, persistence degradation, send failure replay.
  - Add a comms hygiene section: redact tokens, customer identifiers, media URLs, request bodies, and local host paths before sharing.
  - Provide copy-safe command patterns that avoid inline secrets.

## Remediation Update (2026-05-20)

- **H-01 status: Closed**
  - `/metrics` now requires bearer auth + org scope checks.
  - `/metrics` no longer emits wildcard CORS exposure headers.
  - Integration coverage now asserts unauthenticated `/metrics` returns `401`.
- **M-01 status: Closed**
  - Server now always issues canonical `x-tradeflow-request-id`.
  - Client-provided correlation ids are preserved separately as `x-tradeflow-client-request-id`.
  - Structured request logs now include `requestIdSource` + `clientRequestId` provenance fields.

## Final Verdict (Historical Snapshot Before T-176)

**Conditionally Approved (residual medium findings pending at that time)**

Remaining follow-ups before broad production exposure at that review point:

1. Implement **M-02/M-03** guardrails and add regression tests.  
2. Publish and adopt runbooks described in **L-01** for incident operations.

## Re-Review Update (2026-05-20)

Scope validated against current code and integration tests:

- `apps/backend/src/server.js`
- `apps/backend/src/observability.js`
- `tests/backend-provider-endpoints.integration.test.js`
- `apps/backend/scripts/reliability-metrics-gate.mjs`

Result:

- **H-01 (`/metrics` exposure): Closed**
  - Verified `/metrics` requires bearer auth and org scoping in handler flow.
  - Verified `/metrics` is excluded from wildcard CORS headers.
  - Verified test coverage passes for unauthenticated access rejection.
- **M-01 (request-id trust boundary): Closed**
  - Verified server always issues canonical `x-tradeflow-request-id` (UUID).
  - Verified client-provided IDs are preserved only as `x-tradeflow-client-request-id` plus provenance fields.
  - Verified integration tests pass for canonical-vs-client request-id behavior.

Residual risks (post-closure):

1. **Medium - Non-production default bearer tokens remain known values**
   - `resolveAuthTokenMap(...)` still falls back to `dev-local-token`/`dev-other-token` outside production.
   - If a non-production environment is network-reachable, metrics and API data remain protected only by shared default tokens.
2. **Medium - M-02 log schema/redaction regression guardrails still pending**
   - No strict automated assertion yet that future log additions cannot leak sensitive payload data.
3. **Medium - M-03 unknown-route metrics cardinality controls still pending**
   - Unknown paths can still create additional per-route metric buckets.

Updated verdict (at this re-review point): **Conditionally Approved** (H-01 and M-01 closed; residual medium findings remained).  
Superseded by the T-176 closeout section below.

## Post-Implementation Closeout (2026-05-20, T-176)

Scope validated:

- `apps/backend/src/observability.js`
- `apps/backend/src/server.js`
- `tests/backend-observability.test.js`
- `tests/backend-provider-endpoints.integration.test.js`

Verification run:

- `node --test tests/backend-observability.test.js tests/backend-provider-endpoints.integration.test.js` -> `46/46` passing.

Finding closure status:

- **M-02 (Structured logs guardrails): Closed**
  - Structured logging now enforces explicit per-event allowlists (`LOG_EVENT_FIELD_ALLOWLIST`) and sensitive-key suppression (`SENSITIVE_LOG_FIELD_KEY_PATTERN`) in `apps/backend/src/observability.js`.
  - Unknown and unallowlisted fields are dropped by default through `buildSafeLogFields(...)`.
  - Regression coverage added in `tests/backend-observability.test.js` (`structured logging allowlist drops sensitive and unknown payload fields`).
- **M-03 (Unknown-route metrics cardinality): Closed**
  - Unknown routes now normalize to `/_unknown` and are clamped to known route patterns + `/_unknown` in `apps/backend/src/observability.js`.
  - Regression coverage verifies bounded cardinality in both unit (`tests/backend-observability.test.js`) and integration (`tests/backend-provider-endpoints.integration.test.js`) tests.

Residual risks:

1. **Medium - Non-production default bearer tokens remain known values**
   - `apps/backend/src/server.js` defaults to `dev-local-token` and `dev-other-token` outside production when explicit token map is not provided.
   - Recommended: treat as development-only and require explicit token configuration for all shared/staging environments.
2. **Low - Incident comms/runbook hygiene follow-through (L-01)**
   - Runbook process should continue enforcing redaction of customer identifiers, payload fragments, and tokens in shared evidence.

Final gate recommendation:

- **Conditionally Approved** for Step 2 closeout.  
  High and previously open medium technical controls (H-01, M-01, M-02, M-03) are now closed in code + tests. Remaining risk is configuration/operations hardening for non-production environments.

## T-179 Security Gate Update (2026-05-20)

Scope validated for this gate:

- `apps/backend/src/server.js`
- `tests/backend-provider-endpoints.integration.test.js`
- `apps/backend/.env.example`
- `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md`
- `apps/backend/README.md`
- `docs/NEXT_STEPS.md`
- `docs/PHASE5_STEP2_SECURITY_REVIEW.md`

Verification run:

- `node --test tests/backend-provider-endpoints.integration.test.js --test-name-pattern "non-production mode does not allow dev token fallback|non-production mode allows explicit insecure dev token fallback opt-in|/metrics requires bearer auth"` -> passing (`45/45`).

Findings by severity for T-177/T-178 scope:

- **High:** None open.
- **Medium:** None open in this scoped gate.
- **Low:**
  1. `TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS=true` intentionally re-enables known shared dev tokens (`dev-local-token`, `dev-other-token`) in non-production. This is acceptable only for local/dev usage and remains a deployment hygiene risk if enabled in shared environments.
  2. Runbook safety controls are now documented, but incident redaction quality still depends on operator execution during live response.

Residual risk status updates:

1. **Non-production default token posture:**  
   - **Default behavior now fail-closed (closed as a medium finding).**  
   - Residual risk downgraded to **Low**, limited to explicit insecure opt-in misuse.
2. **Runbook hygiene:**  
   - **Documentation baseline completed (closed as missing-control gap).**  
   - Residual risk is **Low operational enforcement**.

Recommendation:

- **Conditionally Approved.**  
  The code-level hardening in T-177 and doc/runbook hardening in T-178 are in place and validated. Remaining exposure is operational/configuration discipline, not a blocker for this slice.
