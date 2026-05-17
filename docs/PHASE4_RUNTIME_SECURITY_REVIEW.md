# Phase 4 Runtime Security Review

Date: 2026-05-17 (T-126 follow-up after T-124 AVD auto-provision changes)  
Role: `security`  
Scope reviewed:
- `apps/mobile/scripts/android-launch-local.ps1`
- prior baseline in `docs/PHASE4_RUNTIME_SECURITY_REVIEW.md` (T-121)

## T-126 Revalidation Summary

The launcher now includes repo-scoped `ANDROID_USER_HOME` / `ANDROID_AVD_HOME` defaults, directory creation, and opt-in AVD auto-provision (`sdkmanager` + `avdmanager`). This improves local recoverability but expands local host mutation surface. Overall security posture remains acceptable for local development with guardrails, and approval remains conditional.

## Findings (Severity Ordered)

### 1) Medium - Toolchain provenance risk increases impact with auto-provision execution path

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: The script executes local binaries from `tools/` (`node.exe`, `npm.cmd`, `adb.exe`, `emulator.exe`, `sdkmanager`, `avdmanager`, JDK) via absolute paths but without signature/hash verification.
- Impact: A tampered tool binary can now affect both runtime launch and provisioning operations (package install + AVD creation), increasing operational blast radius on the host.

Mitigations:
1. Add a pre-execution integrity gate for all critical binaries (`Get-FileHash` allowlist, plus `Get-AuthenticodeSignature` when available).
2. Lock down ACLs for `C:\Users\Nick\Documents\tradeflow\tools` to trusted local principals.
3. Capture periodic integrity evidence (hash snapshot) as part of runtime closeout.

---

### 2) Low - Host mutation risk from repo-scoped Android home creation and auto-provision writes

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: The launcher creates `ANDROID_USER_HOME` / `ANDROID_AVD_HOME` directories and writes emulator/AVD state; with `-AutoProvisionAvd`, it can install system images and create AVD definitions.
- Impact: Expected local mutation for dev setup. Risk is primarily operational state drift and disk growth, not direct credential exposure.

Mitigations:
1. Keep repo-scoped defaults as-is (current behavior is safer than implicit global profile locations).
2. Add explicit cleanup guidance (`.android/avd` and cache lifecycle) to runtime docs.
3. For stricter mode, optionally require paths to remain under repo root when `-AutoProvisionAvd` is enabled.

---

### 3) Low - Trust boundary for auto-provision command resolution remains local and mutable

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: `Resolve-CmdlineToolExecutable` discovers `sdkmanager` / `avdmanager` under `cmdline-tools` and executes the first matching candidate.
- Impact: If `cmdline-tools` contents are replaced locally, a malicious binary/script could be executed.

Mitigations:
1. Pin command resolution to an expected path (`cmdline-tools/latest/bin`) unless explicitly overridden.
2. Validate discovered executable path against allowed root before execution.
3. Pair with binary hash/signature checks from Finding 1.

---

### 4) Low - Diagnostic/remediation output still needs redaction discipline

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: Failure output includes remediation commands and proxy/cert diagnostics that can reveal host-specific path or network metadata if copied raw.
- Impact: Low confidentiality leakage risk in shared tickets/channels.

Mitigations:
1. Keep existing non-secret-safe warning.
2. Require redaction before external sharing of runtime evidence.

---

### 5) Informational - First-blocker shift does not reduce security controls

- Artifact: launcher stage flow (`Stage 3` readiness/provisioning path)
- Detail: The "first blocker" moved from Expo reachability to host AVD availability/provisioning in some runs.
- Impact: This is an operational sequencing change; it does not weaken existing fail-closed reachability behavior or TLS guidance. Security recommendation remains unchanged.

## Focus Area Answers

1. Host mutation risk from `.android` dirs and sdk/avd tooling:
   - Present but controlled for local dev; default repo-scoped location is safer than unmanaged global path mutation.
2. Command safety/trust boundaries for auto-provision path:
   - Improved operator UX with explicit remediation and fail-fast behavior, but trust remains bounded by local toolchain integrity.
3. Residual toolchain provenance/supply-chain posture:
   - Still the top security concern until hash/signature validation is added.
4. Impact of first-blocker shift on recommendation:
   - No downgrade or upgrade to approval posture solely from blocker shift; remains conditionally approved.

## Residual Risk Statement

Residual risk is **Low to Moderate** for local usage:
1. **Moderate**: local supply-chain/toolchain provenance risk (unverified binaries in `tools/` and `cmdline-tools`).
2. **Low**: host-state mutation/operational drift from auto-provisioned SDK/AVD artifacts.
3. **Low**: metadata leakage risk if diagnostics are shared without redaction.

## Updated Approval Posture

- **Conditionally Approved** for local runtime usage with AVD auto-provision.
- Conditions:
1. Keep `-AutoProvisionAvd` opt-in (do not make it default).
2. Keep network gate fail-closed by default; `-OfflineFallback` remains debug-only.
3. Implement/prove toolchain integrity checks before final security closeout.
