// Shape tests for the `browser_act` tool. The manager is faked so we
// don't need a real Chromium binary — we're testing the action grammar
// and the tool→manager method dispatch, not Playwright itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserActTool, createBrowserTools } from '../lib/browser/browser-tools.js';

function fakeManager(overrides = {}) {
  // Sane stubs for every method the tool can call. Each returns a probe
  // object so the test can assert what was forwarded.
  const calls = [];
  const stub = (name) => async (...args) => {
    calls.push({ name, args });
    return overrides[name] ? overrides[name](...args) : { ok: true, name };
  };
  const m = {
    open: stub('open'),
    close: stub('close'),
    navigate: stub('navigate'),
    click: stub('click'),
    type: stub('type'),
    press: stub('press'),
    scroll: stub('scroll'),
    screenshot: stub('screenshot'),
    extract: stub('extract'),
    waitFor: stub('waitFor'),
    evaluate: stub('evaluate'),
    newTab: stub('newTab'),
    switchTab: stub('switchTab'),
    closeTab: stub('closeTab'),
    accessibilityTree: stub('accessibilityTree'),
    clickById: stub('clickById'),
    typeById: stub('typeById'),
    pressById: stub('pressById'),
    hoverById: stub('hoverById'),
    scrollIntoView: stub('scrollIntoView'),
    waitForStability: stub('waitForStability'),
    runActions: stub('runActions'),
    getPageContent: stub('getPageContent'),
    describe: () => overrides.describe ? overrides.describe() : null,
    list: () => [],
    detectInstalled: () => null
  };
  return { m, calls };
}

const sessionRef = { current: 'chat-test-1' };

// ─── shape ────────────────────────────────────────────────────────────────

test('createBrowserActTool requires either manager or getManager', () => {
  assert.throws(() => createBrowserActTool({ sessionRef }), /manager.*getManager/);
});

test('createBrowserActTool requires sessionRef', () => {
  const { m } = fakeManager();
  assert.throws(() => createBrowserActTool({ manager: m }), /sessionRef required/);
});

test('createBrowserTools returns a single tool named browser_act', () => {
  const { m } = fakeManager();
  const tools = createBrowserTools({ manager: m, sessionRef });
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, 'browser_act');
});

test('browser_act has a label and a non-trivial description', () => {
  const { m } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  assert.equal(tool.label, 'Browser');
  assert.ok(tool.description.length > 200, 'description should describe the action grammar');
  assert.match(tool.description, /SKILL\.md/i, 'description should point at the skill');
  // Action list should be in the description.
  for (const a of ['open', 'navigate', 'click', 'type', 'screenshot', 'extract', 'evaluate', 'tab.new', 'tab.switch', 'tab.close']) {
    assert.match(tool.description, new RegExp(a.replace('.', '\\.')), `description missing action: ${a}`);
  }
});

// ─── execute() — happy path ──────────────────────────────────────────────

test('browser_act open forwards mode and viewport to manager', async () => {
  const { m, calls } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const out = await tool.execute('call-1', { action: 'open', mode: 'sandbox', viewportWidth: 1000 });
  assert.equal(out.content[0].type, 'text');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'open');
  assert.equal(calls[0].args[0].chatSessionId, 'chat-test-1');
  assert.equal(calls[0].args[0].mode, 'sandbox');
  assert.equal(calls[0].args[0].viewportWidth, 1000);
});

test('browser_act open falls through to saved settings when params omit mode/engine', async () => {
  const { m, calls } = fakeManager();
  const [tool] = createBrowserTools({
    manager: m,
    sessionRef,
    getSettings: () => ({ engine: 'msedge', mode: 'incognito' })
  });
  await tool.execute('call-2', { action: 'open' });
  assert.equal(calls[0].name, 'open');
  assert.equal(calls[0].args[0].mode, 'incognito');
  assert.equal(calls[0].args[0].engine, 'msedge');
});

test('browser_act open: explicit params win over saved settings', async () => {
  const { m, calls } = fakeManager();
  const [tool] = createBrowserTools({
    manager: m,
    sessionRef,
    getSettings: () => ({ engine: 'msedge', mode: 'incognito' })
  });
  await tool.execute('call-3', { action: 'open', mode: 'sandbox', engine: 'chrome' });
  assert.equal(calls[0].args[0].mode, 'sandbox');
  assert.equal(calls[0].args[0].engine, 'chrome');
});

