# PHASE 5 CI Governance Fallback

Updated: 2026-05-27

## Context

Required status-check branch protection for `main` is now available. This fallback remains as contingency governance when platform enforcement is temporarily unavailable, misconfigured, or being changed.

Primary operator checklist:

- `docs/PHASE5_MERGE_OPERATOR_CHECKLIST.md`

## Manual Merge Gate Policy

1. Every change goes through a pull request.
2. Do not merge when the `Node CI` workflow is red.
3. Do not merge when expected job-level checks are missing from the run summary.
4. Do not merge when release-impacting docs or runbooks are stale.
5. Do not merge unless the merge operator evidence checklist is fully completed in the PR.

## Expected CI Checks (from `.github/workflows/node-tests.yml`)

- `quality-gates`
- `backend-tests`
- `mobile-tests`
- `provider-contract-tests`
- `node-matrix-smoke (20)`
- `node-matrix-smoke (22)`

## Required PR Artifacts

Use `docs/PHASE5_MERGE_OPERATOR_CHECKLIST.md` as the required artifact schema.  
At minimum, PR evidence must include:

1. Green `Node CI` run URL for the head SHA.
2. Required-check status lines for every expected job.
3. Test evidence summary and rollback note.
4. Merge operator sign-off timestamp.

## Repository Controls in Use

- `.github/pull_request_template.md` enforces the manual checklist in every PR.
- CI still runs on every push and pull request through `.github/workflows/node-tests.yml`.
- Reliability snapshot capture now also runs via `.github/workflows/reliability-metrics-report.yml` (daily schedule + manual dispatch, best-effort).

## Scheduled Reliability Artifact Review (manual path)

Required configuration for non-local scheduled capture:

- Repository variable: `TRADEFLOW_METRICS_REPORT_URL` (target `/metrics` endpoint; do not embed credentials in URL).
- Optional repository variables: `TRADEFLOW_METRICS_REPORT_HEALTH_URL`, `TRADEFLOW_METRICS_REPORT_READY_URL`, `TRADEFLOW_METRICS_REPORT_ORG_ID`.
- Optional repository secret: `TRADEFLOW_METRICS_REPORT_TOKEN` (or fallback `TRADEFLOW_METRICS_GATE_TOKEN`).

Expected behavior:

- The workflow runs `npm run reliability:metrics-report` in best-effort mode and does not fail the repository when runtime endpoints are unreachable or metrics auth is missing.
- Artifacts under `tmp/reliability-reports/*` are uploaded when present; missing artifacts are tolerated.
- Reviewers must treat this workflow as advisory evidence and manually inspect the latest artifact summary (`OK` vs `BREACH`) before merge/release decisions.

## Exit Criteria for this Fallback

1. Required checks on `main` remain enabled and healthy.
2. CI jobs listed in this document continue to run and report expected status names.
3. Keep PR template and operator checklist as secondary guardrails, but treat platform-enforced checks as the primary merge gate.
