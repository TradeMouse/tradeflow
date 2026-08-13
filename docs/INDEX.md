# Tradeflow Documentation Index

This index keeps the active release docs easy to find while preserving historical planning and runtime evidence.

## Active planning and release docs

- `docs/NEXT_STEPS.md` - phased plan, current release state, and active priorities.
- `docs/SIMPLIFICATION_LOG.md` - behavior-preserving codebase simplification history and validation notes.
- `docs/POST_RELEASE_USER_FLOW_PLAN.md` - Android-first post-release UX modernization roadmap.
- `docs/ACCESS_TOKEN_ONBOARDING_PLAN.md` - access-code bootstrap model for joining a Tradeflow workspace.
- `docs/POST_INITIAL_RELEASE_ROADMAP.md` - roadmap for post-initial-release product expansion.
- `docs/CUSTOMER_ESTIMATE_SIGNOFF_PLAN.md` - implementation plan for customer estimate approval/sign-off.
- `docs/R5_PAYMENTS_AND_DEPOSITS_DISCOVERY.md` - discovery slice for deposits and hosted checkout after sign-off.
- `docs/PHASE5_PLAY_FIRST_SUBMISSION_RUNBOOK.md` - one-time Google Play first manual upload and EAS submit runbook.
- `docs/PHASE5_ANDROID_RELEASE_GO_NO_GO_CHECKLIST.md` - blunt Android release gate for deciding whether the app is ready for store closeout.
- `docs/evidence/phase5/PHASE5_R0_RELEASE_CLOSEOUT_EVIDENCE.md` - R0 evidence index (suite, Sentry DSN wiring, EAS submit placeholders).
- `docs/PHASE_R1_PILOT_STABILIZATION.md` - pilot metrics, recovery expectations, and R1 exit criteria.
- `docs/TWILIO_CAMPAIGN_REGISTRATION.md` - paste-ready A2P 10DLC campaign registration copy.
- `docs/TWILIO_LIVE_SMS_GO_LIVE.md` - post-approval live SMS wiring, backend checks, and handset smoke.
- `docs/PHASE5_STORE_READINESS_DISCLOSURES.md` - Android permission/data disclosure package.
- `docs/PHASE5_STORE_READINESS_STRATEGY.md` - Android release versioning, crash reporting, and rollout strategy.

## Operations, reliability, and governance

- `docs/PHASE3_PROVIDER_SLO.md` - provider SLO/error-budget policy and probe guidance.
- `docs/PHASE5_STEP2_RELIABILITY_RUNBOOKS.md` - provider/storage/send incident runbooks and redaction guidance.
- `docs/BACKEND_HOSTING_VPS_CADDY.md` - VPS + Caddy deployment recipe for hosting the backend over HTTPS.
- `docs/GCP_GITHUB_VM_DEPLOYMENT.md` - GitHub Actions to Google Cloud Compute Engine deployment setup.
- `docs/PHASE5_STEP2_SECURITY_REVIEW.md` - Phase 5 Step 2 security findings and closure notes.
- `docs/PHASE5_CI_GOVERNANCE_FALLBACK.md` - contingency governance when platform-enforced checks are unavailable or changing.
- `docs/PHASE5_MERGE_OPERATOR_CHECKLIST.md` - manual merge/release operator checklist schema.

## Archived planning docs

- `docs/archive/phase3/PHASE3_LIVE_ROLLOUT_CHECKLIST.md` - historical Phase 3 live-provider rollout checklist.
- `docs/archive/phase5/PHASE5_SLICEC1_VOICE_CONTACT_UPDATE_PLAN.md` - historical Slice C.1 plan after implementation closeout.

## Runtime and QA evidence

- `docs/evidence/phase4/` - Android runtime launch, device checklist, preflight, and security review evidence.
- `docs/evidence/phase5/` - Android Slice A-F QA reports and runtime follow-up evidence.

## Local/generated artifacts

- `tmp/` remains the local runtime evidence output area and is intentionally ignored by Git.
- `apps/web/output/` contains generated web/ad-maker output and is intentionally ignored by Git.
