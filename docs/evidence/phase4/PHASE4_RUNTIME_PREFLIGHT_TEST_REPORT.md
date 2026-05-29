# Phase 4 Runtime Preflight Test Report

- Date: 2026-05-16
- Role: tester
- Repo: `C:\Users\Nick\Documents\tradeflow`

## Scope Update (2026-05-17)

- Phase 4 closeout execution is Android-only for the current release gate.
- iOS development/runtime validation is paused and deferred until after Android rollout/release.
- Historical iOS/macOS/Xcode notes below are retained as prior evidence context, not current gating work.

## Commands Run

1. `npm.cmd --prefix apps/mobile run runtime:preflight`
2. `node apps/mobile/scripts/runtime-preflight.mjs`

## Observed Results

### 1) npm preflight command

- Exit code: `1` (captured via `EXIT_CODE=1`)
- Outcome: Fail
- Output summary:
  - Node process failed with `EPERM: operation not permitted, lstat 'C:\Users\Nick\AppData\Local\Programs\nodejs-portable'`
  - Error printed twice by the npm invocation path

### 2) direct script command

- Exit code: `1` (captured via `EXIT_CODE=1`)
- Outcome: Fail (expected on missing Android prerequisites in Windows)
- Output summary:
  - `[PASS]` Node detected
  - `[FAIL]` npm unavailable (`EPERM` on `nodejs-portable` path)
  - `[WARN]` `ANDROID_HOME` not set
  - `[WARN]` `ANDROID_SDK_ROOT` not set
  - `[FAIL]` Android SDK env not configured
  - `[FAIL]` `adb` not found on `PATH`
  - `[WARN]` iOS runtime checks require macOS + Xcode; skipped on this platform

## Alignment With `docs/NEXT_STEPS.md`

Expected blockers from the plan:
- Android SDK + `adb` missing
- iOS runtime requires macOS/Xcode

Validation result:
- Match: direct preflight script output confirms both blockers.
- Additional blocker observed: npm/Node wrapper environment has an `EPERM` issue against `C:\Users\Nick\AppData\Local\Programs\nodejs-portable`, which is not explicitly listed in `docs/NEXT_STEPS.md`.

## Pass/Fail Summary

- Overall: Fail (preflight gate not clear)
- Reason: Android prerequisites are missing on Windows, iOS runtime is non-actionable on Windows, and npm wrapper currently has an environment permission failure.

## Recheck (2026-05-16)

### Recheck Commands

1. `node apps/mobile/scripts/runtime-preflight.mjs`
2. `npm.cmd --prefix apps/mobile run runtime:preflight` (optional wrapper re-run)

### Recheck Evidence

#### 1) Direct script re-run

- Exit code: `1`
- Outcome: Fail (expected while blockers remain)
- Hardened adb behavior confirmed:
  - SDK prerequisite check still present:
    - `[FAIL] Android SDK env: Neither ANDROID_HOME nor ANDROID_SDK_ROOT is set on Windows.`
  - Windows `where.exe adb` reporting now visible:
    - `[FAIL] adb resolved paths: Unable to resolve adb: INFO: Could not find files for the given pattern(s).`
  - Execution-path failure still explicit:
    - `[FAIL] adb: Unable to execute adb: spawnSync adb ENOENT`
- Other lines remained consistent:
  - `[FAIL] npm: Not available: Error: EPERM ... nodejs-portable`
  - `[WARN] iOS runtime checks require macOS + Xcode; skipped on this platform.`

#### 2) npm wrapper re-run (optional)

- Exit code: `1`
- Outcome: Fail
- Behavior: unchanged wrapper-level `EPERM` (`lstat` on `C:\Users\Nick\AppData\Local\Programs\nodejs-portable`) before normal npm script flow.

### Recheck Verdict

- Verdict: **Preflight still blocked (expected).**
- Consistency check: **Pass** for expected blocker behavior.
- Mismatch check:
  - No mismatch on Android/iOS blocker expectations.
  - Existing additional environment issue remains: npm wrapper `EPERM` on `nodejs-portable` path.

## Execution Update (2026-05-16, ENGINEER)

### Commands Run

