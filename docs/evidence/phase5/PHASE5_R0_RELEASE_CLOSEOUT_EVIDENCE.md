# Phase 5 R0 Release Closeout Evidence

Updated: 2026-08-04  
Ship branch: `cursor/cloud-agent-1785886399545-umko0`  
Scope: Evidence pack for Android Internal Testing closeout after the audit-adjusted next-steps plan.

## Version metadata (source)

| Source | Value |
|--------|-------|
| Root `package.json` | `0.1.41` |
| Mobile `package.json` / `app.json` version | `0.2.43` |
| Android `versionCode` | `45` |
| iOS `buildNumber` (deferred) | `40` |

## Automated suite on ship SHA

Command:

```bash
npm test
```

Recorded on this closeout pass (ship SHA after mobile `npm ci`):

- `npm test` → **374 pass / 0 fail**
- Includes focused R4/R5 suites (operational status, reminders, deposits) and prior regression coverage.

## Crash reporting wiring

- Client: `apps/mobile/src/telemetry/crash-reporting.js` (already integrated; redaction via `beforeSend`).
- EAS profiles now set `EXPO_PUBLIC_SENTRY_ENVIRONMENT` (`internal` / `play-internal`) in `apps/mobile/eas.json`.
- GitHub Actions Android release workflow injects `EXPO_PUBLIC_SENTRY_DSN` from Actions secrets into `eas.json` before `eas build`.
- Secret name documented in `.github/secrets.env.example` and `apps/mobile/.env.example`.
- **Live event proof still requires** a real DSN secret + one Internal Testing install that emits a handled test error. Attach Sentry dashboard screenshot/event ID here when captured:

```text
SENTRY_TEST_EVENT_ID: (pending operator)
SENTRY_ENVIRONMENT: play-internal
```

## EAS submit evidence

First Play upload prerequisite: **claimed complete** in `docs/NEXT_STEPS.md` (2026-06-10) and `docs/PHASE5_PLAY_FIRST_SUBMISSION_RUNBOOK.md`.

This cloud environment does **not** have `EXPO_TOKEN` or Play service-account credentials, so scripted EAS submit was not executed here. Operator action:

```bash
cd apps/mobile
npm run release:android:build:internal
# or GitHub Actions workflow_dispatch: Android Release (submit_after_build=true)
```

Attach:

```text
EAS_BUILD_ID: (pending operator)
EAS_SUBMIT_ID: (pending operator)
PLAY_INTERNAL_RELEASE: (pending operator)
```

## Play Console fields

Disclosure pack: `docs/PHASE5_STORE_READINESS_DISCLOSURES.md`.  
Operator must confirm Console fields are complete (app access, data safety, content rating, privacy policy URL) and check them off in `docs/PHASE5_ANDROID_RELEASE_GO_NO_GO_CHECKLIST.md`.

## Runtime QA already on file

Slice A–F reports under `docs/evidence/phase5/` cover create → voice → process → review → approve/send → delivery metadata for Android pilot scope. iOS remains deferred.

## Live SMS readiness (parallel to R0)

As of 2026-08-13:

- A2P campaign registration: **approved** (operator).
- Production `https://api.tradeflow-llc.com/health`: Twilio SMS **configured** (`deliveryReadiness.sms.provider=twilio`).
- GitHub Pages consent/privacy/campaign-terms: voluntary (30923) language **live**.
- Remaining SMS go-live steps (console attach, consent URL/redeploy, handset smoke): `docs/TWILIO_LIVE_SMS_GO_LIVE.md`.

## Go / No-Go posture after this pass

Engineering plumbing for R0 is complete (Sentry DSN injection path, version alignment, first-upload doc reconciliation, evidence template).  
**Store closeout remains CONDITIONAL-GO** until operator fills EAS submit IDs + Sentry live event + Console field confirmation in the checklist.
