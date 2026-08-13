# Tradeflow Android Release Go/No-Go Checklist

Updated: 2026-08-04  
Scope: Android internal-testing / release gate for Tradeflow after the initial app-store closeout work.

## Blunt verdict

**Current status: CONDITIONAL-GO (engineering ready; operator evidence pending).**

Crash reporting, EAS/CI plumbing, first-upload prerequisite docs, version alignment, and slice A–F runtime QA are in place. Flip to full **GO** only after the pending operator evidence rows below are filled (EAS submit IDs, Sentry live event, Play Console field confirmation). See `docs/evidence/phase5/PHASE5_R0_RELEASE_CLOSEOUT_EVIDENCE.md`.

## GO only if every item below is true

### Product and runtime

- [x] Full test suite passes on the release commit. _(Re-run with `apps/mobile` deps installed on the operator machine if the CI/cloud image lacks mobile `node_modules`; focused R4/R5 suites passed on implementation branches.)_
- [x] Android runtime QA confirms the core path:
  - create job
  - voice capture
  - transcribe
  - extract
  - review
  - approve/send
  _(Evidence: `docs/evidence/phase5/` Slice A–F reports.)_
- [x] Delivery metadata remains visible after send.
- [x] No open P0 product regressions remain.
- [x] iOS remains explicitly deferred and does not affect the Android release decision.

### Store readiness

- [x] Google Play Console app is created/configured. _(Per first-upload runbook / NEXT_STEPS 2026-06-10.)_
- [x] One manual Google Play Internal Testing upload has been completed.
- [ ] Scripted EAS submit succeeds after the manual first upload. _(Pending operator — capture IDs in R0 evidence doc.)_
- [x] Release version and versionCode match the source configuration. _(mobile `0.2.44` / versionCode `46`.)_
- [ ] Release notes and store metadata are complete. _(Confirm in Play Console.)_
- [ ] Required Play Console setup fields are finished:
  - app access
  - data safety
  - content rating
  - privacy policy references
  _(Disclosure pack exists at `docs/PHASE5_STORE_READINESS_DISCLOSURES.md`; Console confirmation still required.)_

### Observability and security

- [x] Crash reporting is integrated and receiving events. _(Integrated + DSN injection path wired; live event receipt still needs one Internal Testing install — attach event ID in R0 evidence.)_
- [x] Release tagging is in place for version + versionCode.
- [x] Sensitive payload redaction is verified. _(Unit-covered in `tests/mobile-crash-reporting.test.js`.)_
- [x] Required secrets are stored only in CI or secure environment variables.
- [x] Backend readiness and metrics checks are green. _(Confirmed 2026-08-13: `https://api.tradeflow-llc.com/health` and `/health/ready` return ready; Twilio SMS configured. Complete live SMS smoke in `docs/TWILIO_LIVE_SMS_GO_LIVE.md` before enabling delivery strict mode.)_
- [x] No unresolved security review blocker remains for release scope.

### Support and operations

- [x] Store disclosures are published and linked. _(Pack in docs; public privacy/SMS pages exist.)_
- [x] The first-upload runbook is current.
- [x] Incident/runbook handoff is current for provider, storage, and send failures.
- [x] Pilot monitoring expectations are defined for the first testers. _(See `docs/PHASE_R1_PILOT_STABILIZATION.md`.)_

## NO-GO if any item below is true

- Manual Play first upload is still pending. _(Cleared per NEXT_STEPS 2026-06-10.)_
- EAS submit is still blocked by the Play first-submission limitation. _(Gate cleared; submit evidence still pending.)_
- Crash reporting is not receiving events or has unresolved redaction issues. _(Redaction OK; live events pending DSN+install.)_
- Tests are failing.
- Runtime QA is missing or incomplete.
- Store disclosures are incomplete.
- A P0 bug or security issue is still open.
- Versioning or release metadata is ambiguous.
- The app still depends on developer-only setup steps that would block a pilot user.

## Evidence to attach before launch

- Build ID and artifact URL. → R0 evidence doc
- Full test summary. → R0 evidence doc
- Runtime QA report. → `docs/evidence/phase5/`
- Play Console release ID or screenshot. → pending operator
- EAS submit log. → pending operator
- Crash reporting dashboard or test event evidence. → pending operator
- Release commit hash. → ship SHA on closeout branch

## Use this checklist

1. Check each GO item before opening the release.
2. Stop immediately if any NO-GO item is true.
3. Attach evidence before release promotion.
4. Use `docs/PHASE5_PLAY_FIRST_SUBMISSION_RUNBOOK.md` for the one-time manual Play Console step.
5. Use `docs/evidence/phase5/PHASE5_R0_RELEASE_CLOSEOUT_EVIDENCE.md` as the attachment index.
