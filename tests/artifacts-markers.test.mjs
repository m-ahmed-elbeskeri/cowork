import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseArtifactMarkers,
  detectArtifactsAllModes,
  collectFromTranscript
} from '../renderer/features/artifacts/artifacts.js';
import {
  MARKERS_INSTRUCTION,
  buildArtifactsContext,
  wrapUserMessageWithArtifacts,
  unwrapArtifactsPayload,
  isWrappedArtifactsPayload
} from '../renderer/features/artifacts/context.js';

// ─── parseArtifactMarkers ──────────────────────────────────────────────────

test('parseArtifactMarkers returns [] on empty / non-string input', () => {
  assert.deepEqual(parseArtifactMarkers(''), []);
  assert.deepEqual(parseArtifactMarkers(null), []);
  assert.deepEqual(parseArtifactMarkers(undefined), []);
  assert.deepEqual(parseArtifactMarkers(42), []);
});

test('parseArtifactMarkers extracts id/type/title/body from a basic tag', () => {
  const text = `Here you go:

<artifact id="todo-app" type="react" title="Todo App">
function App(){ return <h1>Hi</h1>; }
</artifact>

Let me know.`;
  const out = parseArtifactMarkers(text);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'todo-app');
  assert.equal(out[0].kind, 'react');
  assert.equal(out[0].title, 'Todo App');
  assert.match(out[0].body, /function App/);
  assert.ok(!out[0].body.startsWith('\n'));
});

test('parseArtifactMarkers resolves KIND_MAP aliases (jsx, tsx, py, js)', () => {
  const parts = [
    '<artifact id="a1" type="jsx" title="A">x</artifact>',
    '<artifact id="a2" type="tsx" title="B">y</artifact>',
    '<artifact id="a3" type="py"  title="C">z</artifact>',
    '<artifact id="a4" type="js"  title="D">w</artifact>'
  ].join('\n');
  const out = parseArtifactMarkers(parts);
  assert.equal(out.length, 4);
  assert.deepEqual(out.map((m) => m.kind), ['react', 'react', 'python', 'javascript']);
});

test('parseArtifactMarkers skips markers with missing id', () => {
  const out = parseArtifactMarkers('<artifact type="react" title="No id">x</artifact>');
  assert.deepEqual(out, []);
});

test('parseArtifactMarkers skips markers with unrecognised type', () => {
  const out = parseArtifactMarkers('<artifact id="a" type="bogus" title="No type">x</artifact>');
  assert.deepEqual(out, []);
});

test('parseArtifactMarkers handles attributes in any order, with single/double/no quotes', () => {
  const out = parseArtifactMarkers(`<artifact title='Hello' type=react id=my-id>content</artifact>`);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'my-id');
  assert.equal(out[0].kind, 'react');
  assert.equal(out[0].title, 'Hello');
});

test('parseArtifactMarkers extracts multiple markers in source order', () => {
  const text = `
<artifact id="a" type="html" title="A">1</artifact>
<artifact id="b" type="svg" title="B">2</artifact>
  `;
  const out = parseArtifactMarkers(text);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((m) => m.id), ['a', 'b']);
  assert.ok(out[0].start < out[1].start);
});

test('parseArtifactMarkers preserves nested code fences in body', () => {
  const text = [
    '<artifact id="demo" type="react" title="Demo">',
    '```jsx',
    'const App = () => <p>Hi</p>;',
    '```',
    '</artifact>'
  ].join('\n');
  const out = parseArtifactMarkers(text);
  assert.equal(out.length, 1);
  assert.match(out[0].body, /```jsx/);
  assert.match(out[0].body, /```\s*$/);
});

test('parseArtifactMarkers ignores an unterminated tag (regex requires close)', () => {
  const out = parseArtifactMarkers('<artifact id="a" type="react" title="X">no close here');
  assert.deepEqual(out, []);
});

test('parseArtifactMarkers captures a version attribute when provided', () => {
  const out = parseArtifactMarkers('<artifact id="a" type="react" title="X" version="3">x</artifact>');
  assert.equal(out[0].version, 3);
});

test('parseArtifactMarkers defaults title when absent', () => {
  const out = parseArtifactMarkers('<artifact id="a" type="react">x</artifact>');
  assert.equal(out.length, 1);
  assert.equal(typeof out[0].title, 'string');
  assert.ok(out[0].title.length > 0);
});

// ─── detectArtifactsAllModes ───────────────────────────────────────────────

test('detectArtifactsAllModes prefers markers when present', () => {
  const text = [
    '```html',
    '<p>fence</p>',
    '```',
    '<artifact id="explicit" type="react" title="Explicit">const x = 1;</artifact>'
  ].join('\n');
  const out = detectArtifactsAllModes(text);
  assert.equal(out.length, 1);
  assert.equal(out[0].fromMarker, true);
  assert.equal(out[0].id, 'explicit');
});

