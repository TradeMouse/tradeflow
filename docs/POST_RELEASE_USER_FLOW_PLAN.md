# Post-Release User Flow Plan (Android-first)

Updated: 2026-05-23
Scope: User-facing flow improvements after Android rollout/release stabilization.

## Current user-facing limitations

1. First-run setup is still technical.
   - Users must manually enter backend URL, bearer token, and org ID.
2. Authentication is operator-style, not end-user-style.
   - No account sign-in/session flow yet.
3. Job creation starts from a quick editable draft.
   - This is the preferred field workflow; the remaining gap is making edits fast after voice transcription.
4. Connection handling is explicit but not guided enough.
   - Users can hit setup/network errors without a full recovery wizard.
5. Operational model still assumes a managed backend.
   - End users do not self-host backend infrastructure directly.

## Backend URL ownership model

1. Standard users should not need to provision or manage a backend service.
2. Product default is a managed Tradeflow backend URL per environment (and optionally per org/tenant).
3. Advanced/custom backend endpoints are an enterprise admin-only path.
4. Non-localhost mobile endpoints must use `https://`.
5. Workspace onboarding should use a short-lived access code or invite link that boots session auth, not a long-lived raw token.

## Post-release improvement tracks

### PR-01 - Guided first-run connection onboarding

- Objective: Replace free-form connection setup with a guided join-workspace flow.
- Acceptance:
  - New users join with an invite link or access code without editing raw backend/auth fields.
  - Standard users land on a managed-default backend path automatically.

### PR-02 - Sign-in and session-backed auth

- Objective: Replace static token entry with account sign-in/session handling after bootstrap.
- Acceptance:
  - Users sign in once and continue without manual bearer-token copy/paste.
  - Access codes are exchange-only bootstrap credentials, not recurring app credentials.

### PR-03 - Voice-first editable job draft

- Objective: Keep quick draft creation as the default and make every generated field easy to correct after voice transcription.
- Acceptance:
  - Users can create a job instantly, record voice details, and edit all customer/job/estimate/message fields before send.

### PR-04 - In-app connection diagnostics and recovery

- Objective: Let users self-recover common backend/auth issues in-app.
- Acceptance:
  - Users can run diagnostics and resolve common setup errors from UI shortcuts.

### PR-05 - Offline capture and deferred sync

- Objective: Preserve field workflow while offline/intermittent.
- Acceptance:
  - Users can capture/update work offline and sync safely when online.

### PR-06 - Admin deployment profile support

- Objective: Support managed-default and enterprise-custom backend profiles safely.
- Acceptance:
  - Standard users stay on managed profile; admin-only advanced path is policy-constrained.

## Implementation plan (execution slices)

### Slice A - UX language simplification baseline (1 sprint)

- Scope:
  - Remove backend jargon from user-facing copy in mobile screens.
  - Keep advanced connection fields behind explicit admin action.
  - Add clear user-safe error wording for auth/network failures.
- Dependencies: None.
- Done when:
  - Primary user flow does not expose backend-only terms by default.

### Slice B - Guided onboarding + diagnostics (1 sprint)

- Scope:
  - Build first-run setup wizard with managed backend preset.
  - Add connection health checks (API reachability, auth validation, org validation).
  - Add "Fix setup" actions from failure states.
- Dependencies: Slice A.
- Done when:
  - First-run completion rate improves and setup support issues decline.

### Slice C - Quick draft customization (1 sprint)

- Scope:
  - Restore quick draft as the only Create Job path.
  - Remove the guided create-job screen from mobile flow.
  - Keep voice transcription on the work order screen.
  - Make all customer/job/estimate/message content editable after transcription.
- Dependencies: Slice A.
- Done when:
  - Job creation opens an editable work order immediately and every generated voice-transcription result can be corrected before send.

### Slice C.1 - Voice contact updates (small hardening slice)

- Scope:
  - Extend structured extraction to return optional customer contact fields when spoken.
  - Merge voice-derived name, phone, email, and job location into the editable quick draft.
  - Preserve manual contact edits when extraction omits fields or returns blanks.
- Dependencies: Slice C.
- Done when:
  - Voice can populate customer contact fields and every result remains editable before send.

### Slice D - Account auth/session migration (2 sprints)

- Scope:
  - Add backend sign-in/session endpoints and token refresh behavior.
  - Migrate mobile auth model from static token config to session-backed auth.
  - Add secure storage/session-expiry handling.
- Dependencies: Slice B.
- Done when:
  - Static token entry is no longer required for standard users.

### Slice E - Offline queue + sync conflict handling (2 sprints)

- Scope:
  - Persist local queue for capture/edit/send operations.
  - Add sync status visibility and conflict-resolution guidance.
  - Add retry/backoff semantics and reconciliation tests.
- Current status (2026-05-23, Android-first, Slice E completed for pilot closeout; iOS deferred):
  - Completed foundation: persisted offline queue state, retry/backoff replay semantics, conflict guidance visibility, and manual `Retry Queue` actions.
  - Completed continuation: create-job queue fallback applies to retryable quick-draft create/save failures and keeps local drafts editable while queued.
  - Completed continuation: per-job conflict detail UX is visible in both job-list and job-detail views (conflict count, latest error detail, and retry hint).
  - Completed continuation: clear-conflict actions are available both per job (`Clear Job Conflicts` in job detail) and globally (`Clear All Conflicts` in job list) while keeping retry flows intact.
  - Verification evidence: `.\tools\node-v24.15.0\node.exe --test tests/mobile-offline-sync.test.js` (`7/7`), `.\tools\node-v24.15.0\node.exe --test tests/*.test.js` (`156/156`), `.\tools\node-v24.15.0\npm.cmd run typecheck` (pass), `.\tools\node-v24.15.0\npm.cmd run lint` (pass).
  - Security gate summary: no blocker for single-org Android pilot closeout; blocker for multi-org/shared-device rollout until queue scoping or clear-on-auth-change is implemented.
  - Runtime capture summary: artifacts in `tmp/slicee-20260523-185901` including `slicee2_list_start.png`, `slicee2_detail_top_initial.png`, `slicee2_detail_top_pending.png`, `slicee2_detail_bottom_before_pending_save.png`, `state_now.png`, and `slicee2_detail_bottom_before_conflict_save.png`.
  - Caveat: full conflict-runtime replay evidence should be rerun on a stable Metro session due to capture instability (Expo/ADB transitions, TCP_443 offline-fallback path, and device-offline during conflict attempt).
- Dependencies: Slice C and Slice D.
- Done when:
  - Users can complete capture/review/send offline and sync later with deterministic outcomes.

### Slice F - Admin deployment profiles (1 sprint)

- Scope:
  - Add managed-default + enterprise-custom profile switcher.
  - Gate custom endpoint editing behind admin mode.
  - Enforce HTTPS/domain guardrails in config policy.
- Current status (2026-05-23, Android-first, Slice F completed for implementation + automated closeout; iOS deferred):
  - Completed foundation: managed-default + enterprise-custom deployment profile model is in place for mobile backend configuration.
  - Completed continuation: enterprise custom endpoint editing is explicitly admin-gated in setup UX.
  - Completed continuation: config policy guardrails enforce HTTPS + domain-host rules for non-local custom endpoints and keep loopback custom endpoints opt-in only.
  - Security mitigation kickoff (from T-231): offline queue now supports context sync/clear to prevent cross-session replay across auth/org changes; broader security hardening follow-ups remain active.
  - Verification references: `.\tools\node-v24.15.0\node.exe --test tests/mobile-backend-config-policy.test.js` (`11/11`), `.\tools\node-v24.15.0\node.exe --test tests/mobile-offline-sync.test.js` (`9/9`), `.\tools\node-v24.15.0\node.exe --test tests/*.test.js` (`169/169`), `.\tools\node-v24.15.0\npm.cmd run typecheck` (pass), `.\tools\node-v24.15.0\npm.cmd run lint` (pass).
  - Runtime/manual Android evidence is not attached in this closeout report and should be captured in a follow-up evidence pass.
- Dependencies: Slice B and Slice D.
- Done when:
  - Managed path remains default and enterprise overrides are controlled/auditable.

## Cross-cutting acceptance gates

1. Testing:
   - Add/update mobile integration tests for onboarding, create-job, auth/session, and offline queue behavior.
2. Security:
   - Validate secure token/session storage, admin-gated advanced settings, and HTTPS enforcement.
3. Documentation:
   - Keep user docs and release checklist aligned with new onboarding/auth models.
4. Metrics:
   - Track onboarding completion, setup error rate, create-job completion, send success, and offline sync recovery.

## Suggested order

1. Slice A
2. Slice B
3. Slice C
4. Slice C.1
5. Slice D
6. Slice E
7. Slice F

## Related planning docs

- `docs/ACCESS_TOKEN_ONBOARDING_PLAN.md` - concrete access-code bootstrap onboarding plan.

## Execution status

- Slice A: Implemented and runtime-validated on Android emulator (2026-05-20).
  - Plain-language mobile messaging updates applied in `apps/mobile/App.js` and `apps/mobile/src/ui/user-facing-error.js`.
  - Advanced connection fields are now hidden behind an explicit toggle in `apps/mobile/src/screens/backend-config-screen.js`.
