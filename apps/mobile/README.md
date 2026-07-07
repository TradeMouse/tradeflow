# Tradeflow Mobile (Phase 4 Foundation - Slice 1)

This folder now contains a practical Expo + React Native baseline wired to existing Tradeflow backend contracts.

## Implemented in this slice

- Backend connectivity config screen (base URL, bearer token, org ID)
- Job list fetch from `GET /api/jobs`
- Job detail/review screen from `GET /api/jobs/:id`
- Approve/send action via `PUT /api/jobs/:id` (`status: approved`) followed by `POST /api/jobs/:id/send`
- Local persistence of backend config in device storage
- Native voice capture controls with microphone permission handling (`expo-audio`)
- Native camera capture + library pick controls with permission handling (`expo-image-picker`)
- Mobile backend URL guardrails that block insecure non-local `http://` endpoints
- Backend-authoritative mobile processing pipeline for draft jobs:
  - `draft -> recording_added -> transcribing -> extracting -> ready_for_review`
  - `POST /api/providers/transcribe` + `POST /api/providers/extract`

## Release backend config

- Release builds inject `EXPO_PUBLIC_TRADEFLOW_MANAGED_BASE_URL` via `apps/mobile/eas.json`, so the app opens against the hosted backend by default.
- Local Android development still rewrites loopback URLs to the emulator host (`http://10.0.2.2:4180`).
- If you need a different backend, override the env var at build time or use the Backend Config screen's enterprise custom profile.
## Voice-edit foundation

- Explicit voice commands can update labor rate, customer contact fields, scope, follow-up notes, customer message text, and line items.
- Manual edits remain authoritative; voice capture merges into the existing draft instead of replacing it.
- Low-confidence confirmation UI for voice edits remains in the next slice.

## Not implemented yet (intentional)

- Authentication UX beyond direct token entry
- Offline-first queueing for mobile writes
- Full device E2E automation and store-submission evidence capture

## Security hardening continuation (post T-231 kickoff)

- Status: in progress for Android-first rollout; iOS remains deferred.
- Queue-at-rest change in this slice: persisted queued payloads are minimized (raw transcript and non-allowlisted fields are excluded).
- Persisted-error change in this slice: queue entries now store sanitized error summaries plus stable error codes.
- Retention change in this slice: TTL + max-cap queue retention controls are now enforced.
- Local clearing behavior: backend config and session auth are device-local, and offline queue state is scoped by backend URL, org, and session fingerprint; when that scope changes, queued local operations are discarded and rebuilt for the new context.
- Verification status: `.\tools\node-v24.15.0\node.exe --test tests/mobile-offline-sync.test.js` (`13/13`), `.\tools\node-v24.15.0\node.exe --test tests/*.test.js` (`173/173`), `.\tools\node-v24.15.0\npm.cmd run typecheck` (pass), `.\tools\node-v24.15.0\npm.cmd run lint` (pass).

## Phase 4 Slice 2 status (implementation complete, manual runtime verification pending)

Code-level Slice 2 implementation is complete; remaining verification is simulator/device runtime validation.

### Runtime preflight gate (required before manual checks)

Run preflight from repo root:

- `npm.cmd --prefix apps/mobile run runtime:preflight`
- fallback: `node apps/mobile/scripts/runtime-preflight.mjs`

Do not proceed to Android/iOS runtime checks while preflight is failing for the target platform. Latest command evidence is in `docs/evidence/phase4/PHASE4_RUNTIME_PREFLIGHT_TEST_REPORT.md`.

### Native capture flow

1. Request microphone permission before recording.
2. Capture short voice note and produce an upload-ready payload (`audioBase64` + `mimeType`).
3. Request camera/library permission before attaching photos.
4. Capture or select photo(s), upload media to backend (`POST /api/media`), then attach returned backend media URLs to job photo fields.
5. Persist job updates through backend endpoints, then continue review/approve/send.

### Permission notes

- iOS:
  - Add microphone and camera usage descriptions in app config (`app.json`/Expo config plugin path) before release builds.
- Android:
  - Ensure microphone + camera permissions are declared for runtime prompts.
- UX requirements:
  - Handle denied/restricted permission states with explicit recovery guidance.
  - Do not assume permissions are granted on first launch.

### Store disclosure checklist (Android-first release gate)

For release-submission disclosure text and reviewer checklist items, use:

- `docs/PHASE5_STORE_READINESS_DISCLOSURES.md`

Scope note:

- Android rollout/release is the active submission path.
- iOS submission work (including App Store privacy responses) is paused and deferred until after Android rollout/release.
- Data-handling references for disclosure claims:
  - `apps/backend/README.md` (auth/org scope, transcript policy, encryption-at-rest controls)
  - `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md` (incident/log redaction hygiene)

