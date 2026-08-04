# Tradeflow ToDo

## Bootstrap Log

- 2026-08-04 23:40:00 -00:00: Merged R4 operational statuses, R4 local reminders, and R5 deposit first slice onto cloud agent branch; R0/R1 closeout docs in progress.
- 2026-08-04 16:45:00 -07:00: Closed T-020 R4 operational statuses. Focused suite 35/35 pass on `cursor/r4-operational-status-d5b0`.
- 2026-08-04 16:45:00 -07:00: Implemented T-021 R4 local job reminders + R5 deposit first slice on `cursor/r4-reminders-r5-deposit-f733`.
- 2026-08-04 15:49:00 -07:00: Wrapped up remaining ledger work. T-014/T-015/T-016 Done (coverage). Integrated verification: `npm test -- tests/backend-job-send-route.test.js tests/web-sms-consent.test.js tests/core-json.test.js` → 38/38 pass. Reviewer approved closeout. No open Active Work tasks remain.
- 2026-08-04 15:43:00 -07:00: Closed T-001/T-002/T-003 (advanced settings back button). Tester: focused suite 7/7 pass. Reviewer: approved handoff. Fix already on `main` (`50bcb27`).
- 2026-08-04 15:31:00 -07:00: Enabled specialist/multi-step auto-delegation via `.cursor/rules/orchestrate-subagents.mdc` (alwaysApply) and tightened `.cursor/agents/*.md` descriptions. Parent keeps only trivial single-file edits.
- 2026-08-04 15:22:00 -07:00: Created reusable Cursor subagents in `.cursor/agents/` from predefined `agents/*/AGENT.md` files: `coder`, `researcher`, `security`, `tester`, `reviewer`, `documenter`. Source role docs remain under `agents/`; Cursor-native invocable defs live under `.cursor/agents/*.md`.
- 2026-08-04 15:12:00 -07:00: Session bootstrap completed. Read `AGENTS.md`, `AGENT.md`, and all specialist `agents/*/AGENT.md` files (`coder`, `researcher`, `security`, `tester`, `reviewer`, `documenter`). Confirmed agent structure: `agents/coder/`, `agents/documenter/`, `agents/researcher/`, `agents/reviewer/`, `agents/security/`, `agents/tester/`. `.agents/` exists but is empty. `skills/` (referenced by closeout rule) is missing. Git: on `main` ahead of `origin/main` by 1; dirty file: `.gitignore`. Root package version `0.1.40`. Open ledger: T-001/T-002/T-003 Review; T-014/T-015/T-016 In Progress; T-004–T-013 and T-017 Done.
- 2026-07-14 00:18:26 -07:00: Reloaded `AGENTS.md`, `AGENT.md`, and all specialist instruction files under `agents/`: `coder`, `researcher`, `security`, `tester`, `reviewer`, `documenter`.
- 2026-07-23 00:00:00 -07:00: Reloaded `AGENTS.md`, `AGENT.md`, and all specialist instruction files under `agents/`: `coder`, `researcher`, `security`, `tester`, `reviewer`, `documenter`. Confirmed agent structure remains `agents/coder/`, `agents/documenter/`, `agents/researcher/`, `agents/reviewer/`, `agents/security/`, `agents/tester/`.
- 2026-07-27 00:00:00 -07:00: Updated `agents/tester/AGENT.md` so tester now expands or adds regression coverage whenever new code or behavior is introduced, in addition to running the relevant suite.
- Discovered agent structure: `agents/coder/`, `agents/documenter/`, `agents/researcher/`, `agents/reviewer/`, `agents/security/`, `agents/tester/`.
- Note: `.agents/` exists at the repo root but is empty.
- Git bootstrap snapshot: branch `main` tracking `origin/main`; pre-existing working tree changes were present in `.gitignore` and `AGENT.md`.

## Active Work

### T-022 - R0 Android Release Closeout Evidence

- Status: Done
- Owner: ENGINEER
- Objective: Close the R0 evidence pack: suite on ship SHA, Sentry DSN injection into EAS/CI, go/no-go update, first-upload doc reconciliation.
- Inputs: `apps/mobile/eas.json`, `.github/workflows/android-release.yml`, `docs/PHASE5_ANDROID_RELEASE_GO_NO_GO_CHECKLIST.md`, `docs/POST_INITIAL_RELEASE_ROADMAP.md`
- Acceptance Criteria: Evidence doc exists; Sentry DSN wired for release builds via CI secret; checklist reflects CONDITIONAL-GO with remaining operator rows; stale first-upload blocker wording fixed; full suite green on ship SHA.
- Notes: `docs/evidence/phase5/PHASE5_R0_RELEASE_CLOSEOUT_EVIDENCE.md` added. `npm test` → 374/374. EAS submit + live Sentry event IDs remain operator-pending (no EXPO_TOKEN/Play SA in this environment).

