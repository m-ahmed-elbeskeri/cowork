// Shape tests for the office_* tool family. Verifies every tool's name,
// description, and the no-Office-attached error path. Round-trip through
// the registry + bridge is exercised by injecting a fake connection so
// the test doesn't need a live WebSocket.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createOfficeBridgeTools } from '../lib/office-bridge/office-tools.js';
import { officeBridge, OfficeBridgeRegistry } from '../lib/office-bridge/registry.js';
import { ALL_TOOLS, PPT_TOOLS, DOC_TOOLS } from '../lib/office-bridge/op-protocol.js';

const sessionRef = { current: 'stub-session' };
const tools = createOfficeBridgeTools({ sessionRef });

function tool(name) {
  const t = tools.find((x) => x.name === name);
  if (!t) throw new Error(`tool not found: ${name}`);
  return t;
}

// ─── shape ─────────────────────────────────────────────────────────────

test('createOfficeBridgeTools throws without sessionRef', () => {
  assert.throws(() => createOfficeBridgeTools({}), /sessionRef required/);
});

test('every published office_* tool name has a matching tool object', () => {
  for (const name of ALL_TOOLS) {
    assert.ok(tools.find((t) => t.name === name), `missing tool: ${name}`);
  }
});

test('there are no extra tools beyond the published list', () => {
  const declared = new Set(tools.map((t) => t.name));
  for (const got of declared) {
    assert.ok(ALL_TOOLS.includes(got), `unexpected extra tool: ${got}`);
  }
  assert.equal(declared.size, ALL_TOOLS.length);
});

test('every tool carries a non-empty description and label', () => {
  for (const t of tools) {
    assert.ok(typeof t.description === 'string' && t.description.length > 8, `${t.name}: weak description`);
    assert.ok(typeof t.label === 'string' && t.label.length > 0, `${t.name}: missing label`);
  }
});

test('PPT tools mention "PowerPoint" in label, DOC tools mention Word/document', () => {
  for (const name of PPT_TOOLS) {
    assert.match(tool(name).label, /PPT/i, `${name}: label should reference PPT`);
  }
  for (const name of DOC_TOOLS) {
    assert.match(tool(name).label, /DOC/i, `${name}: label should reference DOC`);
  }
});

// ─── execute() — no-connection error path ──────────────────────────────

test('every office_* tool returns isError=true when no connection is attached', async () => {
  // Make sure the singleton has nothing for our session.
  for (const c of officeBridge.list()) officeBridge.detach(c.clientId);
  for (const t of tools) {
    const result = await t.execute('id-1', placeholderParamsFor(t.name));
    assert.equal(result.isError, true, `${t.name}: expected isError on no-connection`);
    assert.match(result.content[0].text, /No Office host attached/i, `${t.name}: wrong error text`);
  }
});

test('office_* tool returns isError=true when sessionRef is empty', async () => {
  const orphanTools = createOfficeBridgeTools({ sessionRef: { current: null } });
  const t = orphanTools.find((x) => x.name === 'office_ppt_get_outline');
  const result = await t.execute('id-1', {});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /No active session/);
});

// ─── execute() — happy path via injected connection ────────────────────

test('office_ppt_get_outline routes through the bridge and returns the result', async () => {
  // Pair a fake WS client with the stub session.
  const sentEnvelopes = [];
  officeBridge.attach({
    clientId: 'ot-client-1',
    sessionId: 'stub-session',
    host: 'PowerPoint',
    filename: 'fake.pptx',
    send: (env) => sentEnvelopes.push(env)
  });

  // Kick off the tool execute. It will await the bridge round-trip.
  const promise = tool('office_ppt_get_outline').execute('id-1', {});

  // The bridge must have sent exactly one tool_request envelope. Pull the
  // requestId from it and answer.
  await waitFor(() => sentEnvelopes.length === 1);
  assert.equal(sentEnvelopes[0].type, 'tool_request');
  assert.equal(sentEnvelopes[0].toolName, 'office_ppt_get_outline');
  const requestId = sentEnvelopes[0].requestId;

  officeBridge.settleTool('ot-client-1', { requestId, ok: true, result: { slideCount: 3, slides: [] } });

  const result = await promise;
  assert.equal(result.isError, undefined, 'no error on happy path');
  assert.match(result.content[0].text, /Outline fetched\./);
  assert.match(result.content[0].text, /"slideCount": 3/);

  // Cleanup so the next test starts clean.
  officeBridge.detach('ot-client-1');
});

