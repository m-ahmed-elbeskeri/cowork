import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveContextWindowFrom,
  computeContextStats
} from '../renderer/lib/context-stats.js';
import { DEFAULT_CONTEXT_WINDOW } from '../renderer/state/constants.js';

// ─── computeContextStats ─────────────────────────────────────────────────────
//
// The original bug: a Mistral-Large session returned `totalTokens: NaN`,
// which the pre-fix renderStats passed through nullish-coalescing unchanged
// (NaN is not null/undefined), producing "NaN%" in the header chip.

test('computeContextStats: NaN totalTokens collapses to null and 0%', () => {
  const out = computeContextStats({ totalTokens: NaN }, 128_000);
  assert.equal(out.tokens, null);
  assert.equal(out.pct, 0);
  assert.equal(out.pctLabel, '0%');
});

test('computeContextStats: Infinity totalTokens collapses to null', () => {
  const out = computeContextStats({ totalTokens: Infinity }, 128_000);
  assert.equal(out.tokens, null);
  assert.equal(out.pctLabel, '0%');
});

test('computeContextStats: non-numeric string tokens collapse to null', () => {
  const out = computeContextStats({ totalTokens: 'lots' }, 200_000);
  assert.equal(out.tokens, null);
  assert.equal(out.pctLabel, '0%');
});

test('computeContextStats: numeric-string totalTokens is honoured', () => {
  const out = computeContextStats({ totalTokens: '1234' }, 200_000);
  assert.equal(out.tokens, 1234);
});

test('computeContextStats: sums inputTokens + outputTokens when no total', () => {
  const out = computeContextStats(
    { inputTokens: 3_000, outputTokens: 1_500 },
    200_000
  );
  assert.equal(out.tokens, 4_500);
  assert.equal(out.inputTokens, 3_000);
  assert.equal(out.outputTokens, 1_500);
  // 4_500 / 200_000 = 2.25% → rounds to 2
  assert.equal(out.pctLabel, '2%');
});

test('computeContextStats: falls back to promptTokens/completionTokens aliases', () => {
  const out = computeContextStats(
    { promptTokens: 100, completionTokens: 50 },
    200_000
  );
  assert.equal(out.tokens, 150);
});

test('computeContextStats: totalTokens wins over derived sum', () => {
  const out = computeContextStats(
    { totalTokens: 9_999, inputTokens: 1, outputTokens: 2 },
    200_000
  );
  assert.equal(out.tokens, 9_999);
});

test('computeContextStats: tiny non-zero percentages show one decimal', () => {
  // 500 / 200_000 = 0.25% → "0.3%" (toFixed(1) rounds)
  const out = computeContextStats({ totalTokens: 500 }, 200_000);
  assert.equal(out.pctLabel, '0.3%');
});

test('computeContextStats: 0 tokens renders 0%, not NaN%', () => {
  const out = computeContextStats({ totalTokens: 0 }, 200_000);
  assert.equal(out.tokens, 0);
  assert.equal(out.pct, 0);
  assert.equal(out.pctLabel, '0%');
});

test('computeContextStats: clamps above 100%', () => {
  const out = computeContextStats({ totalTokens: 500_000 }, 200_000);
  assert.equal(out.pct, 100);
  assert.equal(out.pctLabel, '100%');
});

test('computeContextStats: missing ctxWindow keeps pct at 0 without divide-by-zero', () => {
  const out = computeContextStats({ totalTokens: 1_000 }, 0);
  assert.equal(out.tokens, 1_000);
  assert.equal(out.pct, 0);
  assert.equal(out.pctLabel, '0%');
});

test('computeContextStats: null stats yields null tokens and 0% label', () => {
  const out = computeContextStats(null, 128_000);
  assert.equal(out.tokens, null);
  assert.equal(out.cost, null);
  assert.equal(out.pctLabel, '0%');
});

test('computeContextStats: recognises cost aliases, rejects NaN cost', () => {
  assert.equal(computeContextStats({ costUsd: 0.0123 }, 200_000).cost, 0.0123);
  assert.equal(computeContextStats({ totalCostUsd: 2.5 }, 200_000).cost, 2.5);
  assert.equal(computeContextStats({ cost: NaN }, 200_000).cost, null);
});

// ─── resolveContextWindowFrom ────────────────────────────────────────────────

test('resolveContextWindowFrom: registry value wins over regex heuristic', () => {
  const models = [
    { provider: 'mistral', id: 'mistral-large-latest', contextWindow: 777 }
  ];
  const size = resolveContextWindowFrom('mistral/mistral-large-latest', models);
  assert.equal(size, 777);
});

test('resolveContextWindowFrom: registry with 0 contextWindow falls through to regex', () => {
  const models = [
    { provider: 'mistral', id: 'mistral-large-latest', contextWindow: 0 }
  ];
  const size = resolveContextWindowFrom('mistral/mistral-large-latest', models);
  assert.equal(size, 128_000);
});