### T-023 - R1 Pilot Stabilization Prep

- Status: Done
- Owner: ENGINEER
- Objective: Define pilot monitoring expectations and tighten first-run recovery guidance ahead of Internal Testing installs.
- Inputs: onboarding screen, reliability docs
- Acceptance Criteria: Pilot monitoring doc published; onboarding recovery hint added; linked from docs index.
- Notes: Added `docs/PHASE_R1_PILOT_STABILIZATION.md`; onboarding send step now points pilots to Settings for access-code/backend recovery.

### T-020 - R4 Operational Job Status Transitions

- Status: Done
- Owner: coder
- Objective: Add operational statuses (`scheduled`, `in_progress`, `completed`, `needs_follow_up`) with backend transition rules and mobile dispatch controls while keeping the estimate pipeline intact.
- Inputs: `packages/core/src/domain.js`, `apps/backend/src/server.js`, `apps/mobile/src/screens/job-detail-screen.js`, `apps/mobile/src/jobs/job-editing.js`
- Acceptance Criteria: New statuses allowed/persisted; operational transitions enforced; estimate linear + revision transitions unchanged; mobile dispatch chips update status via save; focused backend/mobile tests pass; version bumped.
- Notes: Domain JobStatus entries, backend `OPERATIONAL_STATUS_TRANSITIONS` + `ALLOWED_STATUS`, mobile chips + readable labels. Focused tests 35/35. Version `0.1.41` / mobile `0.2.43`.

### T-021 - R4 Local Reminders And R5 Deposit First Slice

- Status: Done
- Owner: ENGINEER
- Objective: Ship local upcoming/unsent job reminders and the first deposit checkout slice after estimate approval.
- Inputs: `docs/R5_PAYMENTS_AND_DEPOSITS_DISCOVERY.md`, `docs/POST_INITIAL_RELEASE_ROADMAP.md`, mobile job list/detail, backend job routes
- Acceptance Criteria: expo-notifications sync for upcoming + aged unsent estimates; deposit metadata + POST deposit route with simulated/Stripe checkout; mobile deposit UI; focused reminder and deposit tests pass.
- Notes: Prefer Stripe-compatible hosted checkout with simulated fallback; never store card data. Focused suites: reminders 6/6, deposit route 6/6, client deposit test pass. Version bump 0.1.41 / 0.2.43 (versionCode 45, buildNumber 40).

### T-019 - Enforce Specialist Multi-Step Auto-Delegation

- Status: Done
- Owner: ENGINEER
- Objective: Make ENGINEER automatically delegate specialist and multi-step work to `.cursor/agents/*` while keeping trivial one-liners on the parent.
- Inputs: `.cursor/agents/*.md`, `.cursor/rules/orchestrate-subagents.mdc`, `AGENT.md`
- Acceptance Criteria: Always-apply orchestration rule exists; subagent descriptions use “Always use for” / “Use proactively” with specialist multi-step triggers; trivial single-file exceptions are documented.
- Notes: Added `.cursor/rules/orchestrate-subagents.mdc` (`alwaysApply: true`). Tightened descriptions on all six subagents. Updated `AGENT.md` operating rules.

### T-018 - Register Cursor Reusable Subagents

- Status: Done
- Owner: ENGINEER
- Objective: Create Cursor-native reusable subagents from the predefined `agents/*/AGENT.md` specialist files.
- Inputs: `agents/coder/AGENT.md`, `agents/researcher/AGENT.md`, `agents/security/AGENT.md`, `agents/tester/AGENT.md`, `agents/reviewer/AGENT.md`, `agents/documenter/AGENT.md`, Cursor subagent docs
- Acceptance Criteria: Project subagents exist under `.cursor/agents/` with YAML frontmatter (`name`, `description`, `model`, `readonly`) and role prompts derived from the specialist files; original `agents/*/AGENT.md` files remain the human-readable source.
- Notes: Created `.cursor/agents/{coder,researcher,security,tester,reviewer,documenter}.md`. Readonly enabled for `researcher`, `security`, and `reviewer`. Writable for `coder`, `tester`, and `documenter`. Invoke via `/coder`, `/tester`, etc., or by asking Agent to delegate.

