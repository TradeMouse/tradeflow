# Phase 4 Device Runtime Checklist

Updated: 2026-05-17
Project root: `C:\Users\Nick\Documents\tradeflow`

Use this checklist to close the remaining Phase 4 runtime validation blockers for mobile device/simulator testing.

## 0) Mandatory preflight gate (run before Android/iOS checks)

Run from repo root:

```powershell
npm.cmd --prefix apps/mobile run runtime:preflight
```

Fallback direct script run:

```powershell
node apps/mobile/scripts/runtime-preflight.mjs
```

Workspace-local runtime fallback (recommended on this machine when default `npm.cmd` hits `EPERM`):

```powershell
$env:ANDROID_HOME='c:\Users\Nick\Documents\tradeflow\tools\android-sdk'
$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME
$env:Path='c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0;' + "$env:ANDROID_HOME\platform-tools;" + $env:Path
c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight
```

Gate rule:

1. If preflight returns non-zero exit code, do not continue runtime closeout.
2. Remediate failures first, then rerun until pass for the target platform.
3. Known current blocker evidence is captured in `docs/PHASE4_RUNTIME_PREFLIGHT_TEST_REPORT.md` (current primary blockers: Android device/emulator availability and iOS macOS/Xcode environment).

## 0.1 Mandatory backend transport rule

For manual runtime validation:

1. `http://` is allowed only for local loopback/emulator aliases: `localhost`, `127.0.0.1`, `::1`, `10.0.2.2`, `10.0.3.2`.
2. Any non-local backend host must use `https://`.
3. Do not run shared-network runtime checks against non-TLS endpoints.

## 1) Windows + Android prerequisites (required for local Android runtime checks)

Reference: `docs/PHASE4_ANDROID_LAUNCH_RESEARCH.md` captures the full manual sequence and fallbacks.

### 1.1 Install Android tooling

1. Install Android Studio (includes SDK Manager + emulator tooling).
   - Recommended command (PowerShell):
     ```powershell
     winget install --id Google.AndroidStudio -e
     ```
2. In Android Studio -> SDK Manager, install:
   - Android SDK Platform (API 34 or current stable)
   - Android SDK Platform-Tools (contains `adb`)
   - Android SDK Command-line Tools (`latest`)
   - Android Emulator
3. In Android Studio -> Device Manager, create at least one emulator (AVD).

Expected pass indicators:
- SDK path exists at `C:\Users\<you>\AppData\Local\Android\Sdk`
- AVD appears in Device Manager

Fail indicators:
- Expo reports missing SDK path
- `adb` is not found

### 1.2 Set environment variables

Run in PowerShell (current session):

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:Path = "$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\emulator;$env:ANDROID_HOME\cmdline-tools\latest\bin;$env:Path"
```

Persist for future sessions (user scope, safer path update pattern):

```powershell
setx ANDROID_HOME "$env:LOCALAPPDATA\Android\Sdk"
setx ANDROID_SDK_ROOT "$env:LOCALAPPDATA\Android\Sdk"