test('resolveContextWindowFrom: registry with NaN contextWindow falls through to regex', () => {
  const models = [
    { provider: 'mistral', id: 'mistral-large-latest', contextWindow: NaN }
  ];
  const size = resolveContextWindowFrom('mistral/mistral-large-latest', models);
  assert.equal(size, 128_000);
});

test('resolveContextWindowFrom: regex matches Mistral flagship family at 128K', () => {
  assert.equal(resolveContextWindowFrom('mistral/mistral-large-latest', []), 128_000);
  assert.equal(resolveContextWindowFrom('mistral/mistral-large-2411', []), 128_000);
  assert.equal(resolveContextWindowFrom('mistral/mistral-medium-2505', []), 128_000);
  assert.equal(resolveContextWindowFrom('mistral/mistral-small-latest', []), 128_000);
  assert.equal(resolveContextWindowFrom('mistral/ministral-8b-latest', []), 128_000);
  assert.equal(resolveContextWindowFrom('mistral/pixtral-large-latest', []), 128_000);
});

test('resolveContextWindowFrom: regex matches Mistral code + specialty models', () => {
  assert.equal(resolveContextWindowFrom('mistral/codestral-latest', []), 256_000);
  assert.equal(resolveContextWindowFrom('mistral/devstral-small-2507', []), 256_000);
  assert.equal(resolveContextWindowFrom('mistral/magistral-medium-2506', []), 40_000);
  assert.equal(resolveContextWindowFrom('mistral/mistral-embed', []), 8_000);
  assert.equal(resolveContextWindowFrom('mistral/open-mixtral-8x22b', []), 64_000);
  assert.equal(resolveContextWindowFrom('mistral/open-mistral-7b', []), 32_000);
  assert.equal(resolveContextWindowFrom('mistral/open-mixtral-8x7b', []), 32_000);
});

test('resolveContextWindowFrom: regex matches Grok 4 (256K) distinct from Grok 3 (128K)', () => {
  assert.equal(resolveContextWindowFrom('xai/grok-4', []), 256_000);
  assert.equal(resolveContextWindowFrom('xai/grok-3', []), 128_000);
  assert.equal(resolveContextWindowFrom('xai/grok-2-1212', []), 128_000);
});

test('resolveContextWindowFrom: regex matches DeepSeek family at 64K', () => {
  assert.equal(resolveContextWindowFrom('deepseek/deepseek-chat', []), 64_000);
  assert.equal(resolveContextWindowFrom('deepseek/deepseek-reasoner', []), 64_000);
});

test('resolveContextWindowFrom: existing Anthropic/OpenAI/Gemini entries still match', () => {
  assert.equal(resolveContextWindowFrom('anthropic/claude-opus-4-7-1m', []), 1_000_000);
  assert.equal(resolveContextWindowFrom('anthropic/claude-sonnet-4-6', []), 200_000);
  assert.equal(resolveContextWindowFrom('anthropic/claude-3-5-haiku-latest', []), 200_000);
  assert.equal(resolveContextWindowFrom('openai/gpt-4o', []), 128_000);
  assert.equal(resolveContextWindowFrom('openai/gpt-5', []), 128_000);
  assert.equal(resolveContextWindowFrom('google/gemini-2.5-pro', []), 1_000_000);
  assert.equal(resolveContextWindowFrom('google/gemini-2.0-flash', []), 1_000_000);
});

test('resolveContextWindowFrom: Llama 4 gets 1M, Llama 3.x gets 128K', () => {
  assert.equal(resolveContextWindowFrom('groq/llama-4-scout-17b', []), 1_000_000);
  assert.equal(resolveContextWindowFrom('groq/llama-3.3-70b-versatile', []), 128_000);
  assert.equal(resolveContextWindowFrom('groq/llama-3.1-8b-instant', []), 128_000);
});

test('resolveContextWindowFrom: unknown model falls back to DEFAULT_CONTEXT_WINDOW', () => {
  assert.equal(resolveContextWindowFrom('whoknows/zzz-99b', []), DEFAULT_CONTEXT_WINDOW);
});

test('resolveContextWindowFrom: empty/null modelKey returns DEFAULT_CONTEXT_WINDOW', () => {
  assert.equal(resolveContextWindowFrom('', []), DEFAULT_CONTEXT_WINDOW);
  assert.equal(resolveContextWindowFrom(null, []), DEFAULT_CONTEXT_WINDOW);
  assert.equal(resolveContextWindowFrom(undefined, undefined), DEFAULT_CONTEXT_WINDOW);
});

test('resolveContextWindowFrom: works when models argument is omitted', () => {
  // Defaults-through path — equivalent to the state.models-less regex fallback.
  assert.equal(
    resolveContextWindowFrom('mistral/mistral-large-latest', undefined),
    128_000
  );
});
