// Wire-protocol tests for the Office add-in bridge. The protocol module is
// loaded twice: once from the server-side path (the canonical one) and once
// from the browser-side mirror in office-addin/. The test asserts the two
// stay byte-for-byte aligned on:
//
//   · the published tool list (PPT_TOOLS, DOC_TOOLS, ALL_TOOLS)
//   · the validator behaviour (validateInbound / validateOutbound)
//
// Drift between the two would silently break the live-Office round-trip
// without any production error — caught here at test time instead.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PPT_TOOLS as ServerPpt,
  DOC_TOOLS as ServerDoc,
  ALL_TOOLS as ServerAll,
  validateInbound as serverValidateInbound,
  validateOutbound as serverValidateOutbound,
  env
} from '../server/lib/office-bridge/op-protocol.js';
import {
  PPT_TOOLS as ClientPpt,
  DOC_TOOLS as ClientDoc,
  ALL_TOOLS as ClientAll,
  validateInbound as clientValidateInbound,
  validateOutbound as clientValidateOutbound
} from '../office-addin/op-protocol.js';

// ─── server / client parity ───────────────────────────────────────────

test('PPT_TOOLS is identical between server and add-in', () => {
  assert.deepEqual([...ClientPpt], [...ServerPpt]);
});

test('DOC_TOOLS is identical between server and add-in', () => {
  assert.deepEqual([...ClientDoc], [...ServerDoc]);
});

test('ALL_TOOLS = PPT_TOOLS + DOC_TOOLS, no duplicates', () => {
  assert.deepEqual([...ServerAll], [...ServerPpt, ...ServerDoc]);
  assert.equal(new Set(ServerAll).size, ServerAll.length, 'no duplicate tool names');
});

test('every tool name follows the office_{ppt,doc}_<verb> convention', () => {
  for (const name of ServerAll) {
    assert.match(name, /^office_(ppt|doc)_[a-z][a-z_]+$/, `unexpected tool name: ${name}`);
  }
});

// ─── inbound validator (add-in -> server) ─────────────────────────────

test('validateInbound rejects non-objects', () => {
  for (const v of [null, undefined, 'string', 42, [], true]) {
    assert.equal(serverValidateInbound(v).ok, false);
    assert.equal(clientValidateInbound(v).ok, false);
  }
});

test('validateInbound accepts a valid register envelope', () => {
  const msg = { type: 'register', clientId: 'abc-123', host: 'PowerPoint', filename: 'deck.pptx' };
  assert.equal(serverValidateInbound(msg).ok, true);
  assert.equal(clientValidateInbound(msg).ok, true);
});

test('validateInbound rejects register with missing fields', () => {
  const cases = [
    { type: 'register' },
    { type: 'register', clientId: '' },
    { type: 'register', clientId: 'x', host: 'Excel', filename: '' },         // wrong host
    { type: 'register', clientId: 'x', host: 'Word' },                         // missing filename
    { type: 'register', clientId: 'x', host: 'Word', filename: 12 },           // wrong filename type
  ];
  for (const c of cases) {
    const r = serverValidateInbound(c);
    assert.equal(r.ok, false, `should reject: ${JSON.stringify(c)}`);
    assert.equal(typeof r.reason, 'string');
  }
});

test('validateInbound accepts prompt + tool_result + cancel + pong', () => {
  const inputs = [
    { type: 'prompt', sessionId: 'sess1', text: 'hello' },
    { type: 'tool_result', requestId: 'r1', ok: true, result: { foo: 1 } },
    { type: 'tool_result', requestId: 'r1', ok: false, error: 'boom' },
    { type: 'cancel', sessionId: 'sess1' },
    { type: 'pong' }
  ];
  for (const m of inputs) {
    assert.equal(serverValidateInbound(m).ok, true, `should accept: ${m.type}`);
  }
});

test('validateInbound rejects empty prompt text', () => {
  for (const text of ['', '   ', '\n\n']) {
    const r = serverValidateInbound({ type: 'prompt', sessionId: 'x', text });
    assert.equal(r.ok, false);
  }
});

test('validateInbound rejects tool_result with ok=false but no error', () => {
  const r = serverValidateInbound({ type: 'tool_result', requestId: 'r1', ok: false });
  assert.equal(r.ok, false);
});

test('validateInbound rejects unknown type', () => {
  const r = serverValidateInbound({ type: 'mystery' });
  assert.equal(r.ok, false);
  assert.match(r.reason, /unknown inbound type: mystery/);
});

// ─── outbound validator (server -> add-in) ────────────────────────────

test('validateOutbound accepts every published envelope shape', () => {
  const cases = [
    env.sessionReady('sess1', 'PowerPoint', 'deck.pptx'),
    env.sessionReady('sess1', 'Word', ''),
    env.agentText('sess1', 'streaming chunk', false),
    env.agentText('sess1', '', true),
    env.toolStatus('sess1', 'add slide', 'running'),
    env.toolStatus('sess1', 'set slide title', 'done'),
    env.toolStatus('sess1', 'set slide title', 'error', 'placeholder missing'),
    env.toolRequest('req-1', 'office_ppt_get_outline', {}),
    env.toolRequest('req-1', 'office_doc_insert_paragraph', { text: 'hi' }),
    env.error('boom'),
    env.ping()
  ];
  for (const m of cases) {
    assert.equal(serverValidateOutbound(m).ok, true, `should accept: ${m.type}/${m.toolName || ''}`);
    assert.equal(clientValidateOutbound(m).ok, true, `client should also accept: ${m.type}`);
  }
});

test('validateOutbound rejects tool_request with unpublished tool', () => {
  const m = env.toolRequest('r1', 'office_ppt_secret_op', {});
  // env.toolRequest doesn't validate; the validator is the gatekeeper.
  const r = serverValidateOutbound(m);
  assert.equal(r.ok, false);
  assert.match(r.reason, /must be one of the published office_\* tools/);
});

test('validateOutbound rejects tool_request with non-object params', () => {
  const r = serverValidateOutbound({
    type: 'tool_request',
    requestId: 'r1',
    toolName: 'office_ppt_get_outline',
    params: 'not-an-object'
  });
  assert.equal(r.ok, false);
  assert.match(r.reason, /params must be an object/);
});

test('validateOutbound rejects tool_status with unknown status', () => {
  const r = serverValidateOutbound({
    type: 'tool_status', sessionId: 's', label: 'x', status: 'half-done'
  });
  assert.equal(r.ok, false);
});

test('env.toolStatus omits the detail field when no detail provided', () => {
  const m = env.toolStatus('s', 'add slide', 'running');
  assert.equal(Object.prototype.hasOwnProperty.call(m, 'detail'), false);
});

test('env.toolStatus includes detail when provided', () => {
  const m = env.toolStatus('s', 'add slide', 'error', 'shape missing');
  assert.equal(m.detail, 'shape missing');
});
