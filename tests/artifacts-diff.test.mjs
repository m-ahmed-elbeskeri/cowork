import test from 'node:test';
import assert from 'node:assert/strict';
import { lcsCharDiff, lcsLineDiff, diffStats, renderDiffHtml } from '../renderer/features/artifacts/diff.js';

function rebuildOld(ops)  { return ops.filter((o) => o.type !== 'add').map((o) => o.text).join(''); }
function rebuildNew(ops)  { return ops.filter((o) => o.type !== 'remove').map((o) => o.text).join(''); }

test('lcsCharDiff: identical strings → all same', () => {
  const ops = lcsCharDiff('hello world', 'hello world');
  assert.equal(ops.length, 1);
  assert.equal(ops[0].type, 'same');
  assert.equal(ops[0].text, 'hello world');
});

test('lcsCharDiff: pure insertion', () => {
  const ops = lcsCharDiff('ac', 'abc');
  const types = ops.map((o) => o.type);
  assert.ok(types.includes('add'));
  assert.ok(!types.includes('remove'));
  assert.equal(rebuildNew(ops), 'abc');
  assert.equal(rebuildOld(ops), 'ac');
});

test('lcsCharDiff: pure deletion', () => {
  const ops = lcsCharDiff('abc', 'ac');
  const types = ops.map((o) => o.type);
  assert.ok(types.includes('remove'));
  assert.ok(!types.includes('add'));
  assert.equal(rebuildOld(ops), 'abc');
  assert.equal(rebuildNew(ops), 'ac');
});

test('lcsCharDiff: substitution produces both add and remove', () => {
  const ops = lcsCharDiff('cat', 'bat');
  const same = ops.filter((o) => o.type === 'same').map((o) => o.text).join('');
  assert.equal(same, 'at');
  assert.equal(rebuildOld(ops), 'cat');
  assert.equal(rebuildNew(ops), 'bat');
});

test('lcsCharDiff: empty inputs handled', () => {
  assert.deepEqual(lcsCharDiff('', ''), []);
  const onlyAdd = lcsCharDiff('', 'abc');
  assert.ok(onlyAdd.every((o) => o.type === 'add'));
  const onlyRem = lcsCharDiff('abc', '');
  assert.ok(onlyRem.every((o) => o.type === 'remove'));
});

test('lcsCharDiff: null / undefined coerce to empty', () => {
  assert.deepEqual(lcsCharDiff(null, null), []);
  assert.deepEqual(lcsCharDiff(undefined, ''), []);
});

test('lcsLineDiff: line-level operates on whole lines', () => {
  const a = 'a\nb\nc';
  const b = 'a\nX\nc';
  const ops = lcsLineDiff(a, b);
  const adds = ops.filter((o) => o.type === 'add').map((o) => o.text).join('');
  const rems = ops.filter((o) => o.type === 'remove').map((o) => o.text).join('');
  assert.ok(adds.includes('X\n'));
  assert.ok(rems.includes('b\n'));
});

test('lcsCharDiff: falls back to line diff above DP limit', () => {
  // Craft inputs whose char-level DP cost would exceed the char limit.
  const a = 'line1\n'.repeat(1200);
  const b = 'line2\n'.repeat(1200);
  const ops = lcsCharDiff(a, b);
  // Line-mode always produces text segments terminated with '\n' at boundaries;
  // the key invariant is it completes without throwing and reconstructs inputs.
  assert.ok(Array.isArray(ops));
  assert.equal(rebuildOld(ops), a);
  assert.equal(rebuildNew(ops), b);
});

test('diffStats: counts characters added vs removed', () => {
  const { added, removed } = diffStats('cat', 'bat');
  assert.equal(added, 1);
  assert.equal(removed, 1);
});

test('diffStats: only adds', () => {
  assert.deepEqual(diffStats('foo', 'foobar'), { added: 3, removed: 0 });
});

test('diffStats: only removes', () => {
  assert.deepEqual(diffStats('foobar', 'foo'), { added: 0, removed: 3 });
});

test('diffStats: identical → zero', () => {
  assert.deepEqual(diffStats('same', 'same'), { added: 0, removed: 0 });
});

test('renderDiffHtml: wraps add/remove with themed spans', () => {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = renderDiffHtml('ac', 'abc', esc);
  assert.ok(html.includes('<span class="artifacts-diff-add">b</span>'));
  // 'a' and 'c' should remain as plain escaped text (same class).
  assert.ok(!html.includes('<span class="artifacts-diff-add">a</span>'));
});

test('renderDiffHtml: escapes HTML in the source text', () => {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const html = renderDiffHtml('<', '<b>', esc);
  assert.ok(!html.includes('<b>'));
  assert.ok(html.includes('&lt;'));
});
