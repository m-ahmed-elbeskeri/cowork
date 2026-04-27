// Wire protocol shared between the Cowork backend and the Office add-in's
// task pane. Every message over the WebSocket is a JSON envelope with a
// discriminator field `type`. Validators here are exhaustive — anything that
// doesn't match a known shape is rejected at the bridge boundary so the
// agent loop never sees malformed payloads.
//
// IMPORTANT: this file is also loaded by the browser-side add-in
// (taskpane.js mirrors these shapes via its own copy at
// office-addin/op-protocol.js — kept literally identical). Only emit
// pure ES module syntax that runs in both Node and modern browsers — no
// node-only imports, no top-level awaits.
//
// ─── envelope shapes ───────────────────────────────────────────────────
//
// Direction: add-in → server
//
//   { type: 'register', clientId, host: 'PowerPoint'|'Word', filename, version }
//   { type: 'prompt',   sessionId, text }
//   { type: 'tool_result', requestId, ok: true,  result: <any-json> }
//   { type: 'tool_result', requestId, ok: false, error: <string> }
//   { type: 'cancel',   sessionId }
//   { type: 'pong' }
//
// Direction: server → add-in
//
//   { type: 'session_ready', sessionId, host, filename }
//   { type: 'agent_text', sessionId, text, isFinal }
//   { type: 'tool_status', sessionId, label, status: 'running'|'done'|'error', detail? }
//   { type: 'tool_request', requestId, toolName, params }     // wait for tool_result
//   { type: 'error', message }
//   { type: 'ping' }
//
// Tool names the agent may emit (see office-tools.js). Both sides pin to this
// list; new tools must be added here AND in op-applier-{ppt,doc}.js so the
// add-in can apply them.

export const PPT_TOOLS = Object.freeze([
  'office_ppt_get_outline',
  'office_ppt_add_slide',
  'office_ppt_delete_slide',
  'office_ppt_set_slide_title',
  'office_ppt_set_slide_body',
  'office_ppt_add_bullet',
  'office_ppt_select_slide'
]);

export const DOC_TOOLS = Object.freeze([
  'office_doc_get_outline',
  'office_doc_insert_paragraph',
  'office_doc_set_paragraph_text',
  'office_doc_apply_heading',
  'office_doc_delete_paragraph',
  'office_doc_replace_all'
]);

export const ALL_TOOLS = Object.freeze([...PPT_TOOLS, ...DOC_TOOLS]);

const KNOWN_HOSTS = new Set(['PowerPoint', 'Word']);
const TOOL_STATUSES = new Set(['running', 'done', 'error']);

// Generic guard so each validator can short-circuit on bad input without
// throwing — the bridge converts a `null` return into an `error` envelope
// back at the sender, which is friendlier than a connection drop.
function isObject(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

// ─── inbound (add-in → server) ─────────────────────────────────────────

export function validateInbound(msg) {
  if (!isObject(msg) || typeof msg.type !== 'string') {
    return { ok: false, reason: 'envelope must be an object with a string `type`' };
  }
  switch (msg.type) {
    case 'register': {
      if (typeof msg.clientId !== 'string' || !msg.clientId) return bad('register: clientId required');
      if (!KNOWN_HOSTS.has(msg.host)) return bad(`register: host must be one of ${[...KNOWN_HOSTS].join(', ')}`);
      if (typeof msg.filename !== 'string') return bad('register: filename must be a string (may be empty)');
      return ok();
    }
    case 'prompt': {
      if (typeof msg.sessionId !== 'string' || !msg.sessionId) return bad('prompt: sessionId required');
      if (typeof msg.text !== 'string' || !msg.text.trim()) return bad('prompt: text must be a non-empty string');
      return ok();
    }
    case 'tool_result': {
      if (typeof msg.requestId !== 'string' || !msg.requestId) return bad('tool_result: requestId required');
      if (typeof msg.ok !== 'boolean') return bad('tool_result: ok must be a boolean');
      if (msg.ok === false && typeof msg.error !== 'string') return bad('tool_result: error must be a string when ok=false');
      // result may be any JSON value (including null/undefined) — no further check.
      return ok();
    }
    case 'cancel': {
      if (typeof msg.sessionId !== 'string' || !msg.sessionId) return bad('cancel: sessionId required');
      return ok();
    }
    case 'pong':
      return ok();
    default:
      return bad(`unknown inbound type: ${msg.type}`);
  }
}

// ─── outbound (server → add-in) ────────────────────────────────────────

export function validateOutbound(msg) {
  if (!isObject(msg) || typeof msg.type !== 'string') {
    return { ok: false, reason: 'envelope must be an object with a string `type`' };
  }
  switch (msg.type) {
    case 'session_ready': {
      if (typeof msg.sessionId !== 'string' || !msg.sessionId) return bad('session_ready: sessionId required');
      if (!KNOWN_HOSTS.has(msg.host)) return bad('session_ready: host invalid');
      return ok();
    }
    case 'agent_text': {
      if (typeof msg.sessionId !== 'string' || !msg.sessionId) return bad('agent_text: sessionId required');
      if (typeof msg.text !== 'string') return bad('agent_text: text must be a string');
      if (typeof msg.isFinal !== 'boolean') return bad('agent_text: isFinal must be a boolean');
      return ok();
    }
    case 'tool_status': {
      if (typeof msg.sessionId !== 'string' || !msg.sessionId) return bad('tool_status: sessionId required');
      if (typeof msg.label !== 'string') return bad('tool_status: label must be a string');
      if (!TOOL_STATUSES.has(msg.status)) return bad(`tool_status: status must be one of ${[...TOOL_STATUSES].join(', ')}`);
      return ok();
    }
    case 'tool_request': {
      if (typeof msg.requestId !== 'string' || !msg.requestId) return bad('tool_request: requestId required');
      if (typeof msg.toolName !== 'string' || !ALL_TOOLS.includes(msg.toolName)) {
        return bad(`tool_request: toolName must be one of the published office_* tools, got "${msg.toolName}"`);
      }
      if (!isObject(msg.params)) return bad('tool_request: params must be an object');
      return ok();
    }
    case 'error': {
      if (typeof msg.message !== 'string') return bad('error: message must be a string');
      return ok();
    }
    case 'ping':
      return ok();
    default:
      return bad(`unknown outbound type: ${msg.type}`);
  }
}

function ok() { return { ok: true, reason: null }; }
function bad(reason) { return { ok: false, reason }; }

// Convenience constructors — same envelope shape, just less typing in
// callers. Each returns a fresh object so callers may freely mutate.

export const env = {
  sessionReady: (sessionId, host, filename) => ({ type: 'session_ready', sessionId, host, filename }),
  agentText:    (sessionId, text, isFinal)  => ({ type: 'agent_text', sessionId, text, isFinal: !!isFinal }),
  toolStatus:   (sessionId, label, status, detail) =>
    detail ? { type: 'tool_status', sessionId, label, status, detail }
           : { type: 'tool_status', sessionId, label, status },
  toolRequest:  (requestId, toolName, params) => ({ type: 'tool_request', requestId, toolName, params: params || {} }),
  error:        (message) => ({ type: 'error', message: String(message || 'unknown error') }),
  ping:         () => ({ type: 'ping' }),
};
