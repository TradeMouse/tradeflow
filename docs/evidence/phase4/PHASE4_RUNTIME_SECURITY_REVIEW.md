# Phase 4 Runtime Security Review

Date: 2026-05-17 (T-138 follow-up after T-133/T-134 Stage 5 readiness gate)  
Role: `security`  
Scope reviewed:
- `apps/mobile/scripts/android-launch-local.ps1`
- prior baseline in `docs/evidence/phase4/PHASE4_RUNTIME_SECURITY_REVIEW.md` (T-126)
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

## T-143 Security Re-Review (Launcher Expo Go Install + IPv4 Preference)

Date: 2026-05-17  
Role: `security`  
Scope reviewed:
- `apps/mobile/scripts/android-launch-local.ps1` (`T-141` launcher changes)
- `docs/evidence/phase4/PHASE4_RUNTIME_PREFLIGHT_TEST_REPORT.md` (latest blocker evidence)
- Prior posture in this file (`T-138`)

### Findings (Severity Ordered)

#### 1) Medium - APK provenance and download-path trust remain the primary risk

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail:
  - Stage 6 now supports install from cached APK / explicit `-ExpoGoApkPath` / network download resolved via Expo versions API and fallback CloudFront URL.
  - Current controls validate transport and file size only (`curl -4 -fL ...`, `>50MB` check); they do not validate APK integrity (hash/signature) or enforce host allowlisting on override URL inputs.
- Impact: A tampered or unexpected APK source can be installed on the target emulator/device.

Required mitigations before final security closeout:
1. Add SHA-256 verification for allowed Expo Go APK versions (including cached/local-path installs).
2. Enforce HTTPS plus host allowlist for network URL sources when `-ExpoGoApkUrl` is used.
3. Keep manual local APK override explicit and document provenance requirements for operator-supplied files.

---

#### 2) Low - Diagnostics exposure risk increased slightly but remains controllable

- Artifact: `Write-ReachabilityDiagnostics` and Stage 6 failure guidance.
- Detail:
  - New diagnostics print classification/detail and remediation commands for proxy/cert/network checks.
  - The script prints command suggestions (not raw secrets), but operator-run outputs can include local proxy/cert path metadata if shared externally.
- Impact: Low confidentiality risk in tickets/chats if redaction discipline is not followed.

Mitigations:
1. Keep redaction requirements mandatory in runtime evidence/docs.
2. Avoid sharing raw proxy/env/adb diagnostic output outside trusted channels.

---

#### 3) Informational - Fail-closed defaults are preserved across Stage 4/5/6

- Stage 4 reachability gate still fails closed by default; bypass requires explicit `-OfflineFallback`.
- Stage 5 package-service gate still fails closed with classified diagnostics.
- Stage 6 now fails deterministically (`EXPO_GO_NOT_INSTALLED`, `EXPO_GO_APK_DOWNLOAD_FAILURE`, `EXPO_GO_APK_INVALID_CONTENT`, `EXPO_GO_INSTALL_FAILURE`) when Expo Go cannot be assured.
- `-AutoProvisionAvd` remains opt-in and non-default.

Assessment: No fail-open regression introduced by the launcher changes.

---

#### 4) Informational - IPv4 preference change is low-risk and session-scoped

- Detail: `PreferIpv4ForExpo` sets `NODE_OPTIONS=--dns-result-order=ipv4first` only for launch execution and restores the original value in `finally`.
- Impact: Low security risk; this is an operational connectivity preference, not a trust-policy downgrade.

### Residual Risk and Approval Posture

Residual risk remains **Low to Moderate**:
1. **Moderate**: APK provenance/integrity risk until hash/signature controls are added.
2. **Low**: Diagnostics metadata leakage risk if outputs are shared without redaction.
3. **Low**: Local toolchain mutability and host-state drift risks already tracked in prior review.

Updated posture: **Conditionally Approved** (unchanged).

Conditions to retain approval:
1. Preserve fail-closed defaults for Stage 4 and Stage 5 and deterministic Stage 6 failure handling.
2. Keep `-OfflineFallback` and `-AutoProvisionAvd` as controlled, non-default paths.
3. Implement APK integrity/provenance controls (hash + source restrictions) before final Phase 4 security closeout.

## T-147 Security Follow-up (APK Hash + Source Allowlist Implemented)

Date: 2026-05-17  
Role: ENGINEER follow-up implementation validation
Scope reviewed:
- `apps/mobile/scripts/android-launch-local.ps1` (`T-146`)
- `docs/evidence/phase4/PHASE4_RUNTIME_PREFLIGHT_TEST_REPORT.md` (`T-147` evidence)

### Control updates

1. Added APK source restrictions:
   - Enforces HTTPS URL scheme for Expo Go APK downloads.
   - Enforces host allowlist (`-AllowedExpoGoHosts`, default `d1ahtucjixef4r.cloudfront.net`).
   - New fail-closed classification: `EXPO_GO_APK_SOURCE_NOT_ALLOWED`.
2. Added APK integrity verification:
   - Added SHA-256 verification gate before install.
   - Supports explicit override (`-ExpoGoApkSha256`) and trusted default hash for `Exponent-2.31.2.apk`.
   - New fail-closed classifications: `EXPO_GO_APK_HASH_UNAVAILABLE`, `EXPO_GO_APK_HASH_MISMATCH`.
3. Preserved existing Stage 4/5 fail-closed behavior and Stage 6 deterministic error semantics.

### Verification summary

- Negative integrity test produced deterministic fail-closed hash mismatch (`EXPO_GO_APK_HASH_MISMATCH`).
- Positive test path verified SHA-256, installed Expo Go, and proceeded to Expo launch.

### Updated risk posture

Residual risk remains **Low to Moderate**, with severity shifted:
1. **Low to Moderate**: local toolchain trust boundary remains (mutable local `tools/` artifacts beyond Expo Go APK path).
2. **Low**: diagnostic metadata leakage risk if logs are shared without redaction.
3. **Low**: operator misuse risk from explicit override parameters (`-ExpoGoApkUrl`, `-ExpoGoApkSha256`) if provenance practices are ignored.

Approval posture: **Conditionally Approved** (unchanged), with improved controls and evidence for Stage 6 APK provenance/integrity checks.
