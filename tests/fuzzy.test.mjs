import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const fuzzy = require('../renderer/fuzzy.js');

test('fuzzyMatch returns null when a character is missing', () => {
  assert.equal(fuzzy.fuzzyMatch('xyz', 'abc'), null);
});

test('fuzzyMatch returns 0-score for empty query', () => {
  const result = fuzzy.fuzzyMatch('', 'anything');
  assert.ok(result);
  assert.equal(result.score, 0);
  assert.deepEqual(result.indices, []);
});

test('fuzzyMatch finds subsequences and returns indices', () => {
  const result = fuzzy.fuzzyMatch('nch', 'new-chat');
  assert.ok(result);
  assert.deepEqual(result.indices, [0, 4, 5]);
});

test('rankItems puts stronger matches first', () => {
  const items = [
    { text: 'New project' },
    { text: 'New chat' },
    { text: 'Open settings' }
  ];
  const ranked = fuzzy.rankItems('nc', items, (item) => item.text);
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].item.text, 'New chat');
});

test('rankItems omits non-matching items', () => {
  const items = [{ text: 'One' }, { text: 'Two' }, { text: 'Three' }];
  const ranked = fuzzy.rankItems('q', items, (item) => item.text);
  assert.equal(ranked.length, 0);
});

test('highlightHtml wraps matched indices in <mark>', () => {
  const html = fuzzy.highlightHtml('New chat', [0, 4, 5]);
  assert.equal(html, '<mark>N</mark>ew <mark>c</mark><mark>h</mark>at');
});

test('highlightHtml escapes HTML-dangerous characters', () => {
  const html = fuzzy.highlightHtml('<script>', []);
  assert.equal(html, '&lt;script&gt;');
});

test('rankItems is stable for identical scores, preferring shorter strings', () => {
  const items = [
    { text: 'abcdef' },
    { text: 'abc' }
  ];
  const ranked = fuzzy.rankItems('abc', items, (item) => item.text);
  assert.equal(ranked[0].item.text, 'abc');
});
