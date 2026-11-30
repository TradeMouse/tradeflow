# Tradeflow Backend Scaffold

Backend authority baseline for jobs with:

- Bearer-token auth
- Org scoping on all job endpoints
- Selectable snapshot/journal persistence with in-memory state and durability metadata
- Provider pipeline endpoints for transcription and structured extraction

## Run

From `C:\Users\Nick\Documents\tradeflow\apps\backend`:

```powershell
npm start
```

Default URL: `http://localhost:4180`

## Production hosting

For a physical Android pilot or production rollout, host the backend behind HTTPS. The recommended recipe is a VPS running Docker Compose with Caddy reverse-proxying to the backend container and a persistent host-mounted data directory.

See docs/BACKEND_HOSTING_VPS_CADDY.md for the deployment template, Caddyfile, environment contract, and mobile backend URL guidance.


Consistent env-backed startup (loads `apps/backend/.env` into process env, then starts backend):

```powershell
npm run start:env
```

Stop backend by configured env port (`TRADEFLOW_BACKEND_PORT` from `apps/backend/.env`, default `4180`):

```powershell
npm run stop:env
```

## Auth model (starter)

Pass an Authorization header:

```text
Authorization: Bearer dev-local-token
```

Optional org header:

```text
x-tradeflow-org: org-demo
```

Built-in dev tokens (explicit non-production opt-in only):

- `dev-local-token` => `org-demo`
- `dev-other-token` => `org-other`

If `x-tradeflow-org` does not match the token org, request is denied.

Auth hardening:

- Default behavior is fail-closed: missing/invalid `TRADEFLOW_AUTH_TOKENS` does not authenticate protected endpoints.
- Legacy shared dev-token fallback is disabled by default and can be enabled only in explicit local development context:
  - `TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS=true`
  - `TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT=true`
  - `NODE_ENV=development` (or `NODE_ENV=test` for isolated test contexts)
- Keep insecure fallback disabled for shared/staging environments.

## API

- `GET /health`
- `GET /health/ready`
- `GET /metrics`
- `GET /api/jobs`
- `GET /api/jobs/:id`
- `PUT /api/jobs/:id`
- `POST /api/jobs/:id/send`
- `POST /api/providers/transcribe`
- `POST /api/providers/extract`

All `/api/jobs*`, `/api/providers/*`, and `/metrics` endpoints require auth + org scope.

Self-serve organization signup (primary path for new clients):

- `POST /api/billing/signup/start` — public. Body `{ "orgName", "email" }`. Validates work email, enforces **one org per email**, rate-limits starts, emails a 6-digit confirmation code via Resend (simulated when unset). **No org is created yet.**
- `POST /api/billing/signup/confirm` — public. Body `{ "pendingSignupId", "code" }`. On success creates `planId: free` / `billingStatus: free` org, issues `tf_…` access code + `/join` invite link.
- Mobile: App Setup → **Create workspace** (company + work email → code → auto sign-in).
- Web: `/signup` defaults to Free (3 voice estimates per month, constant `FREE_VOICE_ESTIMATES_PER_MONTH`) with the same confirm flow. Pro is $29/month or $288/year ($24/month) and uses Stripe Checkout via `POST /api/billing/signup`. The first Pro checkout adds a 14-day trial when `TRADEFLOW_STRIPE_PRICE_PRO_MONTHLY` / `TRADEFLOW_STRIPE_PRICE_PRO_ANNUAL` are set. Crew is not a plan.
- Anti-spam: disposable domains blocked; max 3 starts/email/hour and 8 starts/client/hour; confirm locked after 5 bad codes; duplicate verified email → `409 email_org_exists`.
- Dev/test: when `NODE_ENV=test` or `TRADEFLOW_SIGNUP_RETURN_DEV_CODE=1`, start responses include `devCode`.

Operator client onboarding (optional admin path):

