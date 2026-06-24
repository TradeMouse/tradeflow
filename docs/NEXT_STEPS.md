# NEXT STEPS

Updated: 2026-06-24
Project root: `C:\Users\Nick\Documents\tradeflow`

## Goal

Ship the Android client to rollout/release without rewriting core business logic by preserving the current domain/use-case/adapter architecture and moving authority to backend services. iOS development is paused and deferred until after Android rollout/release.

Current post-release focus:

- R3 customer/job history is complete.
- R3.5 supplier pricing and vendor lookup is complete as an optional browser lookup from estimate items.
- R4 dispatch and scheduling is now the active implementation slice, with schedule date, assignment fields, and calendar-style grouping in the mobile job flow.
- R5 payments and deposits is the next roadmap slice and has begun with discovery in `docs/R5_PAYMENTS_AND_DEPOSITS_DISCOVERY.md`.

## Progress update (2026-05-16)

- Completed (initial slice): scaffolded `apps/mobile/` and `apps/backend/`.
- Completed (initial slice): extracted shared domain/use-cases into `packages/core/` with web compatibility re-exports.
- Completed (initial slice): stood up backend authority baseline with auth + org scoping and wired optional HTTP repository mode in web app.
- Completed (initial slice): switched web composition to HTTP-first repository mode with explicit browser/local override support and added backend-authoritative fallback guardrail tests.
- Completed (follow-up slice): hardened HTTP repository fallback semantics to queue failed saves and flush them before canonical backend reads/writes when connectivity returns.
- Completed (follow-up slice): hardened backend file-store durability with atomic snapshot writes and corrupt-store quarantine/recovery behavior.
- Completed (follow-up slice): enforced backend transcript persistence policy (default scrubbed, explicit `store` opt-in) with integration coverage.
- Completed (follow-up slice): implemented provider strict mode hardening via `TRADEFLOW_PROVIDER_STRICT_MODE` (fail-closed provider behavior for production rollout).
- Completed (follow-up slice): implemented key-rotation migration controls via `TRADEFLOW_BACKEND_ENCRYPTION_KEY_RING` (decrypt with previous keys, re-encrypt with primary key on durable writes).
- Completed (follow-up slice): documented backend encryption-at-rest operations (`TRADEFLOW_BACKEND_ENCRYPTION_KEY`, key-ring behavior, `enc_v1` marker, and decrypt-failure redaction semantics).
- Completed (Phase 2 control slice): added `TRADEFLOW_BACKEND_PERSISTENCE_STRICT_MODE` fail-closed write gating for degraded durability and added `GET /health/ready` strict-readiness behavior.
- Completed (verification slice): strict persistence/readiness tests passed (`backend-provider-endpoints.integration`: 17/17, `http-job-repository`: 6/6, full suite: 54/54).
- Completed (Phase 2 storage-upgrade slice): introduced selectable backend storage mode with `TRADEFLOW_BACKEND_STORAGE_MODE` (`snapshot` default, optional `journal`), `TRADEFLOW_BACKEND_STORAGE_LOG_FILE`, and compaction controls (`TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_OPS`, `TRADEFLOW_BACKEND_STORAGE_COMPACTION_MAX_BYTES`).
- Completed (Phase 2 closure): reviewer gate approved after startup rewrite remediation, with post-remediation verification passing (`backend-provider-endpoints.integration`: 24/24, full suite: 61/61).
- Completed (Phase 3 hardening slice): added provider readiness metadata to `GET /health`, updated `GET /health/ready` to gate strict provider + strict persistence readiness, and hardened production auth (`NODE_ENV=production`) to remove dev-token fallback when `TRADEFLOW_AUTH_TOKENS` is missing/invalid.
- Completed (Phase 3 canary gate): strict live-provider canary passed on 2026-05-16 (`/health/ready=true`, `transcribe=200` with `meta.reason=validated_deepgram_output`, `extract=200` with `meta.reason=validated_openai_output`, and authenticated `PUT /api/jobs/:id` draft->recording_added persisted `true` with reason `durable`).
- Completed (Phase 3 SLO definition slice): added provider SLO/error-budget plan and measurement script (`docs/PHASE3_PROVIDER_SLO.md`, `npm run provider:slo-probe`).
- Completed (Phase 3 contract expansion slice): added production-like contract cases for strict empty-transcript/error handling, wrapped extraction payloads, and noisy transcript context integrity (`tests/provider-phase3-contract.test.js`).
- Completed (Phase 3 SLO sign-off run): larger-sample live probe passed (`sample size 40`, `40/40` success on both transcription and extraction, p95 transcribe `1187.04ms`, p95 extract `2810.61ms`).
- Completed (Phase 3 provider rollout): provider endpoints are wired (`/api/providers/transcribe`, `/api/providers/extract`) with schema validation + deterministic fallback; Step 1 URL safety policy controls, Step 2 dry-run/checklist artifacts, strict live canary, SLO plan, expanded contract coverage, and larger-sample live SLO evidence are complete (`node --test tests/*.test.js`: 82/82).
- Completed (Phase 4 slice 1): added authenticated backend send endpoint `POST /api/jobs/:id/send` with delivery persistence + idempotency semantics and integration coverage.
- Completed (Phase 4 slice 1): wired mobile foundation approve/send flow to execute real backend send path (approve via `PUT /api/jobs/:id`, then outbound send via `POST /api/jobs/:id/send`) and added mobile API contract tests.
- Completed (Phase 4 slice 2 implementation): added native voice recording + photo capture/pick controls in mobile detail flow with runtime permission handling (`expo-audio`, `expo-image-picker`) and backend draft-processing pipeline wiring.
- Completed (Phase 4 slice 2 automated verification): mobile capture pipeline contract tests + full regression suite pass (`tests/mobile-tradeflow-client.test.js`: `8/8`, `tests/mobile-ui-error-sanitization.test.js`: `4/4`, `node --test tests/*.test.js`: `102/102`).
- Completed (Phase 4 slice 2 remediation pass): fixed approve/send network-failure recovery context handling, removed unused photo base64 capture path, and added non-local backend transport guardrails in mobile client config.
- Completed (Phase 4 slice 2 residual hardening): replaced device-local photo URI persistence with backend media upload references (`POST /api/media`) and applied UI-facing error sanitization boundary for mobile screens.
- Completed (Phase 4 slice 2 runtime closeout prep): added runtime preflight gate (`npm.cmd --prefix apps/mobile run runtime:preflight`), Phase 4 device runtime checklist, preflight test report, and security review conditions (TLS requirement, safer PATH persistence guidance, and log redaction requirements).
- Completed (Phase 4 runtime environment slice): patched preflight npm detection for workspace-local runtime, installed local Android platform-tools at `tools/android-sdk/platform-tools`, and verified Android prerequisite preflight pass via local Node/npm path.
- Completed (Phase 4 emulator provisioning slice): installed local JDK + Android command-line tools, installed emulator/system-image packages via sdkmanager, and created AVD `tradeflow_api34`.
- Completed (Phase 4 Android launch path slice): added `apps/mobile/scripts/android-launch-local.ps1`, wired `android:local` npm script, and documented fallback launch sequence in `docs/evidence/phase4/PHASE4_ANDROID_LAUNCH_RESEARCH.md`.
- Completed (Phase 4 slice 2 manual closeout): Android interactive evidence is now complete for permission prompts + full capture/review/approve/send (`T-152`) and delivery metadata visibility after send (`T-159`, `tmp/t159-live-ui13.xml`, `tmp/t159-live-ui14.xml`).
- Completed (2026-05-29 codebase simplification pass): organized active/archive/evidence docs, extracted shared test helpers, consolidated mobile utility helpers, split Job List presentational components, and extracted backend auth/session helpers. Details and validation are recorded in `docs/SIMPLIFICATION_LOG.md`.
- Completed (customer estimate sign-off slice): tokenized public approval links, a mobile-friendly approval page, and worker-side sign-off metadata visibility are implemented and covered by backend/UI regression tests.
- Completed (Phase R2 voice-edit expansion slice): explicit voice-edit commands now update labor rate, customer/contact fields, scope, follow-up notes, customer message text, and line items without overwriting manual draft edits; low-confidence confirmation UI now ships as a dismissible review banner for unclear captures.

