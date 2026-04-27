import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeComment,
  sortComments,
  groupByFile,
  serializeReviewBatch,
  clearBatch
} from '../renderer/lib/review-batch.js';

test('makeComment rejects missing text', () => {
  assert.throws(() => makeComment({ path: 'a.js', side: 'new', line: 1, text: '' }),
    /Comment text cannot be empty/);
  assert.throws(() => makeComment({ path: 'a.js', side: 'new', line: 1, text: '   ' }),
    /Comment text cannot be empty/);
});

test('makeComment rejects invalid side', () => {
  assert.throws(() => makeComment({ path: 'a.js', side: 'middle', line: 1, text: 'x' }),
    /Comment side/);
});

test('makeComment rejects missing path / bad line', () => {
  assert.throws(() => makeComment({ path: '', side: 'new', line: 1, text: 'x' }));
  assert.throws(() => makeComment({ path: 'a.js', side: 'new', line: 0, text: 'x' }));
  assert.throws(() => makeComment({ path: 'a.js', side: 'new', line: -1, text: 'x' }));
  assert.throws(() => makeComment({ path: 'a.js', side: 'new', line: 'abc', text: 'x' }));
});

test('makeComment accepts well-formed input and trims whitespace', () => {
  const c = makeComment({ path: 'a.js', side: 'new', line: 5, text: '  fix the typo  ' });
  assert.equal(c.path, 'a.js');
  assert.equal(c.side, 'new');
  assert.equal(c.line, 5);
  assert.equal(c.text, 'fix the typo');
  assert.ok(c.id.startsWith('rc_'));
  assert.ok(c.createdAt);
});

test('sortComments sorts by path, then new-before-old, then line', () => {
  const comments = [
    makeComment({ path: 'b.js', side: 'new', line: 10, text: 'b10' }),
    makeComment({ path: 'a.js', side: 'old', line: 1,  text: 'a-old-1' }),
    makeComment({ path: 'a.js', side: 'new', line: 3,  text: 'a-new-3' }),
    makeComment({ path: 'a.js', side: 'new', line: 1,  text: 'a-new-1' })
  ];
  const sorted = sortComments(comments);
  assert.deepEqual(sorted.map((c) => c.text), ['a-new-1', 'a-new-3', 'a-old-1', 'b10']);
});

test('groupByFile groups in sorted order', () => {
  const comments = [
    makeComment({ path: 'b.js', side: 'new', line: 10, text: 'b10' }),
    makeComment({ path: 'a.js', side: 'new', line: 1,  text: 'a1'  })
  ];
  const grouped = groupByFile(comments);
  assert.deepEqual([...grouped.keys()], ['a.js', 'b.js']);
  assert.equal(grouped.get('a.js').length, 1);
  assert.equal(grouped.get('b.js').length, 1);
});

test('serializeReviewBatch emits grouped markdown', () => {
  const comments = [
    makeComment({ path: 'lib/a.js', side: 'new', line: 3,  text: 'tighten validation' }),
    makeComment({ path: 'lib/a.js', side: 'old', line: 17, text: 'explain why removed' }),
    makeComment({ path: 'README.md', side: 'new', line: 1, text: 'update title' })
  ];
  const md = serializeReviewBatch(comments);
  assert.match(md, /^## Review comments/);
  assert.match(md, /### `README\.md`/);
  assert.match(md, /### `lib\/a\.js`/);
  assert.match(md, /\+ line 1: update title/);
  assert.match(md, /\+ line 3: tighten validation/);
  assert.match(md, /- line 17: explain why removed/);
});

test('serializeReviewBatch: empty input returns empty string', () => {
  assert.equal(serializeReviewBatch([]), '');
  assert.equal(serializeReviewBatch(null), '');
});

test('serializeReviewBatch: supports custom heading', () => {
  const md = serializeReviewBatch(
    [makeComment({ path: 'x.js', side: 'new', line: 1, text: 'tweak' })],
    { heading: 'Please fix' }
  );
  assert.match(md, /^## Please fix/);
});

test('clearBatch returns a fresh empty array', () => {
  const a = clearBatch();
  const b = clearBatch();
  assert.deepEqual(a, []);
  assert.notEqual(a, b);
});
