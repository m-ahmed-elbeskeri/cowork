// HTTP + WebSocket transport for the browser manager. The server module
// constructs the manager once and hands it to:
//
//   · `mountBrowserRoutes(app, { manager })` — Express routes for
//     create/list/describe/close/clear-profile + a `/installed` probe the
//     renderer uses to decide which mode (`user`/`direct`/`sandbox`) to
//     offer. These are the fire-and-forget control plane (idempotent
//     enough to be safe over a reconnect).
//
//   · `attachBrowserWebsocket(server, { manager })` — upgrades requests
//     under `/api/browser/stream/:chatSessionId` to a WebSocket that
//     streams live screencast frames server→client and accepts JSON
//     control frames client→server (mouse, keyboard, ack, resize).
//
// Why a separate transport file: keeps server.js's already-large route
// table from growing more, and makes it cheap to test the wire protocol
// without booting the whole driver. Same shape as terminal-transport.js
// — so if you understand one, you understand both.

import { WebSocketServer } from 'ws';

const STREAM_PATH_RE = /^\/api\/browser\/stream\/([^/?]+)$/;
// Cap each session at one live viewer connection. The browser frames are
// pushed only to the most recent socket; an older stale socket gets
// closed when a new one connects so we don't fan-out a JPEG stream to N
// clients.
const SESSION_VIEWERS = new Map(); // chatSessionId → ws

function safeJsonParse(value) {
  try { return JSON.parse(value); }
  catch { return null; }
}

// ─── HTTP routes ────────────────────────────────────────────────────────────