test('browser_act navigate threads url through to manager.navigate', async () => {
  const { m, calls } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  await tool.execute('call-2', { action: 'navigate', url: 'https://example.com' });
  assert.equal(calls[0].name, 'navigate');
  assert.equal(calls[0].args[1].url, 'https://example.com');
});

test('browser_act click forwards selector or coordinates', async () => {
  const { m, calls } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  await tool.execute('c1', { action: 'click', selector: 'button' });
  await tool.execute('c2', { action: 'click', x: 100, y: 200 });
  assert.equal(calls[0].args[1].selector, 'button');
  assert.equal(calls[1].args[1].x, 100);
  assert.equal(calls[1].args[1].y, 200);
});

test('browser_act screenshot returns an image content block + text', async () => {
  const { m } = fakeManager({
    screenshot: async () => ({
      url: 'https://example.com',
      bytes: 1234,
      mime: 'image/png',
      base64: 'AAAAA'
    })
  });
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const out = await tool.execute('s1', { action: 'screenshot' });
  const types = out.content.map((c) => c.type);
  assert.deepEqual(types, ['image', 'text']);
  assert.equal(out.content[0].source.media_type, 'image/png');
  assert.equal(out.content[0].source.data, 'AAAAA');
  // base64 should be elided in details to avoid bloating logs.
  assert.notEqual(out.details.base64, 'AAAAA');
});

test('browser_act extract puts the value into the text content block', async () => {
  const { m } = fakeManager({
    extract: async () => ({ selector: 'h1', kind: 'text', value: 'Hello world' })
  });
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const out = await tool.execute('e1', { action: 'extract', selector: 'h1' });
  assert.equal(out.content[0].text, 'Hello world');
});

test('browser_act tab.new / tab.switch / tab.close forward to the right method', async () => {
  const { m, calls } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  await tool.execute('t1', { action: 'tab.new', url: 'https://b.test' });
  await tool.execute('t2', { action: 'tab.switch', index: 2 });
  await tool.execute('t3', { action: 'tab.close', index: 1 });
  assert.equal(calls[0].name, 'newTab');
  assert.equal(calls[0].args[1].url, 'https://b.test');
  assert.equal(calls[1].name, 'switchTab');
  assert.equal(calls[1].args[1].index, 2);
  assert.equal(calls[2].name, 'closeTab');
  assert.equal(calls[2].args[1].index, 1);
});

// ─── execute() — error / guard paths ─────────────────────────────────────

test('browser_act with no active chat returns a clean error', async () => {
  const { m } = fakeManager();
  const localRef = { current: null };
  const [tool] = createBrowserTools({ manager: m, sessionRef: localRef });
  const out = await tool.execute('x1', { action: 'open' });
  assert.match(out.content[0].text, /no active chat/i);
});

test('browser_act with unknown action returns a clean error', async () => {
  const { m } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const out = await tool.execute('x2', { action: 'frobnicate' });
  assert.match(out.content[0].text, /unknown action/);
});

test('browser_act surfaces a clean error when the lazy manager fails to load', async () => {
  const [tool] = [createBrowserActTool({
    getManager: async () => { throw new Error('playwright missing'); },
    sessionRef
  })];
  const out = await tool.execute('x3', { action: 'open' });
  assert.match(out.content[0].text, /failed to load Playwright/);
  assert.match(out.content[0].text, /playwright missing/);
});

test('browser_act forwards manager errors as text content', async () => {
  const { m } = fakeManager({
    navigate: async () => { throw new Error('Target page crashed'); }
  });
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const out = await tool.execute('x4', { action: 'navigate', url: 'a.test' });
  assert.match(out.content[0].text, /navigate failed/);
  assert.match(out.content[0].text, /Target page crashed/);
});

// ─── tree-aware primitives ────────────────────────────────────────────────

test('browser_act tree forwards to manager.accessibilityTree', async () => {
  const { m, calls } = fakeManager({
    accessibilityTree: async () => ({ url: 'https://x.test', title: 'X', xml: '<RootWebArea id="1"/>', nodeCount: 1, truncated: false })
  });
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const out = await tool.execute('t-tree', { action: 'tree', maxBytes: 1000 });
  assert.equal(calls[0].name, 'accessibilityTree');
  assert.equal(calls[0].args[1].maxBytes, 1000);
  assert.match(out.content[0].text, /<RootWebArea id="1"/);
});

test('browser_act click_id forwards id and button to manager.clickById', async () => {
  const { m, calls } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  await tool.execute('cid-1', { action: 'click_id', id: 7, button: 'right' });
  assert.equal(calls[0].name, 'clickById');
  assert.equal(calls[0].args[1].id, 7);
  assert.equal(calls[0].args[1].button, 'right');
});

