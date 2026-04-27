// BrowserClient transport tests — the renderer-side glue between the
// dock UI and the server's browser WebSocket. We stub the pi bridge +
// the socket factory so the client never touches the DOM or a real
// network. Same shape as terminal-client.test.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserClient } from '../renderer/features/browser/browser-client.js';

function makeFakeSocket() {
  const sent = [];
  let openResolve = null;
  let openReject = null;
  let messageHandler = null;
  let closeHandler = null;
  let errorHandler = null;
  let state = 0;   // CONNECTING

  const socket = {
    send(payload) {
      if (state !== 1) return false;
      sent.push(payload);
      return true;
    },
    readyState: () => state,
    close: (code = 1000, reason = '') => {
      if (state === 3) return;
      state = 3;
      closeHandler?.({ code, reason });
    },
    whenOpen: () => new Promise((resolve, reject) => {
      if (state === 1) return resolve();
      if (state === 3) return reject(new Error('closed'));
      openResolve = resolve;
      openReject = reject;
    }),
    // Test helpers
    sent,
    open() {
      state = 1;
      openResolve?.();
      openResolve = null;
      openReject = null;
    },
    pushMessage(msg) { messageHandler?.(msg); },
    serverClose(code, reason) {
      if (state === 3) return;
      state = 3;
      closeHandler?.({ code, reason });
    },
    bind({ onMessage, onClose, onError }) {
      messageHandler = onMessage;
      closeHandler = onClose;
      errorHandler = onError;
    }
  };
  return socket;
}

function makeFakePi(opts = {}) {
  const fake = {
    browser: {
      open: async (body) => ({
        session: opts.openResult || {
          chatSessionId: body.chatSessionId,
          mode: body.mode || 'sandbox',
          viewport: { width: body.viewportWidth || 1280, height: body.viewportHeight || 800 },
          tabs: [],
          activeTabIndex: 0
        }
      }),
      close: async () => ({ closed: true }),
      connectStream: (chatSessionId, callbacks) => {
        const sock = opts.socket || makeFakeSocket();
        sock.bind(callbacks);
        opts.lastSocket?.(sock);
        return sock;
      }
    }
  };
  return fake;
}

// Shim a global WebSocket so the client's `readyState() !== WebSocket.OPEN`
// check resolves the right value. (Node 22 has WebSocket built-in but the
// constants on the constructor differ; we just need OPEN === 1.)
if (typeof globalThis.WebSocket === 'undefined') {
  globalThis.WebSocket = { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 };
}

// ─── construction ─────────────────────────────────────────────────────────

test('BrowserClient throws without pi or chatSessionId', () => {
  assert.throws(() => new BrowserClient({ chatSessionId: 'a' }), /pi bridge required/);
  assert.throws(() => new BrowserClient({ pi: {} }), /chatSessionId required/);
});

// ─── start() handshake ────────────────────────────────────────────────────

test('start() POSTs open then connects the WS, status transitions opening→streaming', async () => {
  const states = [];
  const sock = makeFakeSocket();
  const pi = makeFakePi({ socket: sock });
  const client = new BrowserClient({
    pi,
    chatSessionId: 'chat-a',
    onStatus: (s) => states.push(s),
    onSnapshot: () => undefined
  });
  const startPromise = client.start();
  // Open the underlying socket so whenOpen() resolves and the client
  // marks itself streaming.
  sock.open();
  await startPromise;
  // After start completes we expect at least: opening, connecting, streaming.
  assert.ok(states.includes('opening'), `missing opening: ${states.join(',')}`);
  assert.ok(states.includes('connecting'), `missing connecting: ${states.join(',')}`);
  assert.ok(states.includes('streaming'), `missing streaming: ${states.join(',')}`);
});

test('start() surfaces open() failure as error status + thrown error', async () => {
  const states = [];
  const errors = [];
  const pi = {
    browser: {
      open: async () => { throw new Error('playwright missing'); },
      connectStream: () => makeFakeSocket()
    }
  };
  const client = new BrowserClient({
    pi,
    chatSessionId: 'chat-b',
    onStatus: (s) => states.push(s),
    onError: (e) => errors.push(e.message)
  });
  await assert.rejects(client.start(), /playwright missing/);
  assert.ok(states.includes('error'), `expected error in ${states.join(',')}`);
  assert.deepEqual(errors, ['playwright missing']);
});

// ─── outbound message shape ───────────────────────────────────────────────

