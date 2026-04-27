// WebSocket transport for the Office add-in bridge. Pattern mirrors
// server/lib/terminal/terminal-transport.js — a single attachOfficeBridge()
// call wires the upgrade handler at /api/office/socket onto the running
// http.Server. Connections are noHttp so the bridge stays cheap to test.
//
// The receive loop validates every incoming envelope (op-protocol.js) and
// dispatches:
//
//   register     → registry.attach() + reply session_ready
//   prompt       → driver.sendUserMessage() on the paired chat session
//   tool_result  → registry.settleTool() resolves the pending agent call
//   cancel       → driver.abort() on the paired session
//   pong         → no-op (heartbeat reply)
//
// Outbound traffic comes from two places:
//   · the agent's office_* tools call registry.callTool() which sends
//     `tool_request` envelopes via this transport;
//   · the session's SSE event stream is mirrored to the connected add-in
//     as `agent_text` / `tool_status` envelopes.

import { WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import { officeBridge } from './registry.js';
import { validateInbound, env } from './op-protocol.js';

const SOCKET_PATH = '/api/office/socket';
const HEARTBEAT_INTERVAL_MS = 20_000;

/**
 * Attach the Office bridge WebSocket to a running http.Server.
 *
 * @param {import('node:http').Server} httpServer
 * @param {object} deps
 * @param {object} deps.driver               — the PiDriver instance (for sendUserMessage / subscribe / abort)
 * @param {object} [deps.logger]             — optional pino-style logger
 * @param {object} [deps.registry]           — defaults to the module singleton (overridable for tests)
 * @returns {{ shutdown: () => void }}
 */
export function attachOfficeBridge(httpServer, { driver, logger = console, registry = officeBridge } = {}) {
  if (!httpServer || typeof httpServer.on !== 'function') {
    throw new Error('attachOfficeBridge: httpServer required');
  }
  if (!driver || typeof driver.sendUserMessage !== 'function') {
    throw new Error('attachOfficeBridge: driver with sendUserMessage required');
  }

  const wss = new WebSocketServer({ noServer: true });

  // Track each socket's per-session SSE unsubscribe so we can release it on
  // disconnect. Keyed by clientId, populated after `register`.
  const sseUnsubs = new Map();

  httpServer.on('upgrade', (req, socket, head) => {
    // Match only OUR path so other upgrade handlers (e.g. terminal) keep
    // working. We deliberately do NOT throw on path mismatch — let the next
    // handler in the chain decide.
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch { return; }
    if (url.pathname !== SOCKET_PATH) return;

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    const remoteAddr = req?.socket?.remoteAddress || 'unknown';
    let clientId = null;          // set on `register`
    let sessionId = null;          // set on `register`
    let alive = true;

    const send = (envelope) => {
      if (ws.readyState !== ws.OPEN) return;
      try { ws.send(JSON.stringify(envelope)); }
      catch (err) { logger.warn?.({ err }, 'office-bridge.send_failed'); }
    };

    // Heartbeat: server sends ping every HEARTBEAT_INTERVAL_MS; if no pong
    // arrives by the next tick we close. Keeps the connection table tidy
    // when Office crashes without a clean WS close.
    const heartbeat = setInterval(() => {
      if (!alive) {
        try { ws.terminate(); } catch { /* already gone */ }
        return;
      }
      alive = false;
      send(env.ping());
    }, HEARTBEAT_INTERVAL_MS);

    ws.on('pong', () => { alive = true; });

    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); }
      catch {
        send(env.error('invalid JSON'));
        return;
      }
      const v = validateInbound(msg);
      if (!v.ok) {
        send(env.error(`protocol violation: ${v.reason}`));
        return;
      }

      try {
        switch (msg.type) {
          case 'register':
            await handleRegister(msg);
            return;
          case 'prompt':
            await handlePrompt(msg);
            return;
          case 'tool_result':
            handleToolResult(msg);
            return;
          case 'cancel':
            await handleCancel(msg);
            return;
          case 'pong':
            alive = true;
            return;
        }
      } catch (err) {
        logger.error?.({ err, type: msg.type }, 'office-bridge.handler_failed');
        send(env.error(err.message || 'internal error'));
      }
    });

    ws.on('close', () => {
      clearInterval(heartbeat);
      if (clientId) {
        const unsub = sseUnsubs.get(clientId);
        if (unsub) { try { unsub(); } catch { /* noop */ } sseUnsubs.delete(clientId); }
        registry.detach(clientId, { reason: 'closed' });
      }
      logger.info?.({ clientId, sessionId, remoteAddr }, 'office-bridge.client_disconnected');
    });

    ws.on('error', (err) => {
      logger.warn?.({ err, clientId, sessionId }, 'office-bridge.socket_error');
    });

    // ─── handlers ─────────────────────────────────────────────────────

    async function handleRegister(msg) {
      // The add-in passes a clientId it generated (uuid), which serves as
      // the registry key. The chat session is created on demand: if the
      // add-in didn't provide one, mint a fresh standalone session anchored
      // to the host's first available workspace.
      clientId = msg.clientId;
      const host = msg.host;
      const filename = msg.filename || '';

      // Reuse the requested sessionId if it exists and is healthy; otherwise
      // create a fresh one. Allowing reuse means the user can close + reopen
      // Office without losing transcript history.
      let resolvedSessionId = msg.sessionId || null;
      let session = null;
      if (resolvedSessionId) {
        try { session = driver.getSession(resolvedSessionId); }
        catch { session = null; resolvedSessionId = null; }
      }
      if (!session) {
        const workspaces = driver.listWorkspaces();
        if (!workspaces.length) {
          send(env.error('No workspaces configured. Open the Cowork app and add a project first.'));
          ws.close(1011, 'no workspaces');
          return;
        }
        const ws0 = workspaces[0];
        const titleHint = filename ? `Office: ${filename}` : `Office (${host})`;
        const fresh = await driver.createSession({
          workspaceId: ws0.id,
          title: titleHint,
          // Inject the host context as an extra system prompt so the agent
          // knows which office_* tool family to prefer.
          extraSystemPrompt: officeSystemPrompt(host, filename),
        });
        resolvedSessionId = fresh.sessionId;
      }

      sessionId = resolvedSessionId;
      registry.attach({ clientId, sessionId, host, filename, send });

      // Mirror SSE events from the chat session into the add-in. We forward
      // streaming assistant text + the live tool execution status — the
      // agent-tool round-trip itself happens via the bridge's callTool().
      try {
        const unsub = driver.subscribe(sessionId, (wrapped) => {
          forwardSseToAddin(send, sessionId, wrapped);
        }, { replayHistory: false });
        sseUnsubs.set(clientId, unsub);
      } catch (err) {
        logger.warn?.({ err, sessionId }, 'office-bridge.sse_subscribe_failed');
      }

      send(env.sessionReady(sessionId, host, filename));
      logger.info?.({ clientId, sessionId, host, filename, remoteAddr }, 'office-bridge.client_registered');
    }

    async function handlePrompt(msg) {
      if (!sessionId || msg.sessionId !== sessionId) {
        send(env.error('prompt before register, or sessionId mismatch'));
        return;
      }
      // Fire-and-forget: the agent's reply will stream back via the SSE
      // mirror set up in handleRegister, and tool calls round-trip via
      // callTool(). We await sendUserMessage so any synchronous failure
      // (validation, locked session) surfaces as an `error` envelope.
      await driver.sendUserMessage(sessionId, { text: msg.text });
    }

    function handleToolResult(msg) {
      if (!clientId) {
        send(env.error('tool_result before register'));
        return;
      }
      const settled = registry.settleTool(clientId, msg);
      if (!settled) {
        // Late / duplicate / unknown requestId. Logged but not surfaced —
        // the add-in shouldn't be punished for cleaning up after a timeout.
        logger.debug?.({ clientId, requestId: msg.requestId }, 'office-bridge.tool_result_unknown');
      }
    }

    async function handleCancel(msg) {
      if (!sessionId || msg.sessionId !== sessionId) return;
      try { await driver.abort(sessionId); }
      catch (err) { send(env.error(`cancel failed: ${err.message}`)); }
    }
  });

  function shutdown() {
    for (const ws of wss.clients) {
      try { ws.close(1001, 'server shutting down'); } catch { /* noop */ }
    }
    for (const unsub of sseUnsubs.values()) {
      try { unsub(); } catch { /* noop */ }
    }
    sseUnsubs.clear();
    wss.close();
  }

  return { shutdown };
}

