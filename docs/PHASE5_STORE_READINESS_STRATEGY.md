# PHASE 5 Store Readiness Strategy (Android-first)

Updated: 2026-05-27  
Scope: Android rollout/release path now; iOS crash reporting and release operations are deferred until after Android rollout/release.

## 1) Crash reporting provider recommendation and rationale

### Recommendation

Use **Sentry (`@sentry/react-native`)** as the primary crash reporting provider for the current Tradeflow mobile stack.

### Why this fits current Tradeflow architecture

- Tradeflow mobile is Expo-based (`apps/mobile/`), and Expo has a direct Sentry integration path for build/update sourcemaps.
- Sentry captures JS + native crashes with one SDK, which matches our mixed RN + native-permission/runtime surface.
- Sentry release tagging aligns with our rollout model (internal -> closed/pilot -> production) and enables regression detection by release/build.
- It supports structured metadata enrichment needed for backend correlation (`x-tradeflow-request-id`, endpoint route pattern, org scope marker).

### Implementation baseline (Android now, iOS later)

1. Add Sentry SDK to mobile app and initialize at app startup.
2. Add release tags using app version and Android build number:
   - `release=tradeflow-mobile@<version>+<android.versionCode>`
   - `dist=<android.versionCode>`
3. Capture key tags/context on every report:
   - `environment` (`dev`, `internal`, `pilot`, `production`)
   - `backendMode` (`http`/local fallback mode if any)
   - `app.version`, `android.versionCode`, `expo.runtimeVersion` (if configured)
4. Add API breadcrumb enrichment in mobile API client:
   - route pattern (not full URL)
   - HTTP status
   - `x-tradeflow-request-id`
   - `x-tradeflow-client-request-id`
5. Enforce client-side data hygiene in crash payloads:
   - redact message body/transcript/customer identifiers/media URLs
   - keep only operational identifiers and route-level context
6. Configure the runtime DSN and release upload tokens separately:
   - `EXPO_PUBLIC_SENTRY_DSN` for the mobile runtime (public, non-secret)
   - `EXPO_PUBLIC_SENTRY_ENVIRONMENT` if a build pipeline needs an explicit environment tag
   - `SENTRY_AUTH_TOKEN` for build/update sourcemap upload in the release pipeline

### Deferred items (post-Android)

- iOS-specific crash-free metrics and symbolication requirements.
- iOS release/distribution crash gates tied to TestFlight.

## 2) Rollout phases and minimum telemetry requirements

### Phase A: Dev

- Channel: local debug + emulator/device verification.
- Minimum telemetry requirements:
  - Crash ingestion works for forced test crash.
  - Reports include release/dist/environment tags.
  - API breadcrumbs include request-id headers.
  - Redaction policy verified (no transcript/customer/message payloads in reports).

### Phase B: Internal

- Channel: Google Play Internal Testing.
- Minimum telemetry requirements:
  - 100% of crash events symbolicated (no unresolved stack traces from current build).
  - Crash-free users >= 97% over 48 hours.
  - All P0 crashes triaged within 24 hours with linked backend request-id evidence.
  - Release dashboard segmented by version + versionCode.

### Phase C: Pilot

- Channel: Google Play Closed Testing (pilot contractor cohort).
- Minimum telemetry requirements:
  - Crash-free users >= 98.5% over 7 days.
  - Fatal crash rate < 1% sessions for active pilot build.
  - Zero open P0 crashes for > 8 hours during pilot window.
  - Crash triage includes mapped runbook action (provider/storage/send).

### Phase D: Production

- Channel: Google Play Production staged rollout.
- Minimum telemetry requirements:
  - Crash-free users >= 99.5% over rolling 7 days.
  - Zero open P0 crashes > 4 hours.
  - Alert routing enabled for crash spike deltas by release.
  - Every production crash ticket links: release, event ID, request-id, and runbook path.

## 3) Versioning policy (app semver + Android versionCode + release cadence)

### Source of truth

- App user-facing version: `apps/mobile/app.json` -> `expo.version` (mirrors store-visible version).
- Package version: `apps/mobile/package.json` should match `expo.version`.
- Android build version: `apps/mobile/app.json` -> `expo.android.versionCode` (Play-facing monotonic integer).

