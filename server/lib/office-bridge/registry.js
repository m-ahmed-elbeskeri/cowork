// In-memory registry pairing chat sessionIds with live Office add-in
// connections. The registry is a singleton on the server (one Office
// host = one connection per chat). Two indices are maintained so we can
// answer either question fast:
//
//   · "What's the connection for this sessionId?" — the office_* tools ask
//     this on every tool call to know whether to route over the bridge or
//     fail with "no Office host attached".
//
//   · "What sessionId belongs to this connection?" — the WS receive loop
//     uses this to dispatch incoming `prompt` envelopes to the right agent.
//
// Connections own a small Map of pending tool requests keyed by requestId;
// each entry is a { resolve, reject, timer } triple. When the add-in sends
// `tool_result`, we pop and settle. A 30 s timeout ensures the agent's
// tool call never hangs forever if the user closes Office mid-edit.

import { randomUUID } from 'node:crypto';
import { validateOutbound } from './op-protocol.js';

const TOOL_REQUEST_TIMEOUT_MS = 30_000;

class OfficeBridgeRegistry {
  constructor() {
    /** @type {Map<string, ConnectionRecord>} sessionId → connection */
    this.bySession = new Map();
    /** @type {Map<string, ConnectionRecord>} clientId → connection */
    this.byClient = new Map();
    /** @type {Set<(ev:any)=>void>} listeners notified on attach/detach */
    this.listeners = new Set();
  }

  /**
   * Register a fresh connection. The caller (ws-server.js) drives the
   * actual WebSocket; this just records the metadata + send hook.
   */
  attach({ clientId, sessionId, host, filename, send }) {
    if (typeof clientId !== 'string' || !clientId) throw new Error('attach: clientId required');
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('attach: sessionId required');
    if (host !== 'PowerPoint' && host !== 'Word') throw new Error('attach: host must be PowerPoint|Word');
    if (typeof send !== 'function') throw new Error('attach: send fn required');

    // If a previous connection lingered (e.g. user closed Office without a
    // graceful shutdown and reopened it), evict it so the new one wins.
    const stale = this.bySession.get(sessionId);
    if (stale) this.detach(stale.clientId, { reason: 'replaced' });

    const record = {
      clientId,
      sessionId,
      host,
      filename: String(filename || ''),
      attachedAt: Date.now(),
      send,
      pending: new Map(), // requestId → { resolve, reject, timer }
    };
    this.bySession.set(sessionId, record);
    this.byClient.set(clientId, record);
    this.#emit({ type: 'attach', record: this.#publicRecord(record) });
    return record;
  }

  /** Tear down a connection, rejecting any in-flight tool calls. */
  detach(clientId, { reason = 'closed' } = {}) {
    const record = this.byClient.get(clientId);
    if (!record) return false;
    this.byClient.delete(clientId);
    if (this.bySession.get(record.sessionId) === record) {
      this.bySession.delete(record.sessionId);
    }
    // Reject every outstanding tool request so the agent surfaces a clean
    // failure instead of stalling forever.
    for (const [requestId, pending] of record.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(`Office connection ${reason} before tool ${requestId} returned`));
    }
    record.pending.clear();
    this.#emit({ type: 'detach', clientId, sessionId: record.sessionId, reason });
    return true;
  }

  /** Look up a live connection by chat sessionId. Null if none attached. */
  forSession(sessionId) {
    return this.bySession.get(sessionId) || null;
  }

  /** Look up by client id (used by the WS receive loop). */
  forClient(clientId) {
    return this.byClient.get(clientId) || null;
  }

  /** Snapshot for `/api/office/connections` (debug surface + UI pill). */
  list() {
    const out = [];
    for (const record of this.byClient.values()) out.push(this.#publicRecord(record));
    return out;
  }

  /**
   * Issue a tool request and await the matching tool_result envelope.
   * Resolves with `result` on ok=true, rejects with the supplied error on
   * ok=false. Times out after TOOL_REQUEST_TIMEOUT_MS so a wedged add-in
   * doesn't pin the agent loop indefinitely.
   */
  callTool(sessionId, toolName, params) {
    const record = this.forSession(sessionId);
    if (!record) {
      return Promise.reject(new Error(
        `No Office host attached to session ${sessionId}. ` +
        `Open the .pptx/.docx in PowerPoint/Word and ensure the Cowork sidebar is loaded.`
      ));
    }
    const requestId = randomUUID();
    const envelope = { type: 'tool_request', requestId, toolName, params: params || {} };
    const validation = validateOutbound(envelope);
    if (!validation.ok) {
      return Promise.reject(new Error(`callTool: invalid envelope — ${validation.reason}`));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        record.pending.delete(requestId);
        reject(new Error(`Office tool ${toolName} timed out after ${TOOL_REQUEST_TIMEOUT_MS}ms`));
      }, TOOL_REQUEST_TIMEOUT_MS);
      record.pending.set(requestId, { resolve, reject, timer });
      try {
        record.send(envelope);
      } catch (err) {
        clearTimeout(timer);
        record.pending.delete(requestId);
        reject(err);
      }
    });
  }

  /** Settle a pending tool request from the add-in's tool_result envelope. */
  settleTool(clientId, { requestId, ok, result, error }) {
    const record = this.byClient.get(clientId);
    if (!record) return false;
    const pending = record.pending.get(requestId);
    if (!pending) return false; // late or duplicate; safe to drop.
    record.pending.delete(requestId);
    clearTimeout(pending.timer);
    if (ok) pending.resolve(result);
    else pending.reject(new Error(error || 'tool failed'));
    return true;
  }

  /** Push a server→client envelope (validated). Returns false on send failure. */
  pushTo(sessionId, envelope) {
    const record = this.forSession(sessionId);
    if (!record) return false;
    const v = validateOutbound(envelope);
    if (!v.ok) throw new Error(`pushTo: invalid envelope — ${v.reason}`);
    try {
      record.send(envelope);
      return true;
    } catch {
      return false;
    }
  }

  /** Subscribe to attach/detach events (UI pills, logs). */
  subscribe(listener) {
    if (typeof listener !== 'function') throw new Error('subscribe: listener fn required');
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  #emit(event) {
    for (const fn of this.listeners) {
      try { fn(event); } catch { /* listener errors must not crash the bridge */ }
    }
  }

  #publicRecord(r) {
    return {
      clientId: r.clientId,
      sessionId: r.sessionId,
      host: r.host,
      filename: r.filename,
      attachedAt: r.attachedAt,
      pendingCount: r.pending.size,
    };
  }
}

// Module-singleton — the Express app uses one bridge for the lifetime of
// the server process. Tests construct their own via `new OfficeBridgeRegistry()`.
export const officeBridge = new OfficeBridgeRegistry();
export { OfficeBridgeRegistry, TOOL_REQUEST_TIMEOUT_MS };
