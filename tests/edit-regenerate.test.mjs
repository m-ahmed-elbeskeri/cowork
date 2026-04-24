import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const plan = require('../renderer/edit-regenerate.js');

test('planEditRegenerate returns null when the target is not a user message', () => {
  const transcript = [
    { role: 'user', content: 'original' },
    { role: 'assistant', content: 'answer' }
  ];
  assert.equal(plan.planEditRegenerate(transcript, 1, 'new'), null);
});

test('planEditRegenerate returns null for out-of-range indices', () => {
  assert.equal(plan.planEditRegenerate([], 0, 'text'), null);
  assert.equal(plan.planEditRegenerate(null, 0, 'text'), null);
  assert.equal(plan.planEditRegenerate([{ role: 'user', content: 'hi' }], 5, 'x'), null);
});

test('planEditRegenerate returns null when the new text is blank', () => {
  const transcript = [{ role: 'user', content: 'original' }];
  assert.equal(plan.planEditRegenerate(transcript, 0, '   '), null);
  assert.equal(plan.planEditRegenerate(transcript, 0, ''), null);
});

test('planEditRegenerate forks at index-1 for mid-thread edits', () => {
  const transcript = [
    { role: 'user', content: 'a' },
    { role: 'assistant', content: 'b' },
    { role: 'user', content: 'c' },
    { role: 'assistant', content: 'd' }
  ];
  const out = plan.planEditRegenerate(transcript, 2, 'edited c');
  assert.deepEqual(out, { forkAtIndex: 1, newUserText: 'edited c', originalText: 'c' });
});

test('planEditRegenerate signals "new session" for edits at the first turn', () => {
  const transcript = [{ role: 'user', content: 'first' }];
  const out = plan.planEditRegenerate(transcript, 0, 'revised');
  assert.equal(out.forkAtIndex, -1);
  assert.equal(out.newUserText, 'revised');
});

test('planEditRegenerate extracts originalText from array-form content', () => {
  const transcript = [
    { role: 'user', content: [{ type: 'text', text: 'compound' }, { type: 'text', text: 'message' }] }
  ];
  const out = plan.planEditRegenerate(transcript, 0, 'fresh');
  assert.equal(out.originalText, 'compound\nmessage');
});

test('extractText is robust to strings, arrays, and nullish', () => {
  assert.equal(plan.extractText(null), '');
  assert.equal(plan.extractText({ content: 'str' }), 'str');
  assert.equal(
    plan.extractText({ content: [{ type: 'text', text: 'a' }, { type: 'thinking', thinking: 'skip' }] }),
    'a'
  );
});
