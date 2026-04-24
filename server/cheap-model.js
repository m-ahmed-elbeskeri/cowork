// Pick a small, fast model for auxiliary tasks (title generation, follow-up suggestions).
// We prefer models tagged as "haiku", "flash", "mini", or "nano" among those the user is
// already authenticated for. Falls back to any available model, then to the session model.

const CHEAP_NAME_PATTERNS = [
  /\bhaiku\b/i,
  /\bflash(?:-lite)?\b/i,
  /\bmini\b/i,
  /\bnano\b/i,
  /\bsmall\b/i
];

const PROVIDER_PREFERENCE = ['anthropic', 'google', 'openai', 'mistral'];

export function pickCheapModel(modelRegistry, { fallbackModel } = {}) {
  if (!modelRegistry) return fallbackModel || null;

  let available = [];
  try {
    available = modelRegistry.getAvailable?.() || [];
  } catch {
    available = [];
  }

  if (!available.length) return fallbackModel || null;

  const matches = available.filter((model) =>
    CHEAP_NAME_PATTERNS.some((pattern) => pattern.test(model.id) || pattern.test(model.name || ''))
  );

  const preferred = rankByProvider(matches.length ? matches : available);
  return preferred[0] || fallbackModel || null;
}

function rankByProvider(models) {
  return [...models].sort((left, right) => {
    const leftRank = providerRank(left.provider);
    const rightRank = providerRank(right.provider);
    if (leftRank !== rightRank) return leftRank - rightRank;
    // Break ties by name length so shorter/simpler ids win (haiku-4-5 beats haiku-3-5-20240307).
    return String(left.id).length - String(right.id).length;
  });
}

function providerRank(provider) {
  const index = PROVIDER_PREFERENCE.indexOf(String(provider || '').toLowerCase());
  return index === -1 ? PROVIDER_PREFERENCE.length : index;
}