### T-001 - Make Advanced Settings Back Button Reliably Tapable

- Status: Review
- Owner: coder
- Objective: Fix the advanced settings back control so tapping the visible "Back to core settings" button always returns to the core settings screen in the mobile app.
- Inputs: `apps/mobile/src/screens/backend-config-screen.js`, `apps/mobile/src/screens/backend-config-components.js`, `apps/mobile/App.js`
- Acceptance Criteria: The advanced settings screen has a reliable back action on-device; the control remains active while saving and under keyboard/scroll layout pressure; related tests continue to pass.
- Notes: Hardened the advanced settings header so the back control is full-width, has a larger touch target, and sits above the scroll area. Added an accessibility label and kept the existing callback path intact.

### T-002 - Verify Advanced Settings Back Flow

- Status: Review
- Owner: tester
- Objective: Reproduce and verify the advanced settings back flow after the fix.
- Inputs: `tests/mobile-backend-config-screen.test.js`
- Acceptance Criteria: Focused backend-config tests pass; if a live interaction issue remains, identify the exact condition or regression.
- Notes: Focused backend-config tests passed after the layout hardening. Added an assertion that the back control keeps button semantics and the explicit label.

### T-003 - Review Advanced Settings Fix

- Status: Review
- Owner: reviewer
- Objective: Review the back-button fix for regressions, layout risk, and completeness.
- Inputs: Updated mobile backend config screen, tests, and any supporting files.
- Acceptance Criteria: The fix is ready for user-facing handoff or the remaining gap is clearly identified.
- Notes: Manual diff review completed after the layout hardening and test run. No blocking issues found; the back control is now full-width with a larger touch target and sits above the scroll area.

### T-004 - Stabilize Send Auth After Cross-Org Retry

- Status: Done
- Owner: coder
- Objective: Prevent the mobile client from staying pinned to the static fallback token after a cross-org retry so later requests can return to the active session token.
- Inputs: `apps/mobile/src/api/tradeflow-client.js`, `tests/mobile-tradeflow-client.test.js`, live send failure logs showing `POST /api/jobs/:id/send` returning `401`.
- Acceptance Criteria: Cross-org fallback remains request-scoped, later requests resume session-token auth, and the focused mobile tradeflow client tests pass.
- Notes: Investigation showed the send request was still failing after the earlier fallback change. The fix makes the static-token retry one-off per request so later requests return to the active session token and can refresh normally. Verified with the full `tests/mobile-tradeflow-client.test.js` suite and pushed to `origin/main`.

### T-005 - Enforce Version Bump Closeout Rule

- Status: Done
- Owner: coder
- Objective: Update `AGENT.md` so release-adjacent and user-facing changes always include a version bump, then apply the requested version bump across the repo.
- Inputs: `AGENT.md`, `package.json`, `package-lock.json`, `apps/mobile/package.json`, `apps/mobile/app.json`
- Acceptance Criteria: Release policy explicitly requires version bumps, root and mobile version metadata stay in sync, and the mobile Android/iOS release counters are incremented.
- Notes: Updated the release/versioning rule in `AGENT.md`, bumped root package version to `0.1.38`, mobile package/app version to `0.2.40`, Android `versionCode` to `42`, and iOS `buildNumber` to `37`.

### T-006 - Trace Send Auth Permission Failure

- Status: Done
- Owner: ENGINEER
- Objective: Determine why the approved-job send flow still returns account-permissions failures in the live app even when `dev-local-token` and `org-demo` are configured.
- Inputs: `apps/backend/src/auth.js`, `apps/backend/src/routes/job-send.js`, `apps/mobile/src/api/tradeflow-client.js`, `apps/mobile/src/ui/user-facing-error.js`, `deploy/vps-caddy/docker-compose.yml`, `docs/BACKEND_HOSTING_VPS_CADDY.md`
- Acceptance Criteria: Identify whether the failure comes from runtime env wiring, stale session state, org mismatch, or a real backend auth regression; keep the working-tree evidence-backed.
- Notes: Diagnosed the failure as stale session auth precedence in the mobile client. The app prefers session access tokens first and only falls back to the static token on the narrow cross-org retry path, so a stale or expired session can still surface as the approved-send account-permissions message. The deployed VPS/Caddy backend reads `deploy/vps-caddy/.env`, not `apps/backend/.env`.

### T-007 - Keep Multi-Target Send Running After One Target Throws

