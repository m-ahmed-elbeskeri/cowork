// Parsers and writers for word/document.xml.
//
// We model a Word document as a flat stream of paragraphs:
//
//   Paragraph := { id, style, alignment, listLevel, runs: Run[] }
//   Run       := { text, bold, italic, underline, strike, code }
//
// `style` is the docx styleId ('Normal' | 'Title' | 'Heading1' | 'Heading2'
// | 'Heading3' | 'ListParagraph' | other). 'Heading{1..3}' map to <h1/h2/h3>
// in the renderer; 'Title' renders bigger; 'ListParagraph' renders as a
// bulleted list item. `listLevel` (0-based, omitted by default) governs
// nested-list rendering and round-trips to <w:numPr>/<w:ilvl>.
//
// Runs are intentionally simple — we don't model fonts, colours, sizes
// (those are inherited from the styleId). The server side preserves any
// unknown runs by snapshotting the original w:p element on edit and only
// touching the text content of recognised runs. Anything we don't model is
// preserved on parts we don't touch.
//
// IDs: each paragraph gets a stable string id assigned at parse time
// (`p1`, `p2`, …) — used by the renderer to address paragraphs across
// edits. Survival across save/reload is best-effort; we re-key on parse,
// so client-side state should never assume id stability across an open.

import { findFirst, findAll, getAttr, setAttr, getText, parseXml, serializeXml, createElement, localNameOf } from './xml-utils.js';

const NS_MAIN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const HEADING_STYLES = new Set(['Title', 'Heading1', 'Heading2', 'Heading3']);
const KNOWN_STYLES = new Set(['Normal', 'Title', 'Heading1', 'Heading2', 'Heading3', 'ListParagraph']);

// ─── Read ────────────────────────────────────────────────────────────────

// Note on path traversal: findFirst/findAll start at `node.childNodes`, so
// passing the Document only finds direct children. Word's document.xml has
// <w:document> as the root; <w:body> is a child of that. Always traverse
// from `dom.documentElement` rather than the Document.

export function readBody(zip) {
  return findFirst(zip.getXmlDom('word/document.xml').documentElement, 'body');
}

export function readParagraphs(zip) {
  const body = readBody(zip);
  if (!body) return [];
  const out = [];
  const kids = body.childNodes || [];
  let counter = 0;
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType !== 1) continue;
    if (localNameOf(k) !== 'p') continue;
    counter++;
    out.push(readParagraph(k, `p${counter}`));
  }
  return out;
}

export function readParagraph(p, id) {
  const pPr = findFirst(p, 'pPr');
  const style = pPr ? getStyleId(pPr) : 'Normal';
  const alignment = pPr ? getAlignment(pPr) : null;
  const listLevel = pPr ? getListLevel(pPr) : null;
  const runs = [];
  const kids = p.childNodes || [];
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType !== 1) continue;
    if (localNameOf(k) !== 'r') continue;
    runs.push(readRun(k));
  }
  return {
    id,
    style: style || 'Normal',
    alignment: alignment || null,
    listLevel: typeof listLevel === 'number' ? listLevel : null,
    runs
  };
}

function getStyleId(pPr) {
  const pStyle = findFirst(pPr, 'pStyle');
  if (!pStyle) return 'Normal';
  return getAttr(pStyle, 'w:val') || 'Normal';
}

function getAlignment(pPr) {
  const jc = findFirst(pPr, 'jc');
  if (!jc) return null;
  return getAttr(jc, 'w:val') || null;
}

function getListLevel(pPr) {
  const numPr = findFirst(pPr, 'numPr');
  if (!numPr) return null;
  const ilvl = findFirst(numPr, 'ilvl');
  if (!ilvl) return 0;
  const v = getAttr(ilvl, 'w:val');
  if (v == null) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function readRun(r) {
  const rPr = findFirst(r, 'rPr');
  const out = { text: '' };
  if (rPr) {
    if (findFirst(rPr, 'b')) out.bold = true;
    if (findFirst(rPr, 'i')) out.italic = true;
    if (findFirst(rPr, 'u')) out.underline = true;
    if (findFirst(rPr, 'strike')) out.strike = true;
    if (findFirst(rPr, 'rStyle')) {
      const v = getAttr(findFirst(rPr, 'rStyle'), 'w:val');
      if (v) out.runStyle = v;
    }
  }
  // Concatenate text children. <w:t> for normal text, <w:br/> for line break,
  // <w:tab/> for tab. We collapse breaks/tabs into the text run.
  const kids = r.childNodes || [];
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType !== 1) continue;
    const ln = localNameOf(k);
    if (ln === 't') out.text += getText(k);
    else if (ln === 'br') out.text += '\n';
    else if (ln === 'tab') out.text += '\t';
  }
  return out;
}

// ─── Write ───────────────────────────────────────────────────────────────

// Build a fresh <w:body> element from the model + sectPr (copied from the
// existing body to preserve page setup / cols / etc.). Mutates the existing
// document.xml DOM by replacing the body's children.
export function writeParagraphs(zip, paragraphs) {
  const dom = zip.getXmlDom('word/document.xml');
  const body = findFirst(dom.documentElement, 'body');
  if (!body) throw new Error('writeParagraphs: <w:body> not found in document.xml');

  // Snapshot sectPr (last child of body in well-formed docx) so we preserve
  // page setup / margins / columns through paragraph rewrites.
  const sectPr = findLastSectPr(body);

  // Drop everything inside body.
  while (body.firstChild) body.removeChild(body.firstChild);

  for (const p of paragraphs) {
    body.appendChild(buildParagraphElement(dom, p));
  }
  if (sectPr) body.appendChild(sectPr);

  zip.setXmlDom('word/document.xml', dom);
}

function findLastSectPr(body) {
  const kids = body.childNodes || [];
  for (let i = kids.length - 1; i >= 0; i--) {
    const k = kids[i];
    if (k.nodeType === 1 && localNameOf(k) === 'sectPr') return k;
  }
  return null;
}

function buildParagraphElement(dom, p) {
  const el = createNs(dom, 'w:p');

  const pPr = buildParagraphProps(dom, p);
  if (pPr) el.appendChild(pPr);

  if (!p.runs || p.runs.length === 0) {
    el.appendChild(buildRunElement(dom, { text: '' }));
  } else {
    for (const r of p.runs) el.appendChild(buildRunElement(dom, r));
  }
  return el;
}

function buildParagraphProps(dom, p) {
  const hasStyle = p.style && p.style !== 'Normal';
  const hasAlign = p.alignment;
  const hasNum = typeof p.listLevel === 'number' || p.style === 'ListParagraph';
  if (!hasStyle && !hasAlign && !hasNum) return null;

  const pPr = createNs(dom, 'w:pPr');
  if (hasStyle) {
    const pStyle = createNs(dom, 'w:pStyle');
    setAttr(pStyle, 'w:val', p.style);
    pPr.appendChild(pStyle);
  }
  if (p.style === 'ListParagraph' || typeof p.listLevel === 'number') {
    const numPr = createNs(dom, 'w:numPr');
    const ilvl = createNs(dom, 'w:ilvl');
    setAttr(ilvl, 'w:val', String(typeof p.listLevel === 'number' ? p.listLevel : 0));
    numPr.appendChild(ilvl);
    const numId = createNs(dom, 'w:numId');
    setAttr(numId, 'w:val', '0');
    numPr.appendChild(numId);
    pPr.appendChild(numPr);
  }
  if (hasAlign) {
    const jc = createNs(dom, 'w:jc');
    setAttr(jc, 'w:val', String(p.alignment));
    pPr.appendChild(jc);
  }
  return pPr;
}

function buildRunElement(dom, run) {
  const r = createNs(dom, 'w:r');
  const rPr = buildRunProps(dom, run);
  if (rPr) r.appendChild(rPr);

  const text = String(run.text == null ? '' : run.text);
  if (text === '') {
    const t = createNs(dom, 'w:t');
    r.appendChild(t);
    return r;
  }

  // Split on '\n' — emit <w:t> for each segment, <w:br/> between them.
  // Keep tabs as embedded text characters inside <w:t> (they round-trip
  // visually; OOXML also has <w:tab/> but conservatives keep them as
  // literal text so screen readers and copy/paste behave normally).
  const parts = text.split('\n');
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) r.appendChild(createNs(dom, 'w:br'));
    const t = createNs(dom, 'w:t');
    if (/^\s|\s$/.test(parts[i])) setAttr(t, 'xml:space', 'preserve');
    if (parts[i] !== '') t.appendChild(dom.createTextNode(parts[i]));
    r.appendChild(t);
  }
  return r;
}

function buildRunProps(dom, run) {
  const props = [];
  if (run.bold) props.push(createNs(dom, 'w:b'));
  if (run.italic) props.push(createNs(dom, 'w:i'));
  if (run.underline) {
    const u = createNs(dom, 'w:u');
    setAttr(u, 'w:val', 'single');
    props.push(u);
  }
  if (run.strike) props.push(createNs(dom, 'w:strike'));
  if (!props.length) return null;
  const rPr = createNs(dom, 'w:rPr');
  for (const p of props) rPr.appendChild(p);
  return rPr;
}

function createNs(dom, qname) {
  // xmldom honours the namespaced API; using createElementNS here keeps
  // serialisation consistent across runtimes that may otherwise drop the
  // prefix when re-emitting attributes.
  if (typeof dom.createElementNS === 'function') {
    return dom.createElementNS(NS_MAIN, qname);
  }
  return createElement(dom, qname);
}

// ─── Document properties (title) ─────────────────────────────────────────

export function readDocTitle(zip) {
  if (!zip.hasPart('docProps/core.xml')) return '';
  const dom = zip.getXmlDom('docProps/core.xml');
  const t = findFirst(dom.documentElement, 'title');
  return getText(t) || '';
}

export function setDocTitle(zip, title) {
  if (!zip.hasPart('docProps/core.xml')) return;
  const dom = zip.getXmlDom('docProps/core.xml');
  let t = findFirst(dom.documentElement, 'title');
  if (!t) {
    // Insert <dc:title> if missing — find the root, append.
    const root = dom.documentElement;
    t = (typeof dom.createElementNS === 'function')
      ? dom.createElementNS('http://purl.org/dc/elements/1.1/', 'dc:title')
      : createElement(dom, 'dc:title');
    root.appendChild(t);
  }
  while (t.firstChild) t.removeChild(t.firstChild);
  if (title) t.appendChild(dom.createTextNode(String(title)));
  zip.setXmlDom('docProps/core.xml', dom);
}

// ─── Outline / view projection ───────────────────────────────────────────

// Build a renderer-friendly DocView from the live record. The renderer
// deals only with this shape — the underlying zip / DOM stays server-side.
export function buildDocView(zip) {
  const paragraphs = readParagraphs(zip);
  return {
    paragraphs: paragraphs.map((p) => ({
      id: p.id,
      style: p.style,
      alignment: p.alignment,
      listLevel: p.listLevel,
      runs: p.runs.map((r) => ({ ...r }))
    }))
  };
}

export function paragraphPlainText(p) {
  if (!p || !Array.isArray(p.runs)) return '';
  return p.runs.map((r) => r.text || '').join('');
}

export function isHeadingStyle(style) {
  return HEADING_STYLES.has(style);
}

export function isKnownStyle(style) {
  return KNOWN_STYLES.has(style);
}

export const STYLES = {
  HEADINGS: Array.from(HEADING_STYLES),
  KNOWN: Array.from(KNOWN_STYLES)
};