1. Download Android platform-tools (elevated network):  
   `Invoke-WebRequest https://dl.google.com/android/repository/platform-tools-latest-windows.zip`
2. Extract local SDK path:  
   `C:\Users\Nick\Documents\tradeflow\tools\android-sdk\platform-tools\adb.exe`
3. Session env setup + preflight run:
   - `$env:ANDROID_HOME='c:\Users\Nick\Documents\tradeflow\tools\android-sdk'`
   - `$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME`
   - `$env:Path='c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0;$env:ANDROID_HOME\platform-tools;' + $env:Path`
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight`
4. Android runtime launch check:
   - `$env:CI='1'`
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android -- --port 8086`

### Results

1. Preflight command: **Pass** (`exit 0`) with:
   - `[PASS] npm` via workspace-local runtime
   - `[PASS] ANDROID_HOME` / `ANDROID_SDK_ROOT`
   - `[PASS] adb resolved path trust`
   - `[WARN] iOS runtime requires macOS + Xcode` (expected)
2. Android launch command: **Fail** (`exit 1`) with:
   - `CommandError: No Android connected device found, and no emulators could be started automatically.`
3. Blocker shift:
   - Cleared: npm `EPERM` for runtime-preflight path (when using workspace-local runtime)
   - Cleared: missing Android SDK/`adb`
   - Remaining: no connected Android device/emulator; iOS still macOS/Xcode-only

### Current Verdict

- **Preflight gate passes for Android prerequisites** in this workspace when using local runtime + session env setup.
- **Runtime closeout remains blocked** on device/emulator availability (Android) and macOS/Xcode environment (iOS).

## Emulator Provisioning Update (2026-05-16, ENGINEER)

### Actions Run

1. Installed local Android command-line tools under:
   - `tools/android-sdk/cmdline-tools/latest`
2. Installed local JDK for sdkmanager:
   - `tools/jdk-21/jdk-21.0.11+10`
3. Installed Android packages via sdkmanager (`EXIT_CODE=0`):
   - `platforms;android-34`
   - `platform-tools`
   - `emulator`
   - `system-images;android-34;google_apis;x86_64`
4. Created AVD:
   - `tradeflow_api34`

### Evidence

1. `emulator.exe -list-avds` shows `tradeflow_api34`.
2. Verbose emulator run reached boot-complete path (`Boot completed in ... ms`) in the same command session.
3. Expo Android launch command still returned:
   - `CommandError: No Android connected device found, and no emulators could be started automatically.`
4. Final Android preflight rerun after toolchain provisioning passed (`EXIT_CODE=0`) using workspace-local runtime + SDK/JDK env.

### Updated Blocker Status

- Android prerequisites: **installed/configured**
- AVD definition: **created**
- Android runtime gate: **still blocked** by unstable emulator availability across automated command boundaries in this environment (or lack of persistent attached device during Expo detection).
- iOS runtime gate: **still blocked** on macOS/Xcode requirement.

## T-114 Tester Execution (2026-05-16)

### Commands Run

1. Preferred flow:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
2. Direct script fallback with explicit timeout:
   `powershell -ExecutionPolicy Bypass -File C:\Users\Nick\Documents\tradeflow\apps\mobile\scripts\android-launch-local.ps1 -AvdName tradeflow_api34 -Port 8086 -EmulatorTimeoutSeconds 240`

### Command Outcomes

#### 1) Preferred `android:local`

- Exit code: `1`
- Verdict: Fail
- Key output lines:
  - `[PASS] runtime preflight`
  - `[PASS] Emulator ready: emulator-5554`
  - `expo start --android --port 8086`
  - `[FAIL] Expo Android launch failed (exit code: 1)`
  - `FetchError: request to https://api.expo.dev/v2/sdks/51.0.0/native-modules failed`

#### 2) Direct script fallback

- Exit code: `1`
- Verdict: Fail
- Key output lines:
  - `[PASS] runtime preflight`
  - `[PASS] Emulator ready: emulator-5554`
  - `expo start --android --port 8086`
  - `[FAIL] Expo Android launch failed (exit code: 1)`
  - `FetchError: request to https://api.expo.dev/v2/sdks/51.0.0/native-modules failed`

