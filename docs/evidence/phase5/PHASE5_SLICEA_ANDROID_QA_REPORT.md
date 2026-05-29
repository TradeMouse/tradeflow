# Slice A Android QA Report

Date: 2026-05-20
Scope: Manual runtime verification for Slice A plain-language mobile UX updates.

## Runtime setup

1. Backend started with env script:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/backend run start:env`
2. Android local launcher run:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
3. Expo non-interactive auth requirement encountered on first run.
4. Launcher rerun with process-scoped `EXPO_TOKEN` to proceed.

## Evidence artifacts

- Initial launcher evidence (auth blocker):
  - `tmp/android-local-sliceA-qa-20260520-172737.log`
- Token-based launcher evidence:
  - `tmp/android-local-sliceA-qa-token-20260520-173717.out.log`
  - `tmp/android-local-sliceA-qa-token-20260520-173717.err.log`
- UI dump and screenshot evidence:
  - `tmp/window_dump_sliceA_jobs.xml`
  - `tmp/sliceA_jobs.png`
  - `tmp/window_dump_sliceA_config.xml`
  - `tmp/sliceA_config.png`

## Verified UI outcomes

1. Job list screen shows plain-language copy:
   - "Current Jobs"
   - "Create Job"
   - "Settings"
   - "No jobs yet"
   - Network guidance: "Can't connect right now. Check your network and try again."
2. Setup screen shows plain-language onboarding copy:
   - "App Setup"
   - "Access Code"
   - "Show Advanced Setup"
   - "Most users only need an access code. Ask your admin for advanced setup details."
   - "Save and Continue"

## QA verdict

- Slice A mobile language simplification is validated on Android emulator runtime.
- Remaining follow-up for full onboarding modernization is in Slice B implementation and QA.