$androidPaths = @(
  "$env:LOCALAPPDATA\Android\Sdk\platform-tools",
  "$env:LOCALAPPDATA\Android\Sdk\emulator",
  "$env:LOCALAPPDATA\Android\Sdk\cmdline-tools\latest\bin"
)
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$segments = @($userPath -split ';' | Where-Object { $_ -and $_.Trim() })
foreach ($pathEntry in $androidPaths) {
  if (-not ($segments -contains $pathEntry)) {
    $segments += $pathEntry
  }
}
[Environment]::SetEnvironmentVariable("Path", ($segments -join ';'), "User")
```

Expected pass indicators:
- `echo $env:ANDROID_HOME` returns a valid SDK path
- `where.exe adb` resolves to `...\Android\Sdk\platform-tools\adb.exe`

Fail indicators:
- Empty `ANDROID_HOME`/`ANDROID_SDK_ROOT`
- `INFO: Could not find files for the given pattern(s).` from `where.exe adb`

### 1.3 Verify Android toolchain

```powershell
Test-Path "$env:ANDROID_HOME"
where.exe adb
adb version
emulator -list-avds
adb devices
```

Expected pass indicators:
- `Test-Path` -> `True`
- `where.exe adb` resolves to configured SDK path
- `adb version` prints Android Debug Bridge version
- `emulator -list-avds` prints >= 1 AVD name
- `adb devices` shows at least one target as `device` (not `offline`)

Fail indicators:
- `Test-Path` -> `False`
- `adb` or `emulator` command not recognized
- No devices/emulators listed

### 1.4 Run Tradeflow Android runtime check

Recommended command path from repo root (`C:\Users\Nick\Documents\tradeflow`):

```powershell
c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local
```

Behavior:

1. `android:local` runs preflight, starts/validates emulator readiness, then performs an Expo API reachability gate.
2. If `ANDROID_USER_HOME` or `ANDROID_AVD_HOME` is unset, launcher defaults them to repo-scoped paths (`<repo>\.android` and `<repo>\.android\avd`) and ensures directories exist.
3. If a physical Android device is already in `adb devices` with state `device`, launcher bypasses AVD-required flow and continues.
4. Default behavior is fail-closed: if reachability to `https://api.expo.dev/v2/sdks/51.0.0/native-modules` fails, launch exits with a classified reason.
5. Use classification output to differentiate DNS/TCP/TLS/HTTP failures before retrying launch.
6. Latest combined evidence (`T-131` through `T-135` + ENGINEER elevated verification) shows context-split blockers:
   - non-escalated/sandbox context: Stage 4 first blocker remains `TCP_443_FAILURE` to `https://api.expo.dev/v2/sdks/51.0.0/native-modules`.
   - elevated host context with controlled `-AutoProvisionAvd`: Stage 4 PASS (`HTTP 200`) and Stage 5 PASS (package service ready), then Stage 6 fails during Expo Go APK fetch with `ECONNRESET` (`https://d1ahtucjixef4r.cloudfront.net/Exponent-2.31.2.apk`).

Optional AVD provisioning assist:

```powershell
c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -AutoProvisionAvd
```

`-AutoProvisionAvd` behavior:

1. Controlled recovery path only; keep `android:local` as the default run path.
2. Only applies when requested AVD is missing.
3. Verifies `sdkmanager` and `avdmanager` under `cmdline-tools`.
4. Installs `system-images;android-34;google_apis;x86_64` if missing.
5. Creates `tradeflow_api34` using `avdmanager --force`, then retries emulator branch.
6. On failure, launcher exits non-zero and prints explicit remediation commands.

Optional fallback (local debug only):

```powershell
c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android:local -- -OfflineFallback
```

`-OfflineFallback` constraints:

1. Use only for local troubleshooting when reachability gate fails.
2. Do not use fallback runs as final Phase 4 closeout evidence.
3. Use only when local Expo cache/offline artifacts are already present.
4. Ensure Expo Go is installed on the Android target before relying on offline fallback.

If the recommended command still fails, run the fallback sequence in `docs/PHASE4_ANDROID_LAUNCH_RESEARCH.md` (manual emulator-first, USB-device, and two-terminal flows).

If Expo still reports no connected device after fallback sequencing, start emulator manually in an interactive local session first:

```powershell
$env:ANDROID_HOME='c:\Users\Nick\Documents\tradeflow\tools\android-sdk'
$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME
$env:JAVA_HOME='c:\Users\Nick\Documents\tradeflow\tools\jdk-21\jdk-21.0.11+10'
$env:Path="$env:JAVA_HOME\bin;$env:ANDROID_HOME\emulator;$env:ANDROID_HOME\platform-tools;$env:Path"
emulator -avd tradeflow_api34
```

Expected pass indicators:
- Metro starts without SDK/adb errors
- Android emulator/device launches Tradeflow app
- Mic/photo permission prompts appear in-app

Fail indicators:
- `Failed to resolve the Android SDK path`
- `adb` not found / no connected device
- Non-escalated/sandbox blocker: Expo reachability classification `TCP_443_FAILURE`
- Elevated host blocker after Stage 4/5 pass: Expo Go APK fetch `ECONNRESET` from CloudFront
- Expo reachability gate classification (`DNS_RESOLVE_FAILURE`, `TCP_443_FAILURE`, `HTTP_NON_2XX`, `HTTP_TIMEOUT`, `TLS_FETCH_FAILURE`, `HTTP_FETCH_FAILURE`)
- Metro launch exits with non-zero code

## 2) iOS/macOS handoff prerequisites (cannot be completed on Windows)

Explicit requirement: iOS runtime checks must run on macOS with Xcode installed.

### 2.1 macOS environment setup

1. Install Xcode from App Store.
2. Launch Xcode once and accept license/components.
3. Install iOS Simulator runtime(s) in Xcode Settings.
4. Ensure Node + npm are installed.
5. Open repo and install dependencies.