- `POST /api/billing/onboard` — create a free-pilot org and issue a `tf_…` access code (or reissue). Auth: `Authorization: Bearer <TRADEFLOW_ONBOARDING_ADMIN_TOKEN>`. Body: `{ "orgName": "Acme Plumbing", "email": "optional@shop.com" }` or `{ "reissueForOrgId": "org_…" }`.
- `GET /onboard` — operator UI (enter the admin token in the form).
- `GET /join?accessCode=…` — shareable client page with Join Workspace steps.
- Mobile redeems via App Setup → paste code or invite link → **Join Workspace**.

Self-serve team members (client-managed, no operator token):

- `GET /api/members` — list active/invited members + seat usage for the authenticated org.
- `POST /api/members` — owner invites a teammate; returns a one-time `tf_…` access code + `/join?accessCode=…` link (same redeem path as onboard/signup). Soft-gated by plan `seatLimit`.
- `DELETE /api/members/:memberId` — owner revokes a member (invalidates their invite hash and live session). Cannot remove the last owner.
- Mobile: App Setup → **Team** section after Join Workspace.
- Paying self-serve remains `POST /api/billing/signup` + `/signup` (Stripe Checkout; also rejects emails that already own a workspace).

Send endpoint notes:

- `POST /api/jobs/:id/send` sends via Twilio SMS when the job has a phone number and via Resend email when the job only has an email address, then records outbound delivery metadata on the job.
- Supports idempotent replay via request header `Idempotency-Key` or payload `idempotencyKey`.

## Persistence

Data file defaults to:

- `apps/backend/data/jobs.json`

Storage modes:

- `TRADEFLOW_BACKEND_STORAGE_MODE=snapshot` (default when the env var is unset): writes full snapshots atomically (temp file + rename).
- `TRADEFLOW_BACKEND_STORAGE_MODE=journal`: writes append-only WAL entries and checkpoints back into snapshot format during compaction. `deploy/vps-caddy/.env.example` sets this explicitly, so the production deployment runs in `journal` mode, not the code default.
- Journal mode bootstraps from the same snapshot file used by snapshot mode, then replays WAL entries on startup.
- WAL file path is configurable via `TRADEFLOW_BACKEND_STORAGE_LOG_FILE` (default `${TRADEFLOW_BACKEND_DATA_FILE}.wal.jsonl`).
- Compaction thresholds are configurable via `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS` (default `500`) and `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES` (default `5242880`).
- Corrupt snapshot files are quarantined on startup as `jobs.json.corrupt-*` and the service recovers with an empty in-memory state.
- Transcript persistence is policy-driven and defaults to scrubbed storage (`TRADEFLOW_BACKEND_TRANSCRIPT_POLICY=scrubbed`).

Durability hardening:

- `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE=false` (default) preserves existing behavior: writes can succeed with degraded persistence metadata when durable write fails.
- `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE=true` enables fail-closed durability writes: `PUT /api/jobs/:id` returns `503` and does not advance in-memory state when durable write fails.
- Strict-mode write/readiness semantics apply in both `snapshot` and `journal` storage modes.

Readiness endpoints:

- `GET /health` remains a compatibility/status endpoint and always responds `200`; it now includes persistence metadata plus `providerReadiness` and `deliveryReadiness` details.
- `GET /health/ready` is the strict readiness probe: it returns `503` when strict persistence mode is on and durability is degraded, or when provider strict mode or delivery strict mode is enabled and the relevant configuration is not ready; it returns `200` otherwise.
- Delivery readiness reports safe missing-variable names for Twilio/Resend configuration. For real SMS delivery, `deliveryReadiness.sms.configured` must be `true`; `provider=simulated` means the backend did not call Twilio.

Observability endpoints and headers:

