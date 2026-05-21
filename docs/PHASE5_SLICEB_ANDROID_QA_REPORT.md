# Slice B Android QA Report

Date: 2026-05-20
Scope: Manual runtime verification for Slice B guided onboarding and connection diagnostics.

## Runtime setup

1. Backend runtime:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/backend run stop:env`
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/backend run start:env`
2. Android launcher:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
3. Automated suite:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\node.exe --test tests/*.test.js`

## Evidence artifacts

- Launcher/runtime logs:
  - `tmp/backend-sliceb-20260520-175713.out.log`
  - `tmp/backend-sliceb-20260520-175713.err.log`
  - `tmp/android-sliceb-20260520-175714.out.log`
  - `tmp/android-sliceb-20260520-175714.err.log`
- UI evidence (initial/setup gating):
  - `tmp/window_dump_sliceb_config_initial.xml`
  - `tmp/sliceb_config_initial.png`
- UI evidence (success path):
  - `tmp/window_dump_sliceb_config_success.xml`
  - `tmp/sliceb_config_success.png`
- UI evidence (failure + guided recovery controls):
  - `tmp/window_dump_sliceb_before_failure_check.xml`
  - `tmp/sliceb_before_failure_check.png`
  - `tmp/window_dump_sliceb_config_failure.xml`
  - `tmp/sliceb_config_failure.png`

## Verified outcomes

1. Pre-check gating is active:
   - `Run Connection Check before saving.` is shown.
   - `Save and Continue` is disabled until validation.
2. Success diagnostic path is active:
   - `Connection looks good. 7 job(s) available.` appears after a successful check.
3. Failure diagnostic path is active with user-facing language:
   - auth error is shown as plain language (no backend internals exposed).
   - guided recovery controls are visible:
     - `Reset to Emulator Setup`
     - `Open Advanced`
4. Slice B implementation-level additions are present in runtime:
   - recommended presets (`Use Emulator Setup`, `Use Localhost Setup`)
   - advanced setup toggle and in-app connection-check workflow.

## Automated QA result

- `tests/*.test.js`: `119/119` passing.

## QA verdict

- Slice B guided onboarding + diagnostics is validated for Android runtime and automated regression coverage.
- Next slice is Slice C (structured create-job intake).