## P0 (delivery-critical)

### 1) Phase 0: Platform scaffolding

- Add `apps/mobile/` app shell (React Native + Expo recommended).
- Add `apps/backend/` service (Node) for provider calls and persistence APIs.
- Add `packages/core/` for shared domain/use-case logic used by web + mobile.
- Done when:
  - Mobile app boots on iOS/Android simulators.
  - Backend service starts locally.
  - Shared core package is importable by both clients.

### 2) Phase 1: Extract shared core

- Move business logic from `apps/web/src/domain.js` and `apps/web/src/use-cases.js` to `packages/core/`.
- Keep `apps/web/src/app.js` as a composition root that imports shared core.
- Preserve adapter contracts in `apps/web/src/adapters.js`.
- Done when:
  - Web app behavior is unchanged.
  - Existing test suite still passes.
  - No duplicated business logic across web/mobile.

### 3) Phase 2: Backend authority (persistence + auth + org scoping)

Status: `Completed` (2026-05-15)

- Replace browser-authoritative storage with server-backed persistence.
- Add auth and org scoping on all job read/write endpoints.
- Enforce server-side status transition rules (`draft -> ... -> approved`).
- Keep client transcript scrubbing and add server-side privacy policy enforcement.
- Done when:
  - Canonical job state lives server-side.
  - Cross-org data access is denied and tested.
  - Browser/mobile local state is cache/queue only.

### 4) Phase 3: Real providers (transcription + extraction)

Status: `Completed` (2026-05-16)

- Implement production transcription and extraction paths in backend adapters.
- Keep current provider-ready fallback behavior as resilience path.
- Enforce strict structured extraction schema validation before persistence.
- Operational artifacts now in place: `npm run provider:dry-run` (config preflight), `npm run provider:slo-probe` (live SLO probe), `docs/archive/phase3/PHASE3_LIVE_ROLLOUT_CHECKLIST.md` (runbook), and `docs/PHASE3_PROVIDER_SLO.md` (targets/error-budget policy).
- Completion evidence: strict canary + persistence transition pass, expanded contract coverage pass, and larger-sample SLO probe pass.
- Done when:
  - Live provider path is default.
  - Invalid provider output is rejected or downgraded safely.
  - Contract tests cover valid, malformed, and timeout/error scenarios.

