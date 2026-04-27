// Artifacts mode: the prompt-engineering + context-injection side.
//
// Two exports matter to the composer:
//   · MARKERS_INSTRUCTION — the instruction block telling the model how to
//     wrap substantial outputs in <artifact> tags, prepended to every turn
//     when the toggle is on. Re-sending each turn makes the toggle take
//     effect immediately, regardless of the underlying session's lifetime.
//   · buildArtifactsContext({ artifacts, lastTouched, maxChars }) — builds
//     the `<artifacts_context>` block with the current canonical content of
//     all artifacts in the panel (including user edits). LRU-budgeted.

const SUPPORTED_TYPES = ['html', 'svg', 'mermaid', 'react', 'javascript', 'python', 'csv'];

export const MARKERS_INSTRUCTION = [
  'You have access to a side-panel artifact system.',
  '',
  'When you produce substantial, standalone, iteration-worthy content —',
  'code a user will run/modify, a diagram they will view, a runnable web',
  'component, a structured dataset — wrap it in an <artifact> tag:',
  '',
  '  <artifact id="stable-id" type="TYPE" title="Human title">',
  '  …full content of the artifact…',
  '  </artifact>',
  '',
  'Rules:',
  '  · Supported type values: ' + SUPPORTED_TYPES.join(', ') + '.',
  '  · Use a short, stable, kebab-case `id`. Reuse the SAME id when',
  '    iterating on a previous artifact (fixes, refactors, additions) so the',
  '    version history in the panel stays continuous.',
  '  · `title` is shown to the user. Keep it human and specific.',
  '  · The body is the ENTIRE artifact — no truncation, no "...". The panel',
  '    renders and diffs it as-is.',
  '  · Do NOT wrap trivial snippets (< ~15 lines of throwaway code,',
  '    conceptual examples, inline answers). Use regular fenced code blocks',
  '    for those. The artifact system is for things the user will keep.',
  '  · One artifact per response unless the user asks for several.',
  '  · You may speak around the tag (explanation before / after).',
  '',
  'The user can edit an artifact directly in the panel. If they do, the',
  'updated version will appear in the <artifacts_context> block of the',
  'next turn — treat that as the source of truth, not anything you wrote',
  'earlier in the transcript.'
].join('\n');

function countLines(s) {
  if (!s) return 0;
  const str = String(s);
  if (str === '') return 0;
  let n = 1;
  for (let i = 0; i < str.length; i += 1) if (str[i] === '\n') n += 1;
  return n;
}

function codeFenceFor(artifact) {
  const lang = (artifact.lang || artifact.kind || '').toLowerCase();
  if (lang === 'react') return 'jsx';
  if (lang === 'html')  return 'html';
  if (lang === 'svg')   return 'xml';
  if (lang === 'mermaid') return 'mermaid';
  if (lang === 'python' || lang === 'py') return 'python';
  if (lang === 'javascript' || lang === 'js') return 'javascript';
  if (lang === 'csv') return 'csv';
  return lang || '';
}

