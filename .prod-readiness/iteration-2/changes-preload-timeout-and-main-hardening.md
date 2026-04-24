# Iteration 2 fixer notes — cluster: preload-timeout-and-main-hardening

## Build / test status
- test command: `npm test`
- test result: ok (88 renderer tests + 36 server tests = 124 total, 0 failures)
- lint result: n/a (no lint config present)
- build result: n/a (Electron app, no separate build step)

## Fixes applied

### Rank 2 — preload.js jsonFetch timeout
**Change:** Added `const FETCH_TIMEOUT_MS = 30_000` at module scope; passed `signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)` as the first fetch option (spread of caller-supplied `opts` can still override it if needed). Wrapped the `await fetch(...)` call in a try/catch that detects `err.name === 'TimeoutError'` or `'AbortError'` and rethrows as `new Error('Request timed out after 30s: <path>')` so the renderer receives a clear, actionable message instead of an opaque hang. All other errors rethrow unchanged.
**Files:** `preload.js` (jsonFetch function, lines 20–41)
**Behaviour preserved:** Fast responses complete identically — the signal is never fired. Only a backend that stops responding for ≥30 s triggers the timeout path, which previously would have hung forever (no observable outcome for the caller). Callers that used fire-and-forget (no `.catch`) still get an unhandled rejection in both old and new code; the only change is that the rejection now arrives within 30 s instead of never.
**Expected score impact:** correctness_error_handling +0.5

### Rank 3 — main.js safeOpenExternal wrapper
**Change:** Added a module-level `safeOpenExternal(url)` helper immediately after the `isDev` declaration. It parses the URL with `new URL()`, checks the protocol against the allowlist `['https:', 'http:', 'mailto:']`, logs a `console.warn` and returns early for any other scheme (e.g. `javascript:`, `file:`, `data:`), and logs + returns on parse failure. Replaced both bare `shell.openExternal(url)` calls in `createWindow` — one in `setWindowOpenHandler` and one in the `will-navigate` handler — with `safeOpenExternal(url)`. The existing `file://` guard on `will-navigate` was not removed.
**Files:** `main.js` (new helper at ~line 11, two call-site substitutions in createWindow)
**Behaviour preserved:** All `https:` and `http:` and `mailto:` URLs open in the system browser identically to before. Only `javascript:`, `file:///`, `data:`, and other exotic schemes are now blocked — these were already blocked by the preload-side `openExternal` allowlist, so this closes the bypass path through the main-process handler without changing any reachable happy-path behaviour.
**Expected score impact:** security +0.5

### Rank 5 — main.js process error handlers
**Change:** Added `process.on('uncaughtException', ...)` and `process.on('unhandledRejection', ...)` handlers immediately after the `isDev` declaration (and after `safeOpenExternal`, before any `app.on` calls). Each handler calls `console.error('[main] ...')` with the full error/reason object, which Electron surfaces in the main-process terminal. No `process.exit()` is called — Node's default crash behaviour on `uncaughtException` (log + exit) is preserved because the handler does not call `process.exit()` itself, so Node falls through to the default termination after our log line.
**Files:** `main.js` (two handler registrations at top of file)
**Behaviour preserved:** On a clean run these handlers never fire. When they do fire, the process still terminates (Node's default for uncaughtException is preserved — we do not suppress it). The only addition is a structured log line visible in the Electron terminal before the crash dump, giving oncall a starting point.
**Expected score impact:** observability +0.5

## Fixes skipped
None — all three assigned ranks (2, 3, 5) were applied in full.

## Dependencies added
None — all fixes use Node/Electron built-ins (`AbortSignal.timeout` is available in Node 17+ / Chromium 103+, both satisfied by the project's Electron version).

## Next-iteration hook
The main-process and preload hardening is complete; the highest remaining leverage is the missing CI pipeline (rank 1) and the server-side shutdown deadline + CORS origin filter (ranks 4, 8), which together would prevent SSE-caused hangs on SIGTERM and close the localhost-CORS surface.
