# Tradeflow Backend Scaffold

Backend authority baseline for jobs with:

- Bearer-token auth
- Org scoping on all job endpoints
- File-backed persistence with in-memory fallback behavior
- Provider pipeline endpoints for transcription and structured extraction

## Run

From `C:\Users\Nick\Documents\tradeflow\backend`:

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
- `GET /api/jobs`
- `GET /api/jobs/:id`
- `PUT /api/jobs/:id`
- `POST /api/providers/transcribe`
- `POST /api/providers/extract`

All `/api/jobs*` and `/api/providers/*` endpoints require auth + org scope.

## Persistence

Data file defaults to:

- `backend/data/jobs.json`

Durability hardening:

- Job snapshots are written atomically (temp file + rename).
- Corrupt snapshot files are quarantined on startup as `jobs.json.corrupt-*` and the service recovers with an empty in-memory state.
- Transcript persistence is policy-driven and defaults to scrubbed storage (`TRADEFLOW_BACKEND_TRANSCRIPT_POLICY=scrubbed`).

Encryption-at-rest (optional):

- Controlled by `TRADEFLOW_BACKEND_ENCRYPTION_KEY`.
- Default-off mode: when the key is unset/blank, sensitive fields are persisted as plaintext values.
- Fields covered: `customer.phone`, `customer.address`, and `rawTranscript` (when transcript policy allows non-empty transcript persistence).
- Ciphertext marker/version: encrypted values are stored with `enc_v1:` prefix.
- Decrypt-failure behavior: if ciphertext cannot be decrypted (missing/wrong key or invalid payload), the runtime value is redacted to `""` and the original ciphertext is retained for future writes if the field remains redacted.
- Key stability caveat: existing `enc_v1` values require the same configured key material to decrypt; changing `TRADEFLOW_BACKEND_ENCRYPTION_KEY` is not a seamless rotation path in the current implementation.

## Provider pipeline behavior

Selected stack (Task A Option 2):

- `POST /api/providers/transcribe`: Deepgram STT (`/v1/listen`) when audio payload is present
- `POST /api/providers/extract`: OpenAI Chat Completions Structured Outputs (`response_format: json_schema`, `strict: true`)

Fallback behavior is preserved:

- If provider output is invalid/unavailable and transcript text exists, transcription falls back to input transcript.
- Extraction falls back to deterministic heuristic extraction.
- Legacy generic provider endpoint env vars remain supported during migration.

## Credential bootstrap

1. Copy `backend/.env.example` to a local `.env` (do not commit it).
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
- `TRADEFLOW_BACKEND_PORT`
- `TRADEFLOW_BACKEND_DATA_FILE`
- `TRADEFLOW_REQUEST_BODY_LIMIT_BYTES` (optional, default `12000000`)
- `TRADEFLOW_AUTH_TOKENS` (JSON object mapping token => orgId or `{orgId,userId}`)
- `TRADEFLOW_BACKEND_TRANSCRIPT_POLICY` (optional, `scrubbed` default; set `store` only when explicitly needed)
- `TRADEFLOW_BACKEND_ENCRYPTION_KEY` (optional; enables encryption-at-rest for sensitive fields when set; keep stable across restarts/environments that share persisted data)

Legacy compatibility vars (optional during migration):

- `TRADEFLOW_TRANSCRIPTION_PROVIDER_URL`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_KEY`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_AUTH_HEADER`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_TIMEOUT_MS`
- `TRADEFLOW_EXTRACTION_PROVIDER_URL`
- `TRADEFLOW_EXTRACTION_PROVIDER_KEY`
- `TRADEFLOW_EXTRACTION_PROVIDER_AUTH_HEADER`
- `TRADEFLOW_EXTRACTION_PROVIDER_TIMEOUT_MS`
