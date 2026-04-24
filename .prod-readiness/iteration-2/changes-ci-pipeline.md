# Iteration 2 fixer notes — cluster: ci-pipeline

## Build / test status
- test command: `npm test`
- test result: ok (88 renderer tests + 36 server tests = 124 assertions, 0 failures)
- lint result: n/a
- build result: n/a

## Fixes applied

### Rank 1 — No CI pipeline; tests not run on PRs
**Change:** Created `.github/workflows/ci.yml` with a single `test` job on `ubuntu-latest` that runs on push to `master`/`main` and on all pull requests. Steps: checkout@v4, setup-node@v4 (Node 20, npm cache), `npm ci` at repo root, `npm ci` in `server/`, then `npm test` at repo root. Any step failure fails the job.
**Files:** `.github/workflows/ci.yml` (new)
**Behaviour preserved:** Workflow file is a new additive artifact; it does not touch any runtime code. All 124 tests pass identically before and after.
**Expected score impact:** operational_readiness +1.5, testing +0.5

## Fixes skipped
None — only rank 1 is in this cluster.

## Dependencies added
None — the workflow uses GitHub-hosted runners and pinned action versions only (`actions/checkout@v4`, `actions/setup-node@v4`; both are current stable v4 majors as of April 2026).

## Next-iteration hook
CI gate is now in place; the next biggest lever is the missing server-side timeouts (preload fetch, graceful-shutdown deadline) and the CORS wildcard — those are ranks 2–8 and are owned by the parallel fixers this iteration.
