// Tests for the editor's dialog helpers — purely the path-sanitisation +
// slug logic that decides what target a save-as call ends up writing to.
// The actual <dialog> rendering is covered by manual + Playwright passes
// later; here we lock down the rules that protect against silent
// mis-saves.

import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitisePath, slugifyForPath } from '../renderer/features/ppt-editor/dialogs.js';

test('sanitisePath: trims, normalises slashes, appends .pptx', () => {
  assert.equal(sanitisePath('  /foo/bar  '), 'foo/bar.pptx');
  assert.equal(sanitisePath('foo\\bar.pptx'), 'foo/bar.pptx');
  assert.equal(sanitisePath('decks/draft'), 'decks/draft.pptx');
});

test('sanitisePath: respects existing .pptx extension', () => {
  assert.equal(sanitisePath('hello.pptx'), 'hello.pptx');
  assert.equal(sanitisePath('HELLO.PPTX'), 'HELLO.PPTX'); // case preserved
});

test('sanitisePath: rejects empty and traversal', () => {
  assert.equal(sanitisePath(''), '');
  assert.equal(sanitisePath('   '), '');
  assert.equal(sanitisePath(null), '');
  assert.equal(sanitisePath(undefined), '');
  assert.equal(sanitisePath('../escape.pptx'), '');
  assert.equal(sanitisePath('a/../b.pptx'), '');
});

test('slugifyForPath: normalises and clamps', () => {
  assert.equal(slugifyForPath('My Cool Deck!!!'), 'my-cool-deck');
  assert.equal(slugifyForPath(' '.repeat(200)), 'deck');
  assert.equal(slugifyForPath(null), 'deck');
  const long = slugifyForPath('x'.repeat(200));
  assert.ok(long.length <= 60);
});
