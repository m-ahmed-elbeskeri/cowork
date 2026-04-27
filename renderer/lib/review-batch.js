// Pure helpers for the review-comment workflow. Inline comments collected on
// the Changes panel are normalised here so:
//   1. The UI can serialise + deserialise a batch without duplicating logic
//   2. When the user sends the batch, a single `serializeReviewBatch()` call
//      produces the markdown block that gets prepended to their message.
//
// Schema for a single comment:
//   { id, path, side: 'new'|'old', line, text, createdAt }
//
// `line` refers to the new-file line number for additions/context, and the
// old-file line number for deletions. `side` disambiguates so the agent knows
// which revision we mean.

export function makeComment({ path, side, line, text }) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) throw new Error('Comment text cannot be empty.');
  if (!path) throw new Error('Comment must be anchored to a file path.');
  if (side !== 'new' && side !== 'old') throw new Error('Comment side must be "new" or "old".');
  const numericLine = Number(line);
  if (!Number.isFinite(numericLine) || numericLine < 1) {
    throw new Error('Comment line must be a positive integer.');
  }
  return {
    id: `rc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    path,
    side,
    line: Math.floor(numericLine),
    text: cleaned,
    createdAt: new Date().toISOString()
  };
}

// Sort rules: by path, then by new-side line before old-side, then by line.
// Stable across calls — the UI depends on this for deterministic rendering.
export function sortComments(comments) {
  return [...(comments || [])].sort((a, b) => {
    if (a.path !== b.path) return a.path.localeCompare(b.path);
    if (a.side !== b.side) return a.side === 'new' ? -1 : 1;
    return a.line - b.line;
  });
}

export function groupByFile(comments) {
  const out = new Map();
  for (const c of sortComments(comments)) {
    if (!out.has(c.path)) out.set(c.path, []);
    out.get(c.path).push(c);
  }
  return out;
}

// Render the markdown block prepended to the user's message when they click
// "Send review". Keeps the agent-facing format stable across the app.
export function serializeReviewBatch(comments, { heading = 'Review comments' } = {}) {
  const sorted = sortComments(comments);
  if (!sorted.length) return '';
  const lines = [`## ${heading}`, ''];
  const grouped = groupByFile(sorted);
  for (const [path, group] of grouped) {
    lines.push(`### \`${path}\``);
    for (const c of group) {
      const prefix = c.side === 'old' ? '-' : '+';
      lines.push(`- ${prefix} line ${c.line}: ${indent(c.text, '      ').trim()}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

// Used when user dismisses the batch — return a fresh empty array so calling
// code doesn't accidentally mutate the old reference.
export function clearBatch() {
  return [];
}

function indent(text, prefix) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((ln, i) => (i === 0 ? ln : `${prefix}${ln}`))
    .join('\n');
}
