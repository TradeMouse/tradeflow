# tradeflow

## Current implementation status (2026-05-15)

tradeflow is currently a browser-first job-closeout demo rooted at `C:\Users\Nick\Documents\tradeflow`.

Implemented workflow today: **voice note -> processing -> draft -> approve**.

Current execution progress on next-platform work:

- Initial `apps/mobile/` scaffold is in place.
- Initial `apps/backend/` API scaffold is in place.
- Shared `packages/core/` extraction for domain/use-cases is in place.
- HTTP repository mode is available behind configuration while browser storage remains default.
- Backend persistence now supports selectable storage modes: `snapshot` (default) and `journal` (WAL + checkpoint compaction) via backend env configuration.
- Backend persistence strict mode is available via `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE` for fail-closed write behavior when durable persistence is degraded.
- Backend readiness probing is available via `GET /health/ready` for strict durability rollouts, while `GET /health` remains a compatibility/status endpoint.

## Architecture and workflow as implemented

### Current architecture

- `apps/web/index.html` + `apps/web/src/app.js`: UI flow, state rendering, persistence warning handling, and action wiring.
- `packages/core/src/domain.js`: shared job model, status enum, and invoice helpers.
- `packages/core/src/use-cases.js`: shared orchestration for create/process/approve operations.
- `apps/web/src/domain.js` and `apps/web/src/use-cases.js`: compatibility re-export wrappers for web/tests.
- `apps/web/src/adapters.js`: transcription and extraction adapters (provider-ready + fallback logic).
- `apps/web/src/infrastructure/browser-storage-job-repository.js`: browser persistence, sanitization, migration, and durability signaling.
- `apps/web/src/infrastructure/http-job-repository.js`: server-backed repository client with auth/org headers and degraded fallback behavior.
- `apps/web/src/infrastructure/http-provider-clients.js`: backend provider clients for transcription and structured extraction endpoints.
- `apps/backend/src/server.js`: backend API with auth, org scoping, status transition enforcement, selectable snapshot/journal persistence, and provider endpoints (`/api/providers/transcribe`, `/api/providers/extract`).
- `apps/mobile/`: initial mobile workspace scaffold.
- `apps/web/server.mjs`: local static server plus `/save-video` endpoint used by demo tooling.

### Current workflow behavior

1. **Voice note intake**: user enters customer fields, transcript text, trade type, labor rate, and optional photos in the capture form.
2. **Processing** (`ProcessJobVoiceNoteUseCase`): status moves through `recording_added -> transcribing -> extracting -> ready_for_review`.
3. **Draft generation**: extracted summary, line items, invoice total, and customer message are rendered in the review panel.
4. **Approve** (`ApproveAndSendJobUseCase`): status becomes `approved` and the UI marks the draft approved.

Current limitation: approve updates workflow state only; no external send channel is connected yet.

## Persistence and security posture (practical)

### Persistence behavior

- Default repository uses browser storage (`localStorage`) through `BrowserStorageJobRepository`.
- Storage key is `tradeflow.jobs.v1` with a versioned envelope (`version: 2`).
- Persistence is privacy-scrubbed at rest:
  - Persisted customer data keeps `name` only.
  - `phone`, `address`, `photos`, and `rawTranscript` are not persisted.
  - Historical records with transcript content are scrubbed during read/migration and rewritten sanitized.
- If durable write fails, repository keeps an in-memory mirror so the session can continue.
- Optional HTTP repository mode (`HttpJobRepository`) calls backend API endpoints with bearer auth and org scope headers, while preserving degraded fallback semantics when backend is unavailable.

### Durability signaling

- Saves return `persistence` metadata (`attempted`, `persisted`, `degraded`, `reason`, `updatedAt`).
- `apps/web/src/app.js` listens to persistence status and shows a warning banner when storage is degraded.
- `TRADEFLOW_BACKEND_STORAGE_MODE=snapshot` remains the default backend storage behavior.
- `TRADEFLOW_BACKEND_STORAGE_MODE=journal` enables append-only WAL writes with checkpoint compaction, configured by `TRADEFLOW_BACKEND_STORAGE_LOG_FILE`, `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS`, and `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES`.
- Journal mode is backward compatible: startup first loads the legacy snapshot file, then replays WAL entries.
- Strict persistence write gating and readiness behavior apply in both storage modes.
- `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE=false` (default) keeps backward-compatible behavior: writes still return `200` when persistence is degraded, with degradation reason in metadata.
- `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE=true` enables fail-closed durability writes: `PUT /api/jobs/:id` returns `503` when durable persistence fails and includes the persistence reason.
- `GET /health/ready` is the strict-mode readiness probe: it returns `503` with `ready=false` when strict mode is enabled and persistence is degraded; otherwise it returns `200` with `ready=true`.

### Security posture