test('mouse() emits {type:"mouse", event, x, y, ...} envelope', async () => {
  const sock = makeFakeSocket();
  const pi = makeFakePi({ socket: sock });
  const client = new BrowserClient({ pi, chatSessionId: 'chat-c' });
  const start = client.start();
  sock.open();
  await start;
  client.mouse('down', { x: 100, y: 200, button: 'left', clickCount: 1 });
  client.mouse('wheel', { x: 50, y: 50, deltaX: 0, deltaY: 100 });
  assert.equal(sock.sent.length, 2);
  assert.equal(sock.sent[0].type, 'mouse');
  assert.equal(sock.sent[0].event, 'down');
  assert.equal(sock.sent[0].x, 100);
  assert.equal(sock.sent[1].event, 'wheel');
  assert.equal(sock.sent[1].deltaY, 100);
});

test('key() uses event field (not type) for the inner action', async () => {
  const sock = makeFakeSocket();
  const pi = makeFakePi({ socket: sock });
  const client = new BrowserClient({ pi, chatSessionId: 'chat-d' });
  const start = client.start();
  sock.open();
  await start;
  client.key('down', { key: 'Enter', modifiers: 0 });
  assert.equal(sock.sent[0].type, 'key');
  assert.equal(sock.sent[0].event, 'down');
  assert.equal(sock.sent[0].key, 'Enter');
});

test('navigate() / newTab() / switchTab() emit named envelopes', async () => {
  const sock = makeFakeSocket();
  const pi = makeFakePi({ socket: sock });
  const client = new BrowserClient({ pi, chatSessionId: 'chat-e' });
  const start = client.start();
  sock.open();
  await start;
  client.navigate('https://example.com');
  client.newTab('about:blank');
  client.switchTab(2);
  assert.equal(sock.sent[0].type, 'navigate');
  assert.equal(sock.sent[0].url, 'https://example.com');
  assert.equal(sock.sent[1].type, 'tab-new');
  assert.equal(sock.sent[2].type, 'tab-switch');
  assert.equal(sock.sent[2].index, 2);
});

test('ack() sends the frame id back so chromium keeps streaming', async () => {
  const sock = makeFakeSocket();
  const pi = makeFakePi({ socket: sock });
  const client = new BrowserClient({ pi, chatSessionId: 'chat-f' });
  const start = client.start();
  sock.open();
  await start;
  client.ack(42);
  assert.deepEqual(sock.sent[0], { type: 'ack', frameId: 42 });
});

// ─── inbound message routing ──────────────────────────────────────────────

test('frame messages call onFrame with frameId+data', async () => {
  const sock = makeFakeSocket();
  const pi = makeFakePi({ socket: sock });
  const seen = [];
  const client = new BrowserClient({
    pi,
    chatSessionId: 'chat-g',
    onFrame: (f) => seen.push(f)
  });
  const start = client.start();
  sock.open();
  await start;
  sock.pushMessage({ type: 'frame', frameId: 7, data: 'AAAA' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].frameId, 7);
  assert.equal(seen[0].data, 'AAAA');
});

test('snapshot messages call onSnapshot with the session payload', async () => {
  const sock = makeFakeSocket();
  const pi = makeFakePi({ socket: sock });
  let last = null;
  const client = new BrowserClient({
    pi,
    chatSessionId: 'chat-h',
    onSnapshot: (s) => { last = s; }
  });
  const start = client.start();
  sock.open();
  await start;
  sock.pushMessage({ type: 'snapshot', session: { chatSessionId: 'chat-h', mode: 'sandbox', viewport: { width: 1000, height: 700 }, tabs: [], activeTabIndex: 0 } });
  assert.equal(last.viewport.width, 1000);
});

test('session-closed message stops reconnect attempts', async () => {
  const sock = makeFakeSocket();
  const pi = makeFakePi({ socket: sock });
  let closedCalled = false;
  const client = new BrowserClient({
    pi,
    chatSessionId: 'chat-i',
    onClosed: () => { closedCalled = true; }
  });
  const start = client.start();
  sock.open();
  await start;
  sock.pushMessage({ type: 'session-closed' });
  assert.equal(closedCalled, true);
});

// ─── resize debounce ─────────────────────────────────────────────────────

test('resize() debounces — only the last value within the window goes out', async () => {
  const sock = makeFakeSocket();
  const pi = makeFakePi({ socket: sock });
  const client = new BrowserClient({ pi, chatSessionId: 'chat-j' });
  const start = client.start();
  sock.open();
  await start;
  client.resize(800, 600);
  client.resize(900, 600);
  client.resize(1000, 700);
  // Wait for the debounce to fire (RESIZE_DEBOUNCE_MS = 120).
  await new Promise((r) => setTimeout(r, 200));
  const resizes = sock.sent.filter((m) => m.type === 'resize');
  assert.equal(resizes.length, 1, `expected single debounced resize, got ${resizes.length}`);
  assert.equal(resizes[0].width, 1000);
  assert.equal(resizes[0].height, 700);
});