Suggested commands on macOS Terminal:

```bash
cd /path/to/tradeflow
npm --prefix apps/mobile install
xcodebuild -version
xcrun simctl list devices
npm --prefix apps/mobile run runtime:preflight
```

Expected pass indicators:
- `xcodebuild -version` returns Xcode + Build version
- `xcrun simctl list devices` returns available simulator devices

Fail indicators:
- Xcode command not found
- No simulator runtimes/devices listed

### 2.2 Run Tradeflow iOS runtime check on macOS

```bash
cd /path/to/tradeflow
CI=1 npm --prefix apps/mobile run ios -- --port 8087
```

Expected pass indicators:
- iOS simulator boots and launches Tradeflow app
- Mic and photo/camera permission prompts appear
- Capture -> transcribe -> extract -> review -> approve/send flow completes

Fail indicators:
- Prompt/error indicating Xcode is missing or incomplete
- No simulator target available
- Runtime exits before simulator launch

### 2.3 Confirm mobile backend base URL matches runtime target

In the in-app **Backend Config** screen before manual E2E validation:

1. Android emulator target: set base URL to `http://10.0.2.2:4180`
2. Physical-device target: set base URL to a non-local `https://` backend endpoint
3. Keep token/org values aligned with backend defaults (or environment-specific auth values)

Expected pass indicator:
- Jobs list loads without immediate `Network request failed` warning.

Fail indicator:
- Runtime logs still show `[tradeflow-mobile][jobs_list] ... "Network request failed"` after save/reload.

## 3) Final runtime closeout evidence to record

After Android and iOS checks complete, capture pass/fail evidence for:

1. Microphone permission prompt behavior (Android + iOS)
2. Camera/photo permission prompt behavior (Android + iOS)
3. End-to-end flow: capture -> transcribe -> extract -> review -> approve/send
4. Delivery metadata visible after `POST /api/jobs/:id/send`
5. Command used, date/time, platform, and result

Task 3 closure constraint:

1. Automated evidence can confirm backend/mobile contract behavior, but final runtime closeout still requires manual interactive evidence for permission prompts and in-app E2E flow.
2. iOS interactive evidence still requires macOS + Xcode environment.

Before sharing evidence outside local secure channels, redact:

1. Usernames and absolute machine paths
2. Device identifiers/serials from `adb devices`
3. Any org/customer-identifying fields used in test payloads

Security posture note (`T-126`):

1. Current launcher guardrail posture is conditionally approved for local usage (`T-126`).
2. Keep TLS and redaction requirements mandatory.
3. Keep `-AutoProvisionAvd` as opt-in controlled recovery (not default).
4. Treat `C:\Users\Nick\Documents\tradeflow\tools` as a controlled trust boundary until binary provenance checks are added.
## Runtime hardening delta (T-144, 2026-05-17)

1. Stage 4 remains the first blocker in non-elevated/sandbox runs (TCP_443_FAILURE) and now includes explicit host-context diagnostics/rerun guidance.
2. Stage 6 now runs deterministic Expo Go install gating before Expo launch with local/cached APK preference and optional network download only when reachability succeeds.
3. Stage 6 classification set is explicit: EXPO_GO_NOT_INSTALLED, EXPO_GO_APK_DOWNLOAD_FAILURE, EXPO_GO_APK_INVALID_CONTENT, EXPO_GO_INSTALL_FAILURE.
4. Elevated host evidence now reaches Expo Android launch (Metro waiting on exp://...), while manual in-app runtime evidence remains separately required.
5. iOS runtime validation remains open and deferred to macOS + Xcode.

## Runtime security hardening delta (T-147, 2026-05-17)

1. Stage 6 now enforces Expo Go APK source constraints (HTTPS + host allowlist, default `d1ahtucjixef4r.cloudfront.net`).
2. Stage 6 now enforces SHA-256 verification before APK install (trusted default hash for `Exponent-2.31.2.apk`, optional explicit override with `-ExpoGoApkSha256`).
3. New fail-closed classifications are available for operator guidance: `EXPO_GO_APK_SOURCE_NOT_ALLOWED`, `EXPO_GO_APK_HASH_UNAVAILABLE`, `EXPO_GO_APK_HASH_MISMATCH`.
4. Elevated verification evidence confirms both paths: intentional bad hash fails closed; valid hash passes and launch proceeds.
