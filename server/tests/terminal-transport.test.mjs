import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { WebSocket } from 'ws';
import { TerminalManager } from '../lib/terminal/terminal-manager.js';
import {
  mountTerminalRoutes,
  attachTerminalWebsocket,
  parseStreamPath
} from '../lib/terminal/terminal-transport.js';

// FakeSpawn — same shape as the manager test; lets us drive output and exit
// from the transport tests without a real PTY.
function makeFakeSpawn() {
  const spawned = [];
  function spawn(input) {
    let dataListener = null;
    let exitListener = null;
    const proc = {
      pid: 4242,
      writeLog: [],
      adapter: 'fake',
      write(data) { proc.writeLog.push(data); },
      resize() {},
      kill() {},
      onData(cb) { dataListener = cb; return () => { dataListener = null; }; },
      onExit(cb) { exitListener = cb; return () => { exitListener = null; }; },
      emitData(chunk) { dataListener?.(chunk); },
      emitExit(info) { exitListener?.(info); }
    };
    spawned.push({ adapter: 'fake', process: proc, input });
    return spawned[spawned.length - 1];
  }
  spawn.spawned = spawned;
  spawn.last = () => spawned[spawned.length - 1];
  return spawn;
}

async function startTestServer(t, manager) {
  const app = express();
  app.use(express.json());
  mountTerminalRoutes(app, { manager });
  const server = http.createServer(app);
  attachTerminalWebsocket(server, { manager, logger: { warn: () => {} } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  return { server, port, baseUrl: `http://127.0.0.1:${port}`, wsUrl: `ws://127.0.0.1:${port}` };
}

async function withWorkspace(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'cowork-term-tx-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  });
  return dir;
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts
  });
  const body = res.headers.get('content-type')?.includes('application/json')
    ? await res.json()
    : null;
  return { status: res.status, body };
}

test('parseStreamPath extracts ids from the canonical path', () => {
  assert.deepEqual(parseStreamPath('/api/terminal/stream/ws-1/default'),
    { workspaceId: 'ws-1', terminalId: 'default' });
  assert.equal(parseStreamPath('/api/terminal/stream/ws-1'), null);
  assert.equal(parseStreamPath('/api/other'), null);
});

test('POST /api/terminal/sessions opens a session and returns history', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());
  const { baseUrl } = await startTestServer(t, manager);

  const res = await fetchJson(`${baseUrl}/api/terminal/sessions`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId: 'ws1' })
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.session.workspaceId, 'ws1');
  assert.equal(res.body.session.status, 'running');
  assert.equal(typeof res.body.history, 'string');
});

test('GET /api/terminal/sessions lists, optionally filtered by workspace', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());
  const { baseUrl } = await startTestServer(t, manager);

  await fetchJson(`${baseUrl}/api/terminal/sessions`, { method: 'POST', body: JSON.stringify({ workspaceId: 'ws1', terminalId: 'a' }) });
  await fetchJson(`${baseUrl}/api/terminal/sessions`, { method: 'POST', body: JSON.stringify({ workspaceId: 'ws2', terminalId: 'a' }) });

  const all = await fetchJson(`${baseUrl}/api/terminal/sessions`);
  assert.equal(all.body.sessions.length, 2);
  const filtered = await fetchJson(`${baseUrl}/api/terminal/sessions?workspaceId=ws1`);
  assert.equal(filtered.body.sessions.length, 1);
});

test('POST /api/terminal/sessions/:ws/:t/write forwards stdin to the process', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());
  const { baseUrl } = await startTestServer(t, manager);

  await fetchJson(`${baseUrl}/api/terminal/sessions`, { method: 'POST', body: JSON.stringify({ workspaceId: 'ws1' }) });
  await fetchJson(`${baseUrl}/api/terminal/sessions/ws1/default/write`, {
    method: 'POST',
    body: JSON.stringify({ data: 'echo hi\n' })
  });
  assert.deepEqual(spawn.last().process.writeLog, ['echo hi\n']);
});

test('DELETE /api/terminal/sessions/:ws/:t closes the session', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());
  const { baseUrl } = await startTestServer(t, manager);

  await fetchJson(`${baseUrl}/api/terminal/sessions`, { method: 'POST', body: JSON.stringify({ workspaceId: 'ws1' }) });
  const del = await fetchJson(`${baseUrl}/api/terminal/sessions/ws1/default`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal(manager.describe('ws1', 'default'), null);
});

test('GET /api/terminal/sessions/:ws/:t returns 404 for unknown sessions', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());
  const { baseUrl } = await startTestServer(t, manager);

  const res = await fetchJson(`${baseUrl}/api/terminal/sessions/nope/x`);
  assert.equal(res.status, 404);
});

test('WebSocket: streams stdout + accepts data + delivers exit then closes', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());
  const { baseUrl, wsUrl } = await startTestServer(t, manager);

  await fetchJson(`${baseUrl}/api/terminal/sessions`, {
    method: 'POST',
    body: JSON.stringify({ workspaceId: 'ws1' })
  });

  const ws = new WebSocket(`${wsUrl}/api/terminal/stream/ws1/default`);
  // Attach listeners up-front; node --test seems to race once(ws,'open')
  // when registered after construction, leaving the test hung.
  const messages = [];
  ws.on('message', (raw) => messages.push(JSON.parse(raw.toString('utf8'))));
  const closed = new Promise((resolve) => ws.once('close', () => resolve()));
  await new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  // First message must be the "attached" payload with the snapshot.
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(messages.some((m) => m.type === 'attached'), 'expected attached frame');

  // Send stdin → assert it reaches the fake PTY
  ws.send(JSON.stringify({ type: 'data', data: 'ls\n' }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(spawn.last().process.writeLog, ['ls\n']);

  // Drive stdout from the PTY → expect an "output" frame
  spawn.last().process.emitData('hello\r\n');
  await new Promise((resolve) => setTimeout(resolve, 30));
  const out = messages.find((m) => m.type === 'output');
  assert.ok(out);
  assert.equal(out.data, 'hello\r\n');

  // Drive exit → expect "exited" then a clean WS close
  spawn.last().process.emitExit({ exitCode: 0, signal: null });
  await closed;
  assert.ok(messages.some((m) => m.type === 'exited'));
});

test('WebSocket: refuses to upgrade when the session does not exist', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());
  const { wsUrl } = await startTestServer(t, manager);

  const ws = new WebSocket(`${wsUrl}/api/terminal/stream/missing/default`);
  const [code] = await once(ws, 'close');
  assert.equal(code, 1008);
});

test('WebSocket: ignores unknown message types and surfaces an error frame', async (t) => {
  const cwd = await withWorkspace(t);
  const spawn = makeFakeSpawn();
  const manager = new TerminalManager({ spawnFn: spawn, resolveCwd: () => cwd });
  t.after(() => manager.shutdownSync());
  const { baseUrl, wsUrl } = await startTestServer(t, manager);

  await fetchJson(`${baseUrl}/api/terminal/sessions`, {
    method: 'POST', body: JSON.stringify({ workspaceId: 'ws1' })
  });
  const ws = new WebSocket(`${wsUrl}/api/terminal/stream/ws1/default`);
  const messages = [];
  ws.on('message', (raw) => messages.push(JSON.parse(raw.toString('utf8'))));
  const closed = new Promise((resolve) => ws.once('close', () => resolve()));
  await new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });

  ws.send(JSON.stringify({ type: 'bogus' }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  ws.close(1000, 'bye');
  await closed;
  assert.ok(messages.some((m) => m.type === 'error' && /unknown message/.test(m.error)));
});
