import test from 'node:test';
import assert from 'node:assert/strict';
import { detectTrigger, applySelection, rankSuggestions } from '../renderer/lib/typeahead.js';
import { rankItems } from '../renderer/lib/fuzzy.js';

test('detectTrigger: @file after space matches with empty query', () => {
  const hit = detectTrigger('hello @', 7);
  assert.ok(hit);
  assert.equal(hit.kind, 'file');
  assert.equal(hit.query, '');
  assert.equal(hit.from, 6);
  assert.equal(hit.to, 7);
});

test('detectTrigger: @ at start of string fires', () => {
  const hit = detectTrigger('@rea', 4);
  assert.ok(hit);
  assert.equal(hit.kind, 'file');
  assert.equal(hit.query, 'rea');
});

test('detectTrigger: @ mid-word (no boundary) does NOT fire', () => {
  const hit = detectTrigger('email@example', 13);
  assert.equal(hit, null);
});

test('detectTrigger: / only fires at start-of-line', () => {
  assert.ok(detectTrigger('/com', 4));
  assert.ok(detectTrigger('line one\n/com', 13));
  assert.equal(detectTrigger('not /command', 12), null);
});

test('detectTrigger: caret before the trigger yields no hit', () => {
  const hit = detectTrigger('hello @world', 3);
  assert.equal(hit, null);
});

test('detectTrigger: newline between trigger and caret cancels', () => {
  const hit = detectTrigger('@foo\nbar', 8);
  assert.equal(hit, null);
});

test('detectTrigger: query ending at caret is captured even with partial text after', () => {
  const hit = detectTrigger('before @rea more', 11);
  assert.ok(hit);
  assert.equal(hit.query, 'rea');
});

test('applySelection: splices suggestion in and advances caret', () => {
  const { value, caret } = applySelection('hello @rea', 6, 10, '@renderer/main.js');
  assert.equal(value, 'hello @renderer/main.js ');
  assert.equal(caret, value.length);
});

test('applySelection: preserves trailing text, respecting suffix', () => {
  // input already has a space after the trigger, and applySelection adds a
  // default suffix space, so the final joined string has two spaces — that's
  // intentional so the caret always lands in whitespace.
  const { value, caret } = applySelection('pre @q post', 4, 6, '@foo.js');
  assert.equal(value, 'pre @foo.js  post');
  assert.equal(caret, 'pre @foo.js '.length);
});

test('applySelection: suffix-free insertion leaves exactly one separator', () => {
  const { value, caret } = applySelection('pre @q post', 4, 6, '@foo.js', { suffix: '' });
  assert.equal(value, 'pre @foo.js post');
  assert.equal(caret, 'pre @foo.js'.length);
});

test('applySelection: custom suffix is respected', () => {
  const { value } = applySelection('/com', 0, 4, '/compact', { suffix: '' });
  assert.equal(value, '/compact');
});

test('rankSuggestions: delegates to the supplied rank function and trims', () => {
  const items = [
    { text: 'apple',  kind: 'fruit' },
    { text: 'apex',   kind: 'fruit' },
    { text: 'banana', kind: 'fruit' }
  ];
  const rank = (q, list) => rankItems(q, list, (item) => item.text);
  const results = rankSuggestions({ query: 'ap', items, rank, limit: 1 });
  assert.equal(results.length, 1);
  assert.ok(['apple', 'apex'].includes(results[0].item.text));
});

test('rankSuggestions: defensive defaults', () => {
  assert.deepEqual(rankSuggestions({}), []);
  assert.deepEqual(rankSuggestions({ query: 'x', items: [], rank: () => [] }), []);
});