### Semver policy

- **Major (`X.0.0`)**: breaking workflow/data contract changes (for example status model/API contract changes requiring coordinated backend rollout).
- **Minor (`0.X.0`)**: user-visible feature increments (capture/review/send capabilities, UX additions).
- **Patch (`0.0.X`)**: bug fixes, security fixes, telemetry-only improvements with no workflow expansion.

### Android versionCode policy

- Increment `android.versionCode` for **every** Play-uploaded artifact.
- Never reuse or decrement versionCode between tracks.
- Keep one-to-one traceability: each versionCode maps to a single release candidate commit and CI artifact set.

### Release branch and cadence policy

- Branching:
  - `main` = active development.
  - `release/android-v<semver>` = release stabilization branch.
  - `hotfix/android-v<semver>` = production patch branch.
- Cadence (default):
  - Weekly release candidate cut from `main` to `release/android-v<semver>`.
  - 24-48h internal soak, then pilot gate, then staged production rollout.
  - Hotfixes are patch bumps only and must advance versionCode.

## 4) Operational runbook hooks (crash triage integration)

Crash triage must plug directly into existing reliability docs.

### Primary hook documents

- Reliability runbooks: `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md`
- Security controls/residual risk context: `docs/PHASE5_STEP2_SECURITY_REVIEW.md`
- Active plan tracker: `docs/NEXT_STEPS.md`

### Required crash-to-runbook flow

1. Open crash event in provider dashboard and capture:
   - event ID
   - release/versionCode
   - route breadcrumb + request IDs
2. Use request IDs to correlate backend telemetry using authenticated `/metrics` and health probes from reliability runbook quick setup.
3. Route to failure lane:
   - provider failures -> reliability runbook section 1
   - storage/readiness failures -> reliability runbook section 2
   - send failures -> reliability runbook section 3
4. Record mitigation + verification evidence in incident notes using redaction checklist from reliability runbook.
5. Block promotion to next rollout phase until gate thresholds in Section 2 are satisfied.

## 5) Release secret handling policy (Android current slice)

Required secrets:

- `EXPO_TOKEN` for non-interactive EAS build/submit automation.
- `SENTRY_AUTH_TOKEN` for sourcemap upload once Sentry integration is enabled.

Controls:

- Store tokens only in CI/provider secret stores or secure shell-session environment variables.
- Never commit tokens, paste into repo docs, or print token values in logs/screenshots.
- Use least-privilege scopes and rotate tokens on a fixed cadence (quarterly minimum) or immediately on suspected exposure.
- Validate release scripts fail closed when required secrets are missing.

## 6) Google Play first-submission prerequisite (Android)

- Google Play requires one manual first upload/submission before API-based submission can succeed.
- Current Tradeflow status (2026-05-26): EAS build + submit automation is configured and functioning, but submit is blocked until this one-time manual Play Console step is completed.
- After first manual submission is accepted in Play Console (Internal track is sufficient), resume non-interactive EAS submit as the default path.

## 7) Step 4 docs pack requirements (store-readiness)

The Step 4 operator docs pack is authoritative for manual first-upload execution:

- `docs/PHASE5_PLAY_FIRST_SUBMISSION_RUNBOOK.md`

Minimum Step 4 pack coverage:

1. Version metadata verification points:
   - source files (`apps/mobile/app.json`, `apps/mobile/package.json`)
   - EAS build metadata
   - Play Console release draft metadata
2. Manual first-upload release-notes template:
   - short changelog
   - validation status
   - known limitations
   - rollback note
3. Exact build-only command path:
   - `C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npx.cmd eas-cli build --platform android --profile playInternal --non-interactive --wait`

## Acceptance for this strategy slice

- A single Android-first crash reporting provider is selected with clear rationale.
- Rollout telemetry gates are explicitly defined for dev/internal/pilot/production.
- Versioning responsibilities across semver + versionCode are unambiguous.
- Crash triage linkage to existing reliability/security runbooks is explicit and executable.

## 8) Go/no-go decision checklist

Use `docs/PHASE5_ANDROID_RELEASE_GO_NO_GO_CHECKLIST.md` as the blunt release gate before any Play Console promotion or broader pilot release decision.