test('detectArtifactsAllModes falls back to fences when no markers', () => {
  const text = '```mermaid\ngraph TD; A-->B\n```';
  const out = detectArtifactsAllModes(text);
  assert.equal(out.length, 1);
  assert.equal(out[0].fromMarker, false);
  assert.equal(out[0].kind, 'mermaid');
});

// ─── collectFromTranscript — merge-by-id across turns ─────────────────────

test('collectFromTranscript: marker id deduped across turns, latest content wins', () => {
  const transcript = [
    { role: 'user', content: 'start' },
    {
      role: 'assistant',
      content: [{ type: 'text', text: '<artifact id="todo" type="react" title="Todo v1">V1-BODY</artifact>' }]
    },
    { role: 'user', content: 'refactor' },
    {
      role: 'assistant',
      content: [{ type: 'text', text: '<artifact id="todo" type="react" title="Todo v2">V2-BODY</artifact>' }]
    }
  ];
  const out = collectFromTranscript(transcript);
  assert.equal(out.length, 1, 'one panel entry for a reused id');
  assert.equal(out[0].id, 'todo');
  assert.equal(out[0].code, 'V2-BODY');
  assert.equal(out[0].title, 'Todo v2');
  assert.equal(out[0].messageIndex, 3, 'messageIndex tracks the latest mention');
  assert.equal(out[0].fromMarker, true);
});

test('collectFromTranscript: markers coexist with fence fallback on other messages', () => {
  const transcript = [
    {
      role: 'assistant',
      content: [{ type: 'text', text: '```html\n<p>plain fence</p>\n```' }]
    },
    {
      role: 'assistant',
      content: [{ type: 'text', text: '<artifact id="x" type="react" title="X">x</artifact>' }]
    }
  ];
  const out = collectFromTranscript(transcript);
  assert.equal(out.length, 2);
  const ids = out.map((a) => a.id);
  assert.ok(ids.includes('x'));
  const fenceArtifact = out.find((a) => a.fromMarker === false);
  assert.ok(fenceArtifact);
  assert.equal(fenceArtifact.kind, 'html');
});

test('collectFromTranscript: messages that use markers ignore fences in the same text', () => {
  const mixed = [
    '```html',
    '<p>should be ignored</p>',
    '```',
    '<artifact id="x" type="react" title="X">x</artifact>'
  ].join('\n');
  const transcript = [{ role: 'assistant', content: [{ type: 'text', text: mixed }] }];
  const out = collectFromTranscript(transcript);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, 'x');
  assert.equal(out[0].fromMarker, true);
});

test('collectFromTranscript: user messages never contribute markers', () => {
  const transcript = [
    { role: 'user', content: '<artifact id="evil" type="react" title="Evil">x</artifact>' }
  ];
  const out = collectFromTranscript(transcript);
  assert.deepEqual(out, []);
});

// ─── context.buildArtifactsContext ────────────────────────────────────────

test('buildArtifactsContext returns empty string when no artifacts', () => {
  assert.equal(buildArtifactsContext({ artifacts: [] }), '');
  assert.equal(buildArtifactsContext({}), '');
});

