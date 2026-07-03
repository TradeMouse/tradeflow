# PHASE 5 STEP 2 RELIABILITY RUNBOOKS

Updated: 2026-05-27  
Service: `tradeflow-backend` (`http://localhost:4180` by default)

## Quick Setup (copy/paste)

```powershell
$BaseUrl = "http://localhost:4180"
$Token = $env:TRADEFLOW_INCIDENT_TOKEN   # Load from secret store/session env
$OrgId = $env:TRADEFLOW_INCIDENT_ORG     # Example: org-demo
$RequestId = "ops-$(Get-Date -Format 'yyyyMMddHHmmss')"
```

Request-id correlation check (use in every incident):

```powershell
curl.exe -sS -D - -H "x-request-id: $RequestId" "$BaseUrl/health"
# Verify response header: x-tradeflow-request-id: <same value as $RequestId>
```

## Incident redaction and comms hygiene (required)

### Never share in tickets/chat/email

- Bearer tokens, API keys, or secret env values (for example `Authorization`, `TRADEFLOW_*_KEY`).
- Full auth/session headers (`Authorization`, `Cookie`, `Set-Cookie`, `x-api-key`).
- Direct customer identifiers (name, phone, email, address, account-linked job IDs).
- Message body content and raw transcript snippets.
- Raw request/response bodies from incident probes unless fields are explicitly sanitized to reason/status metadata only.
- Full media URLs (especially signed URLs) or blob/object store links.
- Host-specific local file paths and usernames unless that exact path is required for root cause.

### Copy-safe command patterns

```powershell
# Load sensitive values into session variables first; never paste inline secrets in shared snippets.
$env:TRADEFLOW_INCIDENT_TOKEN = "<token-from-secret-store>"
$env:TRADEFLOW_INCIDENT_ORG = "org-demo"

curl.exe -sS -D - -H "Authorization: Bearer $env:TRADEFLOW_INCIDENT_TOKEN" `
  -H "x-tradeflow-org: $env:TRADEFLOW_INCIDENT_ORG" `
  -H "x-request-id: $RequestId" `
  "$BaseUrl/metrics"
```

```powershell
# Redact a header dump before sharing it.
$safeHeaders = $rawHeaders `
  -replace '(?im)^Authorization:\s*Bearer\s+.+$', 'Authorization: Bearer <redacted>' `
  -replace '(?im)^Cookie:\s*.+$', 'Cookie: <redacted>'
```

```powershell
# Share only sanitized incident metadata (reason/status/request-id), never full payload bodies.
$safeIncident = [ordered]@{
  requestId = $RequestId
  route = "POST /api/providers/transcribe"
  statusCode = 503
  reason = "provider_unavailable"
  org = "<redacted-org>"
}
$safeIncident | ConvertTo-Json -Depth 4
```

### Pre-share checklist (60 seconds)

1. Remove tokens/keys/cookies from commands, headers, screenshots, and logs.
2. Replace customer identifiers, message text, and transcript content with placeholders.
3. Replace full media URLs and machine-specific paths with `<redacted-url>` and `<redacted-path>`.
4. Confirm at least one correlation handle remains (`x-tradeflow-request-id`, UTC timestamp, route pattern, status code).
5. Confirm shared snippets include only route/status/reason/request-id metadata (no raw payloads or customer content).

## Reliability Metrics Gate (coding slice command path)

Run from repo root:

```powershell
C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd run reliability:metrics-gate
```

Or from backend app scope:

```powershell
C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/backend run reliability:metrics-gate
```

Expected gate coverage includes `/health`, `/health/ready`, `/metrics`, and request-id header behavior (`x-request-id` -> `x-tradeflow-request-id`).

Latest execution evidence (2026-05-27):

- Baseline command: `C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd run reliability:metrics-gate`
- Baseline result: `PASS` (`Required checks failed: 0/4`)
- Enforced-threshold command:
  - `set TRADEFLOW_METRICS_GATE_HTTP_5XX_RATE_MAX=0.01`
  - `C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd run reliability:metrics-gate`
- Enforced-threshold result: `PASS` (`Required checks failed: 0/5`, including `http 5xx rate <= 1.00%`)
- Scope: local backend runtime (`http://127.0.0.1:4180`) with org scope `org-demo`
- Notes: threshold parser treats values `<=1` as ratio, so `0.01` represents `1.00%`.
- Baseline snapshot automation result: `PASS` using `reliability:metrics-report`, artifacts:
  - `tmp/reliability-reports/reliability-report-20260527-195742Z.json`
  - `tmp/reliability-reports/reliability-report-20260527-195742Z.md`