function formatFull(artifact) {
  const fence = codeFenceFor(artifact);
  const header = '[artifact id="' + artifact.id + '" type="' + artifact.kind + '" title="' +
    String(artifact.title || '').replace(/"/g, "'") + '"]';
  return header + '\n```' + fence + '\n' + String(artifact.code || '') + '\n```\n';
}

function formatStub(artifact) {
  const lines = countLines(artifact.code);
  return '[artifact id="' + artifact.id + '" type="' + artifact.kind + '" title="' +
    String(artifact.title || '').replace(/"/g, "'") + '" lines=' + lines + ']\n' +
    '(content not inlined this turn to stay within context budget — ' +
    'reply with "show me the current <id>" if you need to see it.)\n';
}

// Truncate content while preserving the first/last N characters and a clear
// marker in the middle, for the case where a single artifact is larger than
// the whole budget and is the only one to display.
function formatTruncated(artifact, maxChars) {
  const full = formatFull(artifact);
  if (full.length <= maxChars) return full;
  const headShare = Math.floor((maxChars - 100) * 0.6);
  const tailShare = Math.max(0, maxChars - 100 - headShare);
  const code = String(artifact.code || '');
  const head = code.slice(0, Math.max(0, headShare));
  const tail = code.slice(Math.max(0, code.length - tailShare));
  const omitted = Math.max(0, code.length - head.length - tail.length);
  const fence = codeFenceFor(artifact);
  const header = '[artifact id="' + artifact.id + '" type="' + artifact.kind + '" title="' +
    String(artifact.title || '').replace(/"/g, "'") + '" truncated=true]';
  return header + '\n```' + fence + '\n' + head +
    '\n\n/* …' + omitted + ' characters omitted to fit context budget… */\n\n' +
    tail + '\n```\n';
}

// Pure function. Given the current artifact list + a lastTouched map (id →
// turn index; higher = more recent), returns the `<artifacts_context>` block
// to prepend to the next user turn. Returns an empty string if there are no
// artifacts.
export function buildArtifactsContext(options = {}) {
  const {
    artifacts = [],
    lastTouched = new Map(),
    maxChars = 32000
  } = options;

  const list = Array.isArray(artifacts) ? artifacts.filter(Boolean) : [];
  if (!list.length) return '';

  // Prioritise most-recently-touched.
  const sorted = list.slice().sort((a, b) => {
    const la = lastTouched.get(a.id) ?? a.messageIndex ?? 0;
    const lb = lastTouched.get(b.id) ?? b.messageIndex ?? 0;
    if (la !== lb) return lb - la;
    return String(a.id).localeCompare(String(b.id));
  });

  const parts = [];
  parts.push('<artifacts_context>');
  parts.push('Current canonical contents of every artifact in the side panel.');
  parts.push('Treat these as source-of-truth; they include any edits the user');
  parts.push('made directly in the panel since your previous turn.');
  parts.push('');

  const overheadBudget = parts.join('\n').length + 64; // closing tag + newlines
  let remaining = Math.max(256, maxChars - overheadBudget);

  // Single oversized artifact: truncate rather than stub so the model can at
  // least see head + tail.
  if (sorted.length === 1) {
    const only = sorted[0];
    const full = formatFull(only);
    if (full.length <= remaining) parts.push(full);
    else parts.push(formatTruncated(only, remaining));
    parts.push('</artifacts_context>');
    return parts.join('\n');
  }

  // Multi-artifact: inline head-first, degrade to stubs when the full form
  // would blow the remaining budget.
  for (const artifact of sorted) {
    const full = formatFull(artifact);
    if (full.length <= remaining) {
      parts.push(full);
      remaining -= full.length;
      continue;
    }
    const stub = formatStub(artifact);
    if (stub.length <= remaining) {
      parts.push(stub);
      remaining -= stub.length;
    }
    // else: silently drop — nothing we can say that fits
  }

  parts.push('</artifacts_context>');
  return parts.join('\n');
}

// Compose the final outbound user text: instruction block (once per turn),
// then current context, then a `<user>` wrapper around the actual message.
// When there are no artifacts AND the user hasn't used the feature yet, the
// instruction is still sent so the model knows it *can* create artifacts.
export function wrapUserMessageWithArtifacts(options = {}) {
  const {
    userText = '',
    artifacts = [],
    lastTouched = new Map(),
    maxChars = 32000,
    includeInstruction = true
  } = options;

  const parts = [];
  if (includeInstruction) {
    parts.push('<artifacts_instruction>');
    parts.push(MARKERS_INSTRUCTION);
    parts.push('</artifacts_instruction>');
    parts.push('');
  }
  const ctx = buildArtifactsContext({ artifacts, lastTouched, maxChars });
  if (ctx) { parts.push(ctx); parts.push(''); }
  parts.push('<user_message>');
  parts.push(String(userText || ''));
  parts.push('</user_message>');
  return parts.join('\n');
}

// Reverse of wrapUserMessageWithArtifacts — used by the chat renderer to
// show only the user's original text, never the instruction/context preamble
// that was sent to the model. The wrapping is deterministic:
//   <artifacts_instruction>…</artifacts_instruction>
//   <artifacts_context>…</artifacts_context>  (optional)
//
//   <user_message>
//   …user's actual text…
//   </user_message>
//
// We match the final <user_message>…</user_message> and return its inner
// text. If the pattern doesn't match (plain unwrapped message), the input
// is returned unchanged.
const USER_MESSAGE_BLOCK_RE = /<user_message>\s*([\s\S]*?)\s*<\/user_message>\s*$/;

export function isWrappedArtifactsPayload(text) {
  const s = String(text == null ? '' : text);
  if (!s.includes('<user_message>')) return false;
  return /<artifacts_instruction>[\s\S]*<\/artifacts_instruction>/.test(s) ||
         /<artifacts_context>[\s\S]*<\/artifacts_context>/.test(s);
}

export function unwrapArtifactsPayload(text) {
  const s = String(text == null ? '' : text);
  if (!isWrappedArtifactsPayload(s)) return s;
  const match = s.match(USER_MESSAGE_BLOCK_RE);
  return match ? match[1] : s;
}

export default {
  MARKERS_INSTRUCTION,
  buildArtifactsContext,
  wrapUserMessageWithArtifacts,
  unwrapArtifactsPayload,
  isWrappedArtifactsPayload
};
