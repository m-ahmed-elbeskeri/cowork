// Tests for the tool-call rendering helpers — humanise() guards the
// presentation_* → "Set text" mapping so the timeline never shows raw tool
// names. renderToolCallCard returns HTML for each card variant.

import test from 'node:test';
import assert from 'node:assert/strict';
import { humanise, renderToolCallCard } from '../renderer/features/ppt-editor/tool-card.js';

test('humanise strips presentation_ prefix and capitalises first word', () => {
  assert.equal(humanise('presentation_set_text'), 'Set text');
  assert.equal(humanise('presentation_add_slide'), 'Add slide');
  assert.equal(humanise('presentation_remove_element'), 'Remove element');
  assert.equal(humanise('undo'), 'Undo');
  assert.equal(humanise(''), '');
  assert.equal(humanise(null), '');
});

test('renderToolCallCard tool variant carries op + status + target', () => {
  const html = renderToolCallCard({
    id: 'tc1', kind: 'tool',
    toolName: 'presentation_add_slide', status: 'done',
    slideIndex: 2, ts: Date.now(), canUndo: true
  });
  assert.match(html, /class="ppt-tc ppt-tc-tool ppt-tc-status-done"/);
  assert.match(html, />Add slide</);
  assert.match(html, />Slide 3</);
  assert.match(html, /data-action="undo-tc"/);
});

test('renderToolCallCard running variant uses the spinner border', () => {
  const html = renderToolCallCard({
    id: 'tc2', kind: 'tool', toolName: 'presentation_set_text',
    status: 'running', ts: Date.now()
  });
  assert.match(html, /ppt-tc-status-running/);
  assert.match(html, /ppt-spinner/);
});

test('renderToolCallCard user variant truncates and labels with "You"', () => {
  const html = renderToolCallCard({
    id: 'tc3', kind: 'user',
    label: 'a'.repeat(400), ts: Date.now()
  });
  assert.match(html, /ppt-tc-user/);
  assert.match(html, />You</);
  // Truncation kicks in at 240 chars
  assert.ok(!html.includes('a'.repeat(300)));
});

test('renderToolCallCard ai variant escapes HTML', () => {
  const html = renderToolCallCard({
    id: 'tc4', kind: 'ai',
    label: '<script>alert(1)</script>',
    ts: Date.now()
  });
  assert.ok(!html.includes('<script>alert'));
  assert.match(html, /&lt;script&gt;/);
});

test('renderToolCallCard error variant flags the error styling', () => {
  const html = renderToolCallCard({
    id: 'tc5', kind: 'error', label: 'Send failed', ts: Date.now()
  });
  assert.match(html, /ppt-tc-error/);
});

test('renderToolCallCard returns "" for unknown kinds', () => {
  assert.equal(renderToolCallCard({ id: 'x', kind: 'fake' }), '');
  assert.equal(renderToolCallCard(null), '');
});
