# tradeflow

## Current implementation status (2026-05-14)

tradeflow is currently a browser-first job-closeout demo rooted at `C:\Users\Nick\Documents\tradeflow`.

Implemented workflow today: **voice note -> processing -> draft -> approve**.

## Architecture and workflow as implemented

### Current architecture

- `index.html` + `src/app.js`: UI flow, state rendering, persistence warning handling, and action wiring.
- `src/domain.js`: job model, status enum, and invoice total helpers.
- `src/use-cases.js`: orchestration for create, process voice note, and approve operations.
- `src/adapters.js`: transcription and extraction adapters (provider-ready + fallback logic).
- `src/infrastructure/browser-storage-job-repository.js`: browser persistence, sanitization, migration, and durability signaling.
- `server.mjs`: local static server plus `/save-video` endpoint used by demo tooling.

### Current workflow behavior

1. **Voice note intake**: user enters customer fields, transcript text, trade type, labor rate, and optional photos in the capture form.
2. **Processing** (`ProcessJobVoiceNoteUseCase`): status moves through `recording_added -> transcribing -> extracting -> ready_for_review`.
3. **Draft generation**: extracted summary, line items, invoice total, and customer message are rendered in the review panel.
4. **Approve** (`ApproveAndSendJobUseCase`): status becomes `approved` and the UI marks the draft approved.

Current limitation: approve updates workflow state only; no external send channel is connected yet.

## Persistence and security posture (practical)

### Persistence behavior

- Repository uses browser storage (`localStorage`) through `BrowserStorageJobRepository`.
- Storage key is `tradeflow.jobs.v1` with a versioned envelope (`version: 2`).
- Persistence is privacy-scrubbed at rest:
  - Persisted customer data keeps `name` only.
  - `phone`, `address`, `photos`, and `rawTranscript` are not persisted.
  - Historical records with transcript content are scrubbed during read/migration and rewritten sanitized.
- If durable write fails, repository keeps an in-memory mirror so the session can continue.

### Durability signaling

- Saves return `persistence` metadata (`attempted`, `persisted`, `degraded`, `reason`, `updatedAt`).
- `src/app.js` listens to persistence status and shows a warning banner when storage is degraded.

### Security posture

- Persisted payloads are strict-schema validated and malformed/tampered shapes are rejected.
- Corrupt payloads are cleared and fallback state remains safe.
- Browser storage is still a low-trust boundary: schema-valid local edits can still manipulate business values. Treat client storage as untrusted until server authority is added.

## Provider-ready adapters and fallback behavior

- `src/app.js` resolves optional providers from `globalThis.tradeflowProviders`:
  - `transcription`
  - `extraction`
- `ProviderReadyTranscriptionAdapter` accepts provider function or `.transcribe()`, validates output shape, and falls back to deterministic `MockTranscriptionAdapter` when missing/invalid/error.
- `ProviderReadyStructuredExtractionAdapter` accepts provider function or `.extract()`, enforces strict extraction schema normalization, and falls back to `HeuristicAIExtractionAdapter` when provider output is missing/invalid/error.

## Test coverage and local test execution

### Covered areas

- `tests/use-cases.test.js`: end-to-end use-case flow, status transitions, approve flow, error handling.
- `tests/adapters.test.js`: provider schema validation, normalization, and fallback behavior.
- `tests/persistent-repository.integration.test.js`: persistence durability, degraded-write signaling, transcript scrubbing, tamper/malformed payload handling.

### Run locally

From `C:\Users\Nick\Documents\tradeflow`:

```powershell
npm test
# or
node --test tests/*.test.js
```

Current local run (2026-05-14): **16 passed, 0 failed**.

## Handoff

See `docs/NEXT_STEPS.md` for prioritized execution work (P0/P1).
