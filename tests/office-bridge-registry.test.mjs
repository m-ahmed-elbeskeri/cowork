// Registry tests — exercise the in-memory map + tool-call round-trip
// without going through the WebSocket. Uses a fresh OfficeBridgeRegistry
// per test (the module also exports a singleton, but tests should never
// share global state).

import test from 'node:test';
import assert from 'node:assert/strict';
import { OfficeBridgeRegistry } from '../server/lib/office-bridge/registry.js';

function makeFakeSend() {
  const sent = [];
  const send = (envelope) => sent.push(envelope);
  return { send, sent };
}

// ─── attach / detach ───────────────────────────────────────────────────

test('attach validates required fields', () => {
  const r = new OfficeBridgeRegistry();
  assert.throws(() => r.attach({}), /clientId required/);
  assert.throws(() => r.attach({ clientId: 'c' }), /sessionId required/);
  assert.throws(() => r.attach({ clientId: 'c', sessionId: 's' }), /host must be PowerPoint\|Word/);
  assert.throws(() => r.attach({ clientId: 'c', sessionId: 's', host: 'PowerPoint' }), /send fn required/);
});

test('attach + forSession + forClient lookups', () => {
  const r = new OfficeBridgeRegistry();
  const { send } = makeFakeSend();
  const rec = r.attach({ clientId: 'c1', sessionId: 's1', host: 'Word', filename: 'a.docx', send });
  assert.equal(r.forSession('s1'), rec);
  assert.equal(r.forClient('c1'), rec);
  assert.equal(r.forSession('nope'), null);
  assert.equal(r.forClient('nope'), null);
});

test('attach with the same sessionId evicts the previous connection', () => {
  const r = new OfficeBridgeRegistry();
  const a = makeFakeSend();
  const b = makeFakeSend();
  const events = [];
  r.subscribe((ev) => events.push(ev));

  r.attach({ clientId: 'c1', sessionId: 's1', host: 'PowerPoint', filename: '', send: a.send });
  r.attach({ clientId: 'c2', sessionId: 's1', host: 'PowerPoint', filename: '', send: b.send });

  assert.equal(r.forClient('c1'), null, 'old client evicted');
  assert.ok(r.forClient('c2'), 'new client attached');
  // detach event for the evicted client must include reason='replaced'.
  const detach = events.find((e) => e.type === 'detach' && e.clientId === 'c1');
  assert.ok(detach, 'detach event emitted for evicted client');
  assert.equal(detach.reason, 'replaced');
});

test('detach clears both indices and rejects pending tool calls', async () => {
  const r = new OfficeBridgeRegistry();
  const { send } = makeFakeSend();
  r.attach({ clientId: 'c1', sessionId: 's1', host: 'Word', filename: '', send });
  const pending = r.callTool('s1', 'office_doc_get_outline', {});
  // Detach BEFORE the (never arriving) tool_result.
  r.detach('c1', { reason: 'closed' });
  await assert.rejects(pending, /Office connection closed before tool/);
  assert.equal(r.forSession('s1'), null);
  assert.equal(r.forClient('c1'), null);
});

test('list snapshot returns sanitised public records', () => {
  const r = new OfficeBridgeRegistry();
  const { send } = makeFakeSend();
  r.attach({ clientId: 'c1', sessionId: 's1', host: 'PowerPoint', filename: 'x.pptx', send });
  const list = r.list();
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0]).sort(),
    ['attachedAt', 'clientId', 'filename', 'host', 'pendingCount', 'sessionId']);
  // No `send` or `pending` map leaked.
  assert.equal(list[0].send, undefined);
  assert.equal(list[0].pending, undefined);
});

// ─── callTool / settleTool ─────────────────────────────────────────────

test('callTool rejects when no connection is attached', async () => {
  const r = new OfficeBridgeRegistry();
  await assert.rejects(
    r.callTool('s-nope', 'office_ppt_get_outline', {}),
    /No Office host attached to session s-nope/
  );
});

