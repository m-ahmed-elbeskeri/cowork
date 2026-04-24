# Iteration 1 fixer notes — cluster: server-hardening

## Build / test status
- test command: `npm test`
- test result: ok (119/119 — 88 renderer + 31 server)
- lint result: n/a (no lint script/config)
- build result: n/a

## Fixes applied

### Rank 1 — missing `listAgents` import in pi-driver.js
**Change:** Added `listAgents` to the import from `./agent-registry.js` at line 17. Closes the latent ReferenceError in `listAgentTypes()` on `GET /api/agent-types`.
**Files:** server/pi-driver.js
**Behaviour preserved:** Purely additive import. The previously-broken code path (ReferenceError) now resolves; no other call sites change.
**Expected score impact:** correctness +0.5, code-quality +0.3

### Rank 5 — fetch timeout on /explain
**Change:** Wrapped the Anthropic fetch with `AbortSignal.timeout(10_000)` (named constant `EXPLAIN_TIMEOUT_MS`), added catch for AbortError/TimeoutError returning HTTP 504 `{ error: 'upstream_timeout' }`.
**Files:** server/server.js (~line 225)
**Behaviour preserved:** Happy path identical — valid <10s responses return the same `{ explanation }` shape. Only new outcome is a 504 on hangs that previously held the request open forever.
**Expected score impact:** correctness +0.4

### Rank 6 — try/catch on DELETE handlers
**Change:** Wrapped both `DELETE /api/workspaces/:id` and `DELETE /api/sessions/:id` in try/catch returning 500 + `{ error: err.message }` on failure. Matches the pattern used elsewhere in the file.
**Files:** server/server.js (lines ~85, ~300)
**Behaviour preserved:** Success path unchanged (still `{ success: true/ok }`). Only new behaviour is that driver errors become structured 500s instead of unhandled async rejections.
**Expected score impact:** correctness +0.3

### Rank 7 — SIGTERM handler
**Change:** Extracted shutdown into `async function gracefulShutdown(signal)` and bound both `SIGINT` and `SIGTERM` to it. Signal name is logged on entry.
**Files:** server/server.js (~line 481)
**Behaviour preserved:** SIGINT shutdown flow is identical (server.close → exit 0). SIGTERM now gets the same treatment instead of killing the process abruptly.
**Expected score impact:** operational +0.5

### Rank 8 — .env.example completeness
**Change:** Added documented entries for `ANTHROPIC_API_KEY` (required for /explain + auto-title/suggestions), `PORT` (default 3001), `COWORK_SERVER_LABEL` (optional display name), `COWORK_MAX_SUBAGENT_DEPTH` (default 3), and `NODE_ENV`. Each has an inline comment explaining its role.
**Files:** .env.example
**Behaviour preserved:** Documentation only — no runtime change.
**Expected score impact:** operational +0.5, security +0.2

### Rank 9 — structured logging
**Change:** Added zero-dependency `server/logger.js` exporting `{ debug, info, warn, error }` that emit JSON lines `{ level, ts, msg, ...ctx }` to stderr. Errors are normalized (name/message/stack) so stack traces survive `JSON.stringify`. Level filtered by `LOG_LEVEL` env (default `info`).

Replaced 8 callsites:
- server.js: `[sessions] create failed` (now includes `workspaceId`), `[sessions] send failed` (now includes `sessionId`), `Server error` (now `server.error`).
- pi-driver.js: settings_load_failed (with `path`), catalog_load_failed (with `path`), synthetic_listener_error (with `sessionId`), listener_error (with `sessionId`), auto_title_failed (with `sessionId`), suggestions_failed (with `sessionId`).

Every callsite that had `sessionId` in scope now passes it as context.
**Files:** server/logger.js (new), server/server.js, server/pi-driver.js
**Behaviour preserved:** Log call sites unchanged in number and trigger condition. Output format changes from free-form strings on stdout (console.error also goes to stderr, so destination is identical) to JSON on stderr. Lifecycle banners (`✓ Backend on …`) kept as `console.log` on stdout so operators still see boot lines unmangled. Critique explicitly asked for structured logs, so the format change is on-plan.
**Expected score impact:** observability +1.5

### Rank 10 — /api/health readiness
**Change:** Replaced hard-coded `{ status: 'ok' }` with a real readiness probe:
- Wraps `driver.modelRegistry.refresh() + getAll()` in try/catch → `checks.modelRegistry = 'ok'|'error'`.
- Enumerates `driver.listProvidersWithAuth()` → `checks.providers = [{ provider, authed, models }]`.
- Computes `fatalUnready = !modelRegistryOk`, `degraded = !fatalUnready && no provider authed`.
- Returns HTTP 503 only when fatally unready; 200 otherwise (including `degraded`).
- `status` is `'ok'` on happy path (backwards-compat), `'degraded'` when no provider authed, `'error'` on fatal.
- Adds `healthy: boolean` field.
**Files:** server/server.js (~line 422)
**Behaviour preserved:** Happy path still returns HTTP 200 with `status: 'ok'` — existing callers asserting `status === 'ok'` continue to work. New fields (`healthy`, `checks`) are additive. Degraded case (200 + `status: 'degraded'`) is new but only surfaces when no provider has auth — a state existing clients never encountered usefully anyway.
**Expected score impact:** observability +0.8

## Fixes skipped
None — all seven assigned ranks applied.

## Dependencies added
None. Chose the zero-dep in-repo `server/logger.js` over `pino` to keep the dependency tree lean.

## Logging format change — operator note
`console.error`/`console.warn` previously emitted free-form strings to stderr; those same sites now emit one-line JSON objects on stderr. Boot banners on stdout are unchanged. No test asserts stderr format, so the suite stays green.

## Next-iteration hook
Observability now has structured logs + a real health check; the biggest remaining lever is renderer-side (marked sanitization / CSP — cluster `security-xss-csp`) and the untested HTTP route layer (`testing-server-integration`, rank 11).
