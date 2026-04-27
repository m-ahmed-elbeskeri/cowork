// Pure-function tests for the accessibility pruner. We don't launch
// Chromium — the pruner takes a synthetic CDP node array and returns
// `{xml, idMap}`. That seam is the test target.

import test from 'node:test';
import assert from 'node:assert/strict';

import { pruneNodesForTest } from '../lib/browser/accessibility.js';

// Build a CDP-style node graph from a small, readable spec. Each entry
// in `nodes` accepts `{nodeId, role, name?, value?, ignored?, props?,
// children?, backendDOMNodeId?}`. Children are passed as IDs; the
// builder fills in `childIds` for you.
function makeNodes(spec) {
  const out = [];
  for (const n of spec) {
    out.push({
      nodeId: String(n.nodeId),
      role: { type: 'role', value: n.role },
      name: n.name != null ? { type: 'computedString', value: n.name } : undefined,
      value: n.value != null ? { type: 'string', value: n.value } : undefined,
      ignored: !!n.ignored,
      properties: (n.props || []).map((p) => ({
        name: p.name,
        value: typeof p.value === 'boolean'
          ? { type: 'boolean', value: p.value }
          : { type: 'string', value: String(p.value) }
      })),
      childIds: (n.children || []).map(String),
      backendDOMNodeId: n.backendDOMNodeId ?? Number(n.nodeId) + 100
    });
  }
  return out;
}

test('emits a button with id, name, role and the right backend mapping', () => {
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    { nodeId: 2, role: 'button', name: 'Sign in', backendDOMNodeId: 1024 }
  ]);
  const { xml, idMap } = pruneNodesForTest(nodes);
  assert.match(xml, /<RootWebArea id="1"/);
  assert.match(xml, /<button id="2" name="Sign in"\s*\/>/);
  // simplifiedId 2 → backendDOMNodeId 1024 (the button)
  const entry = idMap.get(2);
  assert.equal(entry.backendDOMNodeId, 1024);
  assert.equal(entry.role, 'button');
});

test('flattens StaticText children into parent text', () => {
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    { nodeId: 2, role: 'paragraph', children: [3] },
    { nodeId: 3, role: 'StaticText', name: 'hello world' }
  ]);
  const { xml, idMap } = pruneNodesForTest(nodes);
  // StaticText itself shouldn't appear in the output as an element.
  assert.doesNotMatch(xml, /<StaticText/);
  // Its text content should be inlined into the paragraph.
  assert.match(xml, /<paragraph[^>]*>hello world<\/paragraph>/);
  // No id was assigned to the StaticText.
  assert.equal(idMap.size, 2);
});

test('drops ignored nodes and hoists their children', () => {
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    { nodeId: 2, role: 'generic', ignored: true, children: [3] },
    { nodeId: 3, role: 'link', name: 'Home' }
  ]);
  const { xml, idMap } = pruneNodesForTest(nodes);
  assert.doesNotMatch(xml, /<generic/);
  assert.match(xml, /<link[^>]*name="Home"/);
  // RootWebArea + link, no generic.
  assert.equal(idMap.size, 2);
});

test('drops empty generic wrappers but keeps generic with a name', () => {
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2, 3] },
    { nodeId: 2, role: 'generic', children: [] },              // dropped
    { nodeId: 3, role: 'generic', name: 'Toolbar', children: [4] },
    { nodeId: 4, role: 'button', name: 'Bold' }
  ]);
  const { xml } = pruneNodesForTest(nodes);
  // Two generics — only the named one survives.
  const matches = xml.match(/<generic/g) || [];
  assert.equal(matches.length, 1);
  assert.match(xml, /name="Toolbar"/);
});

test('strips redundant child text out of parent name', () => {
  // A button whose accessible name equals its visible label — common
  // React pattern. After prune, the button's `name` attribute should
  // be cleared so the LLM doesn't see the label twice.
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    { nodeId: 2, role: 'button', name: 'Sign in', children: [3] },
    { nodeId: 3, role: 'StaticText', name: 'Sign in' }
  ]);
  const { xml } = pruneNodesForTest(nodes);
  // The "Sign in" text should appear exactly once: as the inner text
  // of the button (from the StaticText flatten), not as a name attr.
  const nameMatches = xml.match(/name="Sign in"/g) || [];
  const innerMatches = xml.match(/>Sign in</g) || [];
  assert.equal(nameMatches.length, 0);
  assert.equal(innerMatches.length, 1);
});

