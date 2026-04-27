// Pure logic for the terminal client. Splits state machine and protocol
// handling away from the DOM/xterm code so they can be unit-tested without a
// browser.
//
// The client owns one terminal session and:
//   1. Calls openTerminalSession to ensure a server-side session exists.
//   2. Opens the WebSocket to stream IO.
//   3. Hands incoming output / lifecycle messages to the consumer (the panel
//      that owns the xterm instance).
//   4. Forwards user keystrokes and resize events to the server, debouncing
//      resizes to avoid spamming the PTY on every drag.
//
// Why a class with injected callbacks instead of an EventEmitter: the panel
// already has a single owner per session, so there's no broadcast use case;
// callbacks are simpler than wiring listeners.

const RESIZE_DEBOUNCE_MS = 80;
const RECONNECT_INITIAL_MS = 250;
const RECONNECT_MAX_MS = 4_000;

// Browser's globalThis.WebSocket isn't defined inside Node test runs, so fall
// back to the canonical readyState constants so numeric comparisons still hold.
const WebSocket = typeof globalThis !== 'undefined' && globalThis.WebSocket
  ? globalThis.WebSocket
  : { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 };

export class TerminalClient {
  constructor({
    pi,
    workspaceId,
    terminalId,
    cwd,
    cols,
    rows,
    onStatus,
    onSnapshot,
    onHistory,
    onOutput,
    onExit,
    onError
  }) {
    if (!pi) throw new Error('TerminalClient: pi bridge required');
    if (!workspaceId) throw new Error('TerminalClient: workspaceId required');
    this._pi = pi;
    this._workspaceId = workspaceId;
    this._terminalId = terminalId || 'default';
    this._cwd = cwd || null;
    this._cols = cols || 100;
    this._rows = rows || 28;
    this._handlers = { onStatus, onSnapshot, onHistory, onOutput, onExit, onError };
    this._socket = null;
    this._closed = false;
    this._reconnectAttempt = 0;
    this._reconnectTimer = null;
    this._pendingResizeTimer = null;
    this._lastSentSize = { cols: this._cols, rows: this._rows };
  }

  get workspaceId() { return this._workspaceId; }
  get terminalId() { return this._terminalId; }

  async start() {
    this._setStatus('connecting');
    let snapshot;
    try {
      const result = await this._pi.openTerminalSession({
        workspaceId: this._workspaceId,
        terminalId: this._terminalId,
        cwd: this._cwd,
        cols: this._cols,
        rows: this._rows
      });
      snapshot = result?.session || null;
      if (snapshot) {
        this._cols = snapshot.cols;
        this._rows = snapshot.rows;
        this._lastSentSize = { cols: this._cols, rows: this._rows };
      }
      this._handlers.onSnapshot?.(snapshot);
      if (typeof result?.history === 'string' && result.history.length) {
        this._handlers.onHistory?.(result.history);
      }
    } catch (err) {
      this._setStatus('error');
      this._handlers.onError?.(err);
      throw err;
    }

    this._connectSocket();
  }

  send(data) {
    if (typeof data !== 'string' || data.length === 0) return;
    if (!this._socket || this._socket.readyState() !== WebSocket.OPEN) {
      // Buffering input across reconnects would be confusing — the user has
      // no signal that the keystrokes were swallowed. Drop and let them
      // retype after the reconnect.
      return;
    }
    this._socket.send({ type: 'data', data });
  }

  resize(cols, rows) {
    const safeCols = Math.max(20, Math.floor(cols || 0));
    const safeRows = Math.max(5, Math.floor(rows || 0));
    if (!safeCols || !safeRows) return;
    this._cols = safeCols;
    this._rows = safeRows;
    if (this._pendingResizeTimer) clearTimeout(this._pendingResizeTimer);
    this._pendingResizeTimer = setTimeout(() => {
      this._pendingResizeTimer = null;
      if (safeCols === this._lastSentSize.cols && safeRows === this._lastSentSize.rows) return;
      if (!this._socket || this._socket.readyState() !== WebSocket.OPEN) return;
      this._socket.send({ type: 'resize', cols: safeCols, rows: safeRows });
      this._lastSentSize = { cols: safeCols, rows: safeRows };
    }, RESIZE_DEBOUNCE_MS);
  }

  async clear() {
    try {
      await this._pi.clearTerminalSession(this._workspaceId, this._terminalId);
    } catch (err) {
      this._handlers.onError?.(err);
    }
  }

  async destroy() {
    this._closed = true;
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    this._reconnectTimer = null;
    if (this._pendingResizeTimer) clearTimeout(this._pendingResizeTimer);
    this._pendingResizeTimer = null;
    if (this._socket) {
      this._socket.close(1000, 'client closing');
      this._socket = null;
    }
    try {
      await this._pi.closeTerminalSession(this._workspaceId, this._terminalId);
    } catch {
      // Best-effort. The session was probably already gone.
    }
  }

  _connectSocket() {
    if (this._closed) return;
    this._setStatus('connecting');
    let socket;
    try {
      socket = this._pi.connectTerminalStream(this._workspaceId, this._terminalId, {
        onMessage: (msg) => this._handleMessage(msg),
        onClose: ({ code, reason }) => this._handleClose({ code, reason }),
        onError: (err) => this._handlers.onError?.(err)
      });
    } catch (err) {
      this._setStatus('error');
      this._handlers.onError?.(err);
      this._scheduleReconnect();
      return;
    }
    this._socket = socket;
    socket.whenOpen()
      .then(() => {
        if (this._closed) return;
        this._reconnectAttempt = 0;
        this._setStatus('open');
        // Re-sync size in case the server lost it during a restart.
        socket.send({ type: 'resize', cols: this._cols, rows: this._rows });
        this._lastSentSize = { cols: this._cols, rows: this._rows };
      })
      .catch(() => {
        // onError + onClose will fire; nothing to do here.
      });
  }

  _handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'attached') {
      this._handlers.onSnapshot?.(msg.session || null);
      if (typeof msg.history === 'string' && msg.history.length) {
        this._handlers.onHistory?.(msg.history);
      }
      return;
    }
    if (msg.type === 'output') {
      this._handlers.onOutput?.(msg.data ?? '');
      return;
    }
    if (msg.type === 'exited') {
      this._setStatus('exited');
      this._handlers.onExit?.({
        exitCode: msg.exitCode ?? null,
        exitSignal: msg.exitSignal ?? null
      });
      return;
    }
    if (msg.type === 'started' && msg.session) {
      this._handlers.onSnapshot?.(msg.session);
      return;
    }
    if (msg.type === 'cleared') {
      // Renderer is responsible for clearing its xterm display in response.
      this._handlers.onOutput?.('c');
    }
  }

  _handleClose({ code }) {
    this._socket = null;
    if (this._closed) return;
    if (code === 1000) {
      // Normal close — almost always the server-side session exited.
      this._setStatus('exited');
      return;
    }
    this._setStatus('reconnecting');
    this._scheduleReconnect();
  }

  _scheduleReconnect() {
    if (this._closed) return;
    this._reconnectAttempt += 1;
    const delay = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_INITIAL_MS * Math.pow(2, this._reconnectAttempt - 1)
    );
    if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._connectSocket();
    }, delay);
  }

  _setStatus(status) {
    this._status = status;
    this._handlers.onStatus?.(status);
  }
}

