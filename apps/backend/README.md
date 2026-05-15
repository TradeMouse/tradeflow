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

## Auth model (starter)

Pass an Authorization header:

```text
Authorization: Bearer dev-local-token
```

Optional org header:

```text
x-tradeflow-org: org-demo
```

Built-in dev tokens:

- `dev-local-token` => `org-demo`
- `dev-other-token` => `org-other`

If `x-tradeflow-org` does not match the token org, request is denied.

## API

- `GET /health`
- `GET /health/ready`
- `GET /api/jobs`
- `GET /api/jobs/:id`
- `PUT /api/jobs/:id`
- `POST /api/providers/transcribe`
- `POST /api/providers/extract`

All `/api/jobs*` and `/api/providers/*` endpoints require auth + org scope.

## Persistence

Data file defaults to:

- `apps/backend/data/jobs.json`

Storage modes:

- `TRADEFLOW_BACKEND_STORAGE_MODE=snapshot` (default): writes full snapshots atomically (temp file + rename).
- `TRADEFLOW_BACKEND_STORAGE_MODE=journal`: writes append-only WAL entries and checkpoints back into snapshot format during compaction.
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

- `GET /health` remains a compatibility/status endpoint and always responds `200` with persistence metadata.
- `GET /health/ready` is the strict durability readiness probe: returns `503` when strict mode is on and persistence is degraded; returns `200` otherwise.

Encryption-at-rest (optional):

- Primary key: `TRADEFLOW_BACKEND_ENCRYPTION_KEY`.
- Previous-key ring: `TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING` (decrypt-only; comma/newline/semicolon separated).
- Writes use the primary key only. Covered sensitive fields: `customer.phone`, `customer.address`, and `rawTranscript` (when transcript policy allows storage).
- Ciphertext marker/version: encrypted values are stored with `enc_v1:` prefix.
- Rotation behavior: values decrypted with a previous key are marked for rewrite and re-encrypted with the current primary key on the durable write path (including startup rewrite when needed).
- Decrypt-failure behavior: if ciphertext cannot be decrypted (missing/wrong keys or invalid payload), runtime values are redacted to `""` and the original ciphertext is retained as persistence fallback for later recovery.

Current caveats:

- Keep a primary key configured during rotation. A key-ring without a primary key can decrypt old data for reads but does not encrypt new writes.
- Remove retired keys from `TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING` only after persistence rewrites are verified.
- If all configured keys fail to decrypt a value, the redacted runtime value is returned until the correct key is restored.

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

## Credential bootstrap

1. Copy `apps/backend/.env.example` to a local `.env` (do not commit it).
2. Fill provider URLs/keys for Deepgram + OpenAI.
3. Export env vars in your shell before `npm start`.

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
- `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE` (optional, default `false`; set `true` for fail-closed backend writes when durable persistence is degraded)
- `TRADEFLOW_BACKEND_PORT`
- `TRADEFLOW_BACKEND_DATA_FILE`
- `TRADEFLOW_BACKEND_STORAGE_MODE` (optional, default `snapshot`; set `journal` for WAL + checkpoint storage mode)
- `TRADEFLOW_BACKEND_STORAGE_LOG_FILE` (optional, default `${TRADEFLOW_BACKEND_DATA_FILE}.wal.jsonl`)
- `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS` (optional, default `500`)
- `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES` (optional, default `5242880`)
- `TRADEFLOW_REQUEST_BODY_LIMIT_BYTES` (optional, default `12000000`)
- `TRADEFLOW_AUTH_TOKENS` (JSON object mapping token => orgId or `{orgId,userId}`)
- `TRADEFLOW_BACKEND_TRANSCRIPT_POLICY` (optional, `scrubbed` default; set `store` only when explicitly needed)
- `TRADEFLOW_BACKEND_ENCRYPTION_KEY` (optional; primary key used for encrypting all new/rewritten sensitive values)
- `TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING` (optional; previous keys used for decrypt-only migration reads)

Legacy compatibility vars (optional during migration):

- `TRADEFLOW_TRANSCRIPTION_PROVIDER_URL`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_KEY`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_AUTH_HEADER`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_TIMEOUT_MS`
- `TRADEFLOW_EXTRACTION_PROVIDER_URL`
- `TRADEFLOW_EXTRACTION_PROVIDER_KEY`
- `TRADEFLOW_EXTRACTION_PROVIDER_AUTH_HEADER`
- `TRADEFLOW_EXTRACTION_PROVIDER_TIMEOUT_MS`

