# Phase 4 Runtime Security Review

Date: 2026-05-17 (T-115 local launch follow-up)  
Role: `security`  
Scope reviewed:
- `apps/mobile/scripts/android-launch-local.ps1`
- `docs/PHASE4_ANDROID_LAUNCH_RESEARCH.md`
- `docs/PHASE4_DEVICE_RUNTIME_CHECKLIST.md`

## Findings (Severity Ordered)

### 1) Medium - Local toolchain binary provenance is not enforced before execution

- Artifacts: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: The launcher executes workspace-local binaries from `tools/` (`npm.cmd`, `adb.exe`, `emulator.exe`, `node.exe`, JDK) using trusted absolute paths, but no signature/hash verification is performed before use.
- Risk: If local toolchain binaries are modified or replaced, the script will execute tampered binaries with user privileges.

Mitigations:
1. Add a pre-execution integrity check step for critical binaries (hash allowlist and/or Authenticode validation where available).
2. Restrict write access to `C:\Users\Nick\Documents\tradeflow\tools` to trusted local principals only.
3. Capture and review periodic integrity evidence for the toolchain directory during Phase 4 closeout.

---

### 2) Low - Research flow uses PATH-resolved `adb`/`emulator` commands without an explicit trust check

- Artifacts: `docs/PHASE4_ANDROID_LAUNCH_RESEARCH.md`
- Detail: Research commands call `adb` and `emulator` after PATH mutation but do not require an explicit binary-location assertion in that flow.
- Risk: On misconfigured hosts, PATH confusion could invoke unexpected binaries.

Mitigations:
1. In research flow, add `where.exe adb` and resolved emulator path checks before launch commands.
2. Prefer absolute-path invocation to SDK binaries when producing shareable runbooks.
3. Keep `runtime:preflight` as a hard gate before any `adb`/`emulator` use.

---

### 3) Low - Redaction guidance is strong in checklist but not repeated in research diagnostics section

- Artifacts: `docs/PHASE4_DEVICE_RUNTIME_CHECKLIST.md`, `docs/PHASE4_ANDROID_LAUNCH_RESEARCH.md`
- Detail: The checklist includes explicit redaction requirements, but the research note’s diagnostic/evidence commands can still emit device identifiers and local paths without nearby redaction reminder.
- Risk: Low confidentiality leakage risk if raw logs are copied to tickets/PRs.

Mitigations:
1. Add one-line redaction reminder near research diagnostics output collection.
2. Keep external-sharing reviews gated on redaction confirmation.

---

### 4) Low - Session-scoped environment mutation remains an operational hygiene risk

- Artifacts: `apps/mobile/scripts/android-launch-local.ps1`, `docs/PHASE4_DEVICE_RUNTIME_CHECKLIST.md`
- Detail: The launcher mutates process environment (`PATH`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `JAVA_HOME`) for the active session.
- Risk: Low direct security impact; primarily operational confusion if commands are run in reused shells with stale env state.

Mitigations:
1. Continue using dedicated shells for runtime checks.
2. Print resolved binary locations in evidence logs for auditability.

## Positive Controls Confirmed

1. `android-launch-local.ps1` uses `Set-StrictMode -Version Latest` and fail-fast exits.
2. Script uses absolute binary paths for critical execution steps, reducing PATH hijack surface relative to generic command invocation.
3. Preflight (`runtime:preflight`) runs as a mandatory gate before emulator/Expo launch.
4. `docs/PHASE4_DEVICE_RUNTIME_CHECKLIST.md` enforces non-local TLS (`https://`) and includes explicit log-redaction requirements.
5. No credential material, tokens, or secrets are hardcoded in the reviewed script/docs.

## Residual Risk

- Residual risk: **Low to Moderate** for local development usage.
- Main residual concern is local toolchain integrity/provenance (operational supply-chain surface), not application data-path secrets exposure in reviewed artifacts.

## Final Posture for Local Usage

- **Conditionally Approved** for local Phase 4 runtime execution.
- Conditions to maintain approval:
1. Continue mandatory preflight before Android launch.
2. Follow checklist TLS and redaction rules for any shared evidence.
3. Treat `tools/` directory integrity as controlled local trust boundary until binary provenance checks are added.