- Trend automation result: `STEADY` (latest vs previous snapshot), sample run:
  - latest: `tmp/reliability-reports/reliability-report-20260527-195743Z.json`
  - previous: `tmp/reliability-reports/reliability-report-20260527-195742Z.json`

### Recurring reliability snapshot report automation

Run from repo root:

```powershell
C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd run reliability:metrics-report
```

Or from backend app scope:

```powershell
C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/backend run reliability:metrics-report
```

Default output artifacts are written to:

- `tmp/reliability-reports/reliability-report-<timestamp>.json`
- `tmp/reliability-reports/reliability-report-<timestamp>.md`

Useful environment overrides:

- `TRADEFLOW_METRICS_REPORT_URL` (default `http://127.0.0.1:4180/metrics`)
- `TRADEFLOW_METRICS_REPORT_HEALTH_URL` (default derived from metrics URL origin + `/health`)
- `TRADEFLOW_METRICS_REPORT_READY_URL` (default derived from metrics URL origin + `/health/ready`)
- `TRADEFLOW_METRICS_REPORT_TOKEN` / `TRADEFLOW_METRICS_REPORT_ORG_ID`
- `TRADEFLOW_METRICS_REPORT_OUTPUT_DIR`
- `TRADEFLOW_METRICS_REPORT_FAIL_ON_BREACH=true` (optional non-zero exit when required KPI checks breach thresholds)
- Optional thresholds (report-specific or gate-compatible aliases):  
  `TRADEFLOW_METRICS_REPORT_TRANSCRIPTION_FALLBACK_RATE_MAX`,  
  `TRADEFLOW_METRICS_REPORT_TRANSCRIPTION_FAILURE_RATE_MAX`,  
  `TRADEFLOW_METRICS_REPORT_EXTRACTION_FAILURE_RATE_MAX`,  
  `TRADEFLOW_METRICS_REPORT_SEND_SUCCESS_RATE_MIN`,  
  `TRADEFLOW_METRICS_REPORT_HTTP_5XX_RATE_MAX`

### Reliability trend comparison automation

Compares latest vs previous reliability report JSON snapshots and emits:

- `Status: REGRESSION | STEADY | IMPROVED | INSUFFICIENT_DATA`
- KPI deltas (`latest - previous`) for:
  - `sendSuccessRate`
  - `transcriptionFallbackRate`
  - `transcriptionFailureRate`
  - `extractionFailureRate`
  - `http5xxRate`

Run from repo root:

```powershell
C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd run reliability:metrics-trend
```

Or from backend app scope:

```powershell
C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/backend run reliability:metrics-trend
```

Environment overrides:

- `TRADEFLOW_METRICS_TREND_DIR` (default `tmp/reliability-reports`)
- `TRADEFLOW_METRICS_TREND_LATEST_FILE` (optional explicit latest report file path)
- `TRADEFLOW_METRICS_TREND_PREVIOUS_FILE` (optional explicit previous report file path)
- `TRADEFLOW_METRICS_TREND_REGRESSION_TOLERANCE_PERCENT` (default `0.25`)
- `TRADEFLOW_METRICS_TREND_FAIL_ON_REGRESSION` (default `false`; exits non-zero only when `true` and status is `REGRESSION`)

---

## 1) Provider outages or degradation

### Trigger conditions

- `GET /health/ready` returns `503` and body shows `providerReadiness.strictMode=true` with `providerReadiness.ready=false`.
- `GET /metrics` shows rising `metrics.provider.transcription.failure` or `metrics.provider.extraction.failure`.
- `metrics.provider.*.fallbackRate` spikes above normal baseline.
- Provider endpoints (`POST /api/providers/transcribe`, `POST /api/providers/extract`) return `5xx` or strict-mode `422/503`.

### Triage commands

