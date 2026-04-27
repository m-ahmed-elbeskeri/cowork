// Wire-protocol tests for the browser transport. We don't boot a real
// HTTP server or WebSocket — instead we mount the routes against a fake
// manager and drive them through Express's internal handler API. The
// goal is to lock in the field-name contract and the routing table, not
// to exercise socket internals.

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { mountBrowserRoutes } from '../lib/browser/browser-transport.js';

function fakeManager(overrides = {}) {
  const calls = [];
  const stub = (name) => async (...args) => {
    calls.push({ name, args });
    return overrides[name] ? overrides[name](...args) : { ok: true, name };
  };
  const m = {
    open: stub('open'),
    close: stub('close'),
    resize: stub('resize'),
    clearProfile: stub('clearProfile'),
    navigate: stub('navigate'),
    newTab: stub('newTab'),
    switchTab: stub('switchTab'),
    closeTab: stub('closeTab'),
    list: () => overrides.list ? overrides.list() : [],
    describe: (id) => overrides.describe ? overrides.describe(id) : null,
    detectInstalled: () => overrides.detectInstalled ? overrides.detectInstalled() : null,
    on: () => m,
    off: () => m
  };
  return { m, calls };
}

async function makeServer(manager) {
  const app = express();
  app.use(express.json());
  mountBrowserRoutes(app, { manager });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts
  });
  let body = null;
  try { body = await res.json(); } catch { /* may be empty */ }
  return { status: res.status, body };
}

// ─── HTTP routes ──────────────────────────────────────────────────────────

test('GET /api/browser/installed returns the manager probe', async () => {
  const { m } = fakeManager({
    detectInstalled: () => ({ channel: 'chrome', userDataDir: '/x', label: 'Google Chrome' })
  });
  const srv = await makeServer(m);
  try {
    const r = await fetchJson(`${srv.base}/api/browser/installed`);
    assert.equal(r.status, 200);
    assert.equal(r.body.installed.channel, 'chrome');
    assert.equal(r.body.installed.label, 'Google Chrome');
  } finally { await srv.close(); }
});

test('GET /api/browser/installed passes through the new executable/hasUserData fields', async () => {
  // Locks in the wire contract for the shape detectInstalledBrowser
  // returns since 2026-04: the renderer reads `executablePath` /
  // `hasUserData` to render a more informative label ("installed but no
  // profile to mirror" vs. "profile found"). The transport must NOT
  // strip these fields.
  const { m } = fakeManager({
    detectInstalled: () => ({
      channel: 'msedge',
      label: 'Microsoft Edge',
      executablePath: '/usr/bin/microsoft-edge',
      userDataDir: null,
      hasUserData: false
    })
  });
  const srv = await makeServer(m);
  try {
    const r = await fetchJson(`${srv.base}/api/browser/installed`);
    assert.equal(r.status, 200);
    assert.equal(r.body.installed.executablePath, '/usr/bin/microsoft-edge');
    assert.equal(r.body.installed.userDataDir, null);
    assert.equal(r.body.installed.hasUserData, false);
  } finally { await srv.close(); }
});

test('GET /api/browser/installed surfaces the full `available` array for the renderer card picker', async () => {
  // The Browser settings card picker relies on the array of EVERY
  // installed browser, not just the first hit — without it, a user
  // with Chrome AND Brave only sees Chrome. Locks in the wire shape
  // so a future refactor can't silently drop the array.
  const { m } = fakeManager({
    detectInstalled: () => ({ channel: 'chrome', label: 'Google Chrome', executablePath: '/c', userDataDir: '/cu', hasUserData: true }),
    detectAllInstalled: () => [
      { channel: 'chrome', label: 'Google Chrome', executablePath: '/c', userDataDir: '/cu', hasUserData: true },
      { channel: 'brave',  label: 'Brave',         executablePath: '/b', userDataDir: '/bu', hasUserData: true }
    ]
  });
  // Add the manager method the route expects.
  m.detectAllInstalled = () => [
    { channel: 'chrome', label: 'Google Chrome', executablePath: '/c', userDataDir: '/cu', hasUserData: true },
    { channel: 'brave',  label: 'Brave',         executablePath: '/b', userDataDir: '/bu', hasUserData: true }
  ];
  const srv = await makeServer(m);
  try {
    const r = await fetchJson(`${srv.base}/api/browser/installed`);
    assert.equal(r.status, 200);
    assert.equal(Array.isArray(r.body.available), true);
    assert.equal(r.body.available.length, 2);
    assert.equal(r.body.available[0].channel, 'chrome');
    assert.equal(r.body.available[1].channel, 'brave');
    // installed (singular) is still the first hit.
    assert.equal(r.body.installed.channel, 'chrome');
  } finally { await srv.close(); }
});