### Mobile processing pipeline sequence

Current mobile sequence for draft processing:

1. Save/update draft job (`PUT /api/jobs/:id`) including optional photo attachments.
2. Record voice note (local capture step).
3. Update job to `recording_added`, then `transcribing`.
4. Call `POST /api/providers/transcribe` with captured audio payload.
5. Update job to `extracting` with provider transcript.
6. Call `POST /api/providers/extract` with transcript + current job context.
7. Persist extracted summary/line items/recommended follow-up and set `ready_for_review`.
8. Finalize with approve/send flow:
   - `PUT /api/jobs/:id` (`status: approved`)
   - `POST /api/jobs/:id/send` (SMS when a phone number exists, otherwise email; backend stores delivery metadata + idempotency key where applicable)

### Verification

Automated verification completed:

- `node --test tests/mobile-tradeflow-client.test.js` -> `8/8` pass
- `node --test tests/mobile-ui-error-sanitization.test.js` -> `4/4` pass
- `node --test tests/*.test.js` -> `102/102` pass

Runtime closeout evidence from T-092 (2026-05-16):

- `npm.cmd --prefix apps/mobile install`:
  - sandboxed run: `FAIL` (`EPERM` on `nodejs-portable` write)
  - elevated run: `PASS` (`added 1130 packages`)
- `npm.cmd --prefix apps/mobile run start -- --non-interactive*`:
  - `FAIL` in this environment because Expo requires `CI=1` mode and interactive port fallback is blocked
- Port evidence:
  - `8081` occupied by `node.exe` PID `6856`
- Additional remediation completed:
  - Installed missing Expo web deps: `react-native-web@~0.19.10`, `react-dom@18.2.0`, `@expo/metro-runtime@~3.2.3`
  - Ran: `set CI=1&& npm.cmd --prefix apps/mobile run web -- --port 8082`
  - Runtime health probe: `Invoke-WebRequest http://127.0.0.1:8082` returned `200`
- Additional runtime validation refresh (2026-05-16):
  - Android check: `$env:CI='1'; npm.cmd --prefix apps/mobile run android -- --port 8086` failed due missing Android SDK path and missing `adb`.
  - iOS check: `$env:CI='1'; npm.cmd --prefix apps/mobile run ios -- --port 8087` failed in non-interactive mode with Xcode installation requirement prompt.
  - Web check: `$env:CI='1'; npm.cmd --prefix apps/mobile run web -- --port 8085` booted and probe `Invoke-WebRequest http://127.0.0.1:8085` returned `200`.
- Runtime preflight report (2026-05-16):
  - default PATH command `npm.cmd --prefix apps/mobile run runtime:preflight` may fail with `EPERM` in local `nodejs-portable` wrapper path.
  - workspace-local runtime command passes (`exit 0`) after local SDK setup:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight`
  - Android local launch path is now available:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
    - script: `apps/mobile/scripts/android-launch-local.ps1`
    - note: launcher `-Port` (default `8086`) is the Expo/Metro dev-server port, not the Tradeflow backend API port.
    - backend API should remain on `TRADEFLOW_BACKEND_PORT` (default `4180`) and mobile base URL `http://10.0.2.2:4180` for emulator.
  - launcher now sets deterministic repo-scoped defaults when unset:
    - `ANDROID_USER_HOME = <repo>\\.android`
    - `ANDROID_AVD_HOME = <repo>\\.android\\avd`
  - launcher now bypasses AVD requirements when a physical `adb` device is already in `device` state.
  - launcher supports optional AVD auto-provisioning for missing `tradeflow_api34`:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
    - installs/verifies `system-images;android-34;google_apis;x86_64` and creates AVD with `avdmanager` when needed.
    - controlled recovery path only; do not use as the default launch path.
  - launcher now enforces a pre-launch Expo reachability gate for:
    - `https://api.expo.dev/v2/sdks/51.0.0/native-modules`
  - default behavior is fail-closed on gate failure with classified diagnostics (`DNS_RESOLVE_FAILURE`, `TCP_443_FAILURE`, `HTTP_NON_2XX`, `HTTP_TIMEOUT`, `TLS_FETCH_FAILURE`, `HTTP_FETCH_FAILURE`) plus proxy/cert env check commands.
  - optional fallback:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -OfflineFallback`
    - this continues with `expo ... --offline` when the reachability gate fails.
    - use only for local troubleshooting, never as final Phase 4 closeout evidence.
  - `T-131`/`T-134` non-escalated evidence: default `android:local` and controlled `android:local -- -AutoProvisionAvd` both fail first at Stage 4 with `Classification: TCP_443_FAILURE` to `https://api.expo.dev/v2/sdks/51.0.0/native-modules`.
  - `T-133` hardening outcome: Stage 5 package-manager readiness gate is active and `PACKAGE_SERVICE_NOT_READY` did not recur in `T-134`.
  - ENGINEER elevated verification result (post `T-135`): `android:local -- -AutoProvisionAvd` reached Stage 4 PASS (`HTTP 200`) and Stage 5 PASS (package service ready), then Stage 6 failed fetching Expo Go APK with `FetchError ... ECONNRESET` from `https://d1ahtucjixef4r.cloudfront.net/Exponent-2.31.2.apk`.
  - `T-135` evidence split: automated flow/metadata checks passed (`47/47`), while interactive permission + in-app E2E evidence remains manual-only.
  - latest security posture (`T-126`): conditionally approved with `-AutoProvisionAvd` opt-in only and local toolchain provenance controls still required.
  - local emulator provisioning is complete (`tradeflow_api34`), but persistent emulator/device availability during Expo detection is still inconsistent in this automated environment.
  - fallback sequence for emulator-first/USB/two-terminal modes is documented in `docs/evidence/phase4/PHASE4_ANDROID_LAUNCH_RESEARCH.md`.

