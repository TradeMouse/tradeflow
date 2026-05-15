# Tradeflow Backend Scaffold

Backend authority baseline for jobs with:

- Bearer-token auth
- Org scoping on all job endpoints
- File-backed persistence with in-memory fallback behavior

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

All `/api/jobs*` endpoints require auth + org scope.

## Persistence

Data file defaults to:

- `backend/data/jobs.json`

Override with env vars:

- `TRADEFLOW_BACKEND_PORT`
- `TRADEFLOW_BACKEND_DATA_FILE`
- `TRADEFLOW_AUTH_TOKENS` (JSON object mapping token => orgId or `{orgId,userId}`)