// Translate a wrapped SSE event into one or more bridge envelopes. We only
// forward shapes the add-in's task pane knows how to render — anything
// noisy (status pings, internal lifecycle) is dropped.
function forwardSseToAddin(send, sessionId, wrapped) {
  const ev = wrapped?.event || wrapped;
  if (!ev || typeof ev !== 'object') return;

  if (ev.type === 'message_start' && ev.message?.role === 'assistant') {
    send(env.agentText(sessionId, '', false));
    return;
  }
  if (ev.type === 'message_update' && ev.message?.role === 'assistant') {
    const text = extractAssistantText(ev.message);
    if (text) send(env.agentText(sessionId, text, false));
    return;
  }
  if (ev.type === 'message_end') {
    // Final flush — text already populated by message_update; we just mark
    // it final so the add-in stops the streaming cursor.
    send(env.agentText(sessionId, '', true));
    return;
  }
  if (ev.type === 'tool_execution_start' && ev.toolName) {
    send(env.toolStatus(sessionId, humaniseTool(ev.toolName), 'running'));
    return;
  }
  if (ev.type === 'tool_execution_end' && ev.toolName) {
    const isErr = ev.error || ev.isError;
    send(env.toolStatus(sessionId, humaniseTool(ev.toolName), isErr ? 'error' : 'done',
      isErr ? String(ev.error || 'tool error') : null));
    return;
  }
  if (ev.type === 'agent_text' || ev.type === 'agent_message' || ev.type === 'message_complete') {
    const text = typeof ev.text === 'string' ? ev.text : extractAssistantText(ev.message);
    if (text) send(env.agentText(sessionId, text, true));
  }
}

