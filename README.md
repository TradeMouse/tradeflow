# tradeflow

## Current implementation status (2026-05-18)

tradeflow is currently a browser-first job-closeout demo rooted at `C:\Users\Nick\Documents\tradeflow`.

Implemented workflow today: **web voice note -> processing -> draft -> approve/send**. Mobile capture/process/review/approve-send is wired in code and automated tests, with runtime simulator/device validation still pending.

Current execution progress on next-platform work:

- Initial `apps/mobile/` scaffold is in place.
- Initial `apps/backend/` API scaffold is in place.
- Shared `packages/core/` extraction for domain/use-cases is in place.
- HTTP repository mode is available behind configuration while browser storage remains default.
- Phase 2 backend authority work is complete (review-approved after remediation, with post-remediation suite passing 61/61 on 2026-05-15).
- Backend persistence now supports selectable storage modes: `snapshot` (default) and `journal` (WAL + checkpoint compaction) via backend env configuration.
- Backend persistence strict mode is available via `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE` for fail-closed write behavior when durable persistence is degraded.
- Backend readiness probing now includes strict provider readiness gating: `GET /health` includes provider readiness metadata and `GET /health/ready` fails closed when strict durability or strict provider requirements are not met.
- Provider URL safety policy controls are active in backend provider configuration (`TRADEFLOW_PROVIDER_URL_STRICT_MODE`, `TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP`, `TRADEFLOW_PROVIDER_ALLOWED_HOSTS`).
- Provider rollout dry-run preflight is available via `npm run provider:dry-run` (configuration-only checks, no live provider network calls).
- Provider SLO/error-budget plan and live measurement command are in place (`docs/PHASE3_PROVIDER_SLO.md`, `npm run provider:slo-probe`).
- Backend observability slice is implemented: structured JSON logs, canonical server request IDs (`x-tradeflow-request-id`) plus client-id provenance (`x-tradeflow-client-request-id`), auth-protected `GET /metrics` HTTP/provider/send telemetry, and an ops threshold gate (`npm run reliability:metrics-gate`) with integration coverage.
- Step 2 reliability runbooks and security review artifacts are available at `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md` and `docs/PHASE5_STEP2_SECURITY_REVIEW.md`.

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
- `apps/mobile/`: Expo mobile client foundation with backend connectivity, review/approve-send flow, and Slice 2 capture pipeline wiring.
- `apps/web/server.mjs`: local static server plus `/save-video` endpoint used by demo tooling.

### Current workflow behavior

1. **Voice note intake**: user enters customer fields, transcript text, trade type, labor rate, and optional photos in the capture form.
2. **Processing** (`ProcessJobVoiceNoteUseCase`): status moves through `recording_added -> transcribing -> extracting -> ready_for_review`.
3. **Draft generation**: extracted summary, line items, invoice total, and customer message are rendered in the review panel.
4. **Approve + Send**:
   - web flow currently marks approved status.
   - mobile Phase 4 slice 1 executes approved status update plus backend send endpoint (`POST /api/jobs/:id/send`) to persist delivery metadata.

Current limitation: manual simulator/device runtime validation for mobile permissions/capture is still pending.

## Phase 4 Slice 2 status

Slice 2 implementation is complete in code. Automated tests are passing; remaining validation is runtime checks on iOS/Android simulator or device.

### Runtime preflight gate (required before manual checks)

Run from repo root:

- `npm.cmd --prefix apps/mobile run runtime:preflight`
- fallback: `node apps/mobile/scripts/runtime-preflight.mjs`

Do not proceed with Android/iOS runtime closeout while preflight is failing for the target platform. Current failures and evidence are documented in `docs/PHASE4_RUNTIME_PREFLIGHT_TEST_REPORT.md`.

### Native audio/photo capture flow

1. Request runtime permission for microphone.
2. Capture voice note and prepare backend payload (`audioBase64`, `mimeType`).
3. Request runtime permission for camera/photo library.
4. Capture/select photos, upload to backend media endpoint, and attach returned backend media URL to job payload.
5. Run backend-authoritative processing/review path, then approve/send.

### Permission handling notes

- iOS and Android permission prompts must be handled explicitly for microphone and camera/photo access.
- Denied permission paths should show actionable recovery instructions instead of silent failure.
- Release builds require usage-description/permission declarations in mobile app config.

### Mobile processing pipeline sequence

1. Save/update draft job (`PUT /api/jobs/:id`) including optional photo attachments.
2. Transition to `recording_added`, then `transcribing` after local voice capture.
3. Call `POST /api/providers/transcribe` and persist transcript.
4. Transition to `extracting`.
5. Call `POST /api/providers/extract`.
6. Persist extracted review content, set `ready_for_review`.
7. Complete approve/send:
   - `PUT /api/jobs/:id` with `status: approved`
   - `POST /api/jobs/:id/send` for delivery metadata

