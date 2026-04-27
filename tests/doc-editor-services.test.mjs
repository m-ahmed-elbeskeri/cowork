import test from 'node:test';
import assert from 'node:assert/strict';

import { slugifyName } from '../renderer/features/doc-editor/services.js';

test('slugifyName lower-cases and dasherises', () => {
  assert.equal(slugifyName('My Brief'), 'my-brief');
  assert.equal(slugifyName('Q4 2026 Report'), 'q4-2026-report');
});

test('slugifyName falls back to "document" when input is empty', () => {
  assert.equal(slugifyName(''), 'document');
  assert.equal(slugifyName(null), 'document');
  assert.equal(slugifyName(undefined), 'document');
});

test('slugifyName strips disallowed characters', () => {
  assert.equal(slugifyName('weird/path?<>name'), 'weirdpathname');
});

test('slugifyName collapses multiple separators', () => {
  assert.equal(slugifyName('  spaced     out   '), 'spaced-out');
  assert.equal(slugifyName('many---dashes'), 'many-dashes');
});

test('slugifyName caps length at 60 chars', () => {
  const long = 'a'.repeat(120);
  assert.equal(slugifyName(long).length, 60);
});

test('slugifyName preserves dots so .docx extension survives', () => {
  // The picker calls slugifyName(file.name.replace(/\.docx$/i, '')) so the
  // function shouldn't strip dots — they survive even inside the slug.
  assert.equal(slugifyName('my.report'), 'my.report');
});
