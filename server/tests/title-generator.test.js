import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTitle,
  messagesToTitleSource,
  shouldAutoTitle,
  hasEnoughTranscript,
  buildTitleContext,
  generateTitle,
  TITLE_SYSTEM_PROMPT
} from '../title-generator.js';

test('normalizeTitle strips quotes, trailing punctuation, and newlines', () => {
  assert.equal(normalizeTitle('"Refactor Auth Middleware."'), 'Refactor Auth Middleware');
  assert.equal(normalizeTitle('Title: Plan The Migration!'), 'Plan The Migration');
  assert.equal(normalizeTitle('  Multi\nLine\nTitle  '), 'Multi');
  assert.equal(normalizeTitle("''"), '');
  assert.equal(normalizeTitle(null), '');
});

test('normalizeTitle truncates long output with ellipsis', () => {
  const long = 'Refactor the deeply nested authentication middleware pipeline to support asynchronous session stores and multi-tenant isolation';
  const out = normalizeTitle(long);
  assert.ok(out.length <= 64);
  assert.ok(out.endsWith('…'));
});

test('messagesToTitleSource skips non user/assistant messages and caps length', () => {
  const messages = [
    { role: 'user', content: 'Hello, can you help me debug a Postgres issue?' },
    { role: 'assistant', content: [{ type: 'text', text: 'Sure, what error are you seeing?' }] },
    { role: 'tool', content: 'ignored tool result' }
  ];
  const out = messagesToTitleSource(messages);
  assert.ok(out.includes('User: Hello'));
  assert.ok(out.includes('Assistant: Sure'));
  assert.ok(!out.includes('ignored tool result'));

  const capped = messagesToTitleSource(messages, 20);
  assert.ok(capped.length <= 21); // 20 + ellipsis char
});

test('hasEnoughTranscript requires both a user and an assistant with text', () => {
  assert.equal(hasEnoughTranscript([]), false);
  assert.equal(hasEnoughTranscript([{ role: 'user', content: 'hi' }]), false);
  assert.equal(
    hasEnoughTranscript([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'hello' }] }
    ]),
    true
  );
  assert.equal(
    hasEnoughTranscript([
      { role: 'user', content: '' },
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }] }
    ]),
    false
  );
});

test('shouldAutoTitle treats default titles as eligible and respects flags', () => {
  assert.equal(shouldAutoTitle({ title: 'New chat' }), true);
  assert.equal(shouldAutoTitle({ title: 'New session' }), true);
  assert.equal(shouldAutoTitle({ title: '' }), true);
  assert.equal(shouldAutoTitle({ title: 'My Custom Name' }), false);
  assert.equal(shouldAutoTitle({ title: 'New chat', _autoTitleDone: true }), false);
  assert.equal(shouldAutoTitle({ title: 'New chat', _autoTitleInFlight: true }), false);
  assert.equal(shouldAutoTitle(null), false);
});

test('buildTitleContext embeds the system prompt and a single user request', () => {
  const ctx = buildTitleContext([
    { role: 'user', content: 'Help me debug flaky tests' },
    { role: 'assistant', content: [{ type: 'text', text: 'What do the logs show?' }] }
  ]);
  assert.equal(ctx.systemPrompt, TITLE_SYSTEM_PROMPT);
  assert.equal(ctx.messages.length, 1);
  assert.equal(ctx.messages[0].role, 'user');
  assert.ok(ctx.messages[0].content.includes('Help me debug flaky tests'));
});

test('generateTitle calls the provided completer and normalises output', async () => {
  const fakeModel = { provider: 'anthropic', id: 'haiku-4-5' };
  const messages = [
    { role: 'user', content: 'Plan our Postgres migration to CockroachDB' },
    { role: 'assistant', content: [{ type: 'text', text: 'Let\'s start by inventorying schemas.' }] }
  ];

  let capturedModel = null;
  let capturedContext = null;
  const complete = async (model, context) => {
    capturedModel = model;
    capturedContext = context;
    return { content: [{ type: 'text', text: '"Postgres to Cockroach Plan"\n' }] };
  };

  const title = await generateTitle({ model: fakeModel, messages, complete });
  assert.equal(title, 'Postgres to Cockroach Plan');
  assert.equal(capturedModel, fakeModel);
  assert.equal(capturedContext.systemPrompt, TITLE_SYSTEM_PROMPT);
});

test('generateTitle throws when the model returns nothing usable', async () => {
  const complete = async () => ({ content: [{ type: 'text', text: '   ' }] });
  await assert.rejects(
    () => generateTitle({
      model: { provider: 'x', id: 'y' },
      messages: [
        { role: 'user', content: 'a' },
        { role: 'assistant', content: [{ type: 'text', text: 'b' }] }
      ],
      complete
    }),
    /empty title/i
  );
});

test('generateTitle requires enough transcript', async () => {
  await assert.rejects(
    () => generateTitle({
      model: { provider: 'x', id: 'y' },
      messages: [{ role: 'user', content: 'alone' }],
      complete: async () => ({ content: [{ type: 'text', text: 'nope' }] })
    }),
    /not enough/i
  );
});
