# Tradeflow Android Release Go/No-Go Checklist

Updated: 2026-06-04  
Scope: Android internal-testing / release gate for Tradeflow after the initial app-store closeout work.

## Blunt verdict

**Current status: NO-GO.**

Tradeflow is a strong Android release candidate, but it is not ready for app-store closeout until the remaining release blockers are cleared.
Crash reporting is now integrated; the remaining gating items are Play Console and release-closeout evidence.

## GO only if every item below is true

### Product and runtime

- [ ] Full test suite passes on the release commit.
- [ ] Android runtime QA confirms the core path:
  - create job
  - voice capture
  - transcribe
  - extract
  - review
  - approve/send
- [ ] Delivery metadata remains visible after send.
- [ ] No open P0 product regressions remain.
- [ ] iOS remains explicitly deferred and does not affect the Android release decision.

### Store readiness

- [ ] Google Play Console app is created/configured.
- [ ] One manual Google Play Internal Testing upload has been completed.
- [ ] Scripted EAS submit succeeds after the manual first upload.
- [ ] Release version and versionCode match the source configuration.
- [ ] Release notes and store metadata are complete.
- [ ] Required Play Console setup fields are finished:
  - app access
  - data safety
  - content rating
  - privacy policy references

### Observability and security

- [ ] Crash reporting is integrated and receiving events.
- [ ] Release tagging is in place for version + versionCode.
- [ ] Sensitive payload redaction is verified.
- [ ] Required secrets are stored only in CI or secure environment variables.
- [ ] Backend readiness and metrics checks are green.
- [ ] No unresolved security review blocker remains for release scope.

### Support and operations

- [ ] Store disclosures are published and linked.
- [ ] The first-upload runbook is current.
- [ ] Incident/runbook handoff is current for provider, storage, and send failures.
- [ ] Pilot monitoring expectations are defined for the first testers.

## NO-GO if any item below is true

- Manual Play first upload is still pending.
- EAS submit is still blocked by the Play first-submission limitation.
- Crash reporting is not receiving events or has unresolved redaction issues.
- Tests are failing.
- Runtime QA is missing or incomplete.
- Store disclosures are incomplete.
- A P0 bug or security issue is still open.
- Versioning or release metadata is ambiguous.
- The app still depends on developer-only setup steps that would block a pilot user.

## Evidence to attach before launch

- Build ID and artifact URL.
- Full test summary.
- Runtime QA report.
- Play Console release ID or screenshot.
- EAS submit log.
- Crash reporting dashboard or test event evidence.
- Release commit hash.

## Use this checklist

1. Check each GO item before opening the release.
2. Stop immediately if any NO-GO item is true.
3. Attach evidence before release promotion.
4. Use `docs/PHASE5_PLAY_FIRST_SUBMISSION_RUNBOOK.md` for the one-time manual Play Console step.
