// HTTP + WebSocket transport for the terminal manager. The server module
// constructs the manager once and hands it to:
//
//   · `mountTerminalRoutes(app, { manager, resolveCwd })` — Express routes
//     for create/list/describe/resize/clear/close. These are the
//     fire-and-forget control plane (idempotent enough to be safe over a
//     reconnect, which is why we don't try to multiplex over WebSocket).
//
//   · `attachTerminalWebsocket(server, { manager })` — upgrades requests
//     under `/api/terminal/stream/:workspaceId/:terminalId` to a WebSocket
//     that streams stdout chunks server→client and accepts JSON control
//     frames client→server. The client sends `{ type: 'data', data }` for
//     keystrokes and `{ type: 'resize', cols, rows }` for terminal resize.
//
// Why a separate transport file: keeps server.js's already-large route
// table from growing more, and makes it cheap to test the wire protocol
// without booting the whole driver.

import { WebSocketServer } from 'ws';

const STREAM_PATH_RE = /^\/api\/terminal\/stream\/([^/?]+)\/([^/?]+)$/;

function safeJsonParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function mountTerminalRoutes(app, { manager }) {
  if (!app || typeof app.post !== 'function') {
    throw new Error('mountTerminalRoutes: app must be an Express app');
  }
  if (!manager) throw new Error('mountTerminalRoutes: manager is required');

  app.get('/api/terminal/sessions', (req, res) => {
    try {
      const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : null;
      res.json({ sessions: manager.list({ workspaceId }) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/terminal/sessions', (req, res) => {
    try {
      const { workspaceId, terminalId, cwd, cols, rows, env, shell } = req.body || {};
      const snap = manager.open({ workspaceId, terminalId, cwd, cols, rows, env, shell });
      res.json({ session: snap, history: manager.history(snap.workspaceId, snap.terminalId) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/terminal/sessions/:workspaceId/:terminalId', (req, res) => {
    try {
      const snap = manager.describe(req.params.workspaceId, req.params.terminalId);
      if (!snap) return res.status(404).json({ error: 'No such terminal session.' });
      res.json({ session: snap, history: manager.history(snap.workspaceId, snap.terminalId) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/terminal/sessions/:workspaceId/:terminalId/resize', (req, res) => {
    try {
      manager.resize({
        workspaceId: req.params.workspaceId,
        terminalId: req.params.terminalId,
        cols: req.body?.cols,
        rows: req.body?.rows
      });
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/terminal/sessions/:workspaceId/:terminalId/clear', (req, res) => {
    try {
      manager.clear({
        workspaceId: req.params.workspaceId,
        terminalId: req.params.terminalId
      });
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/terminal/sessions/:workspaceId/:terminalId/write', (req, res) => {
    try {
      manager.write({
        workspaceId: req.params.workspaceId,
        terminalId: req.params.terminalId,
        data: req.body?.data
      });
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/terminal/sessions/:workspaceId/:terminalId', async (req, res) => {
    try {
      await manager.close({
        workspaceId: req.params.workspaceId,
        terminalId: req.params.terminalId
      });
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
}

// Decode a path like /api/terminal/stream/<wsId>/<terminalId> into ids.
export function parseStreamPath(pathname) {
  const match = STREAM_PATH_RE.exec(pathname);
  if (!match) return null;
  try {
    return {
      workspaceId: decodeURIComponent(match[1]),
      terminalId: decodeURIComponent(match[2])
    };
  } catch {
    return null;
  }
}

export function attachTerminalWebsocket(server, { manager, logger = console } = {}) {
  if (!server || typeof server.on !== 'function') {
    throw new Error('attachTerminalWebsocket: server must be an http.Server');
  }
  if (!manager) throw new Error('attachTerminalWebsocket: manager is required');

  // noServer: true → we drive the upgrade ourselves so we can validate the
  // path before paying the WS handshake cost.
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    const url = req.url || '';
    const pathname = url.split('?')[0];
    const parsed = parseStreamPath(pathname);
    if (!parsed) return; // not ours; let other handlers deal with it
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, parsed);
    });
  });

  wss.on('connection', (ws, _req, parsed) => {
    let session;
    try {
      session = manager.describe(parsed.workspaceId, parsed.terminalId);
    } catch (err) {
      ws.close(1008, err.message.slice(0, 120));
      return;
    }
    if (!session) {
      ws.close(1008, 'no such terminal session — POST /api/terminal/sessions first');
      return;
    }

    const send = (payload) => {
      if (ws.readyState !== ws.OPEN) return;
      try { ws.send(JSON.stringify(payload)); } catch (err) {
        logger.warn?.('terminal.ws.send_failed', err?.message);
      }
    };

    // Replay history so the renderer has full context on reconnect. Done
    // before subscribing to new events so we don't double-emit a chunk.
    const history = manager.history(parsed.workspaceId, parsed.terminalId);
    send({
      type: 'attached',
      session,
      history
    });

    const onEvent = (event) => {
      if (event.workspaceId && event.workspaceId !== parsed.workspaceId) return;
      if (event.terminalId && event.terminalId !== parsed.terminalId) return;
      if (event.type === 'output') {
        send({ type: 'output', data: event.data, createdAt: event.createdAt });
      } else if (event.type === 'exited') {
        send({
          type: 'exited',
          exitCode: event.exitCode,
          exitSignal: event.exitSignal,
          createdAt: event.createdAt
        });
        try { ws.close(1000, 'terminal exited'); } catch { /* already closing */ }
      } else if (event.type === 'cleared') {
        send({ type: 'cleared', createdAt: event.createdAt });
      } else if (event.type === 'started' && event.snapshot
                 && event.snapshot.workspaceId === parsed.workspaceId
                 && event.snapshot.terminalId === parsed.terminalId) {
        send({ type: 'started', session: event.snapshot, createdAt: event.createdAt });
      }
    };
    manager.on('event', onEvent);

    ws.on('message', (raw) => {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      const msg = safeJsonParse(text);
      if (!msg || typeof msg !== 'object') {
        send({ type: 'error', error: 'invalid message; expected JSON' });
        return;
      }
      try {
        if (msg.type === 'data') {
          manager.write({
            workspaceId: parsed.workspaceId,
            terminalId: parsed.terminalId,
            data: typeof msg.data === 'string' ? msg.data : ''
          });
        } else if (msg.type === 'resize') {
          manager.resize({
            workspaceId: parsed.workspaceId,
            terminalId: parsed.terminalId,
            cols: msg.cols,
            rows: msg.rows
          });
        } else if (msg.type === 'ping') {
          send({ type: 'pong', t: Date.now() });
        } else {
          send({ type: 'error', error: `unknown message type: ${msg.type}` });
        }
      } catch (err) {
        send({ type: 'error', error: err.message });
      }
    });

    ws.on('close', () => {
      manager.off('event', onEvent);
    });
    ws.on('error', (err) => {
      logger.warn?.('terminal.ws.error', err?.message);
    });
  });

  return wss;
}
