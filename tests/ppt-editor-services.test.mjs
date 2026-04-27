import test from 'node:test';
import assert from 'node:assert/strict';
import { slugifyName } from '../renderer/features/ppt-editor/services.js';

test('slugifyName lowercases and replaces spaces', () => {
  assert.equal(slugifyName('My Cool Deck'), 'my-cool-deck');
});

test('slugifyName removes punctuation but preserves dots', () => {
  assert.equal(slugifyName('Q1: Sales!'), 'q1-sales');
  assert.equal(slugifyName('report.v2'), 'report.v2');
});

test('slugifyName collapses repeated separators', () => {
  // \s+ collapses spaces; -+ collapses runs of dashes; underscores survive
  // because \w matches them.
  assert.equal(slugifyName('A   B___C---D'), 'a-b___c-d');
});

test('slugifyName clamps length and falls back to "deck"', () => {
  const long = 'x'.repeat(200);
  assert.ok(slugifyName(long).length <= 60);
  assert.equal(slugifyName(''), 'deck');
  assert.equal(slugifyName(null), 'deck');
});
