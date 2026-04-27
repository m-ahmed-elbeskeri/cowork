#!/usr/bin/env node
// End-to-end smoke test for the Office add-in bridge — pretends to be a
// sideloaded add-in connecting from inside PowerPoint/Word, exercises the
// full register -> session_ready -> appears in /api/office/connections ->
// disconnect -> drops from connections lifecycle. Does NOT send a real
// `prompt` (that would invoke the Claude agent and need an API key).
//
// Run against a backend that's already up on $COWORK_SERVER_URL or
// localhost:3001:
//
//   node scripts/smoketest-office-bridge.mjs
//   COWORK_SERVER_URL=http://localhost:4002 node scripts/smoketest-office-bridge.mjs
//
// Exit code 0 on full pass, 1 on first failure with a clear message.

// Node 22+ ships a built-in global `WebSocket` — same surface as the
// browser API. We use it instead of importing `ws` so this script runs
// without depending on server/node_modules.
import { randomUUID } from 'node:crypto';

const SERVER = (process.env.COWORK_SERVER_URL || 'http://localhost:3001').replace(/\/+$/, '');
const HTTP   = SERVER;
const WS_URL = SERVER.replace(/^http/, 'ws') + '/api/office/socket';

let stepNum = 0;
function step(label) {
  stepNum += 1;
  process.stdout.write(`[${stepNum}] ${label} ... `);
}
function ok(extra)  { console.log(`ok${extra ? ` (${extra})` : ''}`); }
function fail(why)  { console.log(`FAIL\n    ${why}`); process.exit(1); }

