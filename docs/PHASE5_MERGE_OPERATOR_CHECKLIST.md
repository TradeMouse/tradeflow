# PHASE 5 Merge Operator Checklist

Updated: 2026-05-27  
Scope: Secondary operator evidence for platform-enforced required checks, plus fallback governance when required-check enforcement is temporarily unavailable, misconfigured, or being changed.

## When to use

Use this checklist for every PR merge to `main` to preserve human-reviewed evidence alongside platform-enforced required checks.

## Mandatory evidence fields

Record all fields below in the PR before merge:

1. PR URL.
2. Head commit SHA being merged.
3. CI workflow run URL for `Node CI`.
4. `Node CI` overall result (`success` required) and completion timestamp.
5. Job-level status for required checks:
   - `quality-gates`
   - `backend-tests`
   - `mobile-tests`
   - `provider-contract-tests`
   - `node-matrix-smoke (20)`
   - `node-matrix-smoke (22)`
6. Test evidence summary for changed scope (command + pass/fail + date).
7. Release-impact docs check (`updated` or `N/A`), including runbooks when behavior changed.
8. Risk classification (`low`, `medium`, `high`) with rollback note.
9. Merge operator sign-off (name + UTC timestamp).

## Go / No-Go criteria

`GO` only if all are true:

1. Every mandatory evidence field is present.
2. `Node CI` is green for the exact head commit SHA.
3. All required checks are present and green.
4. No unresolved blocking review comments remain.
5. Docs/runbooks are updated when release behavior changed.
6. Risk is documented and rollback path is usable.

`NO-GO` if any are true:

1. Missing evidence fields.
2. Stale CI result (not for the head SHA).
3. Missing or failing required checks.
4. Unknown rollback path for medium/high-risk changes.
5. Open blockers in store-readiness or governance docs that the PR claims to close without evidence.

## PR comment template (copy/paste)

```markdown
## Merge Operator Evidence
- PR URL: <url>
- Head SHA: <sha>
- Node CI run: <url>
- Node CI result + time: <status>, <timestamp>
- Required checks:
  - quality-gates: <status>
  - backend-tests: <status>
  - mobile-tests: <status>
  - provider-contract-tests: <status>
  - node-matrix-smoke (20): <status>
  - node-matrix-smoke (22): <status>
- Test evidence: <command/result/date>
- Release-impact docs: <updated|N/A> (<paths>)
- Risk + rollback: <risk>, <rollback note>
- Merge operator sign-off: <name>, <timestamp UTC>
```
