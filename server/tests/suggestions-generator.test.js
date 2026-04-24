import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSuggestions,
  messagesToSuggestionSource,
  hasEnoughForSuggestions,
  buildSuggestionContext,
  generateSuggestions,
  SUGGESTIONS_SYSTEM_PROMPT
} from '../suggestions-generator.js';

test('parseSuggestions handles clean JSON arrays', () => {
  const out = parseSuggestions('["Write tests", "Refactor handler", "Add docs"]');
  assert.deepEqual(out, ['Write tests', 'Refactor handler', 'Add docs']);
});

test('parseSuggestions handles prose-wrapped JSON arrays', () => {
  const out = parseSuggestions('Sure, here are some:\n["Try edge cases","Benchmark it","Ship it"]\nHope that helps.');
  assert.deepEqual(out, ['Try edge cases', 'Benchmark it', 'Ship it']);
});

test('parseSuggestions falls back to bullet extraction', () => {
  const out = parseSuggestions('- Try edge cases\n- Benchmark it\n- Ship it\n');
  assert.deepEqual(out, ['Try edge cases', 'Benchmark it', 'Ship it']);
});

test('parseSuggestions truncates to 3 items and de-duplicates', () => {
  const out = parseSuggestions('["One","two","TWO","Three","Four"]');
  assert.deepEqual(out, ['One', 'two', 'Three']);
});

test('parseSuggestions strips quotes and trims length', () => {
  const long = 'a'.repeat(120);
  const out = parseSuggestions(`["  \\"Normal answer\\" ", "${long}"]`);
  assert.equal(out[0], 'Normal answer');
  assert.ok(out[1].endsWith('…'));
  assert.ok(out[1].length <= 80);
});

test('parseSuggestions returns [] on garbage input', () => {
  assert.deepEqual(parseSuggestions(''), []);
  assert.deepEqual(parseSuggestions(null), []);
  assert.deepEqual(parseSuggestions('   '), []);
});

test('messagesToSuggestionSource uses only the most recent turns', () => {
  const messages = Array.from({ length: 10 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: [{ type: 'text', text: `Turn ${i}` }]
  }));
  const out = messagesToSuggestionSource(messages);
  assert.ok(out.includes('Turn 9'));
  assert.ok(!out.includes('Turn 0'));
});

test('hasEnoughForSuggestions requires an assistant turn with text', () => {
  assert.equal(hasEnoughForSuggestions([]), false);
  assert.equal(hasEnoughForSuggestions([{ role: 'user', content: 'hi' }]), false);
  assert.equal(
    hasEnoughForSuggestions([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: [{ type: 'text', text: 'hey' }] }
    ]),
    true
  );
});

test('buildSuggestionContext formats the prompt with the system message', () => {
  const ctx = buildSuggestionContext([
    { role: 'user', content: 'Plan the migration' },
    { role: 'assistant', content: [{ type: 'text', text: 'Okay, we\'ll start with inventory.' }] }
  ]);
  assert.equal(ctx.systemPrompt, SUGGESTIONS_SYSTEM_PROMPT);
  assert.equal(ctx.messages[0].role, 'user');
  assert.ok(ctx.messages[0].content.includes('Plan the migration'));
});

test('generateSuggestions parses the completer output', async () => {
  const model = { provider: 'anthropic', id: 'haiku' };
  const messages = [
    { role: 'user', content: 'Help me plan a migration' },
    { role: 'assistant', content: [{ type: 'text', text: 'Sure thing.' }] }
  ];
  const complete = async () => ({
    content: [{ type: 'text', text: '["Inventory tables","Plan downtime","Draft rollback"]' }]
  });

  const out = await generateSuggestions({ model, messages, complete });
  assert.deepEqual(out, ['Inventory tables', 'Plan downtime', 'Draft rollback']);
});

test('generateSuggestions returns [] when there is no assistant turn yet', async () => {
  const complete = async () => {
    throw new Error('should not be called');
  };
  const out = await generateSuggestions({
    model: { provider: 'x', id: 'y' },
    messages: [{ role: 'user', content: 'just starting' }],
    complete
  });
  assert.deepEqual(out, []);
});

test('generateSuggestions throws a clear error if no model is available', async () => {
  await assert.rejects(
    () => generateSuggestions({
      model: null,
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [{ type: 'text', text: 'hello' }] }
      ],
      complete: async () => ({ content: [] })
    }),
    /model is required/i
  );
});
