# Slice F Android QA and Closeout Report

Date: 2026-05-23 (updated 2026-05-26)
Scope: Android-first Slice F closeout for admin deployment profiles plus T-231 security-mitigation continuation notes.

## Verdict

Slice F is closed for Android-first implementation scope with automated verification references defined.

Runtime/manual Android evidence follow-up has now been captured for Step 1/Step 2 closeout notes below. iOS remains deferred.

## Implemented Scope

- Managed-default + enterprise-custom deployment profile model is now in place.
- Enterprise custom endpoint editing is now admin-gated in setup UX.
- Config policy guardrails enforce non-local custom endpoint safety:
  - Non-local custom endpoints must use `https://`.
  - Non-local custom endpoints must use domain hostnames (raw IP and single-label host rejection).
  - Local loopback custom endpoints remain blocked by default and require explicit enablement.

## Security Hardening Continuation (Post T-231 Kickoff)

- Baseline from kickoff: offline queue context sync/clear support was started to prevent cross-session replay across auth/org context changes on shared devices.
- Current continuation scope (this slice): queued payload at rest is minimized by excluding raw transcript and non-allowlisted fields from persisted queue entries.
- Current continuation scope (this slice): persisted queue error details are sanitized into safe summaries plus stable error codes.
- Current continuation scope (this slice): TTL + max-cap retention controls are enforced for queued entries.
- Verification status for this continuation scope: integration verification complete.

## Verification References (Automated)

- `.\tools\node-v24.15.0\node.exe --test tests/mobile-backend-config-policy.test.js`: pass `11/11`, fail `0`.
- `.\tools\node-v24.15.0\node.exe --test tests/mobile-offline-sync.test.js`: pass `13/13`, fail `0`.
- `.\tools\node-v24.15.0\node.exe --test tests/*.test.js`: pass `173/173`, fail `0`.
- `.\tools\node-v24.15.0\npm.cmd run typecheck`: pass (`Syntax check passed for 43 files`).
- `.\tools\node-v24.15.0\npm.cmd run lint`: pass (`Text lint passed`, `Syntax check passed for 43 files`).
- Security-hardening continuation verification for this slice: pass (`13/13` queue suite, `173/173` full suite).

## Runtime/Manual Evidence Status

### Runtime Follow-up - 2026-05-26

- Primary evidence root: `C:\Users\Nick\Documents\tradeflow\tmp\slicef-followup-20260526-214431`.
- Historical partial root (kept for traceability): `C:\Users\Nick\Documents\tradeflow\tmp\slicef-followup-20260523-213551`.
- Step 1 (multi-org/shared-device replay-protection runtime capture): `Completed (deterministic runtime probe evidence)`.
  - Evidence file: `step1-replay-protection-probe.json`.
  - Result summary:
    - transient queue entry exists before context switch (`pendingBeforeSwitch=true`);
    - switching context (`org-a/session-a` -> `org-b/session-b`) clears queued operations (`removedCount=1`, `contextChanged=true`);
    - repeating same context performs no further clear (`removedCount=0`, `contextChanged=false`).
- Step 2 (Slice F managed-default vs enterprise-custom admin-gated profile-flow capture): `Completed (Android UI runtime evidence)`.
  - Evidence files: `step2-home.png/xml`, `step2-managed-start.png/xml`, `step2-admin-unlocked.png/xml`, `step2-enterprise-selected.png/xml`, `step2-enterprise-advanced.png/xml`, `step2-meta.log`.
  - Verified UI states:
    - managed default copy visible;
    - admin unlock state visible (`Admin Mode: Unlocked`);
    - enterprise profile selected state visible;
    - advanced enterprise settings visible (`Custom Server Address`, `Custom Workspace`, `Local Dev Loopback`).
- Runtime continuity note:
  - non-elevated runs in this environment can still hit Stage 4 `TCP_443_FAILURE` and unstable ADB continuity;
  - final Step 2 evidence above was captured on a stabilized rerun.
- iOS remains deferred by project scope.
