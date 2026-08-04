# Post-Initial Release Roadmap

Updated: 2026-06-18
Scope: Android-first roadmap after the initial Google Play release is live.

## Current Project Status

Tradeflow is ready for Android release closeout, with the core product flow implemented:

- Quick draft job creation.
- Native Android voice and photo capture.
- Backend transcription and structured extraction through Deepgram and OpenAI.
- Editable customer, contact, job, estimate, and message fields after voice processing.
- Approve/send flow with persisted delivery metadata.
- Dispatch and scheduling screens now group jobs by schedule date and assignment state.
- Session auth, managed backend defaults, and admin-gated custom backend settings.
- Offline queue, retry, conflict visibility, and clear-conflict actions.
- Backend observability, metrics gates, CI checks, and reliability runbooks.
- Customer estimate sign-off is implemented with tokenized approval links, a mobile-friendly public approval page, and worker-side visibility for approval metadata.
- Voice-edit foundation is implemented for explicit labor-rate, customer/contact, scope, follow-up, customer message, and line-item updates while preserving manual draft edits, with a dismissible low-confidence review banner for unclear captures.

The first manual Google Play Internal Testing upload prerequisite is complete (see `docs/NEXT_STEPS.md` 2026-06-10 and `docs/PHASE5_PLAY_FIRST_SUBMISSION_RUNBOOK.md`). Remaining R0 work is scripted EAS submit evidence, Sentry live-event proof, and flipping `docs/PHASE5_ANDROID_RELEASE_GO_NO_GO_CHECKLIST.md`. iOS remains deferred until after Android rollout/release stabilization.

## Roadmap Principles

- Keep Android field workflow stable before expanding platform scope.
- Prioritize features that reduce support friction and increase daily job completion.
- Treat voice as the primary input path, with manual editing always available.
- Keep standard users on managed backend defaults; reserve custom endpoints and policy controls for admins.
- Add monetization and enterprise depth only after the core field workflow is reliable in pilot use.

## Phase R0 - Initial Android Release Closeout

Target: Immediate release unblock.

Goals:

- First manual Google Play Internal Testing upload is complete.
- Rerun scripted EAS submit path and capture evidence (build ID + submit job ID).
- Verify the release build against the current Android pilot checklist.
- Confirm provider, send, and reliability metrics after first pilot installs.

Acceptance:

- Google Play Internal Testing track contains the Tradeflow Android build.
- EAS submit succeeds without the first-submission blocker.
- Release evidence is linked from `docs/NEXT_STEPS.md`.
- No new P0 runtime defects appear during first smoke use.

## Phase R1 - Pilot Stabilization

Target: First 1-2 pilot cycles after initial release.

Goals:

- Monitor crash, provider fallback, send success, and setup error rates.
- Tighten first-run setup wording and recovery steps based on pilot feedback.
- Improve in-app diagnostics for common auth, backend, provider, and network failures.
- Close any Android runtime evidence gaps from pilot usage.

Acceptance:

- Pilot users can create, process, review, and send jobs without developer assistance.
- Reliability reports show no breached provider/send/error thresholds.
- Setup issues have clear in-app remediation paths.
- Support notes are converted into backlog items or runbook updates.

## Phase R2 - Voice Workflow Expansion

Status: Completed

Target: Make voice editing feel like the core product, not just transcription.

Goals:

- Add voice edit commands for direct field updates across labor rate, customer/contact fields, scope, follow-up notes, customer message text, and line items.
- Support voice-driven corrections for customer name, phone, email, address, scope, line items, and follow-up notes.
- Add confirmation UI for voice edits before persistence when confidence is low.
- Preserve the current editable review screen as the final authority.

Progress:

- Explicit labor-rate, customer/contact, scope, follow-up, customer-message, and line-item voice edits are implemented and merge into drafts without overwriting manual edits.
- Low-confidence confirmation UI now ships as a dismissible review banner when the capture heuristic cannot clearly confirm the recording.

Acceptance:

- Users can update major job fields by voice after draft creation.
- Voice changes are inspectable, editable, and reversible before send.
- Manual edits are not overwritten by later voice captures unless the user confirms.

## Phase R3 - Customer And Job History

Target: Reduce repeat-entry work for contractors.

Current implementation note:

- The mobile job detail view now begins surfacing recent jobs for the current customer using org-scoped job data already present in the app.

Goals:

- Add customer/contact records with job history.
- Suggest existing customers from spoken or typed names, phone numbers, and addresses.
- Add follow-up reminders and repeat-work notes.
- Prepare integration boundaries for CRM exports/imports.

Acceptance:

- Creating a job for a repeat customer reuses known contact details.
- Workers can see prior jobs before sending a new estimate.
- Customer history remains org-scoped and protected by existing auth boundaries.

## Phase R3.5 - Supplier Pricing And Vendor Lookup

Target: Help contractors price supplies more accurately without leaving the job flow.

Current implementation note:

- The mobile job detail screen now includes an optional browser-based supplier pricing lookup per estimate item, while manual pricing remains the default.

Goals:

- Let users attach a supply item and optionally open an external supplier pricing source.
- Support a searchable vendor catalog or deep link for current pricing when adding supplies.
- Keep manual price entry available when external pricing is unavailable or out of date.
- Preserve the current editable review screen so pricing suggestions remain optional.

Acceptance:

- Users can compare or fetch supplier pricing while entering supplies.
- Manual price overrides remain available before send.
- Any external pricing integration is optional and can be enabled per workflow or org policy.

## Phase R4 - Dispatch And Scheduling

Target: Support small-team operational workflows.

Current implementation note:

- The mobile job detail and job list screens now expose schedule date and assignment fields, plus a calendar-style dispatch grouping view for scanning the queue at a glance.
- Local job reminders (upcoming scheduled jobs + aged unsent estimates) sync through `expo-notifications` when the jobs list loads.

Goals:

- Add job scheduling fields and calendar-style views.
- Add technician/team assignment.
- Add basic job status transitions beyond estimate send, such as scheduled, in progress, completed, and needs follow-up.
- Add notifications or reminders for upcoming jobs and unsent estimates.

Acceptance:

- A contractor can assign and schedule jobs from the app.
- Job list supports scanning by today/upcoming/needs action.
- Scheduling data is available through backend APIs and covered by auth/org tests.

## Phase R5 - Payments And Deposits

Target: Convert approved estimates into paid work.

Current implementation note:

- Initial R5 discovery is captured in `docs/R5_PAYMENTS_AND_DEPOSITS_DISCOVERY.md`.
- First deposit slice is implemented: deposit metadata on jobs, `POST /api/jobs/:id/deposit` (Stripe or simulated), status helper, and mobile deposit UI after approval.

Goals:

- Add deposit request flow after estimate approval.
- Integrate a payment provider with secure hosted checkout.
- Persist payment status metadata alongside delivery metadata.
- Add refund/cancel/status handling and operational runbooks.

Acceptance:

- Users can request a deposit from an approved job.
- Payment status is visible in the job detail screen.
- Sensitive payment data is not stored directly in Tradeflow.

## Phase R6 - Enterprise Admin Controls

Target: Prepare for larger organizations and managed deployments.

Goals:

- Add tenant admin dashboard controls.
- Add audit logs for auth, send, provider, data export, and policy changes.
- Add policy packs for retention, transcript storage, custom backend domains, and provider strictness.
- Add role-based permissions beyond the current org-scoped auth model.

Acceptance:

- Admins can review operational activity without raw sensitive payloads.
- Policy changes are auditable and reversible.
- Larger orgs can enforce retention, provider, and endpoint rules without code changes.

## Phase R7 - iOS Reopen

Target: After Android release and pilot stabilization.

Goals:

- Reopen iOS runtime validation.
- Verify permissions, recording, photo capture, offline queue, and approve/send parity.
- Add iOS-specific release and disclosure checklist.
- Prepare TestFlight path after Android pilot learnings are stable.

Acceptance:

- iOS passes the same core field workflow as Android.
- iOS release work does not destabilize Android pilot operations.

## Feature Priority Summary

Highest priority after initial release:

- Pilot stabilization and setup recovery.
- Voice edit commands.
- Customer/job history.

Medium priority:

- Scheduling and team assignment.
- CRM export/import.
- Payment/deposit collection.

Later enterprise priority:

- Tenant admin controls.
- Audit logs.
- Policy packs.
- iOS release path.

## Related Planning Docs

- `docs/CUSTOMER_ESTIMATE_SIGNOFF_PLAN.md` - detailed implementation plan for customer estimate approval.
- `docs/R5_PAYMENTS_AND_DEPOSITS_DISCOVERY.md` - discovery slice for deposit requests and hosted checkout after sign-off.

## Dependencies And Risks

- Google Play first upload must be completed before Android store automation can close.
- Managed backend availability is required for standard users; self-hosted/custom endpoint use should remain admin-only.
- Voice edit commands should use the existing structured extraction and schema-validation approach rather than bypassing review.
- Payment work introduces higher compliance and security review requirements.
- Enterprise controls should not be built until pilot usage proves which admin policies matter.
