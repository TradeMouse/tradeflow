# Runtime Tooling Unblock Plan (T-019)

## Current State (Observed)

- Project path: `C:\Users\Nick\Documents\New project`
- `package.json` scripts:
  - `start`: `node server.mjs`
  - `test`: `node --test tests/*.test.js`
- Environment blocker:
  - `node` not found (`CommandNotFoundException`)
  - `npm` not found (`CommandNotFoundException`)
  - `where node` / `where npm` return no matches
- Practical implication: test execution is blocked only by missing Node runtime tooling.

## Primary Recommended Path (Fastest Reliable)

Use the official Node.js LTS Windows installer (MSI), then run tests through the existing npm script.

1. Download the **Windows x64 Installer (.msi)** for current Node.js LTS from `https://nodejs.org`.
2. Run the installer with defaults:
   - Install Node.js runtime
   - Install npm
   - Add Node to `PATH`
3. Close and reopen terminal so new `PATH` is loaded.
4. Validate runtime tools:
   - `node -v`
   - `npm -v`
5. From project root (`C:\Users\Nick\Documents\New project`), run tests:
   - `npm test`

Why this is primary:
- Lowest operational risk on Windows.
- Installs both `node` and `npm` in one step.
- Matches existing `package.json` scripts with no repo changes.

## Fallback Options

### Fallback 1: Portable Node Zip (No Installer / No Admin)

1. Download Node.js LTS **win-x64 zip** from `https://nodejs.org`.
2. Extract to a stable local path (example: `C:\Tools\node-lts\`).
3. In terminal session, prepend Node folder to `PATH`:
   - `$env:Path = 'C:\Tools\node-lts;' + $env:Path`
4. Verify:
   - `node -v`
   - `npm -v`
5. Run tests:
   - `npm test`

Tradeoffs:
- Fast, does not require installer privileges.
- PATH change is session-scoped unless persisted manually.
- More manual maintenance than MSI install.

### Fallback 2: Install a Node Version Manager (nvm-windows or Volta)

1. Install `nvm-windows` or `Volta`.
2. Install an LTS Node version using the manager.
3. Verify `node -v` and `npm -v`.
4. Run tests with `npm test`.

Tradeoffs:
- Best long-term version control for Node.
- Slower initial setup than direct MSI.
- Adds tooling complexity for a repo that currently only needs basic runtime availability.

## Validation Checklist

- [ ] `node -v` returns a valid semantic version.
- [ ] `npm -v` returns a valid semantic version.
- [ ] `npm test` starts Node test runner (no "command not found" errors).
- [ ] Both test files are discovered:
  - `tests/use-cases.test.js`
  - `tests/persistent-repository.integration.test.js`
- [ ] Test command exits successfully.
- [ ] Optional smoke check: `npm start` launches `server.mjs` without runtime-not-found errors.

## Explicit Test Command Once Tooling Is Restored

```powershell
cd "C:\Users\Nick\Documents\New project"
npm test
```