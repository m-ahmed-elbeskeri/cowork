// Cowork sidebar — entry point.
//
// Boot sequence:
//   1. Wait for `Office.onReady` so we know which host (Word | PowerPoint)
//      we're loaded inside.
//   2. Open a WebSocket to the Cowork backend at ws://localhost:3001/api/office/socket.
//   3. Send `register` with a generated clientId, host name, and the open
//      file's name (best-effort — Office's API for this varies by host).
//   4. Render the sidebar UI and wait for user input.
//
// Runtime contract:
//   · The UI never directly mutates the Office document. Mutation requests
//     come from the backend as `tool_request` envelopes; we hand them to
//     the matching applier (op-applier-ppt.js / op-applier-doc.js) and
//     send the result back as `tool_result`.
//   · Streaming agent text arrives as repeated `agent_text` envelopes
//     with `isFinal: false`, then a final one with `isFinal: true`. The
//     bubble is updated in place.
//   · Tool status arrives as `tool_status` envelopes; we render a small
//     card in the message stream + a "live" strip at the bottom while
//     anything is running.
//
// Failure mode: if the WebSocket drops, we attempt a reconnect with
// exponential backoff up to 30 s. The user sees the status pill go red
// and a system message in the stream explaining what happened.

import { pptHandlers } from './op-applier-ppt.js';
import { docHandlers } from './op-applier-doc.js';
import { validateOutbound } from './op-protocol.js';

// ─── module state ─────────────────────────────────────────────────────

const state = {
  host: null,            // 'PowerPoint' | 'Word' once Office.onReady fires
  filename: '',
  clientId: generateClientId(),
  sessionId: null,       // assigned by server on session_ready
  ws: null,
  reconnectDelay: 1000,
  status: 'connecting',  // 'connecting' | 'connected' | 'busy' | 'down'
  isStreaming: false,
  streamingBubble: null, // DOM node currently being filled by agent_text
  liveStripCount: 0,
};

// Combined handler registry. Office host gates which subset is callable
// at runtime (see `applyToolRequest`), but we register both so a
// PowerPoint→Word session swap doesn't require a reload.
const HANDLERS = { ...pptHandlers, ...docHandlers };

// ─── DOM refs ─────────────────────────────────────────────────────────

const $ = (sel) => document.querySelector(`[data-role="${sel}"]`);

const refs = {
  status:        () => $('status'),
  statusDot:     () => $('status-dot'),
  statusLabel:   () => $('status-label'),
  hostName:      () => $('host-name'),
  filename:      () => $('filename'),
  emptyHost:     () => $('empty-host'),
  emptyExample:  () => $('empty-example'),
  suggestions:   () => $('suggestions'),
  empty:         () => $('empty'),
  messages:      () => $('messages'),
  toolStrip:     () => $('tool-strip'),
  composer:      () => $('composer'),
  input:         () => $('input'),
  send:          () => $('send'),
  cancel:        () => $('cancel'),
};

// ─── Office.onReady → start everything ────────────────────────────────

Office.onReady((info) => {
  // info.host is 'PowerPoint' | 'Word' | 'Excel' | etc. We support the
  // first two; anything else gets a polite "wrong host" empty state.
  if (info.host === Office.HostType.PowerPoint) {
    state.host = 'PowerPoint';
  } else if (info.host === Office.HostType.Word) {
    state.host = 'Word';
  } else {
    showFatal(`Cowork supports Word and PowerPoint. This host (${info.host}) is not supported.`);
    return;
  }
  state.filename = readFilename(info);
  applyHostUi();
  bindComposer();
  connect();
});

// ─── UI helpers ───────────────────────────────────────────────────────

function applyHostUi() {
  refs.hostName().textContent = state.host;
  refs.filename().textContent = state.filename || 'no file';
  const hostNoun = state.host === 'PowerPoint' ? 'deck' : 'document';
  refs.emptyHost().textContent = hostNoun;
  refs.emptyExample().textContent = state.host === 'PowerPoint'
    ? '"rewrite slide 3 as a two-column comparison"'
    : '"add a 3-bullet executive summary at the top"';
  renderSuggestions();
}