### Device/Emulator Detection Result

- Expo launch path reached an attached target:
  - Emulator readiness confirmed before Expo launch (`emulator-5554`).
- Failure occurred after target readiness, during Expo dependency metadata fetch from `api.expo.dev`.

### Remaining Blocker

- Current blocker is outbound network access/reachability to Expo API endpoint:
  - `https://api.expo.dev/v2/sdks/51.0.0/native-modules`
- Android SDK, `adb`, and emulator detection are no longer the immediate blocker in this run.

## T-120 Tester Execution (2026-05-16)

### Commands Run

1. Default fail-closed path:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
2. Offline fallback path:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -OfflineFallback`

### Command Outcomes

#### 1) Default fail-closed path

- Exit code: `1`
- Verdict: Fail (expected while endpoint is blocked)
- Stage evidence:
  - Stage 1/5 path config: `[PASS]`
  - Stage 2/5 runtime preflight: `[PASS]`
  - Stage 3/5 emulator readiness: `[PASS] Emulator ready: emulator-5554`
  - Stage 4/5 reachability gate: `[FAIL] Expo API reachability gate failed.`
  - Failure classification emitted: `[FAIL] Classification: TCP_443_FAILURE`
  - Endpoint emitted: `https://api.expo.dev/v2/sdks/51.0.0/native-modules`

#### 2) Offline fallback path (`-OfflineFallback`)

- Exit code: `1`
- Verdict: Fail (expected in this environment)
- Stage evidence:
  - Stage 1/5 path config: `[PASS]`
  - Stage 2/5 runtime preflight: `[PASS]`
  - Stage 3/5 emulator readiness: `[PASS] Emulator ready: emulator-5554`
  - Stage 4/5 reachability gate still classifies and fails first:
    - `[FAIL] Classification: TCP_443_FAILURE`
    - `[WARN] Offline fallback enabled; continuing with Expo --offline.`
  - Stage 5/5 Expo offline launch attempted:
    - `expo start --android --offline --port 8086`
    - `CommandError: Expo Go is not installed on device "tradeflow_api34", while running in offline mode.`

### Classification Validation

- Deterministic classification present in both required runs: `TCP_443_FAILURE`
- No contradictory classification tokens observed (`DNS_RESOLVE_FAILURE`, `HTTP_NON_2XX`, `HTTP_TIMEOUT`, `TLS_FETCH_FAILURE`, `HTTP_FETCH_FAILURE` not emitted in this execution).
- Classification behavior is consistent with a socket-level 443 connection policy failure before HTTP response.

### Remaining Blocker

- Primary blocker: outbound TCP/443 connectivity policy to `api.expo.dev` in this runtime environment (`TCP_443_FAILURE`).
- Secondary blocker (offline path only): Expo Go not installed on `tradeflow_api34`, so offline fallback cannot complete launch even after bypassing reachability gate.

## T-125 Tester Execution (2026-05-16)

### Commands Run