### 5) Phase 4: Mobile capture + approve/send flow

Status: `Completed (Android release slice)` (Slice 1 + Slice 2 implementation complete; Android manual runtime validation + closeout evidence complete. iOS paused until post-Android rollout/release.)

- Implement native mic/photo capture and permission handling in `apps/mobile/`.
- Wire mobile pipeline statuses and review/approve UX to backend APIs.
- Replace status-only approve with real outbound send channel (SMS/email).
- Automated verification is complete; simulator/device runtime verification remains.
- Done when:
  - End-to-end Android mobile flow works: capture -> process -> review -> approve/send.
  - Delivery status metadata is stored and visible in Android UI after send.
  - Retry/idempotency exists for send failures.

#### Phase 4 Slice 2 verification status

Automated checks complete:

- `node --test tests/mobile-tradeflow-client.test.js` -> `8/8` pass
- `node --test tests/mobile-ui-error-sanitization.test.js` -> `4/4` pass
- `node --test tests/*.test.js` -> `102/102` pass

Runtime command evidence from T-092:

- `npm.cmd --prefix apps/mobile install`:
  - sandboxed: `FAIL` (`EPERM` nodejs-portable)
  - elevated: `PASS` (`added 1130 packages`)
- `npm.cmd --prefix apps/mobile run * -- --non-interactive`:
  - `FAIL` in this environment (Expo requires `CI=1` mode for non-interactive execution)
- Port evidence: `8081` occupied by `node.exe` PID `6856`
- Remediation completed:
  - Installed required web deps: `react-native-web@~0.19.10`, `react-dom@18.2.0`, `@expo/metro-runtime@~3.2.3`
  - `set CI=1&& npm.cmd --prefix apps/mobile run web -- --port 8082` launched runtime server
  - Probe check: `Invoke-WebRequest http://127.0.0.1:8082` returned `200`
- Additional runtime validation refresh (2026-05-16):
  - Android: `$env:CI='1'; npm.cmd --prefix apps/mobile run android -- --port 8086` failed (`ANDROID_HOME` default path missing; `adb` not found).
  - iOS: `$env:CI='1'; npm.cmd --prefix apps/mobile run ios -- --port 8087` failed in CI/non-interactive mode with Xcode installation prompt.
  - Web: `$env:CI='1'; npm.cmd --prefix apps/mobile run web -- --port 8085` succeeded; probe `Invoke-WebRequest http://127.0.0.1:8085` returned `200`.
- Runtime preflight gate report (2026-05-16):
  - default PATH command `npm.cmd --prefix apps/mobile run runtime:preflight` may still fail with `EPERM` from `nodejs-portable`.
  - workspace-local runtime command passed with exit `0` after local SDK setup:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight`
  - recommended Android launch path:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
  - launcher now sets deterministic repo-scoped defaults when unset:
    - `ANDROID_USER_HOME=<repo>\\.android`
    - `ANDROID_AVD_HOME=<repo>\\.android\\avd`
  - launcher bypasses AVD requirements when a physical Android device is already in `adb devices` with state `device`.
  - controlled AVD recovery path (not default):
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
    - use only when requested AVD is missing; this verifies cmdline tools, installs missing system image, and attempts AVD creation.
  - `android:local` now uses default fail-closed semantics at launch stage: Expo API reachability check against `https://api.expo.dev/v2/sdks/51.0.0/native-modules` must pass or launch exits with classified diagnostics (`DNS_RESOLVE_FAILURE`, `TCP_443_FAILURE`, `HTTP_NON_2XX`, `HTTP_TIMEOUT`, `TLS_FETCH_FAILURE`, `HTTP_FETCH_FAILURE`).
  - optional debug-only override exists:
    - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -OfflineFallback`
  - `-OfflineFallback` constraints: local troubleshooting only, do not treat as production-closeout evidence, and only use when Expo cache/offline artifacts are already present.
  - `T-131`/`T-134` (non-escalated context): default `android:local` and controlled `android:local -- -AutoProvisionAvd` both fail first at Stage 4 with `Classification: TCP_443_FAILURE` for `https://api.expo.dev/v2/sdks/51.0.0/native-modules`.
  - `T-133` hardening is active: Stage 5 package-manager readiness gate now passes in sampled runs (`PACKAGE_SERVICE_NOT_READY` did not recur in `T-134`).
  - ENGINEER elevated verification result (post `T-135`): `android:local -- -AutoProvisionAvd` reached Stage 4 PASS (`HTTP 200`) and Stage 5 PASS (package service ready), then Stage 6 failed while fetching Expo Go APK: `FetchError ... https://d1ahtucjixef4r.cloudfront.net/Exponent-2.31.2.apk ... ECONNRESET`.
  - `T-135` evidence split: automated flow/metadata checks passed (`47/47`), while Task 3 interactive evidence (permission prompts + in-app capture/send validation) remains manual-only.
  - `T-126` security posture remains conditionally approved for local usage with `-AutoProvisionAvd` opt-in retained and local toolchain provenance controls still required.

