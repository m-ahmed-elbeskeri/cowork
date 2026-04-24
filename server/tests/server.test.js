/**
 * Integration tests for the Express server layer (server.js).
 *
 * Strategy:
 *  - Import `createApp` from server.js (pure route-wiring, no side effects).
 *  - Instantiate a real `PiDriver` pointed at a temp directory so tests do not
 *    touch the user's real ~/.cowork or agentDir data.
 *  - Start the server on port :0 (OS-assigned ephemeral port) and derive the
 *    base URL from `server.address().port`.
 *  - All five routes required by rank-11 are covered:
 *      1. GET  /api/health                         — shape assertion
 *      2. POST /api/workspaces                     — create, assert 200 + shape
 *      3. GET  /api/sessions                       — list sessions
 *      4. POST /api/sessions/:id/message (error)   — invalid id → 4xx + error body
 *      5. DELETE /api/workspaces/:id               — success path
 *  - server.close() is called in after() to prevent process leaks.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.js';
import { PiDriver } from '../pi-driver.js';

// ─── test-scoped server lifecycle ────────────────────────────────────────────

let baseUrl;
let httpServer;
let tmpDir;
let driver; // exposed at module scope so new tests can inject sessions directly

// Spin up one server instance for the entire file — PiDriver is initialised
// once against a throw-away temp directory.
test.before(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'cowork-test-'));

  driver = new PiDriver({
    agentDir:     join(tmpDir, 'agent'),
    catalogPath:  join(tmpDir, 'catalog.json'),
    projectsRoot: join(tmpDir, 'projects'),
    chatsRoot:    join(tmpDir, 'chats'),
  });

  await driver.initialize();

  const app = createApp(driver);

  await new Promise((resolve, reject) => {
    httpServer = app.listen(0, '127.0.0.1', (err) => {
      if (err) return reject(err);
      resolve();
    });
    httpServer.once('error', reject);
  });

  const { port } = httpServer.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  await new Promise((resolve) => httpServer.close(resolve));
  await rm(tmpDir, { recursive: true, force: true });
});

// ─── helper ──────────────────────────────────────────────────────────────────

async function api(method, path, body) {
  const opts = {
    method,
    headers: { 'Content-Type': 'application/json' },
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  return fetch(`${baseUrl}${path}`, opts);
}

// ─── 1. GET /api/health ──────────────────────────────────────────────────────

test('GET /api/health returns status, healthy, and checks fields', async () => {
  const res = await api('GET', '/api/health');

  // HTTP status is always 200 or 503 — both are valid (503 means model registry
  // failed to load in the temp dir, which is expected without real auth).
  assert.ok(
    res.status === 200 || res.status === 503,
    `unexpected HTTP status: ${res.status}`,
  );

  const body = await res.json();

  // Shape assertions: fixer D added these fields per rank-10 fix.
  assert.ok('status' in body,  'body must have .status');
  assert.ok('healthy' in body, 'body must have .healthy');
  assert.ok('checks' in body,  'body must have .checks');
  assert.ok(
    body.status === 'ok' || body.status === 'degraded' || body.status === 'error',
    `unexpected status value: ${body.status}`,
  );
  assert.equal(typeof body.healthy, 'boolean', '.healthy must be boolean');
  assert.ok(Array.isArray(body.checks.providers), '.checks.providers must be array');
});

// ─── 2. POST /api/workspaces ─────────────────────────────────────────────────

test('POST /api/workspaces creates a workspace and returns expected shape', async () => {
  const res = await api('POST', '/api/workspaces', { title: 'Test Workspace' });
  assert.equal(res.status, 200, `expected 200, got ${res.status}`);

  const ws = await res.json();

  assert.ok(typeof ws.id === 'string' && ws.id.length > 0, 'workspace must have .id');
  assert.ok(typeof ws.path === 'string', 'workspace must have .path');
  assert.ok(typeof ws.title === 'string', 'workspace must have .title');
  assert.equal(ws.title, 'Test Workspace');
  assert.ok(typeof ws.createdAt === 'string', 'workspace must have .createdAt');
});

// ─── 3. GET /api/sessions ────────────────────────────────────────────────────

test('GET /api/sessions returns a sessions array', async () => {
  const res = await api('GET', '/api/sessions');
  assert.equal(res.status, 200, `expected 200, got ${res.status}`);

  const body = await res.json();
  assert.ok('sessions' in body, 'body must have .sessions key');
  assert.ok(Array.isArray(body.sessions), '.sessions must be an array');
});

// ─── 4. POST /api/sessions/:id/message — error path (invalid session id) ────

test('POST /api/sessions/:id/message with unknown id returns 4xx and error body', async () => {
  const fakeId = 'nonexistent-session-id-00000000';
  const res = await api('POST', `/api/sessions/${fakeId}/message`, {
    text: 'hello',
  });

  assert.ok(
    res.status >= 400 && res.status < 500,
    `expected a 4xx status, got ${res.status}`,
  );

  const body = await res.json();
  assert.ok('error' in body, 'error response must have .error field');
  assert.ok(typeof body.error === 'string' && body.error.length > 0, '.error must be a non-empty string');
});

// ─── 5. DELETE /api/workspaces/:id ──────────────────────────────────────────

test('DELETE /api/workspaces/:id removes an existing workspace successfully', async () => {
  // First create a workspace to delete.
  const createRes = await api('POST', '/api/workspaces', { title: 'Workspace to Delete' });
  assert.equal(createRes.status, 200);
  const ws = await createRes.json();

  const delRes = await api('DELETE', `/api/workspaces/${ws.id}`);
  assert.equal(delRes.status, 200, `expected 200 on delete, got ${delRes.status}`);

  const body = await delRes.json();
  assert.ok('success' in body, 'delete response must have .success field');
  assert.equal(body.success, true, '.success must be true');

  // Confirm the workspace no longer appears in the list.
  const listRes = await api('GET', '/api/workspaces');
  const { workspaces } = await listRes.json();
  const still = workspaces.find(w => w.id === ws.id);
  assert.equal(still, undefined, 'deleted workspace must not appear in list');
});

// ─── 6. PATCH /api/sessions/:id with empty title → 400 ──────────────────────
// server.js:131-142 validates: if (!title || typeof title !== 'string') throw 'title is required'
// An empty string ("") is falsy, so it IS rejected — the server has validation here.

test('PATCH /api/sessions/:id with empty title returns 400 and error body', async () => {
  // Use a real-but-unknown session id. The title-validation branch in server.js
  // fires BEFORE any session lookup, so this exercises the validation path
  // regardless of whether the session exists.
  const fakeId = 'nonexistent-session-for-patch-test';

  const res = await api('PATCH', `/api/sessions/${fakeId}`, { title: '' });

  // Current server behaviour: empty title → 400 with { error: 'title is required' }
  assert.equal(res.status, 400, `expected 400 for empty title, got ${res.status}`);

  const body = await res.json();
  assert.ok('error' in body, 'response body must have .error field');
  assert.ok(typeof body.error === 'string' && body.error.length > 0, '.error must be a non-empty string');
});

// ─── 7. GET /api/sessions/:id with unknown id → 404 ─────────────────────────
// server.js:126-129: driver.getSession throws 'Unknown session: <id>'
// which is caught and re-emitted as 404 + { error: ... }.

test('GET /api/sessions/:id with unknown id returns 404 and error body', async () => {
  const res = await api('GET', '/api/sessions/does-not-exist-xyz');

  // Current server behaviour: unknown session → 404
  assert.equal(res.status, 404, `expected 404 for unknown session, got ${res.status}`);

  const body = await res.json();
  assert.ok('error' in body, 'response body must have .error field');
  assert.ok(typeof body.error === 'string' && body.error.length > 0, '.error must be a non-empty string');
});

// ─── 9. GET /api/sessions/:id/events — SSE connected event ─────────────────
// server.js:353 — immediately after flushHeaders(), the handler writes:
//   data: {"type":"connected","sessionId":"<id>"}\n\n
// before subscribing to the driver. This test opens a raw fetch, reads the
// first SSE frame from the ReadableStream, and asserts that frame contains
// the expected type and sessionId fields.
//
// Stub session needs: history (for replay), plus the minimal fields that
// getSessionRecord requires. subscribe() iterates record.history, so an
// empty array is correct for a fresh stub (no replay events expected).

test('GET /api/sessions/:id/events delivers initial connected SSE event', async () => {
  const { randomUUID } = await import('node:crypto');
  const stubSessionId = randomUUID();

  // Inject minimal stub into driver.sessions. subscribe() needs record.history
  // for the replay loop; everything else in the stub record is not accessed
  // before the first event frame is written.
  driver.sessions.set(stubSessionId, {
    sessionId: stubSessionId,
    workspaceId: null,
    title: 'stub session for SSE test',
    history: [],
    pendingApprovals: new Map(),
    pendingUserInputs: new Map(),
    unsubscribe: null,
    session: {
      abort:   async () => {},
      dispose: ()      => {},
    },
  });

  const ac = new AbortController();
  let unsub;

  try {
    const res = await fetch(`${baseUrl}/api/sessions/${stubSessionId}/events`, {
      signal: ac.signal,
      headers: { Accept: 'text/event-stream' },
    });

    assert.equal(res.status, 200, `expected 200 from SSE endpoint, got ${res.status}`);
    assert.ok(
      res.headers.get('content-type')?.startsWith('text/event-stream'),
      'Content-Type must be text/event-stream',
    );

    // Read bytes until we accumulate a complete SSE frame (terminated by "\n\n").
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let firstFrame = null;

    while (firstFrame === null) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const idx = buffer.indexOf('\n\n');
      if (idx !== -1) {
        firstFrame = buffer.slice(0, idx);
        break;
      }
    }

    // Abort here — we have what we need; prevents the reader from hanging.
    ac.abort();
    reader.cancel().catch(() => {});

    assert.ok(firstFrame !== null, 'must receive at least one complete SSE frame');

    // SSE frame format: "data: <json>\n" — strip the "data: " prefix.
    assert.ok(firstFrame.startsWith('data: '), `first frame must start with "data: ", got: ${firstFrame}`);
    const payload = JSON.parse(firstFrame.slice('data: '.length));

    assert.equal(payload.type, 'connected', `first event type must be "connected", got: ${payload.type}`);
    assert.equal(payload.sessionId, stubSessionId, 'first event sessionId must match the requested session');
  } finally {
    // Ensure abort is called even on assertion failure.
    if (!ac.signal.aborted) ac.abort();
    // Clean up the stub so it doesn't affect other tests.
    driver.sessions.delete(stubSessionId);
    driver.sessionListeners?.delete(stubSessionId);
  }
});

// ─── 10. CORS rejection for disallowed Origin ────────────────────────────────
// server.js:23-36 — the CORS middleware allowlist accepts only:
//   - no Origin (Electron file:// context)
//   - origin === 'null'
//   - http://localhost[:<port>]
//   - http://127.0.0.1[:<port>]
// For any other origin, it calls cb(new Error('CORS: origin not allowed')),
// which makes the cors package call next(err). Express's default error handler
// returns a 500 with no Access-Control-Allow-Origin header.
//
// Assertions:
//   (a) GET /api/health with Origin: https://evil.example.com → no ACAO header
//       (CORS rejection, status 500).
//   (b) GET /api/health with a legitimate Origin: http://localhost:1234 still
//       returns 200 (allowlist passes legitimate traffic).

test('CORS rejects disallowed Origin and allows localhost', async () => {
  // (a) Disallowed origin — expect CORS rejection.
  const evilRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'https://evil.example.com' },
  });

  // The cors middleware calls next(err) → Express default error handler → 500.
  // Critically, no Access-Control-Allow-Origin header is set on a rejected request.
  const acaoEvil = evilRes.headers.get('access-control-allow-origin');
  assert.ok(
    acaoEvil === null || acaoEvil === undefined,
    `disallowed origin must NOT receive Access-Control-Allow-Origin, got: ${acaoEvil}`,
  );
  // Status is 500 (Express default error handler for CORS rejection).
  assert.equal(
    evilRes.status,
    500,
    `expected 500 for disallowed CORS origin, got ${evilRes.status}`,
  );

  // (b) Legitimate origin (localhost) must still work.
  const goodRes = await fetch(`${baseUrl}/api/health`, {
    headers: { Origin: 'http://localhost:1234' },
  });
  assert.ok(
    goodRes.status === 200 || goodRes.status === 503,
    `expected 200 or 503 for localhost origin, got ${goodRes.status}`,
  );
  const acaoGood = goodRes.headers.get('access-control-allow-origin');
  assert.ok(
    acaoGood !== null && acaoGood !== undefined,
    'legitimate localhost origin must receive Access-Control-Allow-Origin header',
  );
});

// ─── 8. DELETE /api/sessions/:id success path ───────────────────────────────
// server.js:316-323: calls driver.closeSession(id) and returns { success: true }.
// driver.closeSession silently no-ops when the session is not found (returns undefined),
// so the HTTP response is always 200 + { success: true } on both known and unknown ids.
//
// Strategy: inject a minimal stub session record directly into driver.sessions so
// the test does not require real SDK auth. closeSession's abort/dispose calls are
// each wrapped in try/catch, so stub methods that throw are harmless.

test('DELETE /api/sessions/:id returns 200 and success:true, session no longer listed', async () => {
  const { randomUUID } = await import('node:crypto');
  const stubSessionId = randomUUID();

  // Inject a minimal record into the live driver's sessions map.
  // closeSession reads: r.pendingApprovals, r.pendingUserInputs, r.session.abort,
  // r.unsubscribe, r.session.dispose — all wrapped in try/catch.
  driver.sessions.set(stubSessionId, {
    sessionId: stubSessionId,
    workspaceId: null,
    title: 'stub session for delete test',
    pendingApprovals: new Map(),
    pendingUserInputs: new Map(),
    unsubscribe: null,
    session: {
      abort:   async () => { /* stub — closeSession wraps this in try/catch */ },
      dispose: ()      => { /* stub — closeSession wraps this in try/catch */ },
    },
  });

  // Confirm it appears in the sessions map before deletion.
  assert.ok(driver.sessions.has(stubSessionId), 'stub session must be in the map before DELETE');

  const delRes = await api('DELETE', `/api/sessions/${stubSessionId}`);
  assert.equal(delRes.status, 200, `expected 200 on DELETE /api/sessions/:id, got ${delRes.status}`);

  const body = await delRes.json();
  assert.ok('success' in body, 'delete response must have .success field');
  assert.equal(body.success, true, '.success must be true');

  // Verify the session is gone — GET /api/sessions/:id must now return 404.
  const getRes = await api('GET', `/api/sessions/${stubSessionId}`);
  assert.equal(getRes.status, 404, 'session must be gone after DELETE (GET should 404)');
});
