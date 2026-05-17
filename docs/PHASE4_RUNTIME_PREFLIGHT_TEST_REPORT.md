# Phase 4 Runtime Preflight Test Report

- Date: 2026-05-16
- Role: tester
- Repo: `C:\Users\Nick\Documents\tradeflow`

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