1. Baseline command:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
2. Auto-provision path:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
3. Combined debug path:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd -OfflineFallback`

### Command Outcomes

#### 1) Baseline command

- Exit code: `1`
- Stage progression:
  - Stage 1/5 Configure local runtime paths: `[PASS]` (includes `ANDROID_USER_HOME` and `ANDROID_AVD_HOME`)
  - Stage 2/5 Run runtime preflight: `[PASS]`
  - Stage 3/5 Ensure emulator readiness: fails immediately after `adb start-server`
- First failure point / classification:
  - Script exception (unclassified): `The property 'Serial' cannot be found on this object.`
  - Location: `apps/mobile/scripts/android-launch-local.ps1:440`

#### 2) Auto-provision path (`-AutoProvisionAvd`)

- Exit code: `1`
- Stage progression:
  - Stage 1/5 Configure local runtime paths: `[PASS]`
  - Stage 2/5 Run runtime preflight: `[PASS]`
  - Stage 3/5 Ensure emulator readiness: fails at same script point before auto-provision branch executes
- First failure point / classification:
  - Script exception (unclassified): `The property 'Serial' cannot be found on this object.`
  - Location: `apps/mobile/scripts/android-launch-local.ps1:440`

#### 3) Combined debug path (`-AutoProvisionAvd -OfflineFallback`)

- Exit code: `1`
- Stage progression:
  - Stage 1/5 Configure local runtime paths: `[PASS]`
  - Stage 2/5 Run runtime preflight: `[PASS]`
  - Stage 3/5 Ensure emulator readiness: same failure as above
- First failure point / classification:
  - Script exception (unclassified): `The property 'Serial' cannot be found on this object.`
  - Location: `apps/mobile/scripts/android-launch-local.ps1:440`

### Missing-AVD Blocker Status

- Missing-AVD blocker is not observed as the first failure in any `T-125` run.
- `T-124` deterministic AVD-home setup appears active (`ANDROID_USER_HOME` / `ANDROID_AVD_HOME` printed as pass), but end-to-end AVD auto-provision validation is blocked by the Stage 3 script exception before AVD discovery/provision logic can complete.

### Current First Blocker

- First blocker has shifted to a launcher script runtime bug in Stage 3:
  - `PropertyNotFoundStrict` on `Serial` field access at `android-launch-local.ps1:440`.
- Reachability classification (`TCP_443_FAILURE`) and offline Expo Go checks were not reached in `T-125` because execution stops earlier.

## T-129 Tester Execution (2026-05-16)

### Commands Run

1. Baseline command:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
2. Auto-provision command:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
3. Optional combined path:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd -OfflineFallback`

### Command Outcomes

#### 1) Baseline command

- Exit code: `1`
- Stage progression:
  - Stage 1/5 Configure local runtime paths: `[PASS]`
  - Stage 2/5 Run runtime preflight: `[PASS]`
  - Stage 3/5 Ensure emulator readiness: `[FAIL] Requested AVD 'tradeflow_api34' was not found.`
- First failure/classification:
  - Deterministic missing-AVD failure (no transport classification token).
  - Guidance emitted to rerun with `-AutoProvisionAvd`.

#### 2) Auto-provision command (`-AutoProvisionAvd`)

- Exit code: `1`
- Stage progression:
  - Stage 1/5 Configure local runtime paths: `[PASS]`
  - Stage 2/5 Run runtime preflight: `[PASS]`
  - Stage 3/5 Ensure emulator readiness: `[PASS]` (system image present, AVD auto-provisioned, emulator ready)
  - Stage 4/5 Validate Expo API reachability: `[FAIL]`
- First failure/classification:
  - `[FAIL] Classification: TCP_443_FAILURE`
  - Endpoint: `https://api.expo.dev/v2/sdks/51.0.0/native-modules`

#### 3) Optional combined path (`-AutoProvisionAvd -OfflineFallback`)

- Exit code: `1`
- Stage progression:
  - Stage 1/5 Configure local runtime paths: `[PASS]`
  - Stage 2/5 Run runtime preflight: `[PASS]`
  - Stage 3/5 Ensure emulator readiness: `[PASS] Emulator ready: emulator-5554`
  - Stage 4/5 Reachability classification: `[FAIL] Classification: TCP_443_FAILURE`, then fallback continues
  - Stage 5/5 Offline launch attempted and failed
- First failure/classification:
  - Reachability first-failure classification remains `TCP_443_FAILURE`.
  - Final launch failure after fallback: `adb shell pm list packages` returned non-zero (`cmd: Can't find service: package`).

### Serial Bug Re-Verification

- Explicit result: **Fixed**.
- No `PropertyNotFoundStrict` / `The property 'Serial' cannot be found on this object.` exceptions were observed in any `T-129` run.

### Blocker Verdict

- Baseline (`android:local`) first blocker: missing AVD (`tradeflow_api34`) in current launcher context.
- With `-AutoProvisionAvd`, missing-AVD blocker is cleared and the next first blocker is network reachability classification:
  - `TCP_443_FAILURE` to Expo API endpoint.

## T-131 Tester Execution (2026-05-16)

### Commands Run (Required Order)