function renderSuggestions() {
  const container = refs.suggestions();
  container.innerHTML = '';
  const tips = state.host === 'PowerPoint'
    ? [
        'Add a title slide',
        'Tighten every bullet across the deck',
        'Insert an agenda slide after slide 1',
        'Summarise this deck in one slide',
      ]
    : [
        'Tighten this paragraph',
        'Add a 3-bullet executive summary',
        'Restructure as Heading 1 / 2 / 3',
        'Replace every "we" with "the team"',
      ];
  for (const t of tips) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cowork-suggestion';
    btn.textContent = t;
    btn.addEventListener('click', () => {
      refs.input().value = t;
      autosizeInput();
      refs.input().focus();
      updateSendDisabled();
    });
    container.appendChild(btn);
  }
}

function setStatus(next, label) {
  state.status = next;
  refs.status().setAttribute('data-state', next);
  refs.statusLabel().textContent = label;
}

function showFatal(message) {
  // Replace the empty state with a permanent error banner; the composer
  // is hidden because there's nothing to send.
  const empty = refs.empty();
  empty.innerHTML = '';
  const h = document.createElement('h2');
  h.className = 'cowork-empty-title';
  h.textContent = 'Cowork can\'t run here';
  const p = document.createElement('p');
  p.className = 'cowork-empty-hint';
  p.textContent = message;
  empty.appendChild(h);
  empty.appendChild(p);
  refs.composer().style.display = 'none';
}

// ─── messages ─────────────────────────────────────────────────────────

function hideEmpty() {
  const empty = refs.empty();
  if (empty && empty.parentNode) empty.classList.add('hidden');
}

function appendUserMessage(text) {
  hideEmpty();
  const node = document.createElement('div');
  node.className = 'cowork-msg cowork-msg-user';
  node.textContent = text;
  refs.messages().appendChild(node);
  scrollToBottom();
}

function appendSystemMessage(text) {
  hideEmpty();
  const node = document.createElement('div');
  node.className = 'cowork-msg cowork-msg-system';
  node.textContent = text;
  refs.messages().appendChild(node);
  scrollToBottom();
  return node;
}

function appendErrorMessage(text) {
  hideEmpty();
  const node = document.createElement('div');
  node.className = 'cowork-msg cowork-msg-error';
  node.textContent = text;
  refs.messages().appendChild(node);
  scrollToBottom();
}

function ensureStreamingBubble() {
  if (state.streamingBubble) return state.streamingBubble;
  hideEmpty();
  const node = document.createElement('div');
  node.className = 'cowork-msg cowork-msg-ai cowork-msg-streaming';
  node.textContent = '';
  refs.messages().appendChild(node);
  state.streamingBubble = node;
  scrollToBottom();
  return node;
}

function appendToolCard({ label, status, detail }) {
  hideEmpty();
  const card = document.createElement('div');
  card.className = 'cowork-tc';
  card.setAttribute('data-status', status);
  card.dataset.label = label;
  card.innerHTML =
    `<span class="cowork-tc-glyph">${status === 'running' ? '<span class="spin"></span>' : status === 'error' ? '!' : '✓'}</span>` +
    `<span class="cowork-tc-label"></span>` +
    `<span class="cowork-tc-detail"></span>`;
  card.querySelector('.cowork-tc-label').textContent = label;
  if (detail) card.querySelector('.cowork-tc-detail').textContent = detail;
  refs.messages().appendChild(card);
  scrollToBottom();
  return card;
}

function updateToolCardStatus(label, status, detail) {
  // Find the most recent card with this label still in `running`.
  const cards = refs.messages().querySelectorAll(`[data-status="running"]`);
  for (let i = cards.length - 1; i >= 0; i--) {
    if (cards[i].dataset.label === label) {
      cards[i].setAttribute('data-status', status);
      cards[i].querySelector('.cowork-tc-glyph').innerHTML =
        status === 'error' ? '!' : '✓';
      if (detail) cards[i].querySelector('.cowork-tc-detail').textContent = detail;
      return;
    }
  }
  // Fall back to creating a fresh card if we missed the start event.
  appendToolCard({ label, status, detail });
}

