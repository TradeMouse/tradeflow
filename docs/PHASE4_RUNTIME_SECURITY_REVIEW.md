# Phase 4 Runtime Security Review

Date: 2026-05-16 (follow-up recheck)  
Role: `security`  
Scope reviewed:
- `docs/PHASE4_DEVICE_RUNTIME_CHECKLIST.md`
- `docs/NEXT_STEPS.md`
- `apps/mobile/README.md`
- `README.md`
- `apps/mobile/scripts/runtime-preflight.mjs`

## Recheck Result: Prior Conditions

### 1) Explicit TLS requirement for non-local backends

Status: **Met**

Evidence:
1. `docs/PHASE4_DEVICE_RUNTIME_CHECKLIST.md` now includes a mandatory backend transport rule: only loopback/emulator hosts may use `http://`; non-local hosts must use `https://`.
2. `apps/mobile/README.md`, `README.md`, and `docs/NEXT_STEPS.md` align with the same non-local TLS requirement and testing guidance.

---

### 2) Safer PATH persistence guidance

Status: **Met**

Evidence:
1. Checklist guidance replaced broad `setx PATH "$env:PATH;..."` rewrite with a safer deduplicating user-path update pattern.
2. Session-scoped environment commands are still provided for short-lived validation runs.

---

### 3) Redaction guidance for runtime evidence

Status: **Met**

Evidence:
1. Checklist includes explicit redaction requirements before sharing logs (usernames, machine paths, device identifiers, and org/customer fields).
2. `docs/NEXT_STEPS.md`, `apps/mobile/README.md`, and `README.md` reinforce external-sharing redaction requirements.

---

### 4) `adb` path-trust validation improvement

Status: **Met**

Evidence in `apps/mobile/scripts/runtime-preflight.mjs`:
1. Builds expected `adb` path from configured SDK roots.
2. Checks expected `platform-tools/adb(.exe)` existence.
3. On Windows, captures resolved `adb` paths via `where.exe adb`.
4. Fails when resolved path does not include configured SDK `platform-tools` directory.
5. Uses absolute expected `adb` binary when available, rather than only relying on first `PATH` match.

## Current Findings (Ordered by Severity)

### 1) Low - Persistent user-scope environment mutation still carries operational risk

- Artifacts: `docs/PHASE4_DEVICE_RUNTIME_CHECKLIST.md`
- Detail: Even with safer dedupe logic, persistent user-scope `Path` updates can outlive test sessions and affect other local tooling.
- Practical impact: Primarily operational drift on shared/dev workstations, not a direct data exposure issue.

Mitigations:
1. Prefer session-scoped env changes for short validation windows.
2. Use persistent user-scope updates only when Android runtime checks are routinely required.
3. Add a rollback snippet to docs in a future documentation pass.

---

### 2) Low - Diagnostic output may include local identifiers if copied without redaction

- Artifacts: checklist + preflight output behavior
- Detail: Runtime/preflight evidence can include absolute paths and device identifiers.
- Practical impact: Low confidentiality leakage in shared tickets/PRs if guidance is ignored.

Mitigations:
1. Keep existing mandatory redaction guidance and enforce it in review/checklist sign-off.
2. Consider a future `--redact` reporting mode for preflight output intended for external artifacts.

## Positive Security Notes

1. Transport guidance is now explicitly fail-safe for non-local hosts (`https://` required).
2. Preflight now performs stronger `adb` provenance checks instead of trusting first `PATH` match.
3. No secrets/tokens are embedded in `apps/mobile/package.json` scripts or emitted by preflight logic by design.

## Residual Risk

- Residual risk: **Low** for Phase 4 runtime closeout in development/test environments.
- Remaining risk is operational process adherence (correct backend URL use, log redaction hygiene, and controlled environment mutation), not a high-severity application security flaw in reviewed artifacts.

## Approval Status (Final Posture)

- **Approved** for Phase 4 runtime closeout documentation/script usage.
- Approval basis: all previously required conditional-approval items are implemented and verified in the reviewed artifacts.
- Constraint: approval assumes runtime checks continue to follow documented TLS and redaction requirements.