```powershell
curl.exe -sS -D - -H "x-request-id: $RequestId" "$BaseUrl/health/ready"
curl.exe -sS -D - -H "x-request-id: $RequestId" "$BaseUrl/health"

$metrics = curl.exe -sS `
  -H "Authorization: Bearer $Token" `
  -H "x-tradeflow-org: $OrgId" `
  -H "x-request-id: $RequestId" `
  "$BaseUrl/metrics" | ConvertFrom-Json
$metrics.metrics.provider.transcription | ConvertTo-Json -Depth 8
$metrics.metrics.provider.extraction | ConvertTo-Json -Depth 8
$metrics.metrics.http.'POST /api/providers/transcribe' | ConvertTo-Json -Depth 8
$metrics.metrics.http.'POST /api/providers/extract' | ConvertTo-Json -Depth 8
```

### Likely causes

- Missing/invalid provider credentials (`TRADEFLOW_DEEPGRAM_API_KEY`, `TRADEFLOW_OPENAI_API_KEY`).
- Provider strict mode enabled with incomplete provider config (`provider_configuration_missing`).
- Upstream timeout/network/provider HTTP failures (reason keys like `*_timeout`, `*_http_*`, `provider_unavailable`).
- Invalid provider output in strict mode (`provider_output_invalid` style reasons).

### Mitigations

1. Fix provider credentials/config and restart backend if env vars changed.
2. If strict mode is blocking recovery, temporarily set `TRADEFLOW_PROVIDER_STRICT_MODE=false` to allow fallback behavior, then restart.
3. Confirm URL policy is not accidentally blocking valid hosts (`TRADEFLOW_PROVIDER_URL_STRICT_MODE`, `TRADEFLOW_PROVIDER_ALLOWED_HOSTS`).
4. Keep request IDs on all probes to correlate with backend logs.

### Rollback / escalation

1. If error rate remains high for 10+ minutes after config correction, escalate to provider owner/on-call with recent reason counters from `/metrics`.
2. If fallback mode is used as temporary rollback, open a follow-up to re-enable strict mode after provider stability is confirmed.

### Verification

1. `GET /health/ready` returns `200` with `ready=true`.
2. `providerReadiness.transcription.configured=true` and `providerReadiness.extraction.configured=true` in `/health`.
3. `metrics.provider.*.failure` stops climbing and fallback rate returns to baseline.
4. Metrics gate command passes.

---

## 2) Storage degradation or readiness failures

### Trigger conditions

- `GET /health/ready` returns `503` with `persistenceStrictMode=true` and `persistence.persisted=false`.
- `GET /health` shows `persistence.degraded=true` and `persistence.reason` like:
  - `file_write_failed`
  - `snapshot_file_read_failed` / `wal_file_read_failed`
  - `corrupt_store_recovered` / `corrupt_store_unrecoverable`
  - `wal_tail_corrupt_unrecoverable`
- `GET /health` may show `persistence.persisted=true` with reason `wal_tail_corrupt_recovered` after the backend rewrites the WAL to the valid prefix; readiness should pass, but the `.corrupt-*` backup still needs audit.
- Read/write failures may include `persistence.detail` with a sanitized filesystem code such as `EACCES:open`, `EISDIR:read`, or `ENOTDIR:open`.
- Write paths return `503` with error `Durable persistence required in strict mode (...)`.

### Triage commands

```powershell
curl.exe -sS -D - -H "x-request-id: $RequestId" "$BaseUrl/health/ready"
curl.exe -sS -D - -H "x-request-id: $RequestId" "$BaseUrl/health"

$metrics = curl.exe -sS `
  -H "Authorization: Bearer $Token" `
  -H "x-tradeflow-org: $OrgId" `
  -H "x-request-id: $RequestId" `
  "$BaseUrl/metrics" | ConvertFrom-Json
$metrics.metrics.send | ConvertTo-Json -Depth 8
$metrics.metrics.http.'POST /api/jobs/:id/send' | ConvertTo-Json -Depth 8

# Inspect persisted data artifacts (default paths under apps/backend/data)
Get-ChildItem -Force "C:\Users\Nick\Documents\tradeflow\apps\backend\data"
```

### Likely causes

- Filesystem write/read failure on snapshot or WAL files.
- Corrupted snapshot or WAL tail recovered into `.corrupt-*` backup.
- Permission or disk-capacity issues on backend data directory.
- Strict persistence mode exposing an existing durability issue.