1. `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight`
2. `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
3. `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`

### Command Outcomes

#### 1) `runtime:preflight`

- Exit code: `1`
- Stage progression: N/A (standalone preflight script run)
- First failure/classification:
  - `[FAIL] npm: Not available ... EPERM ... nodejs-portable`
  - `[FAIL] Android SDK env: Neither ANDROID_HOME nor ANDROID_SDK_ROOT is set on Windows.`
  - `[FAIL] adb: spawnSync adb ENOENT`
  - No launcher stage classification token emitted in this command path.

#### 2) `android:local`

- Exit code: `1`
- Stage progression:
  - Stage 1/5 Configure local runtime paths: `[PASS]`
  - Stage 2/5 Run runtime preflight: `[PASS]`
  - Stage 3/5 Ensure emulator readiness: `[PASS]` (reused running emulator `emulator-5554`)
  - Stage 4/5 Validate Expo API reachability: `[FAIL]`
- First failure/classification:
  - `[FAIL] Classification: TCP_443_FAILURE`
  - Endpoint: `https://api.expo.dev/v2/sdks/51.0.0/native-modules`

#### 3) `android:local -- -AutoProvisionAvd`

- Exit code: `1`
- Stage progression:
  - Stage 1/5 Configure local runtime paths: `[PASS]`
  - Stage 2/5 Run runtime preflight: `[PASS]`
  - Stage 3/5 Ensure emulator readiness: `[PASS]` (reused running emulator `emulator-5554`)
  - Stage 4/5 Validate Expo API reachability: `[FAIL]`
- First failure/classification:
  - `[FAIL] Classification: TCP_443_FAILURE`
  - Endpoint: `https://api.expo.dev/v2/sdks/51.0.0/native-modules`

### T-131 Blocker Verdict

- Standalone preflight command currently fails first in this shell due to missing Android env + `adb` path and npm portable `EPERM` path resolution.
- Launcher paths (`android:local` with and without `-AutoProvisionAvd`) set env internally and consistently fail first at Stage 4 reachability with `TCP_443_FAILURE`.

## T-134 Tester Execution (2026-05-16)

### Commands Run

1. `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local`
2. `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
3. `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd -OfflineFallback` (debug path)

### Command Outcomes

#### 1) `android:local`

- Exit code: `1`
- Stage progression:
  - Stage 1/6: `[PASS]`
  - Stage 2/6: `[PASS]`
  - Stage 3/6: `[PASS]` (reused running emulator `emulator-5554`)
  - Stage 4/6: `[FAIL]`
- First failure/classification:
  - `[FAIL] Classification: TCP_443_FAILURE`
  - Endpoint: `https://api.expo.dev/v2/sdks/51.0.0/native-modules`

#### 2) `android:local -- -AutoProvisionAvd`

- Exit code: `1`
- Stage progression:
  - Stage 1/6: `[PASS]`
  - Stage 2/6: `[PASS]`
  - Stage 3/6: `[PASS]` (reused running emulator `emulator-5554`)
  - Stage 4/6: `[FAIL]`
- First failure/classification:
  - `[FAIL] Classification: TCP_443_FAILURE`
  - Endpoint: `https://api.expo.dev/v2/sdks/51.0.0/native-modules`

#### 3) `android:local -- -AutoProvisionAvd -OfflineFallback` (debug)

- Exit code: `1`
- Stage progression:
  - Stage 1/6: `[PASS]`
  - Stage 2/6: `[PASS]`
  - Stage 3/6: `[PASS]` (reused running emulator `emulator-5554`)
  - Stage 4/6: `[FAIL] Classification: TCP_443_FAILURE`, then fallback continues
  - Stage 5/6: `[PASS] Package service readiness`
  - Stage 6/6: `[FAIL]` Expo offline launch
- First failure/classification:
  - First classified blocker remains `TCP_443_FAILURE` at Stage 4.
  - Final Stage 6 failure after fallback: `CommandError: Expo Go is not installed on device ""` (device serial missing in Expo log line).

### PACKAGE_SERVICE_NOT_READY Check

- `PACKAGE_SERVICE_NOT_READY` did not appear in this run.
- Stage 5 readiness gate executed and passed under offline-fallback flow, indicating the new readiness check is active and prevented immediate package-service race failure in this sample.

### T-134 Verdict

