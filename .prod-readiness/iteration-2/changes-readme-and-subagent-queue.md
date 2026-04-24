# Iteration 2 fixer notes — cluster: readme-and-subagent-queue

## Build / test status
- test command: `npm test`
- test result: ok (88 renderer + 36 server = 124 total, 0 failures)
- lint result: n/a (no lint config present)
- build result: n/a (no build step)

## Fixes applied

### Rank 9 — README: missing setup.sh, stale test count, thin troubleshooting section

**Change 1 — setup.sh reference (line 71):** Replaced the non-existent `./setup.sh` call with explicit `npm install` + `cd server && npm install && cd ..` commands so a new developer can follow the Quick Start without hitting "command not found".

**Change 2 — test count (line 193):** Updated "50 assertions" to "124 assertions" to match the actual suite output (88 renderer + 36 server confirmed by running `npm test` immediately before editing).

**Change 3 — Troubleshooting section:** Expanded the existing four-row table with four additional prose blocks covering the failure modes requested by the reviewer: backend not starting (API key / port conflict), SSE stream drops (restart + check logs), no models listed (verify at least one provider key), and "Request timed out" (server unreachable or hung).

**Files:** `README.md`

**Behaviour preserved:** Documentation only — no runtime code changed.

**Expected score impact:** operational_readiness +0.5

---

### Rank 10 — subagent queue has no length bound

**Change:** Added `const MAX_QUEUE_LENGTH = 50;` at module scope (line 5, after `MAX_CONCURRENT_BACKGROUND`). In `_enqueue()`, added a guard immediately before `this.queue.push(subagentId)` that throws `Error('Subagent queue full (limit: 50) — too many pending background agents')` when `this.queue.length >= MAX_QUEUE_LENGTH`.

**Files:** `server/subagent-manager.js`

**Behaviour preserved:** When `runningBackground < maxConcurrent` the agent runs immediately — that branch is untouched. When the queue has fewer than 50 entries the push proceeds byte-identically to before. Only the runaway case (queue already at 50) now throws instead of growing without bound. No existing test exercises this path, so no tests needed updating; the throw propagates to `spawn()`, which the caller already wraps in a try/catch on the agent tool executor side.

**Expected score impact:** performance_scalability +0.5

---

## Fixes skipped
None — both assigned ranks were applied in full.

## Dependencies added
None.

## Next-iteration hook
README and queue bound are done; the two biggest remaining levers are the empty CI pipeline (rank 1 — no `.github/workflows/`) and the missing `pi-driver.js` test coverage (rank 7 area) — either will move the overall score more than any single doc fix.