function showLiveStrip(label) {
  state.liveStripCount += 1;
  const strip = refs.toolStrip();
  strip.classList.remove('hidden');
  strip.innerHTML = `<span class="spin"></span><span>${escapeHtml(label)}</span>`;
}

function hideLiveStrip() {
  state.liveStripCount = Math.max(0, state.liveStripCount - 1);
  if (state.liveStripCount === 0) {
    const strip = refs.toolStrip();
    strip.classList.add('hidden');
    strip.innerHTML = '';
  }
}

function scrollToBottom() {
  const m = refs.messages();
  m.scrollTop = m.scrollHeight;
}

// ─── composer ─────────────────────────────────────────────────────────

function bindComposer() {
  const form = refs.composer();
  const input = refs.input();
  const send = refs.send();
  const cancel = refs.cancel();

  input.addEventListener('input', () => { autosizeInput(); updateSendDisabled(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    submit();
  });
  cancel.addEventListener('click', () => {
    if (state.ws && state.sessionId) {
      sendEnvelope({ type: 'cancel', sessionId: state.sessionId });
      appendSystemMessage('Cancelled.');
      finishStreaming();
    }
  });
  updateSendDisabled();
}

function autosizeInput() {
  const input = refs.input();
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 200) + 'px';
}

function updateSendDisabled() {
  const text = (refs.input().value || '').trim();
  refs.send().disabled = !text || state.status === 'down' || state.isStreaming;
  refs.cancel().hidden = !state.isStreaming;
}

function submit() {
  const input = refs.input();
  const text = (input.value || '').trim();
  if (!text) return;
  if (!state.sessionId) {
    appendErrorMessage('Not connected to the Cowork backend yet — try again in a second.');
    return;
  }
  appendUserMessage(text);
  input.value = '';
  autosizeInput();
  state.isStreaming = true;
  setStatus('busy', 'Working…');
  updateSendDisabled();
  sendEnvelope({ type: 'prompt', sessionId: state.sessionId, text });
}

function finishStreaming() {
  state.isStreaming = false;
  state.streamingBubble = null;
  if (state.status !== 'down') setStatus('connected', 'Ready');
  updateSendDisabled();
}

// ─── WebSocket transport ──────────────────────────────────────────────

function connect() {
  setStatus('connecting', 'Connecting…');
  // wss:// + port 3002 against 127.0.0.1 (NOT localhost) — the dev cert
  // generated by `office-addin-dev-certs install` has CN=127.0.0.1 with
  // no `localhost` SAN, so any URL using `localhost` triggers a TLS
  // hostname-mismatch and WebView2 silently rejects the connection.
  // Office's Trusted-Catalog validator also requires HTTPS for the
  // manifest's SourceLocation, hence the wss + 3002 combination.
  const url = 'wss://127.0.0.1:3002/api/office/socket';
  let ws;
  try { ws = new WebSocket(url); }
  catch (err) {
    handleSocketDown(`Couldn't reach Cowork backend (${err.message}). Retrying…`);
    return;
  }
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.reconnectDelay = 1000;
    setStatus('connecting', 'Registering…');
    sendEnvelope({
      type: 'register',
      clientId: state.clientId,
      host: state.host,
      filename: state.filename,
      sessionId: state.sessionId, // null on first connect; reused on reconnect
    });
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); }
    catch { return; }
    handleEnvelope(msg);
  });

  ws.addEventListener('close', () => {
    state.ws = null;
    handleSocketDown(`Disconnected from Cowork backend. Retrying in ${Math.round(state.reconnectDelay / 1000)}s…`);
    setTimeout(connect, state.reconnectDelay);
    state.reconnectDelay = Math.min(state.reconnectDelay * 2, 30_000);
  });

  ws.addEventListener('error', () => {
    // The 'close' handler runs right after — let it manage the reconnect.
  });
}

function handleSocketDown(message) {
  setStatus('down', 'Offline');
  if (state.isStreaming) {
    appendErrorMessage(message);
    finishStreaming();
  }
}