- Persisted payloads are strict-schema validated and malformed/tampered shapes are rejected.
- Corrupt payloads are cleared and fallback state remains safe.
- Browser storage is still a low-trust boundary: schema-valid local edits can still manipulate business values. Treat client storage as untrusted until server authority is added.

## Provider-ready adapters and fallback behavior

- `apps/web/src/app.js` resolves optional providers from `globalThis.tradeflowProviders`:
  - `transcription`
  - `extraction`
- `ProviderReadyTranscriptionAdapter` accepts provider function or `.transcribe()`, validates output shape, and falls back to deterministic `MockTranscriptionAdapter` when missing/invalid/error.
- `ProviderReadyStructuredExtractionAdapter` accepts provider function or `.extract()`, enforces strict extraction schema normalization, and falls back to `HeuristicAIExtractionAdapter` when provider output is missing/invalid/error.


### Backend provider endpoints and configuration

- In HTTP mode, `apps/web/src/app.js` now defaults provider wiring to backend clients unless explicit `globalThis.tradeflowProviders` overrides are supplied.
- Provider endpoints require the same bearer auth + org scope headers as job endpoints.
- Backend provider pipeline enforces response validation before returning results to the web adapter layer:
  - Transcription output is validated by schema (`transcript`/`text` string contract).
  - Structured extraction output is validated and normalized against the strict extraction schema.
- If provider responses are invalid/unavailable, deterministic fallback behavior remains active:
  - Transcription falls back to input transcript when transcript text is provided (audio-only requests still depend on provider success).
  - Extraction falls back to heuristic extraction.

Optional backend env configuration for live providers:

Use `apps/backend/.env.example` as the local credential template (copy to an untracked local `.env`).

Selected stack (Option 2):

- `TRADEFLOW_DEEPGRAM_API_KEY`
- `TRADEFLOW_DEEPGRAM_URL` (optional, defaults to `https://api.deepgram.com/v1/listen`)
- `TRADEFLOW_DEEPGRAM_MODEL` (optional, defaults to `nova-3`)
- `TRADEFLOW_DEEPGRAM_LANGUAGE` (optional)
- `TRADEFLOW_DEEPGRAM_SMART_FORMAT` (optional, defaults to `true`)
- `TRADEFLOW_DEEPGRAM_TIMEOUT_MS` (optional)
- `TRADEFLOW_OPENAI_API_KEY`
- `TRADEFLOW_OPENAI_URL` (optional, defaults to `https://api.openai.com/v1/chat/completions`)
- `TRADEFLOW_OPENAI_MODEL` (optional, defaults to `gpt-4o-mini`)
- `TRADEFLOW_OPENAI_TIMEOUT_MS` (optional)
- `TRADEFLOW_REQUEST_BODY_LIMIT_BYTES` (optional backend request-size ceiling, default `12000000`)
- `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE` (optional, default `false`; set `true` to fail closed on degraded backend durability)
- `TRADEFLOW_BACKEND_STORAGE_MODE` (optional, default `snapshot`; set `journal` to enable WAL + checkpoint storage mode)
- `TRADEFLOW_BACKEND_STORAGE_LOG_FILE` (optional, default `${TRADEFLOW_BACKEND_DATA_FILE}.wal.jsonl`)
- `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS` (optional, default `500`)
- `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES` (optional, default `5242880`)

Legacy compatibility env vars are still supported during migration (`TRADEFLOW_TRANSCRIPTION_PROVIDER_*` and `TRADEFLOW_EXTRACTION_PROVIDER_*`).

## Test coverage and local test execution

### Covered areas

- `tests/use-cases.test.js`: end-to-end use-case flow, status transitions, approve flow, error handling.
- `tests/adapters.test.js`: provider schema validation, normalization, and fallback behavior.
- `tests/persistent-repository.integration.test.js`: persistence durability, degraded-write signaling, transcript scrubbing, tamper/malformed payload handling.
- `tests/http-job-repository.test.js`: server-backed repository client behavior, auth/org header usage, and fallback on backend outage.
- `tests/http-provider-clients.test.js`: backend provider client request/response contracts and error behavior.
- `tests/backend-provider-pipeline.test.js`: backend provider schema validation and deterministic fallback behavior.
- `tests/backend-provider-endpoints.integration.test.js`: backend endpoint auth/org enforcement and startup load serialization safety checks.

### Run locally

From `C:\Users\Nick\Documents\tradeflow`:

```powershell
npm test
# or
node --test tests/*.test.js
```

Most recent remediation verification run (2026-05-15): `node --test tests/backend-provider-endpoints.integration.test.js` and `node --test tests/*.test.js` passed after journal startup rewrite remediation was added. Storage-upgrade verification is complete; residual risk remains low and is limited to production filesystem edge cases outside the integration harness.

### Run backend scaffold

```powershell
npm run start:backend
```

Default backend URL: `http://localhost:4180`

## Handoff

See `docs/NEXT_STEPS.md` for prioritized execution work (P0/P1).













