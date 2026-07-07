# Phase 5 Store Readiness Disclosures (Android-First)

Updated: 2026-07-06
Scope: Android rollout/release submission package.  
iOS status: Paused and deferred until after Android rollout/release.

## 1) What must be disclosed

Use this as the release checklist for Play Console submission text, reviewer notes, and in-app disclosure copy.

### Data inventory and purpose

| Data category | Collected | Why it is used | Handling and retention references | What to disclose |
| --- | --- | --- | --- | --- |
| Microphone audio (voice note) | Only when the user taps record in job detail flow | Generate transcript and structured draft content for estimate/review | Mobile flow in `apps/mobile/README.md`; backend provider pipeline in `apps/backend/README.md`; transcript policy default is scrubbed (`TRADEFLOW_BACKEND_TRANSCRIPT_POLICY=scrubbed`) in `apps/backend/README.md` | App uses microphone only on user action to capture job notes for transcription and estimate drafting. |
| Camera/photo library images | Only when the user taps capture/select photo | Attach job-site photos to the job record and review context | Upload/read endpoints are authenticated and org-scoped (`POST /api/media`, `GET /api/media/:orgId/:mediaFileName`) in `apps/backend/README.md`; media stored under backend media directory until operational cleanup policy runs | App uses camera/photos only on user action to attach job images to a job. |
| Customer/job data (name, phone, address, work details, message draft, send target, delivery metadata) | User-entered during job creation/review/send | Build quote/invoice content and send approved customer communication | Auth + org scope for API endpoints in `apps/backend/README.md`; encryption-at-rest controls for sensitive fields (`customer.phone`, `customer.address`, optional `rawTranscript`) in `apps/backend/README.md`; incident redaction rules in `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md` | Customer/job details are used to prepare and send approved job communications and are protected by org-scoped access controls. |

## 2) User-facing disclosure copy (ready to adapt)

Use concise language in onboarding/help/privacy surfaces:

1. Microphone disclosure:  
   `Tradeflow uses your microphone only when you tap Record to capture job notes for transcription and estimate drafting.`
2. Camera/photo disclosure:  
   `Tradeflow uses camera and photo access only when you choose to capture or attach job-site images.`
3. Customer data disclosure:  
   `Tradeflow stores customer and job details needed to prepare and send approved job communications.`

## 3) Store reviewer package checklist

Before submission, ensure all items below are prepared:

- [ ] Runtime permission prompt evidence (Android):
  - [ ] Microphone permission prompt
  - [ ] Camera/photo permission prompt
- [ ] Reviewer notes include exact path to trigger each permission:
  - [ ] Open a draft job -> tap record (microphone)
  - [ ] Tap capture/select photo (camera/library)
- [ ] Reviewer notes explain data-use purpose for each permission (voice note transcription and job photo attachment).
- [ ] Reviewer notes include a test account/token and org scope setup for protected endpoints.
- [ ] Reviewer notes include capture -> transcribe -> extract -> review -> approve/send flow and delivery metadata visibility evidence.
- [ ] External evidence is redacted per `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md` (no secrets, customer identifiers, transcript/message content, or full media URLs).

## 4) Play Console / submission fields (practical mapping)

Use this mapping when answering privacy and data-safety prompts:

- Microphone access: declare as user-initiated voice note capture for job transcription.
- Camera/photos access: declare as user-initiated job image attachment.
- Customer/job data: declare as service data required to generate and send approved job communications.
- Data sharing/processing note: transcription and extraction may use configured backend providers; document this in submission notes based on current deployment config.

## 5) Handling and retention references for reviewer follow-up

Use these references when reviewers request technical backing:

- `apps/mobile/README.md` (capture flow, device-local config/session state, queue retention controls, permission behavior)
- `apps/backend/README.md` (auth/org scope, transcript policy, media endpoints, encryption-at-rest options, retention matrix)
- `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md` (redaction and incident evidence hygiene)
- `docs/NEXT_STEPS.md` (Android-first release direction and iOS pause)

## 6) Retention and clearing policy

Current retention policy reflected in the implementation:

- Media files (job-site photos): retain for up to 365 days from upload, then purge by scheduled cleanup job owned by backend operations.
- Customer/job record fields (customer name/phone/address, job notes, extracted summary/line items): retain for up to 7 years to support normal contractor recordkeeping and dispute workflows, then archive/purge per org policy.
- Delivery metadata (method, target, attempts, timestamps, provider metadata): retain for up to 24 months for support/audit troubleshooting, then purge.
- Raw transcripts:
  - default policy remains scrubbed (not persisted);
  - if `TRADEFLOW_BACKEND_TRANSCRIPT_POLICY=store` is enabled for an org, retain raw transcript for up to 30 days and purge on schedule.

Clearing behavior:

- Device-local backend config and session auth live on the mobile device; signing out clears the session-auth portion of that local state.
- Offline queue state is device-local and is scoped by backend URL, org, and session fingerprint; when that scope changes, queued local operations are discarded and rebuilt for the new context.
- Customer/job data remains org-scoped in the backend, so clearing or purging is performed at the org level rather than per-user.

Operational controls:

- `DELETE /api/orgs/data` provides the authenticated org-scoped purge hook for jobs and media.
- `POST /api/orgs/data/retention` exposes the same cleanup path for retention sweeps.
- Purge workflows must run from authenticated backend operational contexts and produce redacted audit logs.
- Any retention override for legal hold must be org-scoped, time-bounded, and documented in incident/release notes.