Historical manual closeout actions (completed for Android on 2026-05-17):

1. Run preflight first and require pass before platform runtime checks:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight`
   - fallback: `node apps/mobile/scripts/runtime-preflight.mjs`
2. Use local Android launcher path (single recommended command):
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
3. If requested AVD is missing, use controlled recovery path (not default):
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
4. Treat blocker chain by execution context:
   - non-escalated/sandbox runs: first blocker remains Stage 4 reachability (`TCP_443_FAILURE` to `api.expo.dev`).
   - elevated host run with controlled `-AutoProvisionAvd`: Stage 4/5 pass, next blocker is Stage 6 Expo Go APK fetch (`ECONNRESET` from CloudFront).
5. Keep default fail-closed semantics for reachability failures; only use `-OfflineFallback` for local debug and never as final closeout evidence.
6. If Android launch still fails, run the fallback sequence in:
   - `docs/evidence/phase4/PHASE4_ANDROID_LAUNCH_RESEARCH.md` (manual emulator-first, USB-device, and two-terminal flows)
7. Keep transport policy strict for runtime checks:
   - local/emulator hosts may use `http://`
   - any non-local backend host must use `https://`
8. Use alternate port `8082` for web startup while `8081` remains occupied.
9. Use `CI=1` environment mode for non-interactive command flow.
10. Run web check on alternate port:
   - `set CI=1&& npm.cmd --prefix apps/mobile run web -- --port 8082`
11. In interactive mobile runtime, set Backend Config base URL for emulator/device context before end-to-end validation:
  - Android emulator: `http://10.0.2.2:4180`
  - Physical device: non-local `https://` backend endpoint
12. Android runtime closeout result set (recorded in `docs/evidence/phase4/PHASE4_RUNTIME_PREFLIGHT_TEST_REPORT.md`):
  - microphone permission behavior (Android)
  - photo/camera permission behavior (Android)
  - capture -> transcribe -> extract -> review -> approve/send
  - delivery metadata visibility after `POST /api/jobs/:id/send`
13. iOS development/runtime validation is paused and deferred until after Android rollout/release; track as post-release follow-up.
14. Task 3 manual-only evidence is now archived in report artifacts:
  - permission prompts (microphone + camera/photo): PASS (`T-152`)
  - full in-app capture -> transcribe -> extract -> review -> approve/send flow: PASS (`T-152`)
  - delivery metadata visibility after send: PASS (`T-159`, `tmp/t159-live-ui13.xml`, `tmp/t159-live-ui14.xml` with `Delivery`, `Status Sent`, `Method Text Message`, `To 555-0100`, `Attempts 1`, `Last attempt 2026-05-18T01:57:37.540Z`)
15. Before sharing logs/evidence outside local secure channels, redact usernames, device serials, and machine-specific paths.

Environment notes for future Android reruns (not blockers for current closeout):

- Launch Android from an interactive local session (or connect a physical Android device) so Expo can detect a persistent attached target during `android:local`.
- Keep using workspace-local Node/npm path when default PATH-based `npm.cmd` is blocked by local permission boundaries (`EPERM` on `nodejs-portable`).
- Current blocker chain is context-split: non-escalated/sandbox runs fail first at Stage 4 reachability (`TCP_443_FAILURE`), while elevated host runs can pass Stage 4/5 and proceed through Stage 6 with deterministic Expo Go source/integrity gating.
- Use `-AutoProvisionAvd` only as a controlled recovery when AVD is missing; do not treat it as the default launch flow.
- If using `-OfflineFallback`, ensure Expo Go is installed on the Android target first; fallback remains debug-only and not final closeout evidence.
- Security posture for launcher guardrails is conditionally approved (`T-147` follow-up): keep TLS/redaction controls, keep `-AutoProvisionAvd` opt-in only, and treat `tools/` as a controlled local trust boundary (Expo Go APK hash/allowlist controls are now in place).
- Task 3 manual-only dependencies for current closure are satisfied (see `docs/evidence/phase4/PHASE4_RUNTIME_PREFLIGHT_TEST_REPORT.md`, sections `T-152` and `T-159`).
- iOS development/runtime validation is intentionally paused and deferred until after Android rollout/release.
- Planning note (2026-05-17): execute Android-only closeout for current release gate; reopen iOS/macOS/Xcode scope in a post-release slice.

## P1 (hardening and release)

### 1) CI/CD evolution