export function mountBrowserRoutes(app, { manager }) {
  if (!app || typeof app.post !== 'function') {
    throw new Error('mountBrowserRoutes: app must be an Express app');
  }
  if (!manager) throw new Error('mountBrowserRoutes: manager is required');

  // Probe — returns which installed browser(s) we found.
  //
  // `installed` (singular) is the "default pick" — first hit in the
  // detector's preference order (Chrome before Edge). Used by code that
  // just needs ONE answer (e.g. mode='auto' resolution, the legacy
  // settings hint).
  //
  // `available` (plural) is the full list, in preference order. Used by
  // the renderer's Browser settings card picker so a user with both
  // Chrome AND Edge installed sees both cards. Falls back to the empty
  // array when neither is installed; the renderer's "Built-in" card is
  // always shown regardless.
  app.get('/api/browser/installed', (_req, res) => {
    try {
      const info = manager.detectInstalled();
      // detectAllInstalled is a newer method — fall back to wrapping the
      // single probe so older managers / test stubs that only stub
      // detectInstalled still produce a usable response.
      let available;
      if (typeof manager.detectAllInstalled === 'function') {
        available = manager.detectAllInstalled() || [];
      } else {
        available = info ? [info] : [];
      }
      res.json({ installed: info || null, available });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/browser/sessions', (_req, res) => {
    try { res.json({ sessions: manager.list() }); }
    catch (err) { res.status(500).json({ error: err.message }); }
  });

  app.post('/api/browser/sessions', async (req, res) => {
    try {
      const { chatSessionId, mode, engine, viewportWidth, viewportHeight, screencastQuality } = req.body || {};
      const snapshot = await manager.open({
        chatSessionId,
        mode,
        engine,
        viewportWidth,
        viewportHeight,
        screencastQuality
      });
      res.json({ session: snapshot });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/browser/sessions/:chatSessionId', (req, res) => {
    try {
      const snap = manager.describe(req.params.chatSessionId);
      if (!snap) return res.status(404).json({ error: 'No such browser session.' });
      res.json({ session: snap });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/browser/sessions/:chatSessionId', async (req, res) => {
    try {
      const closed = await manager.close(req.params.chatSessionId);
      res.json({ closed });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/browser/sessions/:chatSessionId/resize', async (req, res) => {
    try {
      const result = await manager.resize(req.params.chatSessionId, req.body || {});
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/browser/sessions/:chatSessionId/profile/clear', async (req, res) => {
    try {
      const result = await manager.clearProfile(req.params.chatSessionId);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Tab control — exposed over HTTP so the renderer's tab strip works
  // without reaching for the WebSocket. The agent reaches the same
  // operations through the `browser_act` tool.
  app.post('/api/browser/sessions/:chatSessionId/tabs', async (req, res) => {
    try {
      const result = await manager.newTab(req.params.chatSessionId, req.body || {});
      res.json(result);
    } catch (err) { res.status(400).json({ error: err.message }); }
  });
  app.post('/api/browser/sessions/:chatSessionId/tabs/switch', async (req, res) => {
    try {
      const result = await manager.switchTab(req.params.chatSessionId, req.body || {});
      res.json(result);
    } catch (err) { res.status(400).json({ error: err.message }); }
  });
  app.post('/api/browser/sessions/:chatSessionId/tabs/close', async (req, res) => {
    try {
      const result = await manager.closeTab(req.params.chatSessionId, req.body || {});
      res.json(result);
    } catch (err) { res.status(400).json({ error: err.message }); }
  });

  app.post('/api/browser/sessions/:chatSessionId/navigate', async (req, res) => {
    try {
      const result = await manager.navigate(req.params.chatSessionId, req.body || {});
      res.json(result);
    } catch (err) { res.status(400).json({ error: err.message }); }
  });
}

// ─── WebSocket attachment ──────────────────────────────────────────────────

export function attachBrowserWebsocket(server, { manager, logger } = {}) {
  const wss = new WebSocketServer({ noServer: true });
  const log = logger || { info() {}, warn() {}, error() {} };

  // Forward manager-level events out to the right viewer socket. Each event
  // includes the chatSessionId so we can route to the matching socket.
  const onFrame = (event) => {
    const ws = SESSION_VIEWERS.get(event.chatSessionId);
    if (!ws || ws.readyState !== ws.OPEN) return;
    // We pass the JPEG up as-is; the renderer decodes it into a canvas image.
    // `frameId` lets the client ack via the same WS so chromium keeps streaming.
    ws.send(JSON.stringify({
      type: 'frame',
      frameId: event.frameId,
      data: event.data,
      metadata: event.metadata
    }));
  };
  const onUpdated = (snapshot) => {
    const ws = SESSION_VIEWERS.get(snapshot.chatSessionId);
    if (!ws || ws.readyState !== ws.OPEN) return;
    ws.send(JSON.stringify({ type: 'snapshot', session: snapshot }));
  };
  const onClosed = ({ chatSessionId }) => {
    const ws = SESSION_VIEWERS.get(chatSessionId);
    if (!ws) return;
    try { ws.send(JSON.stringify({ type: 'session-closed' })); } catch { /* ignore */ }
    try { ws.close(1000, 'session-closed'); } catch { /* ignore */ }
    SESSION_VIEWERS.delete(chatSessionId);
  };
  manager.on('frame', onFrame);
  manager.on('updated', onUpdated);
  manager.on('closed', onClosed);

  server.on('upgrade', (req, socket, head) => {
    const url = req.url || '';
    const match = STREAM_PATH_RE.exec(url);
    if (!match) return; // Not ours — let other handlers (terminal, office) take it.

    const chatSessionId = decodeURIComponent(match[1]);
    if (!manager.describe(chatSessionId)) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      // Boot any prior viewer for this session — single-viewer policy
      // keeps the JPEG fanout cost predictable.
      const prior = SESSION_VIEWERS.get(chatSessionId);
      if (prior && prior !== ws) {
        try { prior.close(1000, 'replaced'); } catch { /* ignore */ }
      }
      SESSION_VIEWERS.set(chatSessionId, ws);

      // Send the current snapshot up front so the renderer doesn't render
      // an empty pane before the first frame arrives.
      try {
        const snap = manager.describe(chatSessionId);
        if (snap) ws.send(JSON.stringify({ type: 'snapshot', session: snap }));
      } catch { /* ignore */ }

      ws.on('message', async (raw) => {
        const msg = safeJsonParse(raw.toString());
        if (!msg || typeof msg.type !== 'string') return;
        try {
          await routeWsMessage(manager, chatSessionId, msg);
        } catch (err) {
          log.warn({ err, type: msg.type, chatSessionId }, 'browser.ws_message_failed');
          try {
            ws.send(JSON.stringify({ type: 'error', op: msg.type, message: err.message }));
          } catch { /* socket may already be closed */ }
        }
      });

      ws.on('close', () => {
        if (SESSION_VIEWERS.get(chatSessionId) === ws) {
          SESSION_VIEWERS.delete(chatSessionId);
        }
      });
    });
  });

  return {
    shutdown() {
      manager.off('frame', onFrame);
      manager.off('updated', onUpdated);
      manager.off('closed', onClosed);
      for (const ws of SESSION_VIEWERS.values()) {
        try { ws.close(1001, 'shutdown'); } catch { /* ignore */ }
      }
      SESSION_VIEWERS.clear();
      wss.close();
    }
  };
}

// Translate an inbound WS frame into a manager call. Kept as a free
// function so unit tests can drive it without a real WebSocket.
//
// Wire protocol:
//   · The envelope field `type` carries the dispatch class ('mouse',
//     'key', 'ack', 'resize', 'navigate', 'tab-new', 'tab-switch',
//     'tab-close', 'ping').
//   · For mouse and key dispatches, the inner CDP action rides on `event`
//     ('move' / 'down' / 'up' / 'wheel' for mouse, 'down' / 'up' / 'char'
//     for key) so it doesn't collide with the envelope's `type`. We map
//     `event → type` here before handing the payload to the manager,
//     which expects its own `type` field per its public contract.
//   · Ack/resize/navigate/tab-* pass the raw message through; the manager
//     reads only the fields it knows about.
//
// Unknown types throw — the caller turns the error into an `error` frame
// back over the WS, which is friendlier than silently ignoring (the
// renderer would otherwise wonder why its click did nothing).
async function routeWsMessage(manager, chatSessionId, msg) {
  switch (msg.type) {
    case 'mouse':
      await manager.dispatchMouse(chatSessionId, { ...msg, type: msg.event });
      break;
    case 'key':
      await manager.dispatchKey(chatSessionId, { ...msg, type: msg.event });
      break;
    case 'ack':
      await manager.ackScreencastFrame(chatSessionId, msg.frameId);
      break;
    case 'resize':
      await manager.resize(chatSessionId, msg);
      break;
    case 'navigate':
      await manager.navigate(chatSessionId, msg);
      break;
    case 'tab-new':
      await manager.newTab(chatSessionId, msg);
      break;
    case 'tab-switch':
      await manager.switchTab(chatSessionId, msg);
      break;
    case 'tab-close':
      await manager.closeTab(chatSessionId, msg);
      break;
    case 'ping':
      // Heartbeat — nothing to do, the receipt itself keeps the socket alive.
      break;
    default:
      throw new Error(`Unknown WS message type: ${msg.type}`);
  }
}
