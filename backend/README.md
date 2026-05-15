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

## Provider pipeline behavior

- Provider responses are schema-validated before being returned to web clients.
- Invalid or unavailable transcription provider output falls back to request transcript when transcript input is present (audio-only requests still require provider success).
- Invalid or unavailable extraction provider output falls back to deterministic heuristic extraction.


Credential bootstrap:

1. Copy `backend/.env.example` to a local `.env` (do not commit it).
2. Fill provider URLs/keys for transcription and extraction.
3. Export env vars in your shell before `npm start`.

## Environment variables

- `TRADEFLOW_BACKEND_PORT`
- `TRADEFLOW_BACKEND_DATA_FILE`
- `TRADEFLOW_REQUEST_BODY_LIMIT_BYTES` (optional, default `12000000`)
- `TRADEFLOW_AUTH_TOKENS` (JSON object mapping token => orgId or `{orgId,userId}`)
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_URL`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_KEY`
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_AUTH_HEADER` (optional, default `Authorization`)
- `TRADEFLOW_TRANSCRIPTION_PROVIDER_TIMEOUT_MS` (optional)
- `TRADEFLOW_EXTRACTION_PROVIDER_URL`
- `TRADEFLOW_EXTRACTION_PROVIDER_KEY`
- `TRADEFLOW_EXTRACTION_PROVIDER_AUTH_HEADER` (optional, default `Authorization`)
- `TRADEFLOW_EXTRACTION_PROVIDER_TIMEOUT_MS` (optional)



