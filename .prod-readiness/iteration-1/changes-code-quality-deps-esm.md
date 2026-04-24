# Iteration 1 fixer notes — cluster: code-quality-deps-esm

## Build / test status
- test command: `npm test`
- test result: ok (119/119 pass — 88 renderer + 31 server)
- lint result: n/a (no lint config present)
- build result: n/a (no build step for this cluster)

## Fixes applied

### Rank 12 — `@opencode-ai/sdk: "latest"` unpinned floating tag in package.json
**Change:** Replaced `"latest"` with `"^1.1.23"` in `package.json` line 19. The version `1.1.23` was read directly from `package-lock.json` (`node_modules/@opencode-ai/sdk` entry, `"version": "1.1.23"`). The caret range allows non-breaking patch/minor updates within the 1.x line while preventing silent major-version breakage.
**Files:** `C:\Users\A\Documents\open-claude-cowork\package.json`
**Behaviour preserved:** This is a package-manager metadata change only. No runtime code path changes; the same `1.1.23` artifact is already installed and the lockfile continues to resolve to it. A fresh `npm install` will now be bounded to `^1.1.23` rather than floating to whatever `latest` points at in the future.
**Expected score impact:** code_quality_maintainability +0.4

### Rank 13 — Inline `require('node:fs').readFileSync` inside ES module `agent-registry.js`
**Change:** Two edits to `server/agent-registry.js`:
1. Extended the existing `import { existsSync } from 'node:fs'` to `import { existsSync, readFileSync } from 'node:fs'` (line 2).
2. Replaced the inline `require('node:fs').readFileSync(filePath, 'utf8')` at line 128 with the now-imported `readFileSync(filePath, 'utf8')`.
**Files:** `C:\Users\A\Documents\open-claude-cowork\server\agent-registry.js`
**Behaviour preserved:** Pure refactor — same `readFileSync` symbol, same call signature (`filePath, 'utf8'`), same call site, same surrounding try/catch. The CJS `require()` interop previously resolved to the same Node built-in; the static import resolves identically. No logic, error handling, or return values were altered.
**Expected score impact:** code_quality_maintainability +0.3

## Fixes skipped
None. Both assigned fixes (ranks 12 and 13) were fully applied.

## Dependencies added
None. Both fixes use symbols already available (node:fs is a Node built-in; @opencode-ai/sdk was already installed).

## Next-iteration hook
The two code-quality quick-wins are done; the highest remaining levers are the XSS/CSP surface in the renderer (ranks 2–4), the missing `listAgents` import that will crash GET /api/agent-types (rank 1), and the zero-coverage Express route layer (rank 11).
