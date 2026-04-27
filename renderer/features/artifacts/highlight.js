// Lightweight, regex-based syntax highlighter.
// Produces HTML where every source character is preserved exactly (so the
// rendered <pre> stays character-aligned with the transparent <textarea>
// overlay in editor.js). Unmatched text is HTML-escaped and emitted as-is.
//
// Supported kinds: html, svg, mermaid, react, javascript, python, csv, text.

function escape(raw) {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Build a single, combined regex from a list of named-group patterns.
function compile(patterns) {
  const parts = patterns.map(([name, src]) => `(?<${name}>${src})`);
  return new RegExp(parts.join('|'), 'g');
}

const JS_KEYWORDS = [
  'break','case','catch','class','const','continue','debugger','default','delete',
  'do','else','export','extends','finally','for','from','function','if','import',
  'in','instanceof','let','new','of','return','super','switch','this','throw',
  'try','typeof','var','void','while','with','yield','async','await','static',
  'true','false','null','undefined','NaN','Infinity'
];

const PY_KEYWORDS = [
  'False','None','True','and','as','assert','async','await','break','class','continue',
  'def','del','elif','else','except','finally','for','from','global','if','import',
  'in','is','lambda','nonlocal','not','or','pass','raise','return','try','while','with','yield'
];

const MERMAID_KEYWORDS = [
  'graph','flowchart','sequenceDiagram','classDiagram','stateDiagram','erDiagram',
  'gantt','pie','journey','gitGraph','mindmap','timeline','quadrantChart','sankey',
  'requirementDiagram','TB','TD','BT','RL','LR','subgraph','end','participant',
  'actor','note','loop','alt','opt','par','rect','class','state','section'
];

const KW_JS_RE  = new RegExp('\\b(?:' + JS_KEYWORDS.join('|')  + ')\\b');
const KW_PY_RE  = new RegExp('\\b(?:' + PY_KEYWORDS.join('|')  + ')\\b');
const KW_MER_RE = new RegExp('\\b(?:' + MERMAID_KEYWORDS.join('|') + ')\\b');

// ── Markup (HTML / SVG) ────────────────────────────────────────────────────
const MARKUP_RE = compile([
  ['cm',   '<!--[\\s\\S]*?-->'],
  ['tag',  '<\\/?[a-zA-Z][a-zA-Z0-9-]*'],
  ['attr', '\\s[a-zA-Z_:][a-zA-Z0-9_.:-]*(?=\\s*=)'],
  ['str',  '"[^"]*"|\'[^\']*\''],
  ['punct','[=<>\\/]']
]);

// ── JavaScript / JSX / TSX ─────────────────────────────────────────────────
const JS_RE = compile([
  ['cm',    '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/'],
  ['str',   '`(?:\\\\.|[^`\\\\])*`|"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\''],
  ['num',   '\\b0[xX][0-9a-fA-F_]+n?\\b|\\b\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?n?\\b'],
  ['kw',    '\\b(?:' + JS_KEYWORDS.join('|') + ')\\b'],
  // JSX opening/closing tags (very small heuristic)
  ['tag',   '<\\/?[A-Za-z][A-Za-z0-9.]*'],
  ['punct', '[{}()\\[\\];,]']
]);

// ── Python ─────────────────────────────────────────────────────────────────
const PY_RE = compile([
  ['cm',    '#[^\\n]*'],
  ['str',   '"""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\'|"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\''],
  ['num',   '\\b\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?j?\\b'],
  ['kw',    '\\b(?:' + PY_KEYWORDS.join('|') + ')\\b'],
  ['attr',  '@[A-Za-z_][A-Za-z0-9_]*'],
  ['punct', '[:()\\[\\],]']
]);

// ── Mermaid ────────────────────────────────────────────────────────────────
const MER_RE = compile([
  ['cm',    '%%[^\\n]*'],
  ['str',   '"(?:\\\\.|[^"\\\\])*"|\\[[^\\]\\n]*\\]|\\([^)\\n]*\\)|\\{[^}\\n]*\\}'],
  ['tag',   '-{1,2}>{1,2}|={1,2}>{1,2}|-.->|<-{1,2}|<={1,2}|<-.->'],
  ['kw',    '\\b(?:' + MERMAID_KEYWORDS.join('|') + ')\\b'],
  ['punct', '[|:;&]']
]);

// ── CSV ────────────────────────────────────────────────────────────────────
const CSV_RE = compile([
  ['str',   '"(?:""|[^"])*"'],
  ['punct', ',']
]);

const TABLES = {
  html:       MARKUP_RE,
  svg:        MARKUP_RE,
  xml:        MARKUP_RE,
  markup:     MARKUP_RE,
  javascript: JS_RE,
  js:         JS_RE,
  jsx:        JS_RE,
  tsx:        JS_RE,
  react:      JS_RE,
  ts:         JS_RE,
  typescript: JS_RE,
  python:     PY_RE,
  py:         PY_RE,
  mermaid:    MER_RE,
  csv:        CSV_RE
};

function tokenize(regex, code) {
  const out = [];
  let last = 0;
  // Clone the regex to avoid shared-state surprises in concurrent calls.
  const re = new RegExp(regex.source, regex.flags);
  let match;
  while ((match = re.exec(code)) !== null) {
    if (match.index > last) {
      out.push({ type: null, text: code.slice(last, match.index) });
    }
    const groups = match.groups || {};
    let cls = null;
    for (const k in groups) if (groups[k] !== undefined) { cls = k; break; }
    out.push({ type: cls, text: match[0] });
    last = re.lastIndex;
    if (match[0].length === 0) re.lastIndex += 1; // safety against zero-width
  }
  if (last < code.length) out.push({ type: null, text: code.slice(last) });
  return out;
}

export function highlight(code, kind) {
  const src = String(code == null ? '' : code);
  const regex = TABLES[String(kind || '').toLowerCase()];
  if (!regex) return escape(src);

  const tokens = tokenize(regex, src);
  const parts = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    const safe = escape(t.text);
    if (!t.type) parts.push(safe);
    else parts.push('<span class="tok-' + t.type + '">' + safe + '</span>');
  }
  return parts.join('');
}

export const SUPPORTED_LANGS = Object.keys(TABLES);

export default { highlight, SUPPORTED_LANGS };