### Verification status

Automated verification complete:

- `node --test tests/mobile-tradeflow-client.test.js` passed (`8/8`).
- `node --test tests/mobile-ui-error-sanitization.test.js` passed (`4/4`).
- `node --test tests/*.test.js` passed (`102/102`).

Runtime command evidence from T-092 (2026-05-16):

- `npm.cmd --prefix apps/mobile install`:
  - sandboxed: `FAIL` (`EPERM` nodejs-portable)
  - elevated: `PASS` (`added 1130 packages`)
- `npm.cmd --prefix apps/mobile run * -- --non-interactive`:
  - `FAIL` in this environment (`CI=1` is required for non-interactive Expo runs)
- Port evidence: `8081` held by `node.exe` PID `6856`
- Additional remediation completed:
  - installed missing web deps: `react-native-web@~0.19.10`, `react-dom@18.2.0`, `@expo/metro-runtime@~3.2.3`
  - `set CI=1&& npm.cmd --prefix apps/mobile run web -- --port 8082` launched runtime
  - health probe `Invoke-WebRequest http://127.0.0.1:8082` returned `200`
- Additional runtime validation refresh (2026-05-16):
  - Android check: `$env:CI='1'; npm.cmd --prefix apps/mobile run android -- --port 8086` failed due missing Android SDK at `C:\\Users\\Nick\\AppData\\Local\\Android\\Sdk` and missing `adb`.
  - iOS check: `$env:CI='1'; npm.cmd --prefix apps/mobile run ios -- --port 8087` failed in non-interactive mode with Xcode installation requirement prompt.
  - Web check: `$env:CI='1'; npm.cmd --prefix apps/mobile run web -- --port 8085` started Metro and `Invoke-WebRequest http://127.0.0.1:8085` returned `200`.
- Runtime preflight report (2026-05-16):
  - default PATH command `npm.cmd --prefix apps/mobile run runtime:preflight` may fail with `EPERM` in local `nodejs-portable` wrapper path.
  - workspace-local runtime command passes (`exit 0`) after local SDK setup:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight`
  - recommended Android launch path:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
    - script: `apps/mobile/scripts/android-launch-local.ps1`
  - launcher now sets deterministic repo-scoped defaults when unset:
    - `ANDROID_USER_HOME=<repo>\\.android`
    - `ANDROID_AVD_HOME=<repo>\\.android\\avd`
  - launcher bypasses AVD requirements when a physical Android device is already attached in `adb devices` with state `device`.
  - controlled AVD recovery path (not default):
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
    - use only when requested AVD is missing.
  - launcher now applies default fail-closed behavior for Expo reachability checks against:
    - `https://api.expo.dev/v2/sdks/51.0.0/native-modules`
    - classified failures: `DNS_RESOLVE_FAILURE`, `TCP_443_FAILURE`, `HTTP_NON_2XX`, `HTTP_TIMEOUT`, `TLS_FETCH_FAILURE`, `HTTP_FETCH_FAILURE`
  - optional local debug override:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -OfflineFallback`
  - `-OfflineFallback` constraints:
    - local troubleshooting only
    - not valid as final Phase 4 closeout evidence
    - requires cache/offline artifacts to already exist
  - `T-131`/`T-134` non-escalated evidence: default `android:local` and controlled `android:local -- -AutoProvisionAvd` both fail first at Stage 4 with `Classification: TCP_443_FAILURE` to `https://api.expo.dev/v2/sdks/51.0.0/native-modules`.
  - `T-133` hardening outcome: Stage 5 package-manager readiness gate is active and `PACKAGE_SERVICE_NOT_READY` did not recur in `T-134`.
  - ENGINEER elevated verification result (post `T-135`): `android:local -- -AutoProvisionAvd` reached Stage 4 PASS (`HTTP 200`) and Stage 5 PASS (package service ready), then Stage 6 failed fetching Expo Go APK with `FetchError ... ECONNRESET` from `https://d1ahtucjixef4r.cloudfront.net/Exponent-2.31.2.apk`.
  - `T-135` evidence split: automated test evidence passed (`47/47`), but interactive permission + in-app E2E evidence remains manual-only.
  - security revalidation (`T-126`): conditional approval remains with `-AutoProvisionAvd` kept opt-in and toolchain provenance hardening still required.
  - local emulator provisioning is complete (`tradeflow_api34`), but persistent emulator/device availability during Expo detection is still inconsistent in this automated environment.
  - fallback launch sequence for emulator-first/USB/two-terminal modes is documented in:
    - `docs/PHASE4_ANDROID_LAUNCH_RESEARCH.md`

Manual closeout actions now pending:

1. Run preflight and require pass before platform runtime checks:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight`
2. Keep transport policy strict:
   - `http://` only for `localhost`, `127.0.0.1`, `::1`, `10.0.2.2`, `10.0.3.2`
   - any non-local backend host must use `https://`