- Post-`T-133` first blocker chain remains:
  - default and auto-provision paths stop first at Stage 4 reachability classification `TCP_443_FAILURE`,
  - debug fallback can pass Stage 5 readiness but still fails Stage 6 because Expo Go is not installed for the target session.

## T-135 Tester Execution (2026-05-16)

### Evidence Capture Attempts

1. Runtime/launcher evidence from `T-134` debug path:
   - Reached Stage 5/6 and passed package-service readiness checks.
   - Reached Stage 6/6 Expo launch but failed before in-app interaction due to missing Expo Go.
2. Non-interactive flow/metadata evidence via automated tests:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\node.exe --test tests/mobile-tradeflow-client.test.js tests/backend-provider-endpoints.integration.test.js`
   - Result: `47/47` passing.
   - Includes coverage for:
     - mobile approve/send flow orchestration,
     - send endpoint persistence of delivery metadata,
     - idempotent send behavior and persisted delivery attempts.

### What Remains Manual-Only

- Permission behavior evidence (microphone/camera/photo permissions) requires interactive device/emulator app session.
- Full UI end-to-end proof (`capture -> transcribe -> extract -> review -> approve/send`) requires Expo client installed and interactive runtime (cannot be validated from current non-interactive launcher output alone).
- In-app delivery metadata visibility confirmation requires running app UI and job detail views.
- iOS manual runtime validation is deferred by plan and is not part of the current Android release closeout gate.

### T-135 Verdict

- Captured all non-interactive evidence currently available (launcher stages + automated approve/send/delivery metadata tests).
- Manual closeout evidence currently remains blocked only on interactive Android runtime prerequisites (Expo Go/device session). iOS is deferred to post-Android rollout/release.

## T-142 Tester Execution (2026-05-17)

### Commands Run

1. Non-elevated fail-closed check:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd`
2. Elevated deterministic Stage 6 gate setup:
   `powershell -ExecutionPolicy Bypass -Command "& 'C:\Users\Nick\Documents\tradeflow\tools\android-sdk\platform-tools\adb.exe' '-s' 'emulator-5554' 'uninstall' 'host.exp.exponent'; & 'C:\Users\Nick\Documents\tradeflow\apps\mobile\scripts\android-launch-local.ps1' -AutoProvisionAvd -AutoInstallExpoGo:$false"`
   - setup evidence: `Success` from `adb uninstall`
3. Elevated gate verification run (with explicit non-zero propagation):
   `powershell -ExecutionPolicy Bypass -Command '& { & ''C:\Users\Nick\Documents\tradeflow\apps\mobile\scripts\android-launch-local.ps1'' -AutoProvisionAvd -AutoInstallExpoGo:$false; if (-not $?) { exit 1 } }'`

### Command Outcomes

#### 1) Non-elevated fail-closed check

- Exit code: `1`
- Stage evidence:
  - Stage 1/6: `[PASS]`
  - Stage 2/6: `[PASS]`
  - Stage 3/6: `[PASS] Emulator ready: emulator-5554`
  - Stage 4/6: `[FAIL] Expo API reachability gate failed.`
  - Classification: `[FAIL] Classification: TCP_443_FAILURE`
  - Terminal fail-closed line: `[FAIL] Expo API reachability gate failed. Re-run with -OfflineFallback to continue using Expo offline mode.`

#### 2) Elevated check (post-hardening gate behavior)

- Exit code: `1`
- Stage evidence:
  - Stage 1/6: `[PASS]`
  - Stage 2/6: `[PASS]`
  - Stage 3/6: `[PASS] Emulator ready: emulator-5554`
  - Stage 4/6: `[PASS] Expo API reachability: HTTP 200 from https://api.expo.dev/v2/sdks/51.0.0/native-modules.`
  - Stage 5/6: `[PASS] Package service readiness: Boot properties and package service probes passed for device 'emulator-5554'.`
  - Stage 6/6:
    - `[WARN] Expo Go is not installed and AutoInstallExpoGo is disabled.`
    - `[FAIL] EXPO_GO_NOT_INSTALLED: Expo Go is missing and install could not complete. Supply -ExpoGoApkPath '<absolute-apk-path>' or place APK at 'C:\Users\Nick\Documents\tradeflow\tools\expo-go\Exponent-2.31.2.apk', then rerun.`

