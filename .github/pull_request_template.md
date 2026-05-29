# Tradeflow PR Checklist

Required status-check branch protection is the primary merge gate. Use this checklist as secondary operator evidence and as a fallback when platform enforcement is unavailable or being changed.

## Required Before Merge

- [ ] `Node CI` workflow completed successfully on this PR (all jobs green).
- [ ] I reviewed the workflow summary and verified no failed or skipped required jobs.
- [ ] I ran local sanity checks for touched areas (or linked evidence in the PR description):
  - [ ] `npm run lint`
  - [ ] `npm run typecheck`
  - [ ] `npm run test:backend` (if backend changed)
  - [ ] `npm run test:mobile` (if mobile changed)
  - [ ] `npm run test:provider-contract` (if provider path changed)
- [ ] I updated docs/runbooks if behavior, operations, or release steps changed.
- [ ] I verified no secrets/tokens were added to tracked files.

## Evidence Links

- CI run URL:
- Test evidence or notes:
- Risk notes / rollback plan:
