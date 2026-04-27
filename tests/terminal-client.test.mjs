import test from 'node:test';
import assert from 'node:assert/strict';
import { TerminalClient } from '../renderer/features/terminal/terminal-client.js';

// Fakes for the pi bridge + the WebSocket helper. The TerminalClient never
// touches the DOM or xterm.js — it just glues control-plane fetches to the
// streaming WebSocket. So the unit tests can drive both surfaces with
// hand-rolled stubs.

function makeFakeSocket() {
  const sent = [];
  let openHandler = null;
  let openErrorHandler = null;
  let messageHandler = null;
  let closeHandler = null;
  let errorHandler = null;
  let state = 0; // CONNECTING

  const socket = {
    send(payload) { if (state === 1) sent.push(payload); },
    readyState: () => state,
    close: (code = 1000, reason = '') => {
      if (state === 3) return;
      state = 3;
      closeHandler?.({ code, reason });
    },
    whenOpen: () => new Promise((resolve, reject) => {
      if (state === 1) return resolve();
      if (state === 3) return reject(new Error('closed'));
      openHandler = resolve;
      openErrorHandler = reject;
    }),
    // Test helpers (not part of the wire surface).
    sent,
    open() {
      state = 1;
      openHandler?.();
      openHandler = null;
      openErrorHandler = null;
    },
    pushMessage(msg) { messageHandler?.(msg); },
    fail(err) {
      errorHandler?.(err);
      openErrorHandler?.(err);
      openHandler = null;
      openErrorHandler = null;
    },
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

function makeFakePi({ openResult, history = '' } = {}) {
  const sockets = [];
  let currentSocket;
  const pi = {
    openCalls: [],
    closeCalls: [],
    clearCalls: [],
    openTerminalSession: async (input) => {
      pi.openCalls.push(input);
      return openResult ?? {
        session: {
          workspaceId: input.workspaceId,
          terminalId: input.terminalId || 'default',
          status: 'running',
          cwd: input.cwd || '/tmp',
          cols: input.cols || 100,
          rows: input.rows || 28,
          pid: 1,
          adapter: 'fake'
        },
        history
      };
    },
    clearTerminalSession: async (workspaceId, terminalId) => {
      pi.clearCalls.push({ workspaceId, terminalId });
    },
    closeTerminalSession: async (workspaceId, terminalId) => {
      pi.closeCalls.push({ workspaceId, terminalId });
    },
    connectTerminalStream: (workspaceId, terminalId, handlers) => {
      currentSocket = makeFakeSocket();
      currentSocket.bind(handlers);
      sockets.push({ workspaceId, terminalId, socket: currentSocket });
      return currentSocket;
    },
    sockets,
    lastSocket: () => currentSocket
  };
  return pi;
}

test('start() opens a server-side session and replays history', async () => {
  const events = { status: [], history: [], snapshots: [] };
  const pi = makeFakePi({ history: 'old history\n' });
  const client = new TerminalClient({
    pi,
    workspaceId: 'ws1',
    cols: 80,
    rows: 24,
    onStatus: (s) => events.status.push(s),
    onHistory: (h) => events.history.push(h),
    onSnapshot: (s) => events.snapshots.push(s)
  });

  await client.start();
  assert.equal(pi.openCalls.length, 1);
  assert.deepEqual(events.history, ['old history\n']);
  assert.equal(events.snapshots.length, 1);
  assert.ok(events.status.includes('connecting'));
});

test('after WS open, sending data forwards a "data" frame', async () => {
  const pi = makeFakePi();
  const client = new TerminalClient({ pi, workspaceId: 'ws1' });
  await client.start();
  pi.lastSocket().open();
  client.send('hello\n');
  const dataFrames = pi.lastSocket().sent.filter((m) => m.type === 'data');
  assert.deepEqual(dataFrames, [{ type: 'data', data: 'hello\n' }]);
});

test('send() drops keystrokes when the socket is not open', async () => {
  const pi = makeFakePi();
  const client = new TerminalClient({ pi, workspaceId: 'ws1' });
  await client.start();
  client.send('typed before open');
  assert.equal(pi.lastSocket().sent.length, 0);
});

test('resize() debounces sends and sends the latest dimensions', async () => {
  const pi = makeFakePi();
  const client = new TerminalClient({ pi, workspaceId: 'ws1' });
  await client.start();
  pi.lastSocket().open();
  // Drain the initial resize sent on open.
  pi.lastSocket().sent.length = 0;
  client.resize(80, 24);
  client.resize(120, 30);
  client.resize(140, 40);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const resizes = pi.lastSocket().sent.filter((m) => m.type === 'resize');
  assert.equal(resizes.length, 1);
  assert.deepEqual(resizes[0], { type: 'resize', cols: 140, rows: 40 });
});

test('incoming "output" message forwards to onOutput', async () => {
  const out = [];
  const pi = makeFakePi();
  const client = new TerminalClient({ pi, workspaceId: 'ws1', onOutput: (chunk) => out.push(chunk) });
  await client.start();
  pi.lastSocket().open();
  pi.lastSocket().pushMessage({ type: 'output', data: 'hello\r\n' });
  assert.deepEqual(out, ['hello\r\n']);
});

test('incoming "exited" sets status and fires onExit', async () => {
  const exits = [];
  const status = [];
  const pi = makeFakePi();
  const client = new TerminalClient({
    pi,
    workspaceId: 'ws1',
    onStatus: (s) => status.push(s),
    onExit: (info) => exits.push(info)
  });
  await client.start();
  pi.lastSocket().open();
  pi.lastSocket().pushMessage({ type: 'exited', exitCode: 0, exitSignal: null });
  assert.deepEqual(exits, [{ exitCode: 0, exitSignal: null }]);
  assert.ok(status.includes('exited'));
});

test('destroy() closes the socket and POSTs delete on the server session', async () => {
  const pi = makeFakePi();
  const client = new TerminalClient({ pi, workspaceId: 'ws1' });
  await client.start();
  pi.lastSocket().open();
  await client.destroy();
  assert.deepEqual(pi.closeCalls, [{ workspaceId: 'ws1', terminalId: 'default' }]);
  assert.equal(pi.lastSocket().readyState(), 3);
});

test('socket close with non-1000 code triggers reconnect', async () => {
  const pi = makeFakePi();
  const client = new TerminalClient({ pi, workspaceId: 'ws1' });
  await client.start();
  const first = pi.lastSocket();
  first.open();
  first.serverClose(1006, 'abnormal');
  // Allow the reconnect timer (250ms initial) to fire
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.ok(pi.sockets.length >= 2, 'a second socket should be created on reconnect');
  await client.destroy();
});
