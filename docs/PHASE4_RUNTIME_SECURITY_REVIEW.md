# Phase 4 Runtime Security Review

Date: 2026-05-17 (T-138 follow-up after T-133/T-134 Stage 5 readiness gate)  
Role: `security`  
Scope reviewed:
- `apps/mobile/scripts/android-launch-local.ps1`
- prior baseline in `docs/PHASE4_RUNTIME_SECURITY_REVIEW.md` (T-126)
- `T-133` and `T-134` outcomes in `C:\Users\Nick\Documents\Engineer\ToDo.md`

## T-138 Revalidation Summary

Stage 5 package-service readiness checks (`adb wait-for-device`, boot props, `service list`, `cmd package list`) improve fail-closed behavior before Expo launch and reduce ambiguous runtime states. Based on `T-134`, the new gate passed and no `PACKAGE_SERVICE_NOT_READY` condition appeared in the sampled runs. Security posture is improved for runtime safety and remains conditionally approved.

## Findings (Severity Ordered)

### 1) Medium - Toolchain provenance remains the primary unresolved security risk

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: The launcher still executes mutable local binaries from `tools/` and `cmdline-tools` (`node`, `npm`, `adb`, `emulator`, `sdkmanager`, `avdmanager`, JDK) without hash/signature verification.
- Impact: Tampered local binaries can affect provisioning, readiness checks, and launch flow.

Mitigations:
1. Add a pre-execution integrity gate (`Get-FileHash` allowlist; optional `Get-AuthenticodeSignature` validation).
2. Restrict ACLs for `C:\Users\Nick\Documents\tradeflow\tools` and SDK cmdline-tools locations.
3. Record periodic integrity snapshots in runtime closeout evidence.

---

### 2) Low - Stage 5 diagnostics can expose local metadata when shared without redaction

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: Stage 5 remediation guidance prints device serial-targeted diagnostic commands and can reveal local device/service metadata.
- Impact: Low confidentiality leakage risk in shared tickets/chats.

Mitigations:
1. Keep redaction requirements mandatory for external sharing.
2. Avoid posting raw command output containing serials/host paths.

---

### 3) Low - Host mutation and trust-boundary risks from opt-in auto-provision remain

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: `-AutoProvisionAvd` can install system images and create AVD artifacts under repo-scoped Android homes. Command resolution under `cmdline-tools` remains local and mutable.
- Impact: Primarily operational drift/disk growth and local trust-boundary exposure.

Mitigations:
1. Keep `-AutoProvisionAvd` opt-in only.
2. Retain explicit remediation and fail-fast behavior.
3. Add cleanup guidance for repo-scoped `.android/avd` artifacts.

---

### 4) Informational - Stage 5 readiness gate improves fail-closed posture as intended

- Evidence: `T-133` implementation + `T-134` re-verification
- Detail: Launch now blocks on package-manager readiness and fails with classified output when not ready, rather than proceeding into unstable Stage 6.
- Impact: Better safety and diagnosability; no negative change to existing Stage 4 network gate.

## Residual Risk Statement

Residual risk remains **Low to Moderate**:
1. **Moderate**: local toolchain provenance/supply-chain risk (unverified binaries).
2. **Low**: local metadata leakage risk if diagnostics are shared without redaction.
3. **Low**: controlled host-state mutation from repo-scoped Android artifacts.

## Updated Approval Posture

- **Conditionally Approved** (no downgrade; slightly stronger operational safety due to Stage 5 gate).
- Conditions:
1. Keep fail-closed defaults (`Stage 4` reachability and `Stage 5` package readiness).
2. Keep `-AutoProvisionAvd` and `-OfflineFallback` non-default/debug paths.
3. Implement binary integrity controls before final security closeout.