test('buildArtifactsContext inlines a single small artifact in full', () => {
  const out = buildArtifactsContext({
    artifacts: [{ id: 'a', kind: 'react', lang: 'jsx', title: 'A', code: 'const x = 1;' }]
  });
  assert.match(out, /<artifacts_context>/);
  assert.match(out, /\[artifact id="a" type="react" title="A"\]/);
  assert.match(out, /```jsx[\s\S]*const x = 1;/);
  assert.match(out, /<\/artifacts_context>$/);
});

test('buildArtifactsContext orders by lastTouched desc', () => {
  const artifacts = [
    { id: 'older', kind: 'html',  lang: 'html', title: 'Older', code: 'OLD' },
    { id: 'newer', kind: 'html',  lang: 'html', title: 'Newer', code: 'NEW' }
  ];
  const lastTouched = new Map([['older', 1], ['newer', 9]]);
  const out = buildArtifactsContext({ artifacts, lastTouched });
  const olderAt = out.indexOf('Older');
  const newerAt = out.indexOf('Newer');
  assert.ok(newerAt < olderAt, 'most-recently-touched appears first');
});

test('buildArtifactsContext degrades to stubs for artifacts over budget', () => {
  const artifacts = [
    { id: 'keep', kind: 'python', lang: 'py', title: 'Keep', code: 'x = 1' },
    { id: 'drop', kind: 'python', lang: 'py', title: 'Drop', code: 'x = 2'.repeat(500) }
  ];
  const lastTouched = new Map([['keep', 9], ['drop', 1]]);
  const out = buildArtifactsContext({ artifacts, lastTouched, maxChars: 600 });
  assert.match(out, /Keep/);
  assert.match(out, /\[artifact id="drop"[^\]]+lines=/);
  assert.match(out, /content not inlined this turn/);
});

test('buildArtifactsContext truncates when only one oversized artifact exists', () => {
  const big = { id: 'big', kind: 'python', lang: 'py', title: 'Big', code: 'x = 1\n'.repeat(2000) };
  const out = buildArtifactsContext({ artifacts: [big], maxChars: 1000 });
  assert.match(out, /truncated=true/);
  assert.match(out, /characters omitted to fit context budget/);
  // maxChars is a soft cap; preamble + fence overhead add a small fixed extra.
  // The key invariant is "much smaller than the raw artifact body".
  assert.ok(out.length < String(big.code).length / 4,
    `output length ${out.length} should be far smaller than raw body ${big.code.length}`);
});

// ─── context.wrapUserMessageWithArtifacts ─────────────────────────────────

test('wrapUserMessageWithArtifacts emits instruction + context + user wrapper', () => {
  const out = wrapUserMessageWithArtifacts({
    userText: 'hi',
    artifacts: [{ id: 'a', kind: 'react', lang: 'jsx', title: 'A', code: 'const x = 1;' }]
  });
  assert.match(out, /<artifacts_instruction>/);
  assert.match(out, /<\/artifacts_instruction>/);
  assert.match(out, /<artifacts_context>/);
  assert.match(out, /<user_message>\s*hi\s*<\/user_message>$/);
});

test('wrapUserMessageWithArtifacts includes MARKERS_INSTRUCTION contents', () => {
  const out = wrapUserMessageWithArtifacts({ userText: 'x', artifacts: [] });
  // Touchstones from the instruction text
  assert.match(out, /<artifact id="stable-id"/);
  assert.match(out, /Reuse the SAME id when/);
  assert.match(out, /<user_message>\s*x\s*<\/user_message>$/);
});

test('MARKERS_INSTRUCTION lists all supported types', () => {
  for (const t of ['html', 'svg', 'mermaid', 'react', 'javascript', 'python', 'csv']) {
    assert.ok(MARKERS_INSTRUCTION.includes(t), 'should mention ' + t);
  }
});

test('wrapUserMessageWithArtifacts with no artifacts still carries the instruction', () => {
  const out = wrapUserMessageWithArtifacts({ userText: 'hello', artifacts: [] });
  assert.match(out, /<artifacts_instruction>/);
  // The string "<artifacts_context>" appears inside MARKERS_INSTRUCTION as
  // prose, so we must look for it as a newline-anchored block header instead
  // of any substring match.
  assert.ok(!/\n<artifacts_context>\n/.test(out), 'no artifacts_context block when no artifacts');
});

// ─── unwrap (chat-display reverse) ────────────────────────────────────────

test('unwrapArtifactsPayload: returns raw text unchanged when not wrapped', () => {
  assert.equal(unwrapArtifactsPayload('hi'), 'hi');
  assert.equal(unwrapArtifactsPayload(''), '');
  assert.equal(unwrapArtifactsPayload(null), '');
  assert.equal(unwrapArtifactsPayload(undefined), '');
});

test('unwrapArtifactsPayload: extracts user_message from a full wrap', () => {
  const wrapped = wrapUserMessageWithArtifacts({ userText: 'make a diagram of uber', artifacts: [] });
  assert.equal(unwrapArtifactsPayload(wrapped), 'make a diagram of uber');
});

test('unwrapArtifactsPayload: extracts user_message when artifacts context is present', () => {
  const wrapped = wrapUserMessageWithArtifacts({
    userText: 'tweak the color',
    artifacts: [{ id: 'todo', kind: 'react', lang: 'jsx', title: 'Todo', code: 'const A = () => <p/>;' }]
  });
  assert.equal(unwrapArtifactsPayload(wrapped), 'tweak the color');
});

test('unwrapArtifactsPayload: preserves multiline user message content', () => {
  const multiline = 'line 1\nline 2\nline 3';
  const wrapped = wrapUserMessageWithArtifacts({ userText: multiline, artifacts: [] });
  assert.equal(unwrapArtifactsPayload(wrapped), multiline);
});

test('isWrappedArtifactsPayload: detects wrapping only on the full shape', () => {
  const wrapped = wrapUserMessageWithArtifacts({ userText: 'x', artifacts: [] });
  assert.equal(isWrappedArtifactsPayload(wrapped), true);
  assert.equal(isWrappedArtifactsPayload('just a plain message'), false);
  // A user-typed message that merely mentions the tag name should not be
  // misidentified as wrapped.
  assert.equal(isWrappedArtifactsPayload('I like <user_message> as a tag name'), false);
});