- `GET /metrics` returns in-memory backend telemetry for HTTP route status/duration counts, provider fallback/error/latency counters, and send success/replay counters.
- `/metrics` is intentionally not CORS-exposed (no wildcard cross-origin access headers on this route).
- Every response includes canonical server-issued `x-tradeflow-request-id`.
- When a valid inbound client request-id is provided (`x-request-id`, `x-correlation-id`, or `x-tradeflow-request-id`), it is preserved in `x-tradeflow-client-request-id` for provenance.
- Structured JSON logs now emit startup, request, provider-failure, send-persistence-failure, and unhandled-error events.

Encryption-at-rest (optional):

- Primary key: `TRADEFLOW_BACKEND_ENCRYPTION_KEY`.
- Previous-key ring: `TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING` (decrypt-only; comma/newline/semicolon separated).
- Writes use the primary key only.
- Shared codec: both stores below use the same AES-256-GCM implementation (`apps/backend/src/crypto/sensitive-field-codec.js`), the same two env vars, and the same `enc_v1:`-prefixed ciphertext format -- there is no separate key or config for the consent registry.
  - Job store covered fields: `customer.phone`, `customer.address`, `customer.email`, `rawTranscript` (when transcript policy allows storage), `smsConsent.requestedPhone`/`smsConsent.approvedByName`/`smsConsent.approvalNote`/`smsConsent.note` (the job record's own copy of SMS-consent PII, alongside the separate registry below), and `customerSignOff.approvedByName`/`customerSignOff.approvalNote`/`customerSignOff.note` (the customer e-signature/estimate-approval flow -- a distinct consent surface from `smsConsent`, with no phone/email field of its own). AAD binds each ciphertext to `(orgId, jobId, fieldPath)`. `tokenHash`, `status`, and timestamps on both `smsConsent` and `customerSignOff` stay in plaintext (needed for their token-hash index scans and expiry checks).
  - SMS-consent registry covered fields (`apps/backend/src/storage/file-backed-sms-consent-registry.js`): `requestedPhone`, `approvedByName`, `note`, and `approvalNote`. AAD binds each ciphertext to `(orgId, tokenHash, fieldPath)`. `tokenHash`, `orgId`, and `status` stay in plaintext (needed for indexing and lookups; `tokenHash` is already a one-way hash of the actual token, never the token itself). These are two independent copies of the same approval PII (job-linked consents write both), each encrypted under its own AAD.
- Ciphertext marker/version: encrypted values are stored with `enc_v1:` prefix.
- Rotation behavior: values decrypted with a previous key are marked for rewrite and re-encrypted with the current primary key on the durable write path (including startup rewrite when needed). This applies to both stores.
- Legacy-plaintext migration: a store created before an encryption key was configured keeps working -- plaintext fields are decrypted as-is on load, flagged for rewrite, and re-encrypted the next time that store persists (including immediately on load, for both stores). No manual migration step or data loss.
- Decrypt-failure behavior: if ciphertext cannot be decrypted (missing/wrong keys or invalid payload), runtime values are redacted to `""` and the original ciphertext is retained as persistence fallback for later recovery. In the consent registry, an approval record whose phone number can't currently be decrypted still keeps its `tokenHash`/`status`/`expiresAt` (it isn't dropped); only the undecryptable field(s) read as `""` (or, for the registry's `approvedByName`, the pre-existing "Customer" validation default) until the correct key is restored. The job store's own `smsConsent.approvedByName` and `customerSignOff.approvedByName` have no such default -- their normalizers redact to a plain `""` -- so an undecryptable value there is never masked as a placeholder before the next encrypted rewrite.

Current caveats:

- Keep a primary key configured during rotation. A key-ring without a primary key can decrypt old data for reads but does not encrypt new writes.
- Remove retired keys from `TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING` only after persistence rewrites are verified.
- If all configured keys fail to decrypt a value, the redacted runtime value is returned until the correct key is restored.

## Retention and clearing

Backend storage is org-scoped; there is no per-user retention partition inside an org.

Current retention matrix:

- Media files (job-site photos): retain for up to 365 days from upload, then purge by scheduled cleanup job owned by backend operations.
- Customer/job record fields (customer name/phone/address, job notes, extracted summary/line items): retain for up to 7 years to support normal contractor recordkeeping and dispute workflows, then archive/purge per org policy.
- Delivery metadata (method, target, attempts, timestamps, provider metadata): retain for up to 24 months for support/audit troubleshooting, then purge.
- Raw transcripts:
  - default policy remains scrubbed (not persisted);
  - if `TRADEFLOW_BACKEND_TRANSCRIPT_POLICY=store` is enabled for an org, retain raw transcript for up to 30 days and purge on schedule.

Clearing and purge controls:

- `DELETE /api/orgs/data` clears the authenticated org's stored jobs and media directory.
- `POST /api/orgs/data/retention` runs the same org-scoped cleanup hook under a retention-oriented operation label.
- Backend-only purge workflows should be authenticated, org-scoped, and produce redacted audit logs.
- Org-level legal hold, when needed, must be time-bounded and documented in incident/release notes.
- Encryption at rest remains an additional protection layer; it does not replace retention or purge controls.

## Provider pipeline behavior

Selected stack (Task A Option 2):

- `POST /api/providers/transcribe`: Deepgram STT (`/v1/listen`) when audio payload is present
- `POST /api/providers/extract`: OpenAI Chat Completions Structured Outputs (`response_format: json_schema`, `strict: true`)

Fallback/default behavior (`TRADEFLOW_PROVIDER_STRICT_MODE=false`):

- If provider output is invalid/unavailable and transcript text exists, transcription falls back to input transcript.
- Extraction falls back to deterministic heuristic extraction.
- Legacy generic provider endpoint env vars remain supported during migration.

Strict-mode hardening (`TRADEFLOW_PROVIDER_STRICT_MODE=true`):

- Missing provider configuration returns 503 for the affected capability.
- Provider call failures or invalid provider output return strict-mode errors (no heuristic/transcript fallback response).
- Transcription requests that are not provider-callable (for example transcript-only with Deepgram-only config) return a strict-mode 422.
- Legacy provider endpoints can still satisfy strict mode when configured and returning valid output.

URL safety policy (`TRADEFLOW_PROVIDER_URL_STRICT_MODE=true` default):

- Remote provider URLs must use `https`.
- Localhost `http` is allowed only when `TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP=true` (the code defaults this to `false`; `apps/backend/.env.example` opts into `true` for local-development convenience).
- URLs containing embedded credentials are rejected.
- If `TRADEFLOW_PROVIDER_ALLOWED_HOSTS` is set, non-local provider hosts must match the allowlist.

## Credential bootstrap

1. Copy `apps/backend/.env.example` to a local `.env` (do not commit it).
2. Fill provider URLs/keys for Deepgram + OpenAI.
3. Set URL safety policy values for your environment (`TRADEFLOW_PROVIDER_URL_STRICT_MODE`, `TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP`, `TRADEFLOW_PROVIDER_ALLOWED_HOSTS`).
4. Run dry-run preflight (below) and resolve required failures.
5. Start backend with validated env.

## Dry-run preflight (Step 2)

From `C:\Users\Nick\Documents\tradeflow\apps\backend`:

```powershell
npm run provider:dry-run
```

From repo root:

```powershell
npm run provider:dry-run
```

Dry-run semantics:

- Required check failure -> output includes `FAIL` and process exits `1`.
- Required checks pass with advisories -> output includes `PASS (with advisories)` and process exits `0`.
- All checks pass -> output includes `PASS` and process exits `0`.
- Dry-run performs configuration/readiness analysis only; it does not call live provider endpoints.

For live rollout operations, use `docs/archive/phase3/PHASE3_LIVE_ROLLOUT_CHECKLIST.md`.

## Reliability metrics gate (Step 2 operations)

Run an operations threshold gate using backend `/metrics` telemetry:

```powershell
# Repo root
npm run reliability:metrics-gate

# Backend app scope
npm run reliability:metrics-gate
```

Gate checks:

- transcription fallback rate max
- transcription failure rate max
- extraction failure rate max
- send success rate minimum
- optional HTTP 5xx rate max

Default metrics endpoint: `http://127.0.0.1:4180/metrics` (override with env below).  
Exit code: `0` when required checks pass, `1` when any required check fails.
Default gate auth scope: bearer token `dev-local-token` with org `org-demo` (override with env below).

Operational runbooks: `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md`

Incident evidence hygiene:

- Never share raw bearer tokens, API keys, cookies, customer identifiers, message bodies, transcript snippets, full media URLs, or unnecessary host file paths.
- Use session env vars for secrets in commands; do not paste inline secrets into tickets/chat logs.
- Runbook includes a pre-share redaction checklist and copy-safe snippets: `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md`.

Copy-safe example:

```powershell
$env:TRADEFLOW_METRICS_GATE_TOKEN = "<token-from-secret-store>"
$env:TRADEFLOW_METRICS_GATE_ORG_ID = "org-demo"
npm run reliability:metrics-gate
```

## Provider SLO probe (Phase 3 closure)

Run a live provider-path latency/success probe with representative speech audio:

```powershell
# Repo root
$env:TRADEFLOW_PROVIDER_SLO_AUDIO_FILE="C:\path\to\speech-sample.wav"
npm run provider:slo-probe

# Backend app scope
$env:TRADEFLOW_PROVIDER_SLO_AUDIO_FILE="C:\path\to\speech-sample.wav"
npm run provider:slo-probe
```

Default gate targets used by the probe:

- success rate `>=95%`
- transcription p95 `<=3000ms`
- extraction p95 `<=5000ms`

Use env overrides for tighter production sign-off targets (for example `99%` success and lower p95 bounds).
See `docs/PHASE3_PROVIDER_SLO.md` for current SLO/error-budget policy.

## Environment variables

- `TRADEFLOW_DEEPGRAM_API_KEY`
- `TRADEFLOW_DEEPGRAM_URL` (optional, default `https://api.deepgram.com/v1/listen`)
- `TRADEFLOW_DEEPGRAM_MODEL` (optional, default `nova-3`)
- `TRADEFLOW_DEEPGRAM_LANGUAGE` (optional)
- `TRADEFLOW_DEEPGRAM_SMART_FORMAT` (optional, default `true`)
- `TRADEFLOW_DEEPGRAM_TIMEOUT_MS` (optional)
- `TRADEFLOW_OPENAI_API_KEY`
- `TRADEFLOW_OPENAI_URL` (optional, default `https://api.openai.com/v1/chat/completions`)
- `TRADEFLOW_OPENAI_MODEL` (optional, default `gpt-4o-mini`)
- `TRADEFLOW_OPENAI_TIMEOUT_MS` (optional)
- `TRADEFLOW_PROVIDER_STRICT_MODE` (optional, default `false`; set `true` for fail-closed provider behavior in production-hardening rollouts)
- `TRADEFLOW_PROVIDER_URL_STRICT_MODE` (optional, default `true`; set `false` only for controlled local debugging)
- `TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP` (optional, default `false`; the shipped `.env.example` sets `true` for local-development convenience — set/leave `false` outside local development)
- `TRADEFLOW_PROVIDER_ALLOWED_HOSTS` (optional allowlist of approved provider hosts; comma/space/newline separated)
- `TRADEFLOW_DELIVERY_STRICT_MODE` (optional, default `false`; set `true` for fail-closed Twilio/Resend delivery behavior when provider configuration is missing)
- `TRADEFLOW_SMS_TWILIO_ACCOUNT_SID` (Twilio account SID for SMS sends)
- `TRADEFLOW_SMS_TWILIO_API_KEY_SID` (preferred Twilio API key SID for SMS sends)
- `TRADEFLOW_SMS_TWILIO_API_KEY_SECRET` (preferred Twilio API key secret for SMS sends)
- `TRADEFLOW_SMS_TWILIO_AUTH_TOKEN` (fallback Twilio auth token for SMS sends)
- `TRADEFLOW_SMS_TWILIO_FROM_NUMBER` (Twilio sender number in E.164 format; this is the `From` number, while the selected job customer phone is sent as Twilio `To`)
- `TRADEFLOW_SMS_TWILIO_URL` (optional; leave blank for the default `https://api.twilio.com/2010-04-01/Accounts/<ACCOUNT_SID>/Messages.json`; base account URLs like `https://api.twilio.com/2010-04-01/Accounts` are expanded to the Messages endpoint)
- `TRADEFLOW_SMS_TWILIO_TIMEOUT_MS` (optional, default `20000`)
- `TRADEFLOW_EMAIL_RESEND_API_KEY` (Resend API key for email sends)
- `TRADEFLOW_EMAIL_RESEND_FROM_ADDRESS` (verified Resend sender address)
- `TRADEFLOW_EMAIL_RESEND_URL` (optional, default `https://api.resend.com/emails`)
- `TRADEFLOW_EMAIL_RESEND_TIMEOUT_MS` (optional, default `20000`)
- `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE` (optional, default `false`; set `true` for fail-closed backend writes when durable persistence is degraded)
- `TRADEFLOW_BACKEND_PORT`
- `TRADEFLOW_BACKEND_DATA_FILE`
- `TRADEFLOW_BACKEND_MEDIA_DIR` (optional; defaults to a `media/` folder next to `TRADEFLOW_BACKEND_DATA_FILE`)
- `TRADEFLOW_BACKEND_MEDIA_MAX_UPLOAD_BYTES` (optional, default `8000000`; clamped to `50000`-`25000000`)
- `TRADEFLOW_BACKEND_SMS_CONSENT_FILE` (optional; defaults to `${TRADEFLOW_BACKEND_DATA_FILE}.sms-consents.json`)
- `TRADEFLOW_PUBLIC_SMS_CONSENT_ORG_ID` (optional; org id used by the unauthenticated public SMS-consent bootstrap route when the request omits one)
- `TRADEFLOW_API_RATE_LIMIT_REQUESTS` (optional, default `120`; clamped to `1`-`10000`). Per-client budget for every route except `/health`, `/health/ready`, and CORS preflights. One address shares one bucket.
- `TRADEFLOW_API_RATE_LIMIT_WINDOW_MS` (optional, default `60000`; clamped to `1000`-`86400000`)
- `TRADEFLOW_PUBLIC_RATE_LIMIT_REQUESTS` (optional, default `30`; clamped to `1`-`10000`). Tighter per-client cap for unauthenticated sign-off and SMS-consent routes, inside the API budget.
- `TRADEFLOW_PUBLIC_RATE_LIMIT_WINDOW_MS` (optional, default `60000`; clamped to `1000`-`86400000`)
- `TRADEFLOW_PROVIDER_RATE_LIMIT_REQUESTS` (optional, default `20`; clamped to `1`-`10000`). Tighter per-org cap for provider transcription and extraction.
- `TRADEFLOW_PROVIDER_RATE_LIMIT_WINDOW_MS` (optional, default `60000`; clamped to `1000`-`86400000`)
- `TRADEFLOW_AUTH_SESSION_TTL_SECONDS` (optional, default `900`; clamped to `1`-`86400`)
- `TRADEFLOW_AUTH_REFRESH_TTL_SECONDS` (optional, default `86400`; clamped to `1`-`2592000`)
- `TRADEFLOW_BACKEND_LOG_LEVEL` (optional, default `info`; one of `debug|info|warn|error`)
- `TRADEFLOW_BACKEND_STORAGE_MODE` (optional, default `snapshot`; set `journal` for WAL + checkpoint storage mode)
- `TRADEFLOW_BACKEND_STORAGE_LOG_FILE` (optional, default `${TRADEFLOW_BACKEND_DATA_FILE}.wal.jsonl`)
- `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS` (optional, default `500`)
- `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES` (optional, default `5242880`)
- `TRADEFLOW_REQUEST_BODY_LIMIT_BYTES` (optional, default `12000000`)
- `TRADEFLOW_ONBOARDING_ADMIN_TOKEN` (optional; long random secret required to use `POST /api/billing/onboard` and the `/onboard` operator page for free-pilot client issuance)
- `TRADEFLOW_SIGNUP_RETURN_DEV_CODE` (optional; `1`/`true` includes the email confirmation code in `/api/billing/signup/start` responses for local/QA — also on automatically when `NODE_ENV=test`)
- `TRADEFLOW_AUTH_TOKENS` (JSON object mapping token => orgId or `{orgId,userId}`; required by default in all environments unless insecure dev fallback is explicitly enabled)
- `TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS` (optional, default `false`; must be paired with local-context guard + `NODE_ENV=development|test` to enable legacy shared dev tokens)
- `TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT` (optional, default `false`; explicit local-only guard required with `TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS=true`)
- `TRADEFLOW_BACKEND_TRANSCRIPT_POLICY` (optional, `scrubbed` default; set `store` only when explicitly needed)
- `TRADEFLOW_BACKEND_ENCRYPTION_KEY` (optional; primary key used for encrypting all new/rewritten sensitive values)
- `TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING` (optional; previous keys used for decrypt-only migration reads)
- `TRADEFLOW_PROVIDER_SLO_AUDIO_FILE` (required for `provider:slo-probe`; local speech-audio sample path)
- `TRADEFLOW_PROVIDER_SLO_AUDIO_MIME_TYPE` (optional; inferred from file extension when unset)
- `TRADEFLOW_PROVIDER_SLO_SAMPLE_SIZE` (optional, default `20`)
- `TRADEFLOW_PROVIDER_SLO_SUCCESS_RATE_TARGET` (optional, default `0.95`)
- `TRADEFLOW_PROVIDER_SLO_TRANSCRIBE_P95_MS` (optional, default `3000`)
- `TRADEFLOW_PROVIDER_SLO_EXTRACT_P95_MS` (optional, default `5000`)
- `TRADEFLOW_PROVIDER_SLO_TRANSCRIPT` (optional extraction probe transcript seed)
- `TRADEFLOW_PROVIDER_SLO_VERBOSE` (optional, default `false`)
- `TRADEFLOW_METRICS_GATE_URL` (optional; default `http://127.0.0.1:4180/metrics`)
- `TRADEFLOW_METRICS_GATE_TOKEN` (optional; default `dev-local-token`)
- `TRADEFLOW_METRICS_GATE_ORG_ID` (optional; default `org-demo`)
- `TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FALLBACK_RATE_MAX` (optional; percent or ratio, default `25`)
- `TRADEFLOW_METRICS_GATE_TRANSCRIPTION_FAILURE_RATE_MAX` (optional; percent or ratio, default `5`)
- `TRADEFLOW_METRICS_GATE_EXTRACTION_FAILURE_RATE_MAX` (optional; percent or ratio, default `5`)
- `TRADEFLOW_METRICS_GATE_SEND_SUCCESS_RATE_MIN` (optional; percent or ratio, default `99`)
- `TRADEFLOW_METRICS_GATE_HTTP_5XX_RATE_MAX` (optional; percent or ratio, disabled when unset)

Legacy compatibility vars (optional during migration):

- `TRADEFLOW_TRANSCRIPTION_PROVIDER_URL`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_KEY`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_AUTH_HEADER`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_TIMEOUT_MS`
- `TRADEFLOW_EXTRACTION_PROVIDER_URL`
- `TRADEFLOW_EXTRACTION_PROVIDER_KEY`
- `TRADEFLOW_EXTRACTION_PROVIDER_AUTH_HEADER`
- `TRADEFLOW_EXTRACTION_PROVIDER_TIMEOUT_MS`