- Keep `.github/workflows/node-tests.yml` as baseline.
- Add lint/type checks and coverage gates.
- Add backend test job and mobile validation job.
- Add provider contract test job and optional Node version matrix.
- Progress (2026-05-17): baseline workflow expanded to `Node CI` with quality gates (`lint`, `typecheck`, coverage thresholds) plus split backend/mobile/provider jobs and Node `20`/`22` smoke matrix.
- Progress (2026-05-26): hardened workflow determinism with explicit `npm ci` per job, npm cache via `actions/setup-node`, pinned coverage-gate runtime to Node `24.15.0`, and added a version-safe `scripts/ci/run-test-coverage.mjs` runner behind `npm run test:coverage` to avoid unsupported coverage-threshold flag failures on older Node runtimes.
- Progress (2026-05-27): added manual CI governance fallback artifacts (PR checklist template + runbook) as a secondary control path in addition to platform-enforced required checks.
- Done when:
  - Every PR is blocked on quality gates.
  - CI output is segmented (core/web/backend/provider/mobile).

### 2) Reliability and operations

- Add structured logs, correlation IDs, and metrics.
- Progress (2026-05-18): backend now emits structured JSON logs, request correlation IDs (`x-tradeflow-request-id`), and `GET /metrics` telemetry for HTTP/provider/send behavior with integration coverage.
- Progress (2026-05-20): added reliability threshold automation gate (`npm run reliability:metrics-gate`), backend gate test coverage (`tests/backend-reliability-metrics-gate.test.js`), and runbooks for provider/storage/send failures (`docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md`).
- Progress (2026-05-27): executed live local reliability gate smoke using backend `.env` and local backend runtime; `npm run reliability:metrics-gate` passed (`Required checks failed: 0/4`, gate `PASS`) with request scope `org-demo`.
- Progress (2026-05-27): enforced HTTP 5xx gate threshold at 1.00% via `TRADEFLOW_METRICS_GATE_HTTP_5XX_RATE_MAX=0.01`; rerun passed (`Required checks failed: 0/5`, gate `PASS`).
- Progress (2026-05-27): executed authenticated send-path smoke and confirmed persisted delivery metadata remains visible after send (`sendStatus=sent`, `sendMethod=sms`, recipient persisted) with request-id correlation.
- Progress (2026-05-27): executed redaction-hygiene drill against incident snippets and confirmed secret-bearing headers (`Authorization`, `Cookie`) are sanitized before share.
- Progress (2026-05-27): added recurring rollout-monitoring artifact automation via `npm run reliability:metrics-report` (writes timestamped JSON + Markdown snapshots under `tmp/reliability-reports/`) with fail-on-breach option and backend integration test coverage.
- Progress (2026-05-27): executed baseline recurring snapshot capture (`reliability:metrics-report`) and produced local artifacts under `tmp/reliability-reports/` with summary status `OK`.
- Progress (2026-05-27): added trend comparison automation via `npm run reliability:metrics-trend` with pass/fail regression mode (`TRADEFLOW_METRICS_TREND_FAIL_ON_REGRESSION`) and backend integration test coverage; live sample comparison reported `STEADY`.
- Progress (2026-05-27): executed fresh reliability cadence rerun with backend health pass plus `reliability:metrics-report` and `reliability:metrics-trend` exit `0`, archived under `tmp/step4-step5-20260527-181329/step4-reliability/` (latest report: `reliability-report-20260528-011336Z.json/.md`).
- Progress (2026-05-27): added scheduled/manual CI capture workflow (`.github/workflows/reliability-metrics-report.yml`) to run best-effort reliability report snapshots daily and on-demand, then upload `tmp/reliability-reports/*` artifacts for manual review even when runtime endpoint/secrets are unavailable.
- Progress (2026-05-20): hardened `/metrics` exposure with auth + org scope and removed wildcard CORS exposure on `/metrics`; request-id provenance now uses canonical server request ids with separate `x-tradeflow-client-request-id` preservation.
- Progress (2026-05-20): closed remaining Step 2 medium findings by adding explicit structured-log allowlist/redaction guardrails and bounded unknown-route metrics cardinality controls with unit + integration regression coverage (`tests/backend-observability.test.js`, `tests/backend-provider-endpoints.integration.test.js`).
- Progress (2026-05-20): completed incident redaction/comms hygiene runbook guidance with copy-safe command patterns and responder pre-share checklist (`docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md`).
- Add monitoring for fallback rates, provider latency/errors, and send success rate.
- Add runbooks for provider outages, storage degradation, and send failures.
- Done when:
  - Failures are diagnosable without local reproduction.
  - Alerts map directly to known mitigation steps.

Step 2 follow-ups from security review (`docs/PHASE5_STEP2_SECURITY_REVIEW.md`):

- Completed (2026-05-20): gated `/metrics` exposure with authn/authz and CORS tightening.
- Completed (2026-05-20): hardened request-id trust boundary (server-generated canonical request id + client-id provenance).
- Completed (2026-05-20): added logging-schema/redaction and metrics-cardinality guardrail tests (M-02/M-03 closed in `docs/PHASE5_STEP2_SECURITY_REVIEW.md` post-implementation closeout).
- Completed (2026-05-23): hardened insecure dev-token fallback to explicit local context only (`TRADEFLOW_AUTH_ALLOW_INSECURE_DEV_DEFAULTS=true` + `TRADEFLOW_AUTH_INSECURE_DEV_LOCAL_CONTEXT=true` + `NODE_ENV=development|test`) with fail-closed integration coverage.
- Completed (2026-05-23): strengthened runbook copy-safe guidance and linked rollout checklist references to enforce sanitized incident evidence sharing.
- Remaining residual risk: low operational discipline risk if responders bypass documented redaction workflow during live incidents.

