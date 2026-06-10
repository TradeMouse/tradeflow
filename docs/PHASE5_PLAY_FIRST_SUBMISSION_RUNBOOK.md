# PHASE 5 Play First Submission Runbook (Android)

Updated: 2026-05-27  
Scope: Historical record of the one-time Google Play first manual submission prerequisite. The prerequisite is complete; scripted EAS submit flow is now active.

## Why this exists

Google Play requires one manual first app submission before API-based submission can succeed.  
Current status: EAS build + submit automation is configured, and the one-time manual step has already been completed.

## Inputs

- EAS project: `tradeflow` (`c3e4e82b-ced1-4a96-9d22-7bca4ab11e9e`)
- Latest successful Android AAB build:
  - Build ID: `7964c527-571b-4377-b11b-30952c59d56f`
  - Artifact: `https://expo.dev/artifacts/eas/fZr3yuTByCcVvrV1SMGhki.aab`
- Submit profile: `internal` in `apps/mobile/eas.json`
- Service account key path is configured in `apps/mobile/eas.json` as `./credentials/google-play-service-account.json`

Before running EAS submit locally, place the downloaded key file at:

- `apps/mobile/credentials/google-play-service-account.json` (gitignored)

## Step 4 docs pack (version metadata + release notes + build path)

### Version metadata verification checklist

Verify these values before creating the release:

1. Source config values:
   - `apps/mobile/app.json` -> `expo.version` (store-facing version name).
   - `apps/mobile/app.json` -> `expo.android.versionCode` (Play monotonic integer).
   - `apps/mobile/app.json` -> `expo.ios.buildNumber` (track now for cross-platform parity; iOS release is deferred).
   - `apps/mobile/package.json` -> `version` matches `expo.version`.
2. EAS build metadata:
   - Open the target build in Expo and confirm the build is associated with the intended version/versionCode.
3. Play Console release form:
   - In Internal testing release draft, confirm uploaded artifact version name and version code match source config.

### Manual first-upload release-notes template

Use this as the release notes body for the one-time manual Internal testing upload:

```text
Release: tradeflow <versionName> (<versionCode>)
Scope: First manual Internal testing upload to unlock API-based submit flow.

What changed
- Initial Android internal-test candidate upload.
- Baseline reliability and governance documentation updated.

Validation status
- Automated backend/mobile test suites: <pass/fail + date>
- Manual runtime checks: <completed/pending + note>

Known limitations
- <list any open blockers or write "None">

Rollback
- Halt rollout in Internal testing and keep previous tester build active.
```

### Build-only command path (run when account/runtime is ready)

From `C:\Users\Nick\Documents\tradeflow`:

```powershell
$env:EXPO_TOKEN = "<expo_token>"
C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npx.cmd eas-cli build --platform android --profile playInternal --non-interactive --wait
```

This command is documented as the next build-only path; it is not executed by this document update.

## One-time manual Play Console steps

1. Open Google Play Console and select/create the `tradeflow` app.
2. Complete required app setup forms if prompted (app access, data safety, content rating, etc.).
3. Go to Internal testing and create a release.
4. Upload the AAB manually (download it from the Expo artifact URL above if needed).
5. Save and roll out the internal release.

These manual steps are kept for reference only. The first-upload prerequisite is already complete in the current project state.
6. Wait for Play processing to complete.

## Resume automated submit after manual first release

From `C:\Users\Nick\Documents\tradeflow\apps\mobile`:

```powershell
$env:EXPO_TOKEN = "<expo_token>"
C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npx.cmd eas-cli submit --platform android --profile internal --non-interactive --latest --wait
```

For build + submit in one command:

```powershell
$env:EXPO_TOKEN = "<expo_token>"
C:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npx.cmd eas-cli build --platform android --profile playInternal --auto-submit-with-profile internal --non-interactive --wait
```


## GitHub Actions CI/CD path

Use the GitHub Actions workflow when you want the release to build and submit from CI instead of a local shell session:

1. Open `.github/workflows/android-release.yml` in the repository.
2. Run it with `workflow_dispatch` and keep `submit_after_build` enabled for the normal release path.
3. Make sure the `deployment` environment provides these secrets:
   - `EXPO_TOKEN`
   - `GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_JSON`
   - optional `SENTRY_AUTH_TOKEN`
4. The workflow writes the Play service-account JSON to `apps/mobile/credentials/google-play-service-account.json` at runtime, then runs the existing EAS build profile `playInternal` and auto-submits with the `internal` submit profile.
5. The first-upload prerequisite is already satisfied; the remaining Play Console requirement is the release permission that the submit service account needs.

## Expected success signal

- EAS submit job completes without the first-submission error.
- Build appears on Google Play Internal testing track via API submission path.