async function http(path, expectedJson = false) {
  const res = await fetch(`${HTTP}${path}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
  return expectedJson ? res.json() : res.text();
}

async function main() {
  // ─── HTTP layer ────────────────────────────────────────────────────

  step('HTTP: GET /office-addin/manifest.xml is a valid OfficeApp manifest');
  const manifest = await http('/office-addin/manifest.xml');
  if (!/<OfficeApp[\s>]/.test(manifest))     fail('manifest body does not contain <OfficeApp>');
  if (!/<Host Name="Document"/.test(manifest))     fail('manifest missing Word (Document) host');
  if (!/<Host Name="Presentation"/.test(manifest)) fail('manifest missing PowerPoint host');
  ok(`${manifest.length} bytes`);

  step('HTTP: GET /office-addin/taskpane.html serves the task-pane shell');
  const html = await http('/office-addin/taskpane.html');
  if (!html.includes('cowork-body'))         fail('taskpane.html missing cowork-body class');
  if (!html.includes('appsforoffice.microsoft.com')) fail('taskpane.html missing Office.js CDN script');
  ok();

  step('HTTP: GET /office-addin/taskpane.js loads as an ES module');
  const jsResp = await fetch(`${HTTP}/office-addin/taskpane.js`);
  if (!jsResp.ok) fail(`HTTP ${jsResp.status}`);
  const ct = jsResp.headers.get('content-type') || '';
  if (!ct.includes('javascript')) fail(`wrong content-type: ${ct}`);
  ok(ct);

  step('HTTP: each icon is a real PNG');
  for (const sz of [16, 32, 80]) {
    const r = await fetch(`${HTTP}/office-addin/assets/icon-${sz}.png`);
    if (!r.ok) fail(`icon-${sz}: HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      fail(`icon-${sz} signature is not PNG: ${buf.slice(0, 4).toString('hex')}`);
    }
  }
  ok('all 3 valid');

  step('HTTP: GET /office-addin renders the status page');
  const statusPage = await http('/office-addin');
  if (!/Cowork Office add-in/.test(statusPage)) fail('status page missing title');
  ok();

  step('HTTP: GET /api/office/connections starts empty');
  const before = await http('/api/office/connections', true);
  if (!Array.isArray(before.connections)) fail('connections must be an array');
  if (before.connections.length !== 0)    fail(`expected 0 connections, got ${before.connections.length}`);
  ok();

  step('HTTP: bad path under /office-addin/ is 404, not a 500 or traversal');
  const bad = await fetch(`${HTTP}/office-addin/nope.html`);
  if (bad.status !== 404) fail(`expected 404, got ${bad.status}`);
  const bad2 = await fetch(`${HTTP}/office-addin/../server.js`);
  if (bad2.status !== 400 && bad2.status !== 404) fail(`traversal attempt should 400/404, got ${bad2.status}`);
  ok();

  // ─── WebSocket: full add-in handshake ──────────────────────────────

  step('WS: open + register + session_ready handshake');
  const clientId = randomUUID();
  const ws = new WebSocket(WS_URL);
  const inbox = [];
  await new Promise((resolve, reject) => {
    let resolved = false;
    const timer = setTimeout(() => { if (!resolved) reject(new Error('WS open timeout (5 s)')); }, 5000);
    ws.addEventListener('open',  () => { clearTimeout(timer); resolved = true; resolve(); }, { once: true });
    ws.addEventListener('error', (ev) => reject(new Error(ev.message || 'WS error')), { once: true });
  });
  ws.addEventListener('message', (ev) => {
    try {
      // Browser WebSocket message data is a string (or Blob). Our server
      // sends JSON strings, so this is the easy path.
      const raw = typeof ev.data === 'string' ? ev.data : '';
      if (raw) inbox.push(JSON.parse(raw));
    } catch { /* ignore non-json */ }
  });

  ws.send(JSON.stringify({
    type: 'register', clientId, host: 'PowerPoint', filename: 'smoketest.pptx'
  }));
  const ready = await waitFor(() => inbox.find((m) => m.type === 'session_ready'), 8000, 'session_ready');
  if (ready.host !== 'PowerPoint') fail(`session_ready.host = ${ready.host}, expected PowerPoint`);
  if (typeof ready.sessionId !== 'string' || !ready.sessionId) fail('session_ready missing sessionId');
  ok(`sessionId=${ready.sessionId.slice(0, 8)}…`);

  step('HTTP: /api/office/connections now lists this add-in');
  // The bridge attaches synchronously inside the register handler, so a
  // single poll after session_ready is sufficient.
  const after = await http('/api/office/connections', true);
  const me = after.connections.find((c) => c.clientId === clientId);
  if (!me) fail(`our clientId not found in connections: ${JSON.stringify(after.connections)}`);
  if (me.host !== 'PowerPoint') fail(`connection.host = ${me.host}`);
  if (me.filename !== 'smoketest.pptx') fail(`connection.filename = ${me.filename}`);
  if (me.sessionId !== ready.sessionId) fail('connection.sessionId mismatch');
  ok();

  step('WS: server respects pong from add-in (no disconnect within 1.5s)');
  ws.send(JSON.stringify({ type: 'pong' }));
  await new Promise((r) => setTimeout(r, 1500));
  if (ws.readyState !== WebSocket.OPEN) fail(`socket closed unexpectedly: readyState=${ws.readyState}`);
  ok();

  step('WS: protocol violation gets an `error` envelope, no disconnect');
  ws.send(JSON.stringify({ type: 'register', clientId: '', host: 'Mars', filename: 0 }));
  const err = await waitFor(() => inbox.find((m) => m.type === 'error'), 2000, 'error envelope');
  if (!/protocol violation/.test(err.message)) fail(`unexpected error.message: ${err.message}`);
  if (ws.readyState !== WebSocket.OPEN) fail('socket dropped after protocol violation');
  ok(err.message);

  step('WS: close + connection drops from /api/office/connections');
  await new Promise((resolve) => {
    ws.addEventListener('close', () => resolve(), { once: true });
    ws.close(1000, 'smoketest done');
  });
  // Give the server a tick to finish its `close` handler.
  await new Promise((r) => setTimeout(r, 200));
  const final = await http('/api/office/connections', true);
  const stillThere = final.connections.find((c) => c.clientId === clientId);
  if (stillThere) fail(`connection lingered after close: ${JSON.stringify(stillThere)}`);
  ok();

  console.log('\n  ALL CHECKS PASSED — Office bridge is wired correctly.');
  process.exit(0);
}

async function waitFor(predicate, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = predicate();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  fail(`timed out waiting for ${label} (${timeoutMs} ms)`);
}

main().catch((err) => {
  console.log('FAIL');
  console.error(`    unexpected: ${err.stack || err.message || err}`);
  process.exit(1);
});
