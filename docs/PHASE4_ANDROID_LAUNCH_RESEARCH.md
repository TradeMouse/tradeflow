# Phase 4 Android Launch Research (Windows)

Updated: 2026-05-16  
Role: `researcher`  
Repo: `C:\Users\Nick\Documents\tradeflow`

## Scope

This note resolves the current blocker where `expo start --android` reports:

- `No Android connected device found, and no emulators could be started automatically.`

It provides a reproducible launch sequence that avoids Expo auto-start flakiness by pre-starting and validating a target device/emulator before Android launch.

## Known blocker context (from current project docs)

1. Preflight can pass when using workspace-local Node/npm + local SDK env.
2. Android SDK + AVD (`tradeflow_api34`) are provisioned.
3. Remaining Android failure is target availability during Expo detection.
4. iOS remains macOS/Xcode-only and is out of scope for this file.

## Recommended Command Sequence (primary: manual emulator first)

Run in PowerShell from repo root: `C:\Users\Nick\Documents\tradeflow`

### 1) Set deterministic runtime environment

```powershell
$env:ANDROID_HOME='c:\Users\Nick\Documents\tradeflow\tools\android-sdk'
$env:ANDROID_SDK_ROOT=$env:ANDROID_HOME
$env:JAVA_HOME='c:\Users\Nick\Documents\tradeflow\tools\jdk-21\jdk-21.0.11+10'
$env:Path="c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0;$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\emulator;$env:ANDROID_HOME\cmdline-tools\latest\bin;$env:Path"
```

### 2) Run mandatory preflight gate

```powershell
c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run runtime:preflight
```

Pass condition:
- exit code `0`
- `[PASS]` on SDK env + adb checks

If this fails, stop and remediate before continuing.

### 3) Reset adb state and verify AVD exists

```powershell
adb kill-server
adb start-server
emulator -list-avds
```

Pass condition:
- `emulator -list-avds` includes `tradeflow_api34`

### 4) Start emulator manually (interactive, cold boot)

```powershell
Start-Process -FilePath "$env:ANDROID_HOME\emulator\emulator.exe" -ArgumentList '-avd tradeflow_api34 -no-snapshot-load -netdelay none -netspeed full'
```

Why: avoids reliance on Expo auto-spawn behavior.

### 5) Wait for emulator readiness (hard gate)

```powershell
adb wait-for-device
$boot=''
for ($i=0; $i -lt 90; $i++) {
  $boot=(adb shell getprop sys.boot_completed 2>$null).Trim()
  if ($boot -eq '1') { break }
  Start-Sleep -Seconds 2
}
adb devices
```

Pass conditions:
1. `adb devices` shows at least one `emulator-*` entry with state `device`.
2. `sys.boot_completed` returns `1` within timeout.

If `offline` or missing device:
```powershell
adb kill-server
adb start-server
adb devices
```
Then re-run readiness check once.

### 6) Launch Tradeflow on Android target

```powershell
$env:CI='1'
c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android -- --port 8086
```

Pass condition:
- Expo opens the app on the already-booted emulator without `No Android connected device...`.

## Fallback A: physical Android device (USB)

Use when emulator remains unstable.

### A1) Prepare USB/debugging

1. Enable Developer Options + USB debugging on device.
2. Connect by USB and accept RSA trust prompt on device.

### A2) Validate device visibility

```powershell
adb kill-server
adb start-server
adb devices
```

Pass condition:
- real device listed with state `device` (not `unauthorized`/`offline`).

If `unauthorized`, replug and accept trust dialog.

### A3) Launch Android runtime

```powershell
$env:CI='1'
c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android -- --port 8086
```

## Fallback B: start Metro first, then trigger Android open

Use when one-shot `run android` still races target detection.

Terminal 1:
```powershell
$env:CI='1'
c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run start -- --port 8086
```

After Metro is up and emulator/device is confirmed `device`, Terminal 2:
```powershell
$env:CI='1'
c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\npm.cmd --prefix apps/mobile run android -- --port 8086
```

## Readiness/diagnostic checks to record in evidence

Run and capture outputs when failures occur:

```powershell
adb devices
adb -s emulator-5554 shell getprop sys.boot_completed
adb -s emulator-5554 shell getprop dev.bootcomplete
```

(Replace `emulator-5554` with actual device id from `adb devices`.)

## Residual uncertainties

1. Emulator process persistence can still vary across shells/session boundaries on this machine.
2. Exact emulator id (`emulator-5554`, `emulator-5556`, etc.) is runtime-assigned.
3. If local virtualization/HAXM/Hyper-V state changes, boot timing and stability can regress.
4. Expo tooling behavior can differ between interactive desktop shell and automated/sandboxed runs; this sequence is optimized for interactive local execution.