### Mitigations

1. Restore filesystem health (permissions, free space, directory availability).
2. If corruption was recovered, inspect `.corrupt-*` backup files and reconcile missing records from last known good backup; successful WAL-tail recovery should keep strict readiness online after the valid prefix is rewritten.
3. Restart backend after storage remediation.
4. If service availability is critical during repair, temporarily set `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE=false` and restart (degraded-write mode), then re-enable strict mode after fix.

### Rollback / escalation

1. Escalate immediately when reasons include unrecoverable corruption (`*_unrecoverable`) or repeated `file_write_failed`.
2. If strict mode is rolled back for continuity, document start/end times and ownership for strict-mode restoration.

### Verification

1. `GET /health/ready` returns `200` with `ready=true`.
2. `GET /health` shows `persistence.persisted=true`, `degraded=false`, `reason` stable (`durable`, `wal_tail_corrupt_recovered`, or expected startup state).
3. A write path succeeds (`POST /api/jobs/:id/send` or `PUT /api/jobs/:id`) and response `persistence.persisted=true`.
4. Metrics gate command passes.

---

## 3) Send pipeline failures

### Trigger conditions

- `POST /api/jobs/:id/send` returns non-`200` (especially `5xx`).
- `GET /metrics` shows rising `metrics.send.failure`.
- High replay volume (`metrics.send.replayed`) indicating repeated retries.
- `metrics.http.'POST /api/jobs/:id/send'.statusCounts` shows growing `4xx/5xx`.

### Triage commands

```powershell
$JobId = "<existing-job-id>"
$IdempotencyKey = "send-ops-$(Get-Date -Format 'yyyyMMddHHmmss')"

curl.exe -sS -D - -X POST "$BaseUrl/api/jobs/$JobId/send" `
  -H "Authorization: Bearer $Token" `
  -H "x-tradeflow-org: $OrgId" `
  -H "Idempotency-Key: $IdempotencyKey" `
  -H "x-request-id: $RequestId" `
  -H "Content-Type: application/json" `
  --data "{\"channel\":\"sms\",\"recipient\":\"+15555550100\",\"message\":\"Operator probe\"}"

# Replay check with same idempotency key (should return replayed=true, not duplicate send)
curl.exe -sS -D - -X POST "$BaseUrl/api/jobs/$JobId/send" `
  -H "Authorization: Bearer $Token" `
  -H "x-tradeflow-org: $OrgId" `
  -H "Idempotency-Key: $IdempotencyKey" `
  -H "x-request-id: $RequestId" `
  -H "Content-Type: application/json" `
  --data "{\"channel\":\"sms\",\"recipient\":\"+15555550100\",\"message\":\"Operator probe\"}"

$metrics = curl.exe -sS `
  -H "Authorization: Bearer $Token" `
  -H "x-tradeflow-org: $OrgId" `
  -H "x-request-id: $RequestId" `
  "$BaseUrl/metrics" | ConvertFrom-Json
$metrics.metrics.send | ConvertTo-Json -Depth 8
$metrics.metrics.http.'POST /api/jobs/:id/send' | ConvertTo-Json -Depth 8
```

### Likely causes

- Auth token failure (`401`) or org mismatch (`403`).
- Missing job (`404`) or invalid payload (`422`).
- Persistence failure on send save path (`503`, `send_delivery_persist_failed` behavior).
- Retry logic issuing too many duplicate attempts with new idempotency keys.

### Mitigations

1. Correct auth/org headers and payload shape (`channel`, `recipient`, optional `message`).
2. Reuse the same `Idempotency-Key` when retrying the same send attempt; generate a new key only for a new intended send.
3. If failures include persistence errors, follow Storage runbook immediately.
4. Keep `x-request-id` on each retry for log/metric correlation.

### Rollback / escalation

1. If send failures are storage-related or sustained across orgs, escalate to backend/storage owners.
2. If customer impact is active, pause automated retries that mint new idempotency keys until root cause is controlled.

### Verification

1. Send endpoint returns `200` with `idempotency.replayed=false` on first attempt.
2. Repeat with same key returns `200` and `idempotency.replayed=true`.
3. `metrics.send.failure` plateaus and `metrics.send.success` resumes growth.
4. Metrics gate command passes.