Remaining manual-closeout actions (T-093):

1. Use `CI=1` mode instead of `--non-interactive`.
2. Run preflight and require pass before platform runtime checks:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight`
3. Launch Android through local guarded flow:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
4. If `tradeflow_api34` is missing in current host context, rerun with auto-provision:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
   - treat this as controlled recovery only, not standard launch.
5. Treat blocker chain by context:
   - non-escalated/sandbox runs: first blocker is Stage 4 reachability (`TCP_443_FAILURE`).
   - elevated host run with controlled `-AutoProvisionAvd`: Stage 4/5 pass, then Stage 6 fails on Expo Go APK download (`ECONNRESET`).
6. Keep reachability gate behavior fail-closed by default; use `-OfflineFallback` only for local debugging.
7. If Android launch still fails, run fallback sequence from:
   - `docs/evidence/phase4/PHASE4_ANDROID_LAUNCH_RESEARCH.md`
8. Use alternate Metro port (recommended `8082`) while `8081` is occupied.
9. Web runtime check command:
   - `set CI=1&& npm.cmd --prefix apps/mobile run web -- --port 8082`
10. After runtime boots, record pass/fail evidence for:
  - iOS microphone permission prompt
  - Android microphone permission prompt
  - iOS photo/camera permission prompt
  - Android photo/camera permission prompt
  - capture -> transcribe -> extract -> review -> approve/send
  - send delivery metadata visibility after `POST /api/jobs/:id/send`
11. Run iOS runtime checks on macOS/Xcode and capture equivalent evidence.
12. Before sharing evidence externally, redact usernames, device serials, and machine-specific paths.

Current environment blockers for completing those manual checks:

- stable Android emulator/device attachment is not yet reliable in this automated environment; run emulator interactively (or use a physical device) before `android:local`.
- default PATH-based npm wrapper can still hit `EPERM`; use workspace-local runtime path.
- Android launch blockers are context-split: non-escalated/sandbox runs fail first at Stage 4 reachability (`TCP_443_FAILURE`), while elevated host run with controlled `-AutoProvisionAvd` passes Stage 4/5 and then fails at Stage 6 Expo Go APK fetch (`ECONNRESET`).
- `-OfflineFallback` also needs Expo Go preinstalled on target and remains debug-only (not final closeout evidence).
- security posture is conditionally approved (`T-126`): keep TLS/redaction controls, keep `-AutoProvisionAvd` opt-in, and treat local `tools/` binaries as a managed trust boundary until provenance checks are implemented.
- iOS runtime launch requires macOS + Xcode (non-interactive Windows environment cannot complete this step).
- Task 3 closeout still depends on manual interactive evidence: permission prompts and full in-app capture->send flow confirmation.

## Backend contract assumptions

This app uses the current backend API shape already implemented in `apps/backend/src/server.js`:

- `GET /api/jobs`
- `GET /api/jobs/:id`
- `PUT /api/jobs/:id`
- `POST /api/jobs/:id/send`
- `POST /api/media` (authenticated upload, org-scoped)
- `GET /api/media/:orgId/:mediaFileName` (authenticated read, org-scoped)
- Required headers:
  - `Authorization: Bearer <token>`
  - `x-tradeflow-org: <org-id>`
  - optional `Idempotency-Key` for send calls

`Approve + Send` executes two backend calls:

1. Set job to `approved` (status transition enforcement still applies: `ready_for_review -> approved`).
2. Persist outbound send delivery metadata on the job via `/send`.

## Run locally

1. Install dependencies:
   - `cd apps/mobile`
   - `npm install`
2. Start Expo:
   - `npm run start`
3. Launch target:
   - `npm run android`
   - `npm run ios`
   - `npm run web`

## Release Commands (Android Internal Testing)

Prerequisites (required for non-interactive EAS commands):

- EAS project is initialized and linked for this app (`eas project:init` completed once).
- Release credentials/secrets are sourced from CI or secure shell env only (never committed, never echoed):
  - `EXPO_TOKEN` (Expo account token with minimum required scope)
  - `EXPO_PUBLIC_SENTRY_DSN` (public runtime DSN; leave blank to disable crash reporting)
  - `EXPO_PUBLIC_SENTRY_ENVIRONMENT` (optional explicit Sentry environment tag)
  - `SENTRY_AUTH_TOKEN` (required once crash reporting upload is enabled)
  - Play submit credentials configured for the EAS submit profile (`serviceAccountKeyPath` or remote credentials setup).
- Token hygiene:
  - Use least-privilege token scopes.
  - Rotate release tokens on a regular cadence and immediately after exposure.
  - Do not store tokens in plaintext files under repo paths or local screenshots/log artifacts.

- Build Android internal test artifact (EAS):
  - `npm run release:android:build:internal`
- Submit Android build to internal testing track:
  - `npm run release:android:submit:internal`
- Run build + submit in sequence:
  - `npm run release:android:internal`


## GitHub Actions Android Release Pipeline

- Workflow file: `.github/workflows/android-release.yml`
- Trigger: manual `workflow_dispatch`
- Environment: `deployment`
- Required secrets:
  - `EXPO_TOKEN`
  - `GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_JSON`
  - optional `SENTRY_AUTH_TOKEN`
- Behavior:
  - Builds the `playInternal` Android release profile.
  - When `submit_after_build` is enabled, writes the Play service-account JSON at runtime and auto-submits with the `internal` EAS submit profile.
  - Still depends on the one-time Play Console first-upload prerequisite and the Play Console release permission already documented in the runbooks.

iOS release flow remains deferred and is not part of this runtime/release slice.

## Device connectivity note

Backend URL safety rules in mobile config:

- Allowed over `http://`: `localhost`, `127.0.0.1`, `::1`, `10.0.2.2`, `10.0.3.2`
- All other hosts must use `https://`