test('callTool sends a valid tool_request envelope and resolves on settleTool ok=true', async () => {
  const r = new OfficeBridgeRegistry();
  const { send, sent } = makeFakeSend();
  r.attach({ clientId: 'c1', sessionId: 's1', host: 'PowerPoint', filename: '', send });

  const promise = r.callTool('s1', 'office_ppt_add_slide', { title: 'New', body: ['a', 'b'] });
  // The send() call must have happened synchronously with a valid envelope.
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'tool_request');
  assert.equal(sent[0].toolName, 'office_ppt_add_slide');
  assert.deepEqual(sent[0].params, { title: 'New', body: ['a', 'b'] });
  const requestId = sent[0].requestId;
  assert.ok(requestId, 'requestId assigned');

  // Simulate the add-in answering.
  const settled = r.settleTool('c1', { requestId, ok: true, result: { slideId: 'sld-9' } });
  assert.equal(settled, true);
  const out = await promise;
  assert.deepEqual(out, { slideId: 'sld-9' });
});

test('callTool rejects with the supplied error on settleTool ok=false', async () => {
  const r = new OfficeBridgeRegistry();
  const { send, sent } = makeFakeSend();
  r.attach({ clientId: 'c1', sessionId: 's1', host: 'Word', filename: '', send });

  const promise = r.callTool('s1', 'office_doc_get_outline', {});
  const requestId = sent[0].requestId;
  r.settleTool('c1', { requestId, ok: false, error: 'paragraph not found' });
  await assert.rejects(promise, /paragraph not found/);
});

test('settleTool returns false for unknown / late requestIds', () => {
  const r = new OfficeBridgeRegistry();
  const { send } = makeFakeSend();
  r.attach({ clientId: 'c1', sessionId: 's1', host: 'PowerPoint', filename: '', send });
  const out = r.settleTool('c1', { requestId: 'never-sent', ok: true, result: {} });
  assert.equal(out, false);
});

test('callTool rejects when send() throws synchronously (e.g. socket closed)', async () => {
  const r = new OfficeBridgeRegistry();
  const send = () => { throw new Error('socket closed'); };
  r.attach({ clientId: 'c1', sessionId: 's1', host: 'PowerPoint', filename: '', send });
  await assert.rejects(r.callTool('s1', 'office_ppt_get_outline', {}), /socket closed/);
});

// ─── pushTo + subscribe ────────────────────────────────────────────────

test('pushTo validates the envelope and forwards on success', () => {
  const r = new OfficeBridgeRegistry();
  const { send, sent } = makeFakeSend();
  r.attach({ clientId: 'c1', sessionId: 's1', host: 'PowerPoint', filename: '', send });

  // Valid: returns true, envelope reaches the send().
  const ok = r.pushTo('s1', { type: 'agent_text', sessionId: 's1', text: 'hi', isFinal: false });
  assert.equal(ok, true);
  assert.equal(sent.length, 1);

  // No connection: returns false without throwing.
  const noConn = r.pushTo('nope', { type: 'ping' });
  assert.equal(noConn, false);

  // Invalid envelope: throws (caller should not have built it).
  assert.throws(
    () => r.pushTo('s1', { type: 'agent_text', sessionId: 's1' }),
    /pushTo: invalid envelope/
  );
});

test('subscribe + unsubscribe receive attach/detach events', () => {
  const r = new OfficeBridgeRegistry();
  const { send } = makeFakeSend();
  const events = [];
  const unsub = r.subscribe((ev) => events.push(ev));

  r.attach({ clientId: 'c1', sessionId: 's1', host: 'Word', filename: 'a.docx', send });
  r.detach('c1');
  unsub();
  r.attach({ clientId: 'c2', sessionId: 's2', host: 'Word', filename: 'b.docx', send });

  // Two events captured before unsub: attach + detach.
  assert.equal(events.length, 2);
  assert.equal(events[0].type, 'attach');
  assert.equal(events[1].type, 'detach');
});

test('subscribe listener errors do not crash the bridge', () => {
  const r = new OfficeBridgeRegistry();
  r.subscribe(() => { throw new Error('listener boom'); });
  // Just ensuring this does not throw.
  const { send } = makeFakeSend();
  r.attach({ clientId: 'c1', sessionId: 's1', host: 'Word', filename: '', send });
  r.detach('c1');
});
