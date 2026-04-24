# Iteration 3 fixer notes — cluster: server-comprehensive

## Build / test status
- test command: `npm test`
- test result: ok (127/127 — 88 renderer + 39 server)
- lint result: n/a (no lint config)
- build result: n/a (no build step)

## Fixes applied

### Rank 3 — SSE subscriber cap (pi-driver.js + server.js)
**Change:** Added `MAX_SSE_SUBSCRIBERS = 20` constant at module top of pi-driver.js. In `subscribe()`, guard before `set.add(listener)` throws if `set.size >= 20`. In server.js SSE catch block, regex-tests `err.message` for `'Too many SSE subscribers'` and returns 503 (all other errors keep existing 404 path).
**Files:** `server/pi-driver.js` (constant + guard in subscribe), `server/server.js` (503 branch in SSE catch)
**Behaviour preserved:** Only the pathological >20-subscribers case gets a new error/503. Any session with ≤19 subscribers behaves identically to before. The existing 404 fallback is preserved for all other subscribe failures.
**Expected score impact:** performance_scalability +0.5

### Rank 4 — SSE lifecycle logging (server.js)
**Change:** Added `logger.info({ sessionId }, 'sse.subscribed')` after `unsub` is assigned; `logger.info({ sessionId }, 'sse.client_disconnected')` before `unsub?.()` in the `req.on('close')` handler; `logger.error({ err, sessionId }, 'sse.setup_failed')` at the top of the outer catch block.
**Files:** `server/server.js`
**Behaviour preserved:** Pure logging additions — no response shape or control-flow changes on any path.
**Expected score impact:** observability +0.4

### Rank 5 — closeSession success log (pi-driver.js)
**Change:** Added `logger.info({ sessionId }, 'session.closed')` at the end of `closeSession()`, after `this.sessionListeners.delete(sessionId)`.
**Files:** `server/pi-driver.js`
**Behaviour preserved:** One log line added after all mutations complete. No control-flow change.
**Expected score impact:** observability +0.2

### Rank 6 — closeSession cleanup catches (pi-driver.js)
**Change:** Replaced two bare `catch {}` blocks in `closeSession()` with `catch (err) { logger.warn({ err, sessionId }, 'session.unsubscribe_failed'); }` and `catch (err) { logger.warn({ err, sessionId }, 'session.dispose_failed'); }` respectively. Errors are still swallowed (cleanup path — rethrowing would break the rest of closeSession), but now observable.
**Files:** `server/pi-driver.js`
**Behaviour preserved:** Both cleanup errors continue to be swallowed as before; only a warn log is added. The function does not throw on cleanup failure.
**Expected score impact:** correctness_error_handling +0.2, observability +0.1

### Rank 7 — searchSessions result cap (pi-driver.js)
**Change:** Chained `.slice(0, 50)` after the `.filter(Boolean)` at the end of `searchSessions()`.
**Files:** `server/pi-driver.js`
**Behaviour preserved:** Any query returning ≤50 matches is bit-identical. The cap only triggers at >50 matches — an unreachable case for current desktop usage. Result shape is unchanged.
**Expected score impact:** performance_scalability +0.3

### Rank 9 — /explain per-session rate limit (server.js)
**Change:** Added `EXPLAIN_RATE_LIMIT = { windowMs: 60_000, maxCalls: 10 }` and `explainRateMap = new Map()` at app scope (after `express.json` middleware). At the top of the `/explain` handler, rate-limit logic checks the per-session window and returns 429 with a `Retry-After` header when the limit is exceeded; otherwise increments the counter. Legitimate usage (≤10 calls/session/60 s) is completely unaffected.
**Files:** `server/server.js`
**Behaviour preserved:** All requests within the 10-per-minute budget proceed identically. The 429 is new behaviour only for pathological tight-loop callers that were already going to exhaust the Anthropic quota.
**Expected score impact:** security +0.3

### Rank 11 — parent listener fan-out catch (pi-driver.js)
**Change:** In `#handleSessionEvent`, replaced bare `catch {}` in the parent-listener fan-out loop with `catch (err) { logger.warn({ err, sessionId: record.parentSessionId }, 'sse.parent_listener_throw'); }`. Error is still swallowed (other listeners must continue), but now visible.
**Files:** `server/pi-driver.js`
**Behaviour preserved:** A throwing listener still does not prevent subsequent listeners from being called. Only a warn log is added.
**Expected score impact:** code_quality_maintainability +0.1, observability +0.1

### Rank 12 — writeWorkspaceFile null-byte guard (pi-driver.js)
**Change:** Added at the top of `writeWorkspaceFile`, before `resolve()`: `if (typeof relativePath !== 'string' || relativePath.includes('\0')) throw new Error('Invalid relativePath: null bytes not allowed');`.
**Files:** `server/pi-driver.js`
**Behaviour preserved:** Any valid string path without null bytes proceeds identically. Null-byte inputs previously caused undefined behaviour (silent path stripping or ENOENT depending on Node version); they now get a clear 400 from the route handler's existing catch.
**Expected score impact:** security +0.1

## Fixes skipped
None in this cluster. All 8 assigned ranks were applied.

## Dependencies added
None. All fixes use stdlib/existing logger only.

## Next-iteration hook
The remaining high-leverage gaps are the empty SSE/CORS test coverage (ranks 1 and 2, owned by the sse-tests-and-cors-test cluster) — those tests would lock in the subscriber-cap and CORS-allowlist fixes and raise the testing score from 6.5.