### 3) Store readiness

- Add mobile signing/release pipeline and app metadata.
- Status update (2026-06-10): Google Play first-manual-upload prerequisite is complete; Android internal build submission is now unblocked.
- Completed (2026-05-20): privacy/permission disclosure package for microphone, photo/camera, and customer/job data is documented in `docs/PHASE5_STORE_READINESS_DISCLOSURES.md` and linked from `apps/mobile/README.md`.
- Completed (2026-05-20): Android-first crash reporting + release versioning strategy is documented in `docs/PHASE5_STORE_READINESS_STRATEGY.md` (provider recommendation, rollout telemetry gates, semver/versionCode policy, and runbook hooks).
- Execution attempts (2026-05-20): Android internal EAS evidence progressed. Build now succeeds with IPv4-first DNS (`NODE_OPTIONS=--dns-result-order=ipv4first`) and produced build ID `1c3c68f5-9c7e-461c-80bb-33bcf902ce24` (artifact metadata in `tmp/eas-build-view-20260520-134653.json`). Submit remained blocked at that time because Google Play service-account credentials were not yet preconfigured for non-interactive EAS submit (`tmp/eas-android-submit-buildid-ipv4-20260520-134621.log`).
- Historical execution update (2026-05-26): service-account credentials were configured and the non-interactive EAS build+submit flow was wired. Android app-bundle build succeeded (`7964c527-571b-4377-b11b-30952c59d56f`) and submission job was created (`8fbdbaa4-120c-47db-bf45-417493a474dd`), but Google Play rejected automated submission because the first manual Play Console upload had not yet been completed at that time.
- Historical execution update (2026-05-27): local preflight path was validated end-to-end for submit credentials. `apps/mobile/eas.json` resolved `./credentials/google-play-service-account.json`, and the service-account file was staged at `apps/mobile/credentials/google-play-service-account.json` (gitignored) for non-interactive submit use after the first manual Play upload.
- Execution update (2026-05-27): required status-check branch-protection rules are now available under the upgraded account posture; CI governance fallback remains documented as contingency controls.
- Historical execution update (2026-06-08): GitHub Actions Android release workflow scaffold exists at `.github/workflows/android-release.yml` and uses the `deployment` environment for release secrets; at that time, the live submit path still depended on the Google Play first-upload and release-permission prerequisites.
- Execution update (2026-06-10): the initial internal build test has been run against the live backend (`https://api.tradeflow-llc.com`) and the first manual Play Console upload prerequisite is complete, so scripted EAS submit is no longer blocked by the first-upload gate.
- Immediate unblock: none for the first-upload prerequisite; continue scripted EAS submit and release QA.
- Runbook: `docs/PHASE5_PLAY_FIRST_SUBMISSION_RUNBOOK.md`
- iOS disclosure submission/runtime scope remains paused and deferred until after Android rollout/release.
- Done when (Android current slice):
  - Android artifacts are publishable to Play Internal Testing via the scripted EAS path.
  - Submission package includes permission/data disclosures, explicit retention policy, and release secret-handling policy.
  - Pilot rollout blockers are cleared with evidence.
- iOS follow-up done criteria (post-Android):
  - App Store/TestFlight submission checklist is completed after iOS scope is reopened.

### 4) Post-release user-flow modernization

