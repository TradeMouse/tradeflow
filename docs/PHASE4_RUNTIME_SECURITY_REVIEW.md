# Phase 4 Runtime Security Review

Date: 2026-05-17 (T-121 follow-up after T-119 launcher changes)  
Role: `security`  
Scope reviewed:
- `apps/mobile/scripts/android-launch-local.ps1`
- `docs/PHASE4_RUNTIME_SECURITY_REVIEW.md` (prior T-115 baseline)

## T-121 Revalidation Summary

Security posture improved versus T-115 due to the new fail-closed network gate and explicit error classification before Expo launch. Remaining risk is primarily local operational security (toolchain integrity and log hygiene), not application credential handling.

## Findings (Severity Ordered)

### 1) Medium - Toolchain provenance/integrity remains trust-based

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: The launcher executes local binaries from `tools/` by absolute path (`node.exe`, `npm.cmd`, `adb.exe`, `emulator.exe`, JDK), but does not validate file signatures or hashes before execution.
- Impact: A tampered local tool binary would execute with user privileges.

Mitigations:
1. Add an integrity gate before Stage 2 (for example `Get-FileHash` allowlist and optional `Get-AuthenticodeSignature` checks where available).
2. Restrict write access to `C:\Users\Nick\Documents\tradeflow\tools` to trusted local principals.
3. Record periodic integrity evidence for tool binaries in runtime closeout artifacts.

---

### 2) Low - Diagnostic guidance can expose sensitive local networking metadata if copied raw

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: On reachability failure, the script prints proxy/certificate diagnostic commands:
  - `netsh winhttp show proxy`
  - `Get-ChildItem Env:HTTP_PROXY,Env:HTTPS_PROXY,Env:NO_PROXY,Env:NODE_EXTRA_CA_CERTS`
- Impact: If users run and share raw output, proxy endpoints, usernames, or certificate-path metadata could leak.

Mitigations:
1. Keep the existing "non-secret-safe" warning and require redaction before external sharing.
2. Document a redacted reporting pattern (mask proxy credentials/host specifics and local paths).
3. Treat diagnostics as local-only unless scrubbed.

---

### 3) Low - `-OfflineFallback` introduces controlled but real policy-bypass risk

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: The default flow is fail-closed on Expo API reachability failure. With `-OfflineFallback`, the launcher continues with Expo `--offline`.
- Impact: This can bypass intended reachability gating and may hide network/TLS misconfiguration during validation, or run against stale local cache state.

Mitigations:
1. Keep offline mode opt-in only (current behavior).
2. Restrict `-OfflineFallback` to local development/debug sessions; do not use for final runtime gate evidence.
3. Require explicit note in test evidence whenever offline mode is used.

---

### 4) Informational - Fail-closed reachability gate improves default security posture

- Artifact: `apps/mobile/scripts/android-launch-local.ps1`
- Detail: Stage 4 now classifies failure modes (`DNS_RESOLVE_FAILURE`, `TCP_443_FAILURE`, `HTTP_NON_2XX`, `HTTP_TIMEOUT`, `TLS_FETCH_FAILURE`, `HTTP_FETCH_FAILURE`) and exits unless operator explicitly enables offline fallback.
- Impact: Reduces accidental execution under ambiguous network conditions and improves operational diagnosability.

## Review Focus Answers

1. Are new diagnostics safe enough for local usage?
   - Yes, with redaction discipline. Diagnostics are command guidance (not automatic dumps), but outputs can contain local network metadata and must be treated as sensitive.
2. Does fail-closed gate improve posture as intended?
   - Yes. Default behavior is stricter and blocks launch on unresolved network trust/connectivity errors.
3. Does optional `-OfflineFallback` introduce new risks?
   - Yes, low severity: it can bypass the network gate and reduce confidence in final validation if used as a default path.
4. Additional mitigations for provenance/integrity controls?
   - Add hash/signature verification and controlled ACLs on the `tools/` trust boundary.

## Residual Risk Statement

Residual risk is **Low to Moderate** for local usage:
1. Low for application-layer secret exposure in reviewed scope.
2. Moderate for local supply-chain integrity until binary provenance checks are enforced.
3. Low operational leakage risk if redaction guidance is followed.

## Updated Posture

- **Conditionally Approved** for local runtime execution.
- Approval conditions:
1. Keep fail-closed mode as default.
2. Use `-OfflineFallback` only for local debugging, not final release evidence.
3. Apply and document provenance/integrity controls for `tools/` binaries before declaring full runtime security closeout.
