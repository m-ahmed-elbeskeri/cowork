// Browser-side mirror of server/lib/office-bridge/op-protocol.js. Kept
// literally identical (tests/office-protocol.test.mjs imports both and
// asserts ALL_TOOLS matches) so a drift between the add-in and the bridge
// is caught at test time. Pure ES modules, no Node imports — runs inside
// Office's task-pane iframe.
//
// If you change anything here, change the matching server file too.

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

function isObject(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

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
