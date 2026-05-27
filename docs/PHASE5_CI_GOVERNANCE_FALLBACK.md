# PHASE 5 CI Governance Fallback

Updated: 2026-05-27

## Context

Required status-check branch protection for `main` is blocked by the current GitHub account/repository plan. Until that changes, CI governance is enforced through a manual merge gate.

## Manual Merge Gate Policy

1. Every change goes through a pull request.
2. Do not merge when the `Node CI` workflow is red.
3. Do not merge when expected job-level checks are missing from the run summary.
4. Do not merge when release-impacting docs or runbooks are stale.

## Expected CI Checks (from `.github/workflows/node-tests.yml`)

- `quality-gates`
- `backend-tests`
- `mobile-tests`
- `provider-contract-tests`
- `node-matrix-smoke (20)`
- `node-matrix-smoke (22)`

## Required PR Artifacts

1. CI run URL showing green `Node CI`.
2. Short test evidence note for affected scope.
3. Rollback note for risky changes (backend auth/persistence/provider/mobile send path).

## Repository Controls in Use

- `.github/pull_request_template.md` enforces the manual checklist in every PR.
- CI still runs on every push and pull request through `.github/workflows/node-tests.yml`.

## Exit Criteria for this Fallback

1. Upgrade GitHub plan/policy to allow required status-check branch protection.
2. Enable required checks on `main`.
3. Keep PR template, but remove manual-only language once platform enforcement is active.