- Slice A runtime evidence is captured in `docs/evidence/phase5/PHASE5_SLICEA_ANDROID_QA_REPORT.md`.
- Slice B: Completed (2026-05-20).
  - Guided connection check flow with recovery hints is implemented in setup screen.
  - Mobile client diagnostic probe (`validateConnection`) verifies `/health` + `/api/jobs` with auth/org headers.
  - Android runtime QA evidence is captured in `docs/evidence/phase5/PHASE5_SLICEB_ANDROID_QA_REPORT.md`.
- Slice C: Completed (implementation 2026-05-20; Android runtime recheck passed 2026-05-23).
  - Quick draft is restored as the only Create Job path.
  - Guided create-job intake has been removed from mobile flow.
  - Voice transcription remains on the work order screen.
  - Draft detail now supports editing customer details, trade, labor rate, summary, follow-up, estimate items, and customer message before send.
  - Automated verification passed after quick-draft rollback: `c:\Users\Nick\Documents\tradeflow\tools\node-v24.15.0\node.exe --test tests/*.test.js`.
  - Revised quick-draft Android runtime QA was captured on 2026-05-21 and found contact-field preservation plus failed-send recovery defects. Implementation fixes were applied with automated regression coverage, and the 2026-05-23 Android rerun passed through visible delivery metadata. See `docs/evidence/phase5/PHASE5_SLICEC_ANDROID_QA_REPORT.md`.
- Slice C.1: Automated implementation complete (2026-05-23).
  - Scope: voice-derived updates for customer name, phone, email, and job location/address in the quick-draft work order flow.
  - Validation passed after email schema addition: `node --test tests\*.test.js` 135/135, `npm run typecheck`, and `npm run lint`.
  - Android runtime QA rerun passed 2026-05-23 after T-207 fix; email persistence and post-send delivery metadata are both verified (`docs/evidence/phase5/PHASE5_SLICEC1_ANDROID_QA_REPORT.md`).
- Slice D: Completed (2026-05-23, Android-first scope).
  - Backend session foundation implemented: `POST /api/auth/sign-in`, `POST /api/auth/refresh`, plus session-token acceptance on protected routes (legacy bearer tokens still supported).
  - Mobile session foundation implemented: persisted `sessionAuth`, session sign-in action in setup flow, and session token preference with static token fallback for advanced/admin mode.
  - Kickoff validation passed: `node --test tests/backend-provider-endpoints.integration.test.js tests/mobile-tradeflow-client.test.js` (66/66), full suite `node --test tests/*.test.js` (143/143), `npm run typecheck`, and `npm run lint`.
  - Step-2 completed (2026-05-23): runtime session refresh/retry path with one-time refresh on 401 session-token failures, session clear + re-sign-in requirement on refresh failure, and persisted session-state synchronization.
  - Step-2 validation passed: `node --test tests/mobile-tradeflow-client.test.js tests/mobile-ui-error-sanitization.test.js` (25/25), full suite `node --test tests/*.test.js` (147/147), `npm run typecheck`, and `npm run lint`.
  - Completion pass (2026-05-23): explicit session status/sign-out controls, secure session-expiry redirect to setup, and fail-closed default auth posture for standard users (no implicit dev token).
- Slice E: Completed (2026-05-23 Android pilot closeout, Android-first scope).
  - Includes: offline queue persistence, retry/backoff behavior, manual `Retry Queue` actions, create-job queue fallback on retryable create/save failures, per-job conflict detail visibility in job-list + job-detail surfaces, and clear-conflict actions at both job-level and global scope.
  - Automated verification references: `.\tools\node-v24.15.0\node.exe --test tests/mobile-offline-sync.test.js` (`7/7`), `.\tools\node-v24.15.0\node.exe --test tests/*.test.js` (`156/156`), `.\tools\node-v24.15.0\npm.cmd run typecheck` (pass), `.\tools\node-v24.15.0\npm.cmd run lint` (pass).
  - Security gate: no blocker for single-org Android pilot closeout; multi-org/shared-device rollout blocked pending queue scoping or clear-on-auth-change.
  - Runtime QA caveat: rerun full conflict-runtime replay evidence on stable Metro/Expo session due to capture instability in current run; iOS remains deferred.
- Slice F: Completed (2026-05-23 Android-first implementation closeout; runtime/manual Android evidence follow-up pending; iOS deferred).
- Current release gate: Slice C, Slice C.1, Slice D, Slice E, and Slice F are cleared for Android-first implementation closeout, with remaining evidence/security follow-ups explicitly tracked.
- Active next workstream: Security hardening follow-ups from T-231 (queue context-bound replay protection completion and queue-data risk reduction) for Android-first scope; iOS remains deferred.

## Deferred scope

1. iOS-specific UX/runtime parity remains deferred until Android rollout/release follow-up.
2. Enterprise SSO/provider-specific auth variations are deferred until base session auth is stable.