3. Launch Android through the single recommended guarded flow:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
4. If requested AVD is missing, use controlled recovery path (not default):
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
5. Treat blocker chain by context:
   - non-escalated/sandbox runs: first blocker is Stage 4 reachability (`TCP_443_FAILURE`).
   - elevated host run with controlled `-AutoProvisionAvd`: Stage 4/5 pass, then Stage 6 fails on Expo Go APK download (`ECONNRESET`).
6. Keep reachability gate behavior fail-closed by default; use `-OfflineFallback` for local troubleshooting only.
7. If Android launch still fails, run fallback sequence from:
   - `docs/PHASE4_ANDROID_LAUNCH_RESEARCH.md`
8. Use `CI=1` mode instead of `--non-interactive`.
9. Use alternate port (`8082`) while `8081` remains in use.
10. Run web check on alternate port:
   - `set CI=1&& npm.cmd --prefix apps/mobile run web -- --port 8082`
11. After runtime starts, record pass/fail for:
  - iOS/Android microphone permission prompts
  - iOS/Android photo/camera permission prompts
  - capture -> transcribe -> extract -> review -> approve/send
  - send delivery metadata visibility after `POST /api/jobs/:id/send`
12. Run iOS runtime checks on macOS/Xcode and capture equivalent evidence.
13. Before sharing logs/evidence, redact usernames, device serials, and machine-specific absolute paths.

Environment prerequisites still needed for full manual closeout in this workspace:
- Launch Android from an interactive local session (or connect a physical Android device) for `android:local`.
- Use workspace-local runtime path when default PATH-based `npm.cmd` is blocked by local permission boundaries.
- Current blockers are context-split: non-escalated/sandbox runs fail first at Stage 4 reachability (`TCP_443_FAILURE`), while elevated host run with controlled `-AutoProvisionAvd` passes Stage 4/5 and then fails at Stage 6 Expo Go APK fetch (`ECONNRESET`).
- Use `-AutoProvisionAvd` only as controlled recovery when AVD is missing; keep `android:local` as the default flow.
- If using `-OfflineFallback`, preinstall Expo Go on the Android target; fallback remains debug-only and not valid for final closeout evidence.
- Security posture is conditionally approved for local usage (`T-126`): keep TLS/redaction controls, keep `-AutoProvisionAvd` opt-in, and treat `tools/` as a controlled trust boundary until binary provenance checks are added.
- iOS runtime checks must be run on macOS with Xcode (or another iOS-capable environment) in interactive mode.
- Task 3 closeout still depends on manual interactive evidence: permission prompts and full in-app capture->send flow confirmation.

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
- `GET /health` now includes `providerReadiness` metadata (`strictMode`, `ready`, and transcription/extraction capability snapshots).
- `GET /health/ready` returns `503` with `ready=false` when strict persistence mode is enabled and durability is degraded, or when provider strict mode is enabled and provider configuration is not ready; otherwise it returns `200` with `ready=true`.

### Security posture

- Persisted payloads are strict-schema validated and malformed/tampered shapes are rejected.
- Corrupt payloads are cleared and fallback state remains safe.
- Production auth hardening is active: when `NODE_ENV=production`, missing or invalid `TRADEFLOW_AUTH_TOKENS` no longer falls back to built-in dev tokens.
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

Provider URL safety policy behavior:

- `TRADEFLOW_PROVIDER_URL_STRICT_MODE=true` (default) enforces URL safety checks for provider endpoints.
- Remote provider URLs must use `https`.
- Localhost `http` is allowed only when `TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP=true` (default for local development).
- URLs containing embedded credentials (`username`/`password`) are rejected.
- When `TRADEFLOW_PROVIDER_ALLOWED_HOSTS` is set, non-local hosts must match the allowlist.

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
- `TRADEFLOW_PROVIDER_STRICT_MODE` (optional, default `false`; set `true` for fail-closed provider behavior)
- `TRADEFLOW_PROVIDER_URL_STRICT_MODE` (optional, default `true`; set `false` only for controlled local debugging)
- `TRADEFLOW_PROVIDER_ALLOW_LOCALHOST_HTTP` (optional, default `true`; set `false` outside local development)
- `TRADEFLOW_PROVIDER_ALLOWED_HOSTS` (optional allowlist of approved provider hosts; comma/space/newline separated)
- `TRADEFLOW_REQUEST_BODY_LIMIT_BYTES` (optional backend request-size ceiling, default `12000000`)
- `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE` (optional, default `false`; set `true` to fail closed on degraded backend durability)
- `TRADEFLOW_BACKEND_STORAGE_MODE` (optional, default `snapshot`; set `journal` to enable WAL + checkpoint storage mode)
- `TRADEFLOW_BACKEND_STORAGE_LOG_FILE` (optional, default `${TRADEFLOW_BACKEND_DATA_FILE}.wal.jsonl`)
- `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS` (optional, default `500`)
- `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES` (optional, default `5242880`)
- `TRADEFLOW_AUTH_TOKENS` (JSON token map; required in `NODE_ENV=production` to avoid auth failing closed)

