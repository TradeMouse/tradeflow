# PHASE 3 LIVE ROLLOUT CHECKLIST

Updated: 2026-05-16
Scope: Step 2 operational runbook for real-provider rollout (`/api/providers/transcribe`, `/api/providers/extract`) in `C:\Users\Nick\Documents\tradeflow`.

## 1) Owners and prerequisites

- ENGINEER release lead assigned.
- Backend operator/SRE assigned.
- Security approver assigned.
- Tester verifier assigned.
- On-call and rollback communications channel assigned.
- Step 1 URL safety policy controls merged (`TRADEFLOW_PROVIDER_URL_STRICT_MODE`, `TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP`, `TRADEFLOW_PROVIDER_ALLOWED_HOSTS`).
- Verification baseline is green: `node --test tests/*.test.js` passed (82/82 on 2026-05-16).

## 2) Environment configuration gates

- `TRADEFLOW_DEEPGRAM_API_KEY` is set.
- `TRADEFLOW_OPENAI_API_KEY` is set.
- `TRADEFLOW_PROVIDER_STRICT_MODE=true` for production cutover.
- `TRADEFLOW_PROVIDER_URL_STRICT_MODE=true`.
- `TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP=false` outside local development.
- `TRADEFLOW_PROVIDER_ALLOWED_HOSTS` is set to approved hosts (example: `api.deepgram.com,api.openai.com`).
- `NODE_ENV=production`.
- `TRADEFLOW_AUTH_TOKENS` is valid JSON with non-dev token mappings.
- Optional strict durability gate is explicitly chosen:
  - `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE=true` for fail-closed persistence readiness, or
  - `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE=false` with documented risk acceptance.
- Provider timeout env vars (if set) stay within `1000-180000` ms.

## 3) Dry-run preflight (no live provider calls)

Run one of:

```powershell
# Repo root
npm run provider:dry-run

# Backend app scope
npm.cmd --prefix apps/backend run provider:dry-run
```

Expected semantics:

- Required check failure: output contains `FAIL`; process exits `1`.
- Required checks pass with advisories: output contains `PASS (with advisories)`; process exits `0`.
- All checks pass: output contains `PASS`; process exits `0`.
- Script is config/readiness analysis only and does not call live provider endpoints.

## 4) Readiness gate before canary

- Start backend with rollout env.
- `GET /health` returns `200` and `providerReadiness` shows:
  - `strictMode=true`
  - `ready=true`
  - `transcription.configured=true`
  - `extraction.configured=true`
- `GET /health/ready` returns `200` with `ready=true`.

## 5) Canary execution (single org)

- Send one authenticated audio request to `POST /api/providers/transcribe`.
- Send one authenticated extraction request to `POST /api/providers/extract`.
- Require for both calls:
  - HTTP `200`
  - `meta.source=provider`
  - `meta.usedFallback=false`
  - `meta.reason=validated_deepgram_output` (transcribe) and `meta.reason=validated_openai_output` (extract)
- Run one end-to-end job status transition through `PUT /api/jobs/:id`; confirm persistence metadata reports `persisted=true`.

### Canary execution record (2026-05-16)

- Dry-run preflight in strict production posture passed (`node apps/backend/scripts/provider-rollout-dry-run.mjs`): required checks `8/8`, advisories `0`.
- Readiness gate passed in strict mode: `GET /health/ready` returned `200` with `ready=true`.
- Transcription canary passed: `POST /api/providers/transcribe` returned `200`, `meta.source=provider`, `meta.usedFallback=false`, `meta.reason=validated_deepgram_output`.
- Extraction canary passed: `POST /api/providers/extract` returned `200`, `meta.source=provider`, `meta.usedFallback=false`, `meta.reason=validated_openai_output`.
- Persistence canary passed: authenticated `PUT /api/jobs/:id` (`draft -> recording_added`) returned `200` with `persistence.persisted=true` and `reason=durable` on both writes.
- Post-cutover targeted regression gate passed: `node --test tests/backend-provider-pipeline.test.js tests/provider-phase3-contract.test.js tests/backend-provider-endpoints.integration.test.js` (`50/50`).
- Expanded provider contract coverage is green: `node --test tests/provider-phase3-contract.test.js tests/backend-provider-pipeline.test.js` (`23/23`).
- Live short latency probe (3 calls each, strict mode):
  - Transcribe: success `3/3`, min `128.19ms`, p50 `154.18ms`, p95 `480.77ms`, max `480.77ms`, avg `254.38ms`.
  - Extract: success `3/3`, min `1924.64ms`, p50 `1999.63ms`, p95 `2029.68ms`, max `2029.68ms`, avg `1984.65ms`.

## 6) Rollback triggers and actions

Immediate rollback triggers:

- `GET /health/ready` flips to `503`.
- Repeated provider endpoint `5xx/502` failures.
- Canary success rate drops below agreed threshold (recommended: `<95%` over 5 minutes).
- Strict persistence mode returns `503` durability failures.

Rollback actions:

- Set `TRADEFLOW_PROVIDER_STRICT_MODE=false` and redeploy.
- Keep URL safety controls enabled.
- Reduce/revert canary traffic.
- Capture only sanitized failure metadata (request-id, route pattern, status, reason); do not share raw payloads or customer content.
- Follow copy-safe incident hygiene from `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md`.

## 7) Phase 3 completion gates and remaining work

Required to close rollout:

- Sustained healthy readiness during cutover window.
- Canary calls succeed without fallback usage.
- Auth/org behavior remains correct.
- Post-cutover targeted suite passes:
  - `node --test tests/backend-provider-pipeline.test.js tests/provider-phase3-contract.test.js tests/backend-provider-endpoints.integration.test.js`

Remaining Phase 3 work after this checklist:

- Complete: larger-sample SLO sign-off probe executed (`sample size 40`) and recorded in `docs/PHASE3_PROVIDER_SLO.md`.
- Next milestone: move execution focus to Phase 4 mobile capture + approve/send flow implementation.