Practical implication:

- Physical-device LAN URLs like `http://192.168.1.50:4180` are intentionally blocked.
- Use an HTTPS endpoint (or tunnel) for non-local device testing.
- For Android emulator local backend testing, configure backend base URL as `http://10.0.2.2:4180` (not `http://localhost:4180`).

## File map

- `App.js` - app shell and screen orchestration
- `src/storage/backend-config-store.js` - persisted backend config
- `src/api/tradeflow-client.js` - API client + capture processing pipeline orchestration
- `src/screens/backend-config-screen.js` - connectivity setup UI
- `src/screens/job-list-screen.js` - jobs list UI
- `src/screens/job-detail-screen.js` - job detail/review + approve/send + native voice/photo capture controls
## Phase 4 dual-blocker runtime update (T-144, 2026-05-17)

- Stage 4 remains the first blocker for non-elevated/sandbox runs (TCP_443_FAILURE) and now emits explicit host-context diagnostics/rerun guidance.
- Stage 6 now enforces deterministic Expo Go install gating: host.exp.exponent check, local/cached APK preference (-ExpoGoApkPath or tools\\expo-go), and optional network fetch only when Stage 4 passes.
- Stage 6 failure classifications are explicit: EXPO_GO_NOT_INSTALLED, EXPO_GO_APK_DOWNLOAD_FAILURE, EXPO_GO_APK_INVALID_CONTENT, EXPO_GO_INSTALL_FAILURE.
- Launcher applies IPv4-first DNS ordering (--dns-result-order=ipv4first) and elevated host evidence now reaches Expo Android launch (Metro waiting on exp://...).
- Manual interactive evidence is still required for closeout; iOS runtime validation remains deferred/open for macOS + Xcode.

## Phase 4 runtime security hardening update (T-147, 2026-05-17)

- Stage 6 now enforces Expo Go APK source restrictions (HTTPS + host allowlist) and SHA-256 verification before APK install.
- New Stage 6 security classifications: EXPO_GO_APK_SOURCE_NOT_ALLOWED, EXPO_GO_APK_HASH_UNAVAILABLE, EXPO_GO_APK_HASH_MISMATCH.
- Elevated verification confirms fail-closed on bad hash and successful install/launch on trusted hash.
