# Tradeflow Agent Notes

This is a companion summary of recurring rules and preferences hinted at in this repo. `AGENTS.md` remains the bootstrap authority.

## Operating Rules

- Read `AGENTS.md`, `AGENT.md` when present, and every `agents/*/AGENT.md` before making workspace-state claims.
- Use only the existing agent types in `agents/`: `coder`, `researcher`, `security`, `tester`, `reviewer`, and `documenter`.
- Keep the shared `ToDo.md` current when work is delegated or the repo state changes.
- For Engineer workspace maintenance, reconcile stale ledgers against `C:\Users\Nick\Documents\Engineer\ToDo.md` before editing.
- Prefer `rg` and `rg --files` for search, and parallelize file reads when possible.
- Use `apply_patch` for file edits. Avoid destructive git commands and do not revert unrelated user changes.
- Keep implementation changes small and close to existing repo patterns.
- After code changes, always run the relevant test suite before closing the change.
- When new code or behavior is added, expand or add regression tests before closing the change.
- Use `tester`, `security`, `reviewer`, and `documenter` when the scope calls for them.
- For major code changes, bump version metadata, then commit and push the completed slice unless the user explicitly says not to.

## Release And Versioning

- Always bump version metadata together for release-adjacent Tradeflow slices and user-facing changes.
- Keep root `package.json`, `apps/mobile/package.json`, `apps/mobile/app.json`, and the matching lockfile headers in sync.
- Treat `versionCode` changes as part of the release closeout.

## Mobile And Product Preferences

- Keep onboarding separate from backend-config state.
- Use a dedicated storage key for onboarding and route between `CONFIG`, `ONBOARDING`, and `JOBS`.
- Preserve existing app behavior when refining mobile UI.
- Keep text inside its container and avoid oversized card-heavy sections.
- Use actual assets when a screen needs visual content.
- Keep control layouts ergonomic and predictable.

## Messaging And Compliance

- For first-time SMS sends, route through consent and opt-in before delivering the estimate.
- Preserve opt-out language and keep campaign/setup copy explicit and consistent.

## Delivery Style

- Answer config questions with exact env var names and canonical file paths.
- When MCP servers help, check that they are actually loaded and callable before relying on them.
- Keep final handoffs concise and include what changed, what was verified, and any residual risk.