- Added (2026-05-20): documented user-facing limitations and post-release improvement flow in `docs/POST_RELEASE_USER_FLOW_PLAN.md`.
- Added (2026-05-20): implementation slices and sequencing for execution in `docs/POST_RELEASE_USER_FLOW_PLAN.md` (Slice A-F).
- Added (2026-05-20): Android runtime QA evidence for Slice A in `docs/evidence/phase5/PHASE5_SLICEA_ANDROID_QA_REPORT.md`.
- Added (2026-05-20): Android runtime QA evidence for Slice B in `docs/evidence/phase5/PHASE5_SLICEB_ANDROID_QA_REPORT.md`.
- Added (2026-05-20): Slice C guided-intake evidence in `docs/evidence/phase5/PHASE5_SLICEC_ANDROID_QA_REPORT.md` is now superseded by the quick-draft rollback.
- Updated (2026-05-20): Slice C now restores quick draft as the only Create Job path while keeping voice transcription on the work order screen and making customer/job/estimate/message fields editable after transcription.
- Updated (2026-05-21): revised Slice C Android QA captured contact preservation and failed-send recovery blockers in `docs/evidence/phase5/PHASE5_SLICEC_ANDROID_QA_REPORT.md`; implementation fixes now have automated regression coverage.
- Updated (2026-05-23): T-201 Android QA rerun passed for quick draft -> contact edit -> voice capture/process -> Save Changes -> Send Estimate -> visible delivery metadata (`Status Sent`, `Method Text Message`, `To 5554242010`, `Attempts 1`).
- Updated (2026-05-23): Slice C.1 email schema support is implemented and automated validation passed (`node --test tests\*.test.js` 135/135, `npm run typecheck`, `npm run lint`)
- Updated (2026-05-23): Slice C.1 Android runtime QA rerun passed after T-207; email is preserved through voice processing and persisted after send while delivery metadata remains visible. See `docs/evidence/phase5/PHASE5_SLICEC1_ANDROID_QA_REPORT.md`.
- Updated (2026-05-23): Slice D kickoff implementation started with delegated backend + mobile foundations: backend now supports session sign-in/refresh endpoints and session bearer tokens alongside legacy bearer tokens; mobile now supports session auth state, session sign-in flow (beta), and session-token preference over static token fallback. Combined regression gate passed (`node --test tests/*.test.js` 143/143, `npm run typecheck`, `npm run lint`).
- Updated (2026-05-23): Slice D step-2 session continuity was implemented: mobile now attempts one session refresh on 401 session-token failures, retries the original request on refresh success, and clears session state with sign-in-required messaging on refresh failure. Session-auth updates are synchronized back into persisted config. Validation passed (`node --test tests/*.test.js` 147/147, `npm run typecheck`, `npm run lint`).
- Updated (2026-05-23): Slice D completion pass implemented explicit session-management UX (sign-out control + session status), fail-closed auth defaults for standard users (no implicit dev-token fallback), and session-expiry redirects back to setup across core flows. Validation passed (`node --test tests/*.test.js`, `npm run typecheck`, `npm run lint`).
- Updated (2026-05-23): Slice E is completed for Android pilot closeout. Implementation includes create-job queue fallback, per-job conflict detail UX, and clear-conflict actions at both job and global levels while preserving retry actions. Verification references: `.\tools\node-v24.15.0\node.exe --test tests/mobile-offline-sync.test.js` (`7/7`), `.\tools\node-v24.15.0\node.exe --test tests/*.test.js` (`156/156`), `.\tools\node-v24.15.0\npm.cmd run typecheck` (pass), and `.\tools\node-v24.15.0\npm.cmd run lint` (pass). Security gate (T-231): no blocker for single-org Android pilot closeout; multi-org/shared-device rollout was blocked at this checkpoint pending queue scoping/clear-on-auth-change and follow-up evidence (resolved for Android-first scope in 2026-05-26 follow-up notes below). Runtime evidence is recorded in `docs/evidence/phase5/PHASE5_SLICEE_ANDROID_QA_REPORT.md` from `tmp/slicee-20260523-185901` (including `slicee2_list_start.png`, `slicee2_detail_top_initial.png`, `slicee2_detail_top_pending.png`, `slicee2_detail_bottom_before_pending_save.png`, and `state_now.png`) with capture-instability caveats (Expo/ADB transitions, TCP_443 offline-fallback path, device-offline during conflict attempt). iOS remains deferred.
- Updated (2026-05-26): Slice F runtime follow-up evidence is now captured. Android profile-flow runtime evidence is recorded in `tmp/slicef-followup-20260526-214431` (`step2-home*`, `step2-managed-start*`, `step2-admin-unlocked*`, `step2-enterprise-selected*`, `step2-enterprise-advanced*`, `step2-meta.log`) and replay-protection context-switch behavior is recorded via deterministic runtime probe (`step1-replay-protection-probe.json`). iOS remains deferred.
- Updated (2026-05-27): Slice E conflict-runtime replay follow-up rerun advanced through jobs list + create-job flow and successfully forced backend precondition (`draft -> recording_added`) but remains blocked on automated UI control discovery (`Save Changes tap not found`) before conflict banner/retry/clear evidence could be captured (`tmp/step4-step5-20260527-181329/step5-slicee-runtime-rerun`).
- Updated (2026-05-27): additional Slice E follow-up reruns attempted setup-connection fallback automation (Jobs -> Settings -> profile/setup actions) and shipped a viewport mitigation (`apps/mobile/src/screens/backend-config-screen.js` now uses a scrollable setup panel). Current environment still blocks automated completion (`connection_check_tap=NOT_FOUND`, `save_continue_tap=NOT_FOUND`, `jobs screen not reached`) in the same artifact root.
- Updated (2026-05-23): Slice F automated verification is now recorded: `.\tools\node-v24.15.0\node.exe --test tests/mobile-backend-config-policy.test.js` (`11/11`), `.\tools\node-v24.15.0\node.exe --test tests/mobile-offline-sync.test.js` (`9/9`), `.\tools\node-v24.15.0\node.exe --test tests/*.test.js` (`169/169`), `.\tools\node-v24.15.0\npm.cmd run typecheck` (pass), and `.\tools\node-v24.15.0\npm.cmd run lint` (pass).
- Updated (2026-05-23): Security follow-up Step 3 and Step 4 are completed (insecure dev fallback fail-closed guardrails + redaction hygiene enforcement).
- Updated (2026-05-26): Security hardening continuation after the T-231 kickoff is implemented across T-238/T-239/T-240/T-241: queued payload at rest is minimized (raw transcript and non-allowlisted fields excluded), persisted queue errors are sanitized with stable error codes, and TTL + max-cap retention controls are enforced. Verification: `.\tools\node-v24.15.0\node.exe --test tests/mobile-offline-sync.test.js` (`13/13`), `.\tools\node-v24.15.0\node.exe --test tests/*.test.js` (`173/173`), `.\tools\node-v24.15.0\npm.cmd run typecheck` (pass), `.\tools\node-v24.15.0\npm.cmd run lint` (pass). Step 1/2 follow-up evidence is now attached in `tmp/slicef-followup-20260526-214431` and `docs/evidence/phase5/PHASE5_SLICEF_ANDROID_QA_REPORT.md`. iOS remains deferred.
- Focus areas:
  - guided first-run backend onboarding
  - sign-in/session auth in place of manual token entry
  - quick voice-first job drafts with editable review
  - voice-driven contact field updates before account/session work
  - in-app connection diagnostics and recovery guidance
  - offline capture with deferred sync
  - managed backend default with optional enterprise custom endpoint profile
