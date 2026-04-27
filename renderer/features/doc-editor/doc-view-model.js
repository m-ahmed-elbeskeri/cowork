// Pure helpers over a DocSnapshot. No imports from store/dom/services so this
// module is trivially testable under node:test (see tests/doc-editor-view-model.test.mjs).

export const STYLE_LABELS = {
  Normal: 'Body',
  Title: 'Title',
  Heading1: 'Heading 1',
  Heading2: 'Heading 2',
  Heading3: 'Heading 3',
  ListParagraph: 'Bulleted list'
};

export const KNOWN_STYLES = ['Normal', 'Title', 'Heading1', 'Heading2', 'Heading3', 'ListParagraph'];

// HTML tag a paragraph maps to in the editor surface. Headings render as
// <h1/h2/h3>, list items as <li> wrapped by an outer <ul>, everything else
// as <p>. Title is a styled <p> (not <h1>) so screen readers don't see two
// document titles.
export function styleToTag(style) {
  switch (style) {
    case 'Heading1': return 'h1';
    case 'Heading2': return 'h2';
    case 'Heading3': return 'h3';
    case 'ListParagraph': return 'li';
    default: return 'p';
  }
}

export function isListStyle(style) { return style === 'ListParagraph'; }

export function paragraphPlainText(p) {
  if (!p || !Array.isArray(p.runs)) return '';
  return p.runs.map((r) => r.text || '').join('');
}

// Given a DocSnapshot, derive a short title for the chip. Prefers
// docProps title, falls back to the first non-empty paragraph trimmed
// to 60 chars.
export function deriveDocTitle(doc) {
  if (!doc) return '';
  if (doc.title) return doc.title;
  const paragraphs = (doc && Array.isArray(doc.paragraphs)) ? doc.paragraphs : [];
  for (const p of paragraphs) {
    const t = paragraphPlainText(p).trim();
    if (t) return t.length > 60 ? t.slice(0, 60) + '…' : t;
  }
  return 'Untitled document';
}

export function findParagraphIndex(doc, paragraphId) {
  const paragraphs = (doc && Array.isArray(doc.paragraphs)) ? doc.paragraphs : [];
  return paragraphs.findIndex((p) => p.id === paragraphId);
}

export function findParagraph(doc, paragraphId) {
  const idx = findParagraphIndex(doc, paragraphId);
  if (idx < 0) return null;
  return doc.paragraphs[idx];
}

// Convert a paragraph's runs into a contentEditable-friendly HTML string.
// Marks bold/italic/underline/strike via <strong>/<em>/<u>/<s>. Newlines
// inside a run become <br>. Empty paragraphs render as <br> so the line
// is selectable / has cursor height.
export function runsToInlineHtml(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return '<br>';
  let out = '';
  let nonEmpty = false;
  for (const r of runs) {
    const text = String(r && r.text != null ? r.text : '');
    if (text === '') continue;
    nonEmpty = true;
    let html = escapeHtml(text).replace(/\n/g, '<br>');
    if (r.strike) html = `<s>${html}</s>`;
    if (r.underline) html = `<u>${html}</u>`;
    if (r.italic) html = `<em>${html}</em>`;
    if (r.bold) html = `<strong>${html}</strong>`;
    out += html;
  }
  return nonEmpty ? out : '<br>';
}

// Inverse of runsToInlineHtml: walk the contentEditable DOM of a paragraph
// and reconstruct a runs[] array with bold/italic/underline/strike marks.
// Used when committing a contentEditable edit back to the server.
export function inlineDomToRuns(rootEl) {
  const out = [];
  walk(rootEl, { bold: false, italic: false, underline: false, strike: false }, out);
  return mergeAdjacent(out);
}

function walk(node, marks, out) {
  if (!node) return;
  if (node.nodeType === 3) {
    const text = node.nodeValue || '';
    if (text) out.push({ ...marks, text });
    return;
  }
  if (node.nodeType !== 1) return;
  const tag = node.tagName ? node.tagName.toLowerCase() : '';
  if (tag === 'br') {
    // Treat <br> as a newline within the paragraph's run stream.
    out.push({ ...marks, text: '\n' });
    return;
  }
  let next = marks;
  if (tag === 'strong' || tag === 'b') next = { ...next, bold: true };
  else if (tag === 'em' || tag === 'i') next = { ...next, italic: true };
  else if (tag === 'u') next = { ...next, underline: true };
  else if (tag === 's' || tag === 'strike' || tag === 'del') next = { ...next, strike: true };
  for (const k of node.childNodes || []) walk(k, next, out);
}

function mergeAdjacent(runs) {
  const out = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last
      && !!last.bold === !!r.bold
      && !!last.italic === !!r.italic
      && !!last.underline === !!r.underline
      && !!last.strike === !!r.strike) {
      last.text += r.text;
    } else {
      out.push({ ...r });
    }
  }
  // Strip mark keys with falsy values so the wire payload stays compact.
  return out
    .filter((r) => r.text !== '')
    .map((r) => {
      const o = { text: r.text };
      if (r.bold) o.bold = true;
      if (r.italic) o.italic = true;
      if (r.underline) o.underline = true;
      if (r.strike) o.strike = true;
      return o;
    });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Validate a save-as path: must be relative, must end in .docx, no
// path traversal. Returns the normalised path or throws.
export function sanitisePath(input) {
  let p = String(input || '').trim();
  if (!p) throw new Error('Path required');
  p = p.replace(/\\/g, '/');
  while (p.startsWith('/')) p = p.slice(1);
  if (p.includes('..')) throw new Error('Path may not contain "..".');
  if (p.endsWith('/')) throw new Error('Path may not end with a slash.');
  if (!/\.docx$/i.test(p)) p = p + '.docx';
  return p;
}
