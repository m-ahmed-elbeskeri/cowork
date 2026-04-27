// Textarea-typeahead driver. Given the current value + caret position,
// decides whether a typeahead popup should be open, what prefix the user is
// typing, and how to insert a chosen item back into the value.
//
// The matcher itself (fuzzy) is supplied by the caller so this module stays
// pure and test-friendly: rankItems is injected, not imported.
//
// A trigger is an object:
//   { char, kind, boundary? }
// where:
//   - char: the single-character trigger ('@', '/')
//   - kind: label reported to the caller so it knows which datasource to use
//   - boundary: 'start'|'word' (default 'word')
//       'start' — only fires when trigger is the first non-whitespace char
//                 on its own line (used for '/')
//       'word'  — fires after any whitespace or start-of-line boundary
//
// detectTrigger returns:
//   { kind, query, from, to } on match
//   null                      otherwise
//
// `from`/`to` are absolute caret offsets into the full value; `to` is always
// equal to the caller-passed caret so insertion replaces the trigger+query
// range.

const DEFAULT_TRIGGERS = Object.freeze([
  { char: '@', kind: 'file',    boundary: 'word'  },
  { char: '/', kind: 'command', boundary: 'start' }
]);

export function detectTrigger(value, caret, triggers = DEFAULT_TRIGGERS) {
  if (typeof value !== 'string' || value.length === 0) return null;
  const position = Math.max(0, Math.min(caret ?? 0, value.length));

  for (const trigger of triggers) {
    const hit = scanTrigger(value, position, trigger);
    if (hit) return hit;
  }
  return null;
}

function scanTrigger(value, caret, trigger) {
  // Walk back from the caret looking for the trigger char. Stop at whitespace
  // (including newlines) or at the start of the string.
  for (let i = caret - 1; i >= 0; i -= 1) {
    const ch = value[i];
    if (ch === '\n') return null;
    if (/\s/.test(ch)) return null;
    if (ch === trigger.char) {
      // Boundary: must follow whitespace, start-of-string, or start-of-line.
      const prev = i === 0 ? '' : value[i - 1];
      const atStart = i === 0 || prev === '\n';
      const atWord  = atStart || /\s/.test(prev);
      if (trigger.boundary === 'start' && !atStart) return null;
      if (trigger.boundary !== 'start' && !atWord)  return null;
      const query = value.slice(i + 1, caret);
      // Forbid queries that contain the trigger char itself (prevents @@@ loops).
      if (query.includes(trigger.char)) return null;
      return { kind: trigger.kind, query, from: i, to: caret };
    }
  }
  return null;
}

// Apply a chosen completion to the value. `insertion` is the raw text to
// splice into place of `[from, to]`; `suffix` is appended after so the
// caret lands cleanly (default: single space).
export function applySelection(value, from, to, insertion, { suffix = ' ' } = {}) {
  const before = value.slice(0, from);
  const after  = value.slice(to);
  const inserted = `${insertion}${suffix}`;
  const nextValue = `${before}${inserted}${after}`;
  const nextCaret = (before + inserted).length;
  return { value: nextValue, caret: nextCaret };
}

// Convenience — takes a list of datasource entries and a rank function and
// returns the top N matches, with fuzzy indices preserved for highlight.
// Generic so it handles both files and commands without branching.
export function rankSuggestions({ query, items, rank, limit = 8 }) {
  if (typeof rank !== 'function') return [];
  if (!Array.isArray(items) || items.length === 0) return [];
  const ranked = rank(query, items);
  const trimmed = ranked.slice(0, limit);
  return trimmed;
}