test('GET /api/browser/installed falls back to wrapping `installed` in `available` for old manager stubs', async () => {
  // Older manager objects only implement detectInstalled. The route
  // synthesises the array from the singular probe so callers always
  // see a usable `available` field.
  const { m } = fakeManager({
    detectInstalled: () => ({ channel: 'chrome', label: 'Google Chrome', executablePath: '/c', userDataDir: '/cu', hasUserData: true })
  });
  // The default fakeManager does NOT define detectAllInstalled, so the
  // transport falls back to [installed].
  const srv = await makeServer(m);
  try {
    const r = await fetchJson(`${srv.base}/api/browser/installed`);
    assert.equal(r.status, 200);
    assert.equal(Array.isArray(r.body.available), true);
    assert.equal(r.body.available.length, 1);
    assert.equal(r.body.available[0].channel, 'chrome');
  } finally { await srv.close(); }
});

test('GET /api/browser/installed returns null when nothing detected', async () => {
  const { m } = fakeManager({ detectInstalled: () => null });
  const srv = await makeServer(m);
  try {
    const r = await fetchJson(`${srv.base}/api/browser/installed`);
    assert.equal(r.status, 200);
    assert.equal(r.body.installed, null);
  } finally { await srv.close(); }
});

test('POST /api/browser/sessions forwards body to manager.open', async () => {
  const { m, calls } = fakeManager({
    open: async (opts) => ({
      chatSessionId: opts.chatSessionId,
      mode: opts.mode,
      tabs: [],
      activeTabIndex: 0,
      viewport: { width: 1000, height: 700 }
    })
  });
  const srv = await makeServer(m);
  try {
    const r = await fetchJson(`${srv.base}/api/browser/sessions`, {
      method: 'POST',
      body: JSON.stringify({ chatSessionId: 'chat-1', mode: 'sandbox' })
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.session.chatSessionId, 'chat-1');
    assert.equal(calls[0].name, 'open');
    assert.equal(calls[0].args[0].mode, 'sandbox');
  } finally { await srv.close(); }
});

test('POST /api/browser/sessions surfaces manager errors as 400 with body', async () => {
  const { m } = fakeManager({
    open: async () => { throw new Error('Profile is locked'); }
  });
  const srv = await makeServer(m);
  try {
    const r = await fetchJson(`${srv.base}/api/browser/sessions`, {
      method: 'POST',
      body: JSON.stringify({ chatSessionId: 'chat-x' })
    });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Profile is locked/);
  } finally { await srv.close(); }
});

test('GET /api/browser/sessions/:id returns 404 when describe returns null', async () => {
  const { m } = fakeManager();
  const srv = await makeServer(m);
  try {
    const r = await fetchJson(`${srv.base}/api/browser/sessions/missing-chat`);
    assert.equal(r.status, 404);
    assert.match(r.body.error, /No such browser session/);
  } finally { await srv.close(); }
});

test('DELETE /api/browser/sessions/:id reports closed state', async () => {
  const { m, calls } = fakeManager({ close: async () => true });
  const srv = await makeServer(m);
  try {
    const r = await fetchJson(`${srv.base}/api/browser/sessions/chat-1`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    assert.equal(r.body.closed, true);
    assert.equal(calls[0].name, 'close');
    assert.equal(calls[0].args[0], 'chat-1');
  } finally { await srv.close(); }
});

test('POST tabs/switch + tabs/close forward index to manager', async () => {
  const { m, calls } = fakeManager();
  const srv = await makeServer(m);
  try {
    await fetchJson(`${srv.base}/api/browser/sessions/chat-1/tabs/switch`, {
      method: 'POST', body: JSON.stringify({ index: 3 })
    });
    await fetchJson(`${srv.base}/api/browser/sessions/chat-1/tabs/close`, {
      method: 'POST', body: JSON.stringify({ index: 1 })
    });
    assert.equal(calls[0].name, 'switchTab');
    assert.equal(calls[0].args[1].index, 3);
    assert.equal(calls[1].name, 'closeTab');
    assert.equal(calls[1].args[1].index, 1);
  } finally { await srv.close(); }
});

test('POST navigate forwards url through the route', async () => {
  const { m, calls } = fakeManager();
  const srv = await makeServer(m);
  try {
    await fetchJson(`${srv.base}/api/browser/sessions/chat-1/navigate`, {
      method: 'POST',
      body: JSON.stringify({ url: 'https://example.com', waitUntil: 'domcontentloaded' })
    });
    assert.equal(calls[0].name, 'navigate');
    assert.equal(calls[0].args[1].url, 'https://example.com');
    assert.equal(calls[0].args[1].waitUntil, 'domcontentloaded');
  } finally { await srv.close(); }
});
