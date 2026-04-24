# Iteration 2 fixer notes — cluster: server-shutdown-cors-logging

## Build / test status
- test command: `npm test` (from repo root)
- test result: ok — 88 renderer tests + 36 server tests, 124 total, 0 failures
- lint result: n/a (no lint config present)
- build result: n/a (no build step)

## Fixes applied

### Rank 4 — gracefulShutdown has no shutdown deadline (server.js ~line 536)
**Change:** Added a `FORCE_EXIT_MS = 5000` constant and a `setTimeout`/`killTimer.unref()` pair immediately before `server.close(...)` inside `gracefulShutdown`. If SSE clients do not disconnect within 5 seconds of SIGTERM/SIGINT, the process hard-exits with code 1 instead of hanging indefinitely.
**Files:** `server/server.js` (gracefulShutdown function)
**Behaviour preserved:** Clean shutdowns (all SSE clients disconnect promptly) still follow the existing `server.close(() => process.exit(0))` path and exit with code 0. The killTimer fires only in the pathological hang case where SSE clients never disconnect. `.unref()` ensures the timer does not keep the event loop alive on clean shutdown, so no latency is added to the happy path.
**Expected score impact:** correctness_error_handling +0.3, operational_readiness +0.5

### Rank 6 — bare catch{} in discoverSkills (server.js) and closeSession abort (pi-driver.js)
**Change:** In `discoverSkills` (server.js): replaced both empty `catch {}` blocks with `catch (err) { logger.warn({ err, dir: ... }, 'skills.discover_failed'); }` — the inner block uses the per-entry directory path, the outer block uses the top-level `dir` argument. In `closeSession` (pi-driver.js line 723): replaced `try { await r.session.abort(); } catch {}` with `catch (err) { logger.warn({ err, sessionId }, 'session.abort_failed'); }` using the `sessionId` parameter already in scope.
**Files:** `server/server.js` (discoverSkills function), `server/pi-driver.js` (closeSession method)
**Behaviour preserved:** Both error paths previously swallowed exceptions silently. They now log at `warn` level and do not rethrow, so callers see identical results on both success and failure. Happy-path output is byte-identical.
**Expected score impact:** observability +0.5, correctness_error_handling +0.2

### Rank 8 — cors() with no options allows any origin (server.js line 23)
**Change:** Replaced `app.use(cors())` with an explicit origin callback that passes: (a) requests with no `Origin` header (Electron renderer in `file://` context), (b) `Origin: null` (some file:// contexts set this), and (c) origins matching `http://localhost[:<port>]` or `http://127.0.0.1[:<port>]`. All other origins receive a CORS error.
**Files:** `server/server.js` (createApp function, top of middleware stack)
**Behaviour preserved:** Electron renderer fetches have no Origin header and are passed through by the `!origin` guard — identical to the previous `cors()` behaviour for this traffic. The integration tests in `server/tests/server.test.js` use `127.0.0.1` which the regex matches, confirming no test regression. The only new rejections are external origins that were never a legitimate caller — this is the intended security closure.
**Expected score impact:** security +0.5

## Fixes skipped
None — all three cluster fixes were applied in full.

## Dependencies added
None — all fixes used only code already present in the project (`cors` package was already a dependency; `logger` was already imported in both files).

## Next-iteration hook
The three highest remaining levers are: (1) missing CI pipeline (rank 1 — no `.github/workflows/`), (2) no coverage of the core pi-driver methods in tests, and (3) the SSE subscriber count is still unbounded per session.
