// Pure helpers for token usage + context window calculations. No imports from
// state/store — everything is passed in explicitly so the logic is safe to
// unit-test under Node without a DOM or a localStorage polyfill.
//
// Two responsibilities:
//   1. `resolveContextWindowFrom` — turn a `provider/id` model key into the
//      correct context window size, preferring the number reported by the
//      server's model registry and falling back to a heuristic regex table.
//   2. `computeContextStats` — reduce whatever the SDK handed back for a
//      session's usage stats into canonical `{ tokens, cost, pct, pctLabel }`
//      fields. Defensive against NaN/Infinity/string-garbage so the UI can
//      never render "NaN%" (seen in the wild with Mistral Large).

import { CONTEXT_WINDOWS, DEFAULT_CONTEXT_WINDOW } from '../state/constants.js';

export function resolveContextWindowFrom(modelKey, models) {
  if (!modelKey) return DEFAULT_CONTEXT_WINDOW;

  const fromRegistry = lookupRegistryContextWindow(modelKey, models);
  if (fromRegistry) return fromRegistry;

  for (const entry of CONTEXT_WINDOWS) {
    if (entry.match.test(modelKey)) return entry.size;
  }
  return DEFAULT_CONTEXT_WINDOW;
}

function lookupRegistryContextWindow(modelKey, models) {
  if (!Array.isArray(models) || models.length === 0) return 0;
  const slash = modelKey.indexOf('/');
  if (slash < 0) return 0;
  const provider = modelKey.slice(0, slash);
  const id = modelKey.slice(slash + 1);
  const match = models.find((m) => m && m.provider === provider && m.id === id);
  const size = Number(match?.contextWindow);
  return Number.isFinite(size) && size > 0 ? size : 0;
}

export function computeContextStats(rawStats, ctxWindow) {
  const stats = rawStats || {};

  const total = finiteOrNull(stats.totalTokens ?? stats.tokens);
  const input = finiteOrNull(stats.inputTokens ?? stats.promptTokens);
  const output = finiteOrNull(stats.outputTokens ?? stats.completionTokens);

  // totalTokens wins when present; otherwise sum the parts we do have.
  let tokens = total;
  if (tokens == null && (input != null || output != null)) {
    tokens = (input ?? 0) + (output ?? 0);
  }

  const cost = finiteOrNull(
    stats.cost ?? stats.costUsd ?? stats.totalCost ?? stats.totalCostUsd
  );

  const windowSize = Number.isFinite(ctxWindow) && ctxWindow > 0 ? ctxWindow : 0;
  const rawPct = tokens != null && windowSize ? (tokens / windowSize) * 100 : 0;
  const pct = Number.isFinite(rawPct) ? clamp(rawPct, 0, 100) : 0;

  let pctLabel;
  if (tokens == null) pctLabel = '0%';
  else if (pct > 0 && pct < 1) pctLabel = `${pct.toFixed(1)}%`;
  else pctLabel = `${Math.round(pct)}%`;

  return {
    tokens,
    inputTokens: input,
    outputTokens: output,
    cost,
    ctxWindow: windowSize,
    pct,
    pctLabel
  };
}

function finiteOrNull(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}