- Status: Done
- Owner: coder
- Objective: Prevent one delivery target exception from aborting the remaining email/SMS targets in `POST /api/jobs/:id/send`.
- Inputs: `apps/backend/src/routes/job-send.js`, `tests/backend-job-send-route.test.js`
- Acceptance Criteria: The send route records the thrown target as failed, continues to later targets, and returns a partial-success response when at least one target succeeds.
- Notes: Added a focused regression test that exercises an SMS throw followed by a successful email target. The route helper now converts per-target send exceptions into failed target results instead of aborting the loop. Verified with the backend send and delivery pipeline test slice. Version metadata bumped to `0.1.39` / `0.2.41` with mobile `versionCode` `43` and iOS `buildNumber` `38`.

### T-008 - Trace Send Permission Error Paths

- Status: Done
- Owner: security
- Objective: Trace every `401`/`403` source in the approve-send flow and confirm whether the mobile app is masking a backend auth failure as an account-permissions error.
- Inputs: `apps/backend/src/auth.js`, `apps/backend/src/routes/job-send.js`, `apps/mobile/src/api/tradeflow-client.js`, `apps/mobile/src/ui/user-facing-error.js`
- Acceptance Criteria: Identify the exact failure mode that maps to the observed account-permissions message and document whether it is auth, org scope, provider rejection, or UI translation.
- Notes: Confirmed the approved-send account-permissions message is emitted whenever `approveAndSend()` wraps a send-phase `401`/`403` with `approvedJob` attached. The client does not distinguish stale session failure from org scope or provider rejection in that path.

### T-009 - Verify Deployed Backend Env Source

- Status: Done
- Owner: researcher
- Objective: Confirm which env file controls the deployed backend on VPS/Caddy and whether `apps/backend/.env` is only a local convenience file.
- Inputs: `deploy/vps-caddy/docker-compose.yml`, `deploy/vps-caddy/deploy-on-vm.sh`, `docs/BACKEND_HOSTING_VPS_CADDY.md`, `apps/backend/.env.example`
- Acceptance Criteria: Report the runtime env source of truth, the expected auth token location, and any mismatch between local and deployed configuration.
- Notes: Verified that the deployed VPS/Caddy path uses `deploy/vps-caddy/.env` via the compose file and deploy script. `apps/backend/.env` is not part of the VPS/Caddy runtime path.

### T-010 - Align Twilio Campaign Submission Copy

- Status: Done
- Owner: ENGINEER
- Objective: Align the public SMS consent, privacy, and campaign terms pages with a fresh Twilio campaign submission after the old Proxy campaign is deleted.
- Inputs: `apps/web/sms-consent.html`, `apps/web/privacy.html`, `apps/web/campaign-terms.html`, `apps/web/data-retention.html`, `docs/TWILIO_CAMPAIGN_REGISTRATION.md`
- Acceptance Criteria: Public-facing legal pages clearly describe the Customer Care use case, public web opt-in flow, first-message-after-consent behavior, and Twilio-required disclosures; a paste-ready submission note exists in `docs/`.
- Notes: Added explicit Customer Care, CTA, message flow, no-sharing, frequency, rates, help, and opt-out language across the public pages and created `docs/TWILIO_CAMPAIGN_REGISTRATION.md` for paste-ready submission copy. Verified with `git diff --check`, committed as `3eb51a8`, and pushed to `origin/main`.

### T-011 - Fix Twilio 30908 Privacy Policy Rejection

- Status: Done
- Owner: ENGINEER
- Objective: Remove ambiguity from the public TradeFlow SMS privacy policy and campaign registration copy so Twilio can verify one compliant policy URL for the new campaign submission.
- Inputs: `apps/web/privacy.html`, `apps/web/campaign-terms.html`, `apps/web/sms-consent.html`, `docs/TWILIO_CAMPAIGN_REGISTRATION.md`
- Acceptance Criteria: The public pages and registration note use one canonical `PrivacyPolicyUrl`, one canonical `TermsAndConditionsUrl`, explicit non-sharing language, and an opt-in flow description that matches the website-based consent path Twilio reviews.
- Notes: Twilio rejected the campaign with 30908, citing missing `PrivacyPolicyUrl`, possible multiple/privacy-policy conflicts, and missing explicit verification of the public policy. Updated the live site language and the registration note together, verified the public URLs return HTTP 200, and removed ambiguity by naming the exact `PrivacyPolicyUrl` and `TermsAndConditionsUrl` values.