### T-142 Blocker Verdict

- Blocker 1 (non-elevated Stage 4): **still fail-closed as designed**, with deterministic `TCP_443_FAILURE` classification.
- Elevated progression: **Stage 4 and Stage 5 pass** in host context.
- Stage 6 hardening behavior: **explicit Expo Go gate classification works** (`EXPO_GO_NOT_INSTALLED`) and provides deterministic remediation path (`-ExpoGoApkPath` or repo cache APK).
- Launch path was intentionally not executed in the elevated deterministic run because `AutoInstallExpoGo` was disabled to force gate validation.

### ENGINEER elevated launch verification (post T-142)

Command:
`c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd -Port 8095`

Observed outcome (bounded host run log capture):
- Stage 1/6: PASS
- Stage 2/6: PASS
- Stage 3/6: PASS (emulator ready)
- Stage 4/6: PASS (`HTTP 200`)
- Stage 5/6: PASS (package service readiness)
- Stage 6/6: PASS path reached (`Expo Go already installed`, IPv4-first node option applied, Expo Android launch started)
- Metro launched and app open handshake observed:
  - `Starting Metro Bundler`
  - `Opening exp://... on tradeflow_api34`
  - `Waiting on http://localhost:8095`

Notes:
- This confirms the elevated host path can now progress through both blockers into launch.
- A downstream in-app warning (`Network request failed`) remains tied to backend connectivity/session state and is separate from launcher blocker resolution.

## T-147 ENGINEER Security-Gate Verification (2026-05-17)

### Commands Run

1. Negative integrity test (intentional bad hash):
   `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass; & 'C:\Users\Nick\Documents\tradeflow\apps\mobile\scripts\android-launch-local.ps1' -AutoProvisionAvd -AutoInstallExpoGo $true -ExpoGoApkSha256 'DEADBEEF' -Port 8100`
2. Positive integrity test (default trusted hash path, bounded log capture):
   `powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\Users\Nick\Documents\tradeflow\apps\mobile\scripts\android-launch-local.ps1 -AutoProvisionAvd -Port 8101`

### Outcomes

#### 1) Negative integrity test

- Exit code: `1`
- Stage evidence:
  - Stage 1/6 through Stage 5/6: `[PASS]`
  - Stage 6/6:
    - `[PASS] Reusing cached Expo Go APK: ...\tools\expo-go\Exponent-2.31.2.apk`
    - `[FAIL] EXPO_GO_APK_HASH_MISMATCH: ... expected=DEADBEEF actual=B0D98F2796E20129CAA5C6BA056A7E6A5B7590B0DC455DDCAE78B8EEC48EE18B`
- Verdict: Hash gate fails closed as designed.

#### 2) Positive integrity test

- Outcome in bounded elevated run log:
  - Stage 1/6 through Stage 5/6: `[PASS]`
  - Stage 6/6:
    - `[PASS] Expo Go APK SHA-256 verified: B0D98F2796E20129CAA5C6BA056A7E6A5B7590B0DC455DDCAE78B8EEC48EE18B`
    - `[PASS] adb install Expo Go APK`
    - `[PASS] Expo Go package installed: host.exp.exponent`
    - Expo launch proceeded (`Starting Metro Bundler`, `Opening exp://...`, `Waiting on http://localhost:8101`)
- Verdict: Integrity-gated install path succeeds when hash and source checks pass.

### T-147 Blocker/Security Verdict

- Stage 4 non-elevated fail-closed behavior is unchanged.
- Elevated Stage 6 now includes deterministic security gating for APK source/integrity before install.
- Runtime launch can still proceed after successful hash verification and install.

## T-148/T-149 ENGINEER Elevated Runtime + Backend Connectivity Pass (2026-05-17)

### Commands Run

1. Start backend in elevated context:
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/backend run start`
2. Elevated Android launcher run (with backend process active):
   `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd -Port 8104`

### Outcomes

- Backend process started successfully:
  - `tradeflow backend running at http://localhost:4180`
  - `persistence file: ...\apps\backend\data\jobs.json`