- Active execution order:
  - Slice A: UX language simplification baseline `Completed (2026-05-20, Android runtime QA complete)`
  - Slice B: guided onboarding + diagnostics `Completed (2026-05-20, Android runtime QA complete)`
  - Slice C: quick draft customization `Completed (2026-05-23, Android QA rerun passed; contact preservation + approved retry recovery verified)`
  - Slice C.1: voice contact updates `Completed (2026-05-23; automated + Android runtime QA pass, blocker B-003 closed)`.
  - Slice D: account auth/session migration `Completed (2026-05-23, Android-first)`.
  - Slice E: offline queue + sync conflict handling `Completed (2026-05-23 Android pilot closeout; follow-up conflict-runtime replay capture rerun required on stable Metro; iOS deferred)`.
  - Slice F: admin deployment profiles `Completed (2026-05-26 Android-first implementation + follow-up runtime evidence captured; iOS deferred)`.
  - Security hardening follow-ups (T-231): queue replay + queue-data exposure mitigation continuation `Completed for Android-first scope (Step 1-4 evidence and guardrails captured; iOS deferred)`.
- Done when:
  - standard users can onboard and operate daily flow without raw backend/auth jargon
  - quick-draft voice capture can update customer name, phone, email, and job location without erasing manual edits
  - managed backend path is the default experience, with admin-only advanced overrides

## Immediate execution order

1. Scaffold `apps/mobile/`, `apps/backend/`, and `packages/core/`. `Completed (initial)`
2. Move `domain` + `use-cases` into shared core and keep web green. `Completed (initial)`
3. Stand up server-backed job repository + auth/org model. `Completed (initial)`
4. Connect real transcription and structured extraction providers behind backend endpoints. `Completed` (Deepgram + OpenAI Structured Outputs wiring, strict-mode hardening, URL safety policy, dry-run preflight script, rollout checklist, strict live canary, SLO plan + probe script, expanded contract coverage, and larger-sample SLO sign-off evidence are complete.)
5. Move persistence authority from HTTP fallback cache behavior to durable backend job storage implementation. `Completed` (queue/sync, durability, transcript policy, encryption-at-rest, key-ring rotation migration, strict persistence write gating, `/health/ready` controls, journal storage upgrade, startup rewrite remediation, and reviewer sign-off are complete).
## Runtime hardening delta (T-144, 2026-05-17)

- Stage 4 remains the first non-elevated/sandbox blocker (TCP_443_FAILURE), and launcher diagnostics now emit explicit host-context guidance (Resolve-DnsName api.expo.dev, Test-NetConnection api.expo.dev -Port 443, and elevated rerun path).
- Stage 6 now uses deterministic Expo Go install gating before launch: package check (host.exp.exponent), explicit local APK path (-ExpoGoApkPath), repo cache fallback under tools\\expo-go, and optional network download only when Stage 4 reachability passes.
- Stage 6 failure classes are now explicit: EXPO_GO_NOT_INSTALLED, EXPO_GO_APK_DOWNLOAD_FAILURE, EXPO_GO_APK_INVALID_CONTENT, EXPO_GO_INSTALL_FAILURE.
- Expo Android launch now applies IPv4-first DNS preference (--dns-result-order=ipv4first) in launcher context.
- Elevated host evidence now reaches Expo Android launch (Metro waiting on exp://...); interactive Android evidence requirements are now satisfied and recorded (`T-152` + `T-159`).
- iOS runtime validation is paused/deferred until after Android rollout/release.

## Runtime security hardening delta (T-147, 2026-05-17)

- Stage 6 now enforces APK source restrictions (HTTPS + host allowlist; default `d1ahtucjixef4r.cloudfront.net`) before download/install.
- Stage 6 now enforces SHA-256 verification before install; trusted default hash is pinned for `Exponent-2.31.2.apk`, with explicit override via `-ExpoGoApkSha256` when needed.
- New fail-closed classifications are active: `EXPO_GO_APK_SOURCE_NOT_ALLOWED`, `EXPO_GO_APK_HASH_UNAVAILABLE`, `EXPO_GO_APK_HASH_MISMATCH`.
- Elevated negative/positive evidence confirms gate behavior: bad hash fails closed; matching hash proceeds through install and launch path.