function extractAssistantText(message) {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content
    .filter((b) => b && (b.type === 'text' || (!b.type && typeof b.text === 'string')))
    .map((b) => b.text || '')
    .join('');
}

function humaniseTool(name) {
  return String(name || '').replace(/^office_(ppt|doc)_/, '').replace(/_/g, ' ');
}

function officeSystemPrompt(host, filename) {
  const tools = host === 'PowerPoint'
    ? 'office_ppt_get_outline, office_ppt_add_slide, office_ppt_delete_slide, office_ppt_set_slide_title, office_ppt_set_slide_body, office_ppt_add_bullet, office_ppt_select_slide'
    : 'office_doc_get_outline, office_doc_insert_paragraph, office_doc_set_paragraph_text, office_doc_apply_heading, office_doc_delete_paragraph, office_doc_replace_all';
  return [
    `You are co-editing the user's open ${host} ${filename ? `file "${filename}"` : 'file'} via the Cowork sidebar.`,
    `The user can see the document live next to the chat — every edit you make will appear in their ${host} window immediately.`,
    `Use the office_${host === 'PowerPoint' ? 'ppt' : 'doc'}_* tool family for ALL document mutations: ${tools}.`,
    `Always start by calling office_${host === 'PowerPoint' ? 'ppt' : 'doc'}_get_outline to see what exists before editing.`,
    `Do NOT use the presentation_* / document_* tools — those edit a separate in-memory file, not the user's open Office window.`
  ].join('\n');
}

export { SOCKET_PATH };