- Android launcher stage progression:
  - Stage 1/6: PASS
  - Stage 2/6: PASS
  - Stage 3/6: PASS
  - Stage 4/6: PASS (`HTTP 200`)
  - Stage 5/6: PASS
  - Stage 6/6: PASS path reached (`Expo Go already installed`; Metro started; `Opening exp://... on tradeflow_api34`; `Waiting on http://localhost:8104`)
- In-app runtime warning still observed:
  - `WARN  [tradeflow-mobile][jobs_list] {"message":"Network request failed", ...}`

### Interpretation

- Launcher/network/security gates are currently passing in elevated host context.
- Remaining runtime closeout gap is now app-level backend connectivity/session context during emulator interaction, not Stage 4/Stage 6 launcher failure.
- Most likely cause in this non-interactive pass: mobile backend config still points to device-local `http://localhost:4180` (emulator-local), which does not route to host backend without explicit emulator-safe URL configuration.

### Required manual follow-up for closeout

1. In mobile **Backend Config** screen (interactive run), set backend base URL to:
   - emulator: `http://10.0.2.2:4180`
   - physical device: host LAN HTTPS endpoint per transport policy.
2. Re-run interactive flow and capture:
   - permission prompts,
   - capture -> transcribe -> extract -> review -> approve/send,
   - delivery metadata visibility after send.

## T-152 ENGINEER Manual Closeout Evidence Pass (2026-05-17)

### Commands Run

1. Backend health/context:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/backend run start` (already running; confirmed by `GET /health`)
2. Android runtime launch:
   - `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd -Port 8112`
3. Emulator config + evidence collection:
   - ADB UI automation (`uiautomator dump`) plus backend API verification (`GET/PUT /api/jobs/:id`)

### Outcomes

- Runtime launch state:
  - Android emulator attached (`emulator-5554`) and Metro reachable on `http://127.0.0.1:8112`.
  - Launcher process stayed active (long-running dev session); bounded command timed out while runtime remained available.
- Backend config set in app:
  - Backend Base URL changed from `http://localhost:4180` to `http://10.0.2.2:4180` and saved.
- Manual evidence items:
  - Mic permission prompt: **PASS**
    - Prompt observed: `Allow Expo Go to record audio?` with allow/deny options.
  - Camera/photo permission prompt: **PASS**
    - Prompt observed: `Allow Expo Go to take pictures and record video?` with allow/deny options.
  - Capture -> transcribe -> extract -> review -> approve/send: **PASS**
    - Voice capture flow progressed to processed state with:
      - result text: `Voice note processed (15s). Transcription: transcript_input. Extraction: heuristic_fallback.`
      - status transition to `ready_for_review` and `Approve + Send` enabled
      - after approve/send, confirmation alert: `Approved` / `Job approved and send action recorded.`
      - final status visible in UI: `Status: approved`
  - Delivery metadata visible after send: **PARTIAL**
    - Backend persistence: **PASS** (`delivery.status=sent`, `idempotencyKey`, `attempts[0].provider=simulated` present on `GET /api/jobs/manual-evidence-20260517`)
    - In-app job detail UI visibility: **FAIL** (delivery metadata fields are not rendered in current mobile detail screen)

### Updated Closeout Read

- Android interactive closeout evidence is now captured for permission prompts and end-to-end approve/send flow.
- Delivery metadata visibility gap is now resolved in-app (see `tmp/t159-live-ui13.xml` and `tmp/t159-live-ui14.xml` evidence references).
- iOS development/runtime validation remains paused/deferred until after Android rollout/release.

## T-159 Delivery Metadata Visibility Recheck (2026-05-17)

### Evidence References

1. `C:\Users\Nick\Documents\tradeflow\tmp\t159-live-ui13.xml`
2. `C:\Users\Nick\Documents\tradeflow\tmp\t159-live-ui14.xml`

### Result

- Delivery metadata visible after send: **PASS**
  - Both UI dumps include: `Delivery`, `Status Sent`, `Method Text Message`, `To 555-0100`, `Attempts 1`, `Last attempt 2026-05-18T01:57:37.540Z`.
- iOS development/runtime validation is paused/deferred and out of current Android rollout scope.
