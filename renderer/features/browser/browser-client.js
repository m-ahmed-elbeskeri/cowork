// Pure transport client for the browser dock. Splits state machine and
// protocol handling away from the DOM/canvas code so they can be unit-
// tested without a browser. Same pattern as TerminalClient.
//
// One client owns one chat-scoped browser session and:
//   1. Calls `pi.browser.open()` to ensure the server-side session exists.
//   2. Opens the WebSocket to stream JPEG frames + receive snapshots.
//   3. Hands incoming frames + lifecycle events to the consumer.
//   4. Forwards user gestures (mouse/keyboard/wheel/resize) back to the
//      server, debouncing resize so we don't restart the screencast on
//      every drag.
//   5. Acks every frame the consumer renders — without acks Chromium
//      throttles the stream to ~1 fps after a few seconds.
//
// Why a class with injected callbacks instead of an EventEmitter: the
// dock has a single owner per session, so there's no broadcast use case;
// callbacks are simpler than wiring listeners.

const RESIZE_DEBOUNCE_MS = 120;
const RECONNECT_INITIAL_MS = 250;
const RECONNECT_MAX_MS = 4_000;

const WebSocket = typeof globalThis !== 'undefined' && globalThis.WebSocket
  ? globalThis.WebSocket
  : { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 };

export class BrowserClient {
  constructor({
    pi,
    chatSessionId,
    mode = 'user',
    engine = 'auto',
    viewportWidth = 1280,
    viewportHeight = 800,
    onStatus,
    onSnapshot,
    onFrame,
    onError,
    onClosed
  }) {
    if (!pi) throw new Error('BrowserClient: pi bridge required');
    if (!chatSessionId) throw new Error('BrowserClient: chatSessionId required');
    this._pi = pi;
    this._chatSessionId = chatSessionId;
    this._mode = mode;
    this._engine = engine;
    this._viewport = { width: viewportWidth, height: viewportHeight };
    this._handlers = { onStatus, onSnapshot, onFrame, onError, onClosed };
    this._socket = null;
    this._closed = false;
    this._reconnectAttempt = 0;
    this._reconnectTimer = null;
    this._resizeTimer = null;
    this._lastSentSize = { ...this._viewport };
  }

  get chatSessionId() { return this._chatSessionId; }

  // Two-phase open mirrors the terminal pattern: first the REST call to
  // ensure the session exists (and triggers the lazy playwright import),
  // then the WS connect for live frames.
  async start() {
    this._setStatus('opening');
    let snapshot;
    try {
      const result = await this._pi.browser.open({
        chatSessionId: this._chatSessionId,
        mode: this._mode,
        engine: this._engine,
        viewportWidth: this._viewport.width,
        viewportHeight: this._viewport.height
      });
      snapshot = result?.session || null;
      if (snapshot?.viewport) {
        this._viewport = { ...snapshot.viewport };
        this._lastSentSize = { ...this._viewport };
      }
      this._handlers.onSnapshot?.(snapshot);
    } catch (err) {
      this._setStatus('error');
      this._handlers.onError?.(err);
      throw err;
    }
    this._connectSocket();
  }

  _connectSocket() {
    if (this._closed) return;
    this._setStatus('connecting');
    const socket = this._pi.browser.connectStream(this._chatSessionId, {
      onMessage: (msg) => this._onMessage(msg),
      onClose: (info) => this._onSocketClose(info),
      onError: (err) => this._handlers.onError?.(err)
    });
    this._socket = socket;
    socket.whenOpen()
      .then(() => {
        this._reconnectAttempt = 0;
        this._setStatus('streaming');
      })
      .catch((err) => this._handlers.onError?.(err));
  }

  _onMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'frame':
        // Hand the JPEG up immediately. The renderer ACKs after the canvas
        // has accepted the image so Chromium doesn't outrun our paint loop.
        this._handlers.onFrame?.({
          frameId: msg.frameId,
          data: msg.data,
          metadata: msg.metadata
        });
        break;
      case 'snapshot':
        if (msg.session?.viewport) {
          this._viewport = { ...msg.session.viewport };
        }
        this._handlers.onSnapshot?.(msg.session);
        break;
      case 'session-closed':
        this._closed = true;
        this._setStatus('closed');
        this._handlers.onClosed?.();
        break;
      case 'error':
        this._handlers.onError?.(new Error(msg.message || 'browser stream error'));
        break;
      default:
        break;
    }
  }

  _onSocketClose(info) {
    if (this._closed) return;
    this._setStatus('disconnected');
    if (info?.code === 1000) {
      // Clean close — likely the server tore down the session. Don't
      // hammer reconnects.
      return;
    }
    // Exponential backoff reconnect.
    this._reconnectAttempt++;
    const delay = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_INITIAL_MS * Math.pow(2, this._reconnectAttempt - 1)
    );
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._connectSocket();
    }, delay);
  }

  // ─── outbound (user gestures) ───────────────────────────────────────────

  ack(frameId) {
    this._send({ type: 'ack', frameId });
  }

  // The WS envelope field `type` carries the dispatch class ('mouse',
  // 'key', etc.); the inner action ('move', 'down', 'up', 'wheel') rides
  // on `event` to avoid colliding with the envelope's `type`. The server
  // normalises both to the CDP field names in dispatchMouse/dispatchKey.
  mouse(eventType, { x, y, button = 'left', clickCount = 1, deltaX = 0, deltaY = 0 } = {}) {
    this._send({
      type: 'mouse',
      event: eventType,
      x, y, button, clickCount, deltaX, deltaY
    });
  }

  key(eventType, { key, code, text, modifiers = 0 } = {}) {
    this._send({ type: 'key', event: eventType, key, code, text, modifiers });
  }

  navigate(url) {
    this._send({ type: 'navigate', url });
  }

  newTab(url) {
    this._send({ type: 'tab-new', url });
  }

  switchTab(index) {
    this._send({ type: 'tab-switch', index });
  }

  closeTab(index) {
    this._send({ type: 'tab-close', index });
  }

  resize(width, height) {
    const w = Math.max(320, Math.floor(width));
    const h = Math.max(240, Math.floor(height));
    if (w === this._lastSentSize.width && h === this._lastSentSize.height) return;
    this._viewport = { width: w, height: h };
    if (this._resizeTimer) clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      this._resizeTimer = null;
      this._send({ type: 'resize', width: w, height: h });
      this._lastSentSize = { width: w, height: h };
    }, RESIZE_DEBOUNCE_MS);
  }

  async stop({ closeServerSession = false } = {}) {
    this._closed = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._resizeTimer) {
      clearTimeout(this._resizeTimer);
      this._resizeTimer = null;
    }
    try { this._socket?.close(1000, 'client-stop'); } catch { /* ignore */ }
    if (closeServerSession) {
      try { await this._pi.browser.close(this._chatSessionId); }
      catch { /* server may already have closed */ }
    }
    this._setStatus('closed');
  }

  _send(message) {
    if (!this._socket || this._socket.readyState() !== WebSocket.OPEN) return false;
    return this._socket.send(message);
  }

  _setStatus(status) {
    this._handlers.onStatus?.(status);
  }
}