test('office_doc_set_paragraph_text remaps snake_case params to camelCase over the wire', async () => {
  const sent = [];
  officeBridge.attach({
    clientId: 'ot-client-2',
    sessionId: 'stub-session',
    host: 'Word',
    filename: 'a.docx',
    send: (env) => sent.push(env)
  });
  const promise = tool('office_doc_set_paragraph_text').execute('id-1', {
    paragraph_id: 'pid-9',
    text: 'rewritten line'
  });
  await waitFor(() => sent.length === 1);
  assert.deepEqual(sent[0].params, { paragraphId: 'pid-9', text: 'rewritten line' });
  officeBridge.settleTool('ot-client-2', { requestId: sent[0].requestId, ok: true, result: { paragraphId: 'pid-9' } });
  await promise;
  officeBridge.detach('ot-client-2');
});

test('office_doc_replace_all forwards matchCase and returns the count', async () => {
  const sent = [];
  officeBridge.attach({
    clientId: 'ot-client-3',
    sessionId: 'stub-session',
    host: 'Word',
    filename: 'a.docx',
    send: (env) => sent.push(env)
  });
  const promise = tool('office_doc_replace_all').execute('id-1', {
    find: 'we', replace: 'the team', match_case: true
  });
  await waitFor(() => sent.length === 1);
  assert.deepEqual(sent[0].params, { find: 'we', replace: 'the team', matchCase: true });
  officeBridge.settleTool('ot-client-3', { requestId: sent[0].requestId, ok: true, result: { replaced: 7 } });
  const result = await promise;
  assert.match(result.content[0].text, /"replaced": 7/);
  officeBridge.detach('ot-client-3');
});

test('office_* tool surfaces add-in errors as isError', async () => {
  const sent = [];
  officeBridge.attach({
    clientId: 'ot-client-4',
    sessionId: 'stub-session',
    host: 'PowerPoint',
    filename: '',
    send: (env) => sent.push(env)
  });
  const promise = tool('office_ppt_delete_slide').execute('id-1', { slide_id: 'sld-only' });
  await waitFor(() => sent.length === 1);
  officeBridge.settleTool('ot-client-4', {
    requestId: sent[0].requestId, ok: false, error: 'Cannot delete the only slide.'
  });
  const result = await promise;
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /Cannot delete the only slide/);
  officeBridge.detach('ot-client-4');
});

// ─── isolated registry test (no singleton interference) ────────────────

test('an isolated OfficeBridgeRegistry can be constructed for parallel testing', () => {
  const r = new OfficeBridgeRegistry();
  assert.equal(r.list().length, 0);
  assert.equal(r.forSession('any'), null);
});

// ─── helpers ───────────────────────────────────────────────────────────

function placeholderParamsFor(name) {
  // Provide whatever required fields each tool's schema names. The tools
  // short-circuit on the no-connection error before the params actually
  // matter, so any non-empty object will do; this just keeps it readable.
  switch (name) {
    case 'office_ppt_get_outline':
    case 'office_doc_get_outline':
      return {};
    case 'office_ppt_delete_slide':
    case 'office_ppt_select_slide':
      return { slide_id: 'sld-1' };
    case 'office_ppt_set_slide_title':
      return { slide_id: 'sld-1', title: 'x' };
    case 'office_ppt_set_slide_body':
      return { slide_id: 'sld-1', body: ['x'] };
    case 'office_ppt_add_bullet':
      return { slide_id: 'sld-1', text: 'x' };
    case 'office_ppt_add_slide':
      return { title: 'x' };
    case 'office_doc_insert_paragraph':
      return { text: 'x' };
    case 'office_doc_set_paragraph_text':
      return { paragraph_id: 'p1', text: 'x' };
    case 'office_doc_apply_heading':
      return { paragraph_id: 'p1', style: 'Heading 1' };
    case 'office_doc_delete_paragraph':
      return { paragraph_id: 'p1' };
    case 'office_doc_replace_all':
      return { find: 'a', replace: 'b' };
    default:
      return {};
  }
}

async function waitFor(predicate, timeoutMs = 1000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`waitFor: condition did not become true within ${timeoutMs}ms`);
}