Legacy compatibility env vars are still supported during migration (`TRADEFLOW_TRANSCRIPTION_PROVIDER_*` and `TRADEFLOW_EXTRACTION_PROVIDER_*`).

### Provider rollout dry run (Step 2 preflight)

Run from `C:\Users\Nick\Documents\tradeflow`:

```powershell
npm run provider:dry-run
# or
npm.cmd --prefix apps/backend run provider:dry-run
```

Expected semantics:

- Required check failure -> `FAIL` in output and process exit code `1`.
- Required checks pass with advisories -> `PASS (with advisories)` and process exit code `0`.
- All checks pass cleanly -> `PASS` and process exit code `0`.
- The script does not execute live provider network calls.

## Test coverage and local test execution

### Covered areas

- `tests/use-cases.test.js`: end-to-end use-case flow, status transitions, approve flow, error handling.
- `tests/adapters.test.js`: provider schema validation, normalization, and fallback behavior.
- `tests/persistent-repository.integration.test.js`: persistence durability, degraded-write signaling, transcript scrubbing, tamper/malformed payload handling.
- `tests/http-job-repository.test.js`: server-backed repository client behavior, auth/org header usage, and fallback on backend outage.
- `tests/http-provider-clients.test.js`: backend provider client request/response contracts and error behavior.
- `tests/backend-provider-pipeline.test.js`: backend provider schema validation and deterministic fallback behavior.
- `tests/backend-provider-endpoints.integration.test.js`: backend endpoint auth/org enforcement and startup load serialization safety checks.
- `tests/provider-phase3-contract.test.js`: Phase 3 provider contract coverage for strict/non-strict valid, malformed, upstream error/timeout, wrapped extraction payloads, and noisy transcript context paths.

### Run locally

From `C:\Users\Nick\Documents\tradeflow`:

```powershell
npm test
# or
node --test tests/*.test.js
```

Most recent verification run (2026-05-16): `node --test tests/*.test.js` passed (102/102), including provider contract coverage, backend send/media endpoint integration coverage, mobile approve/send/media-upload contract coverage, and mobile capture pipeline contract coverage. Phase 3 closure evidence is recorded in `docs/PHASE3_PROVIDER_SLO.md` and `docs/PHASE3_LIVE_ROLLOUT_CHECKLIST.md`; current P0 focus is completing manual runtime validation for Phase 4 mobile capture flow.

### Run backend scaffold

```powershell
npm run start:backend
```

Default backend URL: `http://localhost:4180`

## Handoff

See `docs/NEXT_STEPS.md` for prioritized execution work (P0/P1), `docs/PHASE3_LIVE_ROLLOUT_CHECKLIST.md` for live credential rollout operations, and `docs/PHASE3_PROVIDER_SLO.md` for current provider SLO/error-budget policy.

Phase 5 operational docs:

- Store first-submit runbook: `docs/PHASE5_PLAY_FIRST_SUBMISSION_RUNBOOK.md`
- CI governance fallback policy: `docs/PHASE5_CI_GOVERNANCE_FALLBACK.md`
- Merge operator checklist (required while branch protection checks are unavailable): `docs/PHASE5_MERGE_OPERATOR_CHECKLIST.md`
## Phase 4 dual-blocker runtime update (T-144, 2026-05-17)

- Stage 4 remains a non-elevated/sandbox first blocker (TCP_443_FAILURE) and now includes explicit host-context diagnostics and rerun guidance.
- Stage 6 now uses deterministic Expo Go install gating (installed package check, -ExpoGoApkPath, repo cache fallback, optional network fetch only when reachability succeeds) with explicit failure classifications.
- Launcher now applies IPv4-first DNS preference for Expo Android launch (--dns-result-order=ipv4first).
- Elevated host runs now reach Expo Android launch (Metro waiting on exp://...), but manual runtime evidence remains separate and required for closeout.
- iOS runtime validation remains deferred/open for macOS + Xcode follow-up.

## Phase 4 runtime security hardening update (T-147, 2026-05-17)

- Stage 6 now enforces Expo Go APK source restrictions (HTTPS + host allowlist) and SHA-256 verification before install.
- New fail-closed security classifications: EXPO_GO_APK_SOURCE_NOT_ALLOWED, EXPO_GO_APK_HASH_UNAVAILABLE, EXPO_GO_APK_HASH_MISMATCH.
- Elevated verification confirms bad hash fails closed and trusted hash path proceeds through install and launch.
