// LCS diff — character-level with a line-level fallback for very large inputs.
// Pure module: no DOM, safe to unit-test and import anywhere.

const CHAR_DP_LIMIT = 800000;

function mergeOps(ops) {
  const out = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (out.length && out[out.length - 1].type === op.type) {
      out[out.length - 1].text += op.text;
    } else {
      out.push({ text: op.text, type: op.type });
    }
  }
  return out;
}

function lcs(a, b, makeTextFromUnit) {
  const m = a.length;
  const n = b.length;
  const dp = [];
  for (let i = 0; i <= m; i += 1) dp[i] = new Uint32Array(n + 1);
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1] + 1
        : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const ops = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      ops.push({ text: makeTextFromUnit(a[i - 1]), type: 'same' });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      ops.push({ text: makeTextFromUnit(b[j - 1]), type: 'add' });
      j -= 1;
    } else {
      ops.push({ text: makeTextFromUnit(a[i - 1]), type: 'remove' });
      i -= 1;
    }
  }
  ops.reverse();
  return mergeOps(ops);
}

export function lcsCharDiff(oldStr, newStr) {
  const a = String(oldStr || '');
  const b = String(newStr || '');
  if (a.length * b.length > CHAR_DP_LIMIT) return lcsLineDiff(a, b);
  return lcs(a, b, (ch) => ch);
}

// Split a string into line units where each unit INCLUDES its trailing '\n'
// if present. This way the LCS reconstruction is exact — concatenating the
// ops' texts reproduces the original input, trailing newline or not.
function splitLines(input) {
  const s = String(input == null ? '' : input);
  if (s === '') return [];
  const parts = [];
  let last = 0;
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\n') {
      parts.push(s.slice(last, i + 1));
      last = i + 1;
    }
  }
  if (last < s.length) parts.push(s.slice(last));
  return parts;
}

export function lcsLineDiff(oldStr, newStr) {
  const a = splitLines(oldStr);
  const b = splitLines(newStr);
  return lcs(a, b, (line) => line);
}

// Aggregate char-level add/remove counts. Cheap — same LCS pass.
export function diffStats(oldStr, newStr) {
  const ops = lcsCharDiff(oldStr, newStr);
  let added = 0;
  let removed = 0;
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    if (op.type === 'add') added += op.text.length;
    else if (op.type === 'remove') removed += op.text.length;
  }
  return { added, removed };
}

// Render diff ops to HTML using class-based spans (themed via CSS).
// Escaper is required — caller supplies it to avoid a DOM dep here.
export function renderDiffHtml(oldStr, newStr, escapeHtml) {
  const ops = lcsCharDiff(oldStr, newStr);
  const parts = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i];
    const safe = escapeHtml(op.text);
    if (op.type === 'same') parts.push(safe);
    else if (op.type === 'add') parts.push('<span class="artifacts-diff-add">' + safe + '</span>');
    else parts.push('<span class="artifacts-diff-remove">' + safe + '</span>');
  }
  return parts.join('');
}

export default { lcsCharDiff, lcsLineDiff, diffStats, renderDiffHtml };