test('browser_act type_id forwards id, text, clear, delay', async () => {
  const { m, calls } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  await tool.execute('tid-1', { action: 'type_id', id: 12, text: 'hi', clear: false, delay: 50 });
  assert.equal(calls[0].name, 'typeById');
  assert.equal(calls[0].args[1].id, 12);
  assert.equal(calls[0].args[1].text, 'hi');
  assert.equal(calls[0].args[1].clear, false);
  assert.equal(calls[0].args[1].delay, 50);
});

test('browser_act batch forwards actions array to manager.runActions', async () => {
  const { m, calls } = fakeManager({
    runActions: async () => ({ completed: true, steps: [{ index: 0, action: 'click_id', ok: true }] })
  });
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const actions = [{ action: 'click_id', id: 1 }, { action: 'type_id', id: 2, text: 'x' }];
  const out = await tool.execute('b-1', { action: 'batch', actions, continueOnError: true });
  assert.equal(calls[0].name, 'runActions');
  assert.deepEqual(calls[0].args[1], actions);
  assert.equal(calls[0].args[2].continueOnError, true);
  assert.match(out.content[0].text, /batch: completed/);
});

test('browser_act batch surfaces a clean error when actions is missing', async () => {
  const { m } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const out = await tool.execute('b-2', { action: 'batch' });
  assert.match(out.content[0].text, /actions must be an array/);
});

test('browser_act wait_stability forwards timeoutMs and networkIdleMs', async () => {
  const { m, calls } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  await tool.execute('ws-1', { action: 'wait_stability', timeoutMs: 3000, networkIdleMs: 800 });
  assert.equal(calls[0].name, 'waitForStability');
  assert.equal(calls[0].args[1].timeoutMs, 3000);
  assert.equal(calls[0].args[1].networkIdleMs, 800);
});

// ─── high-level verbs ────────────────────────────────────────────────────

test('browser_act act returns the verb-unavailable message when no model wired', async () => {
  const { m } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const out = await tool.execute('a-1', { action: 'act', goal: 'do thing' });
  assert.match(out.content[0].text, /unavailable in this build/);
  assert.match(out.content[0].text, /\\?tree`|tree/);   // points at the primitive fallback
});

test('browser_act check returns the verb-unavailable message when no model wired', async () => {
  const { m } = fakeManager();
  const [tool] = createBrowserTools({ manager: m, sessionRef });
  const out = await tool.execute('c-1', { action: 'check', statement: 'foo' });
  assert.match(out.content[0].text, /unavailable in this build/);
});

test('browser_act act runs the verb when model + complete are wired', async () => {
  // Fake `complete` that returns: planner → 1 step; actor → task_done.
  const responses = [
    JSON.stringify({ explanation: 'go', steps: ['click thing'] }),
    JSON.stringify({ reasoning: 'r', actions: [{ action: 'task_done', evidence: 'observed' }] })
  ];
  const queue = [...responses];
  const fakeComplete = async () => ({
    content: [{ type: 'text', text: queue.shift() || '' }]
  });

  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: 'https://x.test', xml: '<r/>', nodeCount: 1, truncated: false }),
    screenshot: async () => ({ url: 'https://x.test', mime: 'image/jpeg', base64: 'AAA', bytes: 3 })
  });
  const [tool] = createBrowserTools({
    manager: m,
    sessionRef,
    getModel: () => ({ provider: 'fake', id: 'm' }),
    complete: fakeComplete
  });
  const out = await tool.execute('a-2', { action: 'act', goal: 'do it' });
  assert.match(out.content[0].text, /act: completed/);
  assert.match(out.content[0].text, /evidence: observed/);
});

test('browser_act find returns id when the verb resolves', async () => {
  const fakeComplete = async () => ({
    content: [{ type: 'text', text: JSON.stringify({ id: 5, role: 'button', name: 'Go', reasoning: 'm' }) }]
  });
  const { m } = fakeManager({
    accessibilityTree: async () => ({ url: '', xml: '<r/>', nodeCount: 1 })
  });
  const [tool] = createBrowserTools({
    manager: m, sessionRef,
    getModel: () => ({ provider: 'fake', id: 'm' }),
    complete: fakeComplete
  });
  const out = await tool.execute('f-1', { action: 'find', description: 'go button' });
  assert.match(out.content[0].text, /id=5 role=button/);
});
