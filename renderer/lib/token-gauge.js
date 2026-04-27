// Pure classification for the chat-header token gauge. Four levels, named so
// the UI can decide color/tone without duplicating threshold logic.
//
//   cool   0-29%   everything's fine
//   normal 30-59%  keep going
//   warn   60-79%  consider compacting / new session
//   hot    80%+    actively unsafe — agent may forget context
//
// The thresholds match Vibe-Kanban's published color bands (grey → default →
// orange → red) with slightly more room at the cool end so you don't see red
// ten messages in.

export const GAUGE_LEVELS = Object.freeze(['cool', 'normal', 'warn', 'hot']);

const THRESHOLDS = Object.freeze([
  { max: 30, level: 'cool'   },
  { max: 60, level: 'normal' },
  { max: 80, level: 'warn'   },
  { max: Infinity, level: 'hot' }
]);

export function classifyGauge(pct) {
  const p = Number.isFinite(pct) ? Math.max(0, pct) : 0;
  for (const entry of THRESHOLDS) {
    if (p < entry.max) return entry.level;
  }
  return 'hot';
}

// Short, humanized advice string matching the gauge level. Intentionally
// terse — the gauge itself is small real estate.
export function gaugeAdvice(level) {
  switch (level) {
    case 'cool':   return 'Plenty of context';
    case 'normal': return 'Context healthy';
    case 'warn':   return 'Consider /compact';
    case 'hot':    return 'Compact or start a new chat';
    default:       return '';
  }
}

// The gauge fill is visually easier to read if tiny values don't render as a
// disappearing 0.1px stripe. Nudge anything >0 up to the minimum visible width.
export function gaugeFillWidth(pct) {
  const p = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  if (p <= 0) return 0;
  if (p < 2) return 2;
  return p;
}