function sendEnvelope(envelope) {
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    handleSocketDown('Cannot send — Cowork backend is offline.');
    return;
  }
  try { state.ws.send(JSON.stringify(envelope)); }
  catch (err) { handleSocketDown(`Send failed: ${err.message}`); }
}

// ─── inbound envelope dispatch ────────────────────────────────────────

function handleEnvelope(msg) {
  // Validate locally so a buggy server doesn't crash the sidebar.
  const v = validateOutbound(msg);
  if (!v.ok) {
    console.warn('[cowork] dropped invalid envelope:', v.reason, msg);
    return;
  }
  switch (msg.type) {
    case 'session_ready':
      state.sessionId = msg.sessionId;
      setStatus('connected', 'Ready');
      updateSendDisabled();
      return;
    case 'agent_text':
      handleAgentText(msg);
      return;
    case 'tool_status':
      handleToolStatus(msg);
      return;
    case 'tool_request':
      void handleToolRequest(msg);
      return;
    case 'error':
      appendErrorMessage(msg.message);
      finishStreaming();
      return;
    case 'ping':
      sendEnvelope({ type: 'pong' });
      return;
  }
}

function handleAgentText({ text, isFinal }) {
  if (text) {
    const bubble = ensureStreamingBubble();
    // Replace, don't append — the server sends the cumulative message
    // text in `message_update` events, mirroring how the in-app editor
    // handles streaming.
    bubble.textContent = text;
    scrollToBottom();
  }
  if (isFinal) {
    if (state.streamingBubble) state.streamingBubble.classList.remove('cowork-msg-streaming');
    finishStreaming();
  }
}

function handleToolStatus({ label, status, detail }) {
  if (status === 'running') {
    appendToolCard({ label, status, detail });
    showLiveStrip(label);
  } else {
    updateToolCardStatus(label, status, detail);
    hideLiveStrip();
  }
}

async function handleToolRequest({ requestId, toolName, params }) {
  const handler = HANDLERS[toolName];
  if (!handler) {
    sendEnvelope({ type: 'tool_result', requestId, ok: false, error: `Unknown tool: ${toolName}` });
    return;
  }
  // Refuse to call a PPT handler when we're loaded in Word, and vice-versa.
  // Lets the agent fail gracefully if it picks the wrong family.
  const isPpt = toolName.startsWith('office_ppt_');
  const isDoc = toolName.startsWith('office_doc_');
  if (isPpt && state.host !== 'PowerPoint') {
    sendEnvelope({ type: 'tool_result', requestId, ok: false, error: `Tool ${toolName} is only available in PowerPoint; the sidebar is loaded in ${state.host}.` });
    return;
  }
  if (isDoc && state.host !== 'Word') {
    sendEnvelope({ type: 'tool_result', requestId, ok: false, error: `Tool ${toolName} is only available in Word; the sidebar is loaded in ${state.host}.` });
    return;
  }
  try {
    const result = await handler(params || {});
    sendEnvelope({ type: 'tool_result', requestId, ok: true, result });
  } catch (err) {
    sendEnvelope({ type: 'tool_result', requestId, ok: false, error: err?.message || String(err) });
  }
}

// ─── helpers ──────────────────────────────────────────────────────────

function readFilename(info) {
  // Office.context.document.url is undocumented across hosts and often
  // returns full paths in PowerPoint vs basenames in Word. Best-effort
  // extraction: take the trailing component, decoded, with the extension.
  try {
    const url = Office?.context?.document?.url || info?.document?.url || '';
    if (!url) return '';
    const cleaned = String(url).replace(/[\\/]+$/, '');
    const name = cleaned.split(/[\\/]/).pop() || '';
    return decodeURIComponent(name);
  } catch {
    return '';
  }
}

function generateClientId() {
  // Office's task pane runs in a sandboxed iframe; crypto.randomUUID is
  // available in modern Office (post-2022). Fall back to a Math.random
  // chain if not — collision risk is fine for a per-process key.
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'cowork-' + Math.random().toString(36).slice(2, 10) + '-' + Date.now().toString(36);
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
