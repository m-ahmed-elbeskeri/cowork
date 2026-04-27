// Pure validation rules for inline rename.

import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRename, togglePin, isPinned, splitPinned } from '../renderer/features/sidebar/rename.js';

// ─── classifyRename ──────────────────────────────────────────────────────────

test('classifyRename: empty input restores the original', () => {
  const result = classifyRename('Old title', '   ');
  assert.equal(result.kind, 'empty');
  assert.equal(result.value, 'Old title');
});

test('classifyRename: untouched input is pristine', () => {
  const result = classifyRename('Same title', 'Same title');
  assert.equal(result.kind, 'pristine');
  assert.equal(result.value, 'Same title');
});

test('classifyRename: trims surrounding whitespace before comparing', () => {
  assert.equal(classifyRename('Hello', '  Hello  ').kind, 'pristine');
  const committed = classifyRename('Hello', '  Hello world  ');
  assert.equal(committed.kind, 'committed');
  assert.equal(committed.value, 'Hello world');
});

test('classifyRename: distinct value commits', () => {
  const result = classifyRename('A', 'B');
  assert.equal(result.kind, 'committed');
  assert.equal(result.value, 'B');
});

test('classifyRename: tolerates null original / next', () => {
  assert.equal(classifyRename(null, '').kind, 'empty');
  assert.equal(classifyRename(undefined, undefined).kind, 'empty');
});

// ─── togglePin / isPinned ────────────────────────────────────────────────────

test('togglePin: pin prepends to list', () => {
  const next = togglePin([], 'a');
  assert.deepEqual(next, ['a']);
});

test('togglePin: pin twice unpins', () => {
  let pins = togglePin([], 'a');
  pins = togglePin(pins, 'a');
  assert.deepEqual(pins, []);
});

test('togglePin: pinning a new id puts it first (most-recently-pinned first)', () => {
  let pins = togglePin([], 'a');
  pins = togglePin(pins, 'b');
  assert.deepEqual(pins, ['b', 'a']);
});

test('togglePin: returns a copy when input array is untouched', () => {
  const original = ['x'];
  const copy = togglePin(original, '');
  assert.notStrictEqual(copy, original);
  assert.deepEqual(copy, original);
});

test('togglePin: dedupes if id appears multiple times', () => {
  const pins = togglePin(['a', 'a', 'b'], 'a');
  assert.deepEqual(pins, ['b']);
});

test('isPinned: matches strings against numeric ids', () => {
  assert.equal(isPinned(['1', '2'], 1), true);
  assert.equal(isPinned([1, 2], '1'), true);
  assert.equal(isPinned(['1', '2'], '3'), false);
});

test('isPinned: empty / nullish pins', () => {
  assert.equal(isPinned([], 'a'), false);
  assert.equal(isPinned(['a'], null), false);
});

// ─── splitPinned ─────────────────────────────────────────────────────────────

test('splitPinned: pins go first, in pinnedIds order; non-pins keep input order', () => {
  const sessions = [
    { sessionId: 'a', title: 'a' },
    { sessionId: 'b', title: 'b' },
    { sessionId: 'c', title: 'c' },
    { sessionId: 'd', title: 'd' }
  ];
  const { pinned, others } = splitPinned(sessions, ['c', 'a']);
  assert.deepEqual(pinned.map((s) => s.sessionId), ['c', 'a']);
  assert.deepEqual(others.map((s) => s.sessionId), ['b', 'd']);
});

test('splitPinned: pinned ids that no longer have a session are dropped', () => {
  const { pinned } = splitPinned(
    [{ sessionId: 'a', title: 'a' }],
    ['ghost', 'a']
  );
  assert.deepEqual(pinned.map((s) => s.sessionId), ['a']);
});

test('splitPinned: empty pinnedIds means everything goes into others', () => {
  const sessions = [{ sessionId: 'a', title: 'a' }];
  const { pinned, others } = splitPinned(sessions, []);
  assert.deepEqual(pinned, []);
  assert.deepEqual(others, sessions);
});