test('filters skipped properties (focusable, focused, atomic, …)', () => {
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    {
      nodeId: 2, role: 'textbox', name: 'Email',
      props: [
        { name: 'focusable', value: true },
        { name: 'focused', value: false },
        { name: 'required', value: true },
        { name: 'atomic', value: true },
        { name: 'placeholder', value: 'you@example.com' }
      ]
    }
  ]);
  const { xml } = pruneNodesForTest(nodes);
  assert.doesNotMatch(xml, /focusable=/);
  assert.doesNotMatch(xml, /focused=/);
  assert.doesNotMatch(xml, /atomic=/);
  // Real props survive.
  assert.match(xml, /required="true"/);
  assert.match(xml, /placeholder="you@example\.com"/);
});

test('drops boolean false but keeps boolean true', () => {
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    {
      nodeId: 2, role: 'checkbox', name: 'agree',
      props: [
        { name: 'checked', value: false },
        { name: 'disabled', value: true }
      ]
    }
  ]);
  const { xml } = pruneNodesForTest(nodes);
  assert.doesNotMatch(xml, /checked=/);
  assert.match(xml, /disabled="true"/);
});

test('idMap is dense, sequential, and starts at 1', () => {
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2, 3, 4] },
    { nodeId: 2, role: 'button', name: 'A' },
    { nodeId: 3, role: 'button', name: 'B' },
    { nodeId: 4, role: 'button', name: 'C' }
  ]);
  const { idMap } = pruneNodesForTest(nodes);
  // Root + 3 buttons.
  assert.equal(idMap.size, 4);
  for (let i = 1; i <= 4; i++) assert.ok(idMap.has(i), `missing id ${i}`);
});

test('sanitizes role names with weird characters', () => {
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    { nodeId: 2, role: 'directory pane!' }                // spaces + bang
  ]);
  const { xml } = pruneNodesForTest(nodes);
  // Sanitized to alphanumerics — spaces and ! are stripped.
  assert.match(xml, /<directorypane/);
});

test('truncates very long name attributes', () => {
  const longName = 'x'.repeat(500);
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    { nodeId: 2, role: 'button', name: longName }
  ]);
  const { xml } = pruneNodesForTest(nodes);
  // Should not contain the full 500-char string; should contain the
  // ellipsis marker.
  assert.ok(!xml.includes(longName));
  assert.match(xml, /…/);
});

test('handles an empty node list cleanly', () => {
  const { xml, idMap } = pruneNodesForTest([]);
  assert.equal(xml, '');
  assert.equal(idMap.size, 0);
});

test('escapes XML special characters in names and properties', () => {
  const nodes = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    {
      nodeId: 2, role: 'button',
      name: 'Click <here> & "now"',
      props: [{ name: 'aria-label', value: '<b>bold</b>' }]
    }
  ]);
  const { xml } = pruneNodesForTest(nodes);
  // The raw characters must be escaped in the emitted XML.
  assert.ok(!/Click <here>/.test(xml));
  assert.match(xml, /Click &lt;here&gt;/);
  assert.match(xml, /&quot;now&quot;/);
  assert.match(xml, /&lt;b&gt;bold&lt;\/b&gt;/);
});

test('iframe splice mounts child-frame root under the iframe element', () => {
  // The parent frame has an iframe element with backendDOMNodeId 700.
  // The child frame's root should be spliced as that iframe's child.
  const parent = makeNodes([
    { nodeId: 1, role: 'RootWebArea', children: [2] },
    { nodeId: 2, role: 'iframe', name: 'Embedded', backendDOMNodeId: 700 }
  ]).map((n) => ({ ...n, __frameId: 'main' }));
  const child = makeNodes([
    { nodeId: 10, role: 'RootWebArea', children: [11] },
    { nodeId: 11, role: 'button', name: 'In iframe' }
  ]).map((n) => ({ ...n, __frameId: 'child' }));

  const all = [...parent, ...child];
  const frameToIframe = new Map([['child', 700]]);

  const { xml, idMap } = pruneNodesForTest(all, frameToIframe);
  // iframe element must contain the child's button.
  assert.match(xml, /<iframe[^>]*>[\s\S]*<button[^>]*name="In iframe"/);
  // Both frames' interactive nodes have ids.
  let foundButton = false;
  for (const v of idMap.values()) {
    if (v.role === 'button' && v.name === 'In iframe') foundButton = true;
  }
  assert.ok(foundButton, 'in-iframe button should be in idMap');
});
