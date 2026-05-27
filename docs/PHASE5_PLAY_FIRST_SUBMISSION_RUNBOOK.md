# PHASE 5 Play First Submission Runbook (Android)

Updated: 2026-05-26  
Scope: One-time Google Play first manual submission prerequisite, then return to scripted EAS submit flow.

## Why this exists

Google Play requires one manual first app submission before API-based submission can succeed.  
Current status: EAS build + submit automation is configured, but automated submit is blocked until this one-time manual step is complete.

## Inputs

- EAS project: `tradeflow` (`c3e4e82b-ced1-4a96-9d22-7bca4ab11e9e`)
- Latest successful Android AAB build:
  - Build ID: `7964c527-571b-4377-b11b-30952c59d56f`
  - Artifact: `https://expo.dev/artifacts/eas/fZr3yuTByCcVvrV1SMGhki.aab`
- Submit profile: `internal` in `apps/mobile/eas.json`
- Service account key path is configured in `apps/mobile/eas.json` as `./credentials/google-play-service-account.json`

Before running EAS submit locally, place the downloaded key file at:

- `apps/mobile/credentials/google-play-service-account.json` (gitignored)

## One-time manual Play Console steps

1. Open Google Play Console and select/create the `tradeflow` app.
2. Complete required app setup forms if prompted (app access, data safety, content rating, etc.).
3. Go to Internal testing and create a release.
4. Upload the AAB manually (download it from the Expo artifact URL above if needed).
5. Save and roll out the internal release.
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

## Expected success signal

- EAS submit job completes without the first-submission error.
- Build appears on Google Play Internal testing track via API submission path.