### T-012 - Add Public SMS Opt-In Flow

- Status: Done
- Owner: coder
- Objective: Allow the SMS consent page to work as a real public opt-in surface, not only as a tokenized job-link destination, while preserving the existing job-specific approval flow.
- Inputs: `apps/web/src/sms-consent.js`, `apps/web/sms-consent.html`, `apps/backend/src/server.js`, `apps/backend/src/routes/public-sms-consent.js`, `apps/backend/src/routes/job-send.js`, backend storage modules as needed
- Acceptance Criteria: The page stays usable without a token, the phone field is visible and can be used directly from the page, tokenized approvals still work, and public approvals are persisted so future sends skip the consent-request step for approved numbers.
- Notes: Added a file-backed public SMS consent registry, kept tokenized lookup/approval behavior intact, and changed the tokenless bootstrap to fetch a server-issued public issue token from `/api/sms-consents/public` before the page submits consent. Public approvals persist for later sends, and the client no longer sends org-scoped writes. Version metadata remains in sync with the release slice.

### T-013 - Verify Public SMS Opt-In Flow

- Status: Done
- Owner: tester
- Objective: Add regression coverage for the public SMS consent page and the approved-number send behavior.
- Inputs: `tests/web-sms-consent.test.js`, `tests/backend-public-sms-optin.integration.test.js`
- Acceptance Criteria: Tests cover tokenless page load behavior, phone prefill/display, public opt-in persistence, and the send-path bypass for already approved numbers.
- Notes: Added focused regression tests for the public issue-token bootstrap, requested-phone prefill, tokenless POST rejection, public opt-in persistence, and the send-path bypass for already approved numbers. Verified the focused backend and page slices pass against the current tree, and the integrated backend SMS consent slice remains green.

### T-014 - Raise Coverage With Backend Send Route Branch Tests

- Status: In Progress
- Owner: coder
- Objective: Expand `tests/backend-job-send-route.test.js` so the send route covers the main rejection and replay branches that remain below the coverage gate.
- Inputs: `apps/backend/src/routes/job-send.js`, `tests/backend-job-send-route.test.js`
- Acceptance Criteria: Route tests cover method rejection, missing deliveries, missing job, unapproved job, degraded persistence, and replay behavior with stable assertions.
- Notes: Coverage run on 2026-07-27 showed `apps/backend/src/routes/job-send.js` as one of the lowest-coverage files. This slice targets the largest branch surface first. Status updated for focused test expansion; verification pending until the new route cases are run.

### T-015 - Raise Coverage With Web Sms Consent Branch Tests

- Status: In Progress
- Owner: tester
- Objective: Expand `tests/web-sms-consent.test.js` to cover the remaining bootstrap and render branches in the public consent page.
- Inputs: `apps/web/src/sms-consent.js`, `tests/web-sms-consent.test.js`
- Acceptance Criteria: Tests cover consent lookup failure, missing lookup data, invalid submit handling, and the remaining public bootstrap branches without breaking the current approval flow.
- Notes: `apps/web/src/sms-consent.js` is still below the coverage gate and already has a test harness in place, so this is the next highest-yield page slice.

### T-016 - Cover Core Json Helpers

- Status: In Progress
- Owner: coder
- Objective: Add direct regression coverage for the shared JSON helper functions.
- Inputs: `packages/core/src/json.js`, `tests/core-json.test.js`
- Acceptance Criteria: `clone()` and `safeJson()` are covered for success and fallback/error paths, and the helper file reaches full line coverage.
- Notes: These helpers are tiny but cheap to cover, and they help close the remaining gap after the larger route and page slices.

### T-017 - Clean Public Privacy Policy Page

- Status: Done
- Owner: ENGINEER
- Objective: Remove malformed markup from the public privacy policy page and keep the Twilio-required SMS disclosures in one clean public source.
- Inputs: `apps/web/privacy.html`, `tests/web-privacy-page.test.js`, `docs/TWILIO_CAMPAIGN_REGISTRATION.md`
- Acceptance Criteria: The privacy page is valid HTML, contains one canonical non-sharing disclosure, includes the message frequency and rates language, and is covered by a regression test that guards the public copy.
- Notes: The repo already had the right policy content; the cleanup removed the stray nested `<!DOCTYPE html>` and redundant duplicate paragraphs so the public page is easier for reviewers and crawlers to verify. Verified with `node --test tests/web-privacy-page.test.js tests/web-sms-consent.test.js`.
