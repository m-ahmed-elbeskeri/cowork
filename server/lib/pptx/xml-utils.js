// XML helpers for OOXML manipulation.
//
// We deliberately do NOT round-trip every part through xmldom — xmldom normalises
// self-closing tags, collapses redundant xmlns attributes, and re-emits attribute
// quoting in ways that drift from PowerPoint's output. zip-fs.js keeps untouched
// parts as their original byte string; this module is invoked only on the parts
// we mutate.
//
// The custom serialiser below preserves attribute order, escapes only the
// minimal XML special characters, and forces xml:space="preserve" on text-run
// nodes whose content begins/ends with whitespace.

import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function parseXml(str) {
  if (typeof str !== 'string') {
    throw new TypeError('parseXml: expected string');
  }
  const errors = [];
  const parser = new DOMParser({
    onError: (level, msg) => {
      if (level === 'error' || level === 'fatalError') {
        errors.push(String(msg));
      }
    }
  });
  let doc;
  try {
    doc = parser.parseFromString(str, 'application/xml');
  } catch (e) {
    const err = new Error(`Malformed XML: ${e && e.message ? e.message : String(e)}`);
    err.cause = e;
    throw err;
  }
  if (errors.length > 0) {
    const err = new Error(`Malformed XML: ${errors.join('; ')}`);
    err.errors = errors;
    throw err;
  }
  return doc;
}

export function serializeXml(node, { declaration = true } = {}) {
  if (!node) throw new TypeError('serializeXml: node required');
  const body = customSerialize(node);
  if (!declaration) return body;
  return `${XML_DECL}\r\n${body}`;
}

// Walk a DOM and emit XML. Preserves attribute order via NamedNodeMap iteration,
// uses self-closing tags for empty elements (matches PowerPoint's style), forces
// xml:space="preserve" on *:t elements with leading/trailing whitespace.
function customSerialize(node) {
  if (!node) return '';
  switch (node.nodeType) {
    case 9:
      return serializeDocument(node);
    case 1:
      return serializeElement(node);
    case 2:
      return serializeAttribute(node);
    case 3:
      return escapeText(node.nodeValue || '');
    case 4:
      return `<![CDATA[${node.nodeValue || ''}]]>`;
    case 7:
      return `<?${node.target} ${node.data || ''}?>`;
    case 8:
      return `<!--${node.nodeValue || ''}-->`;
    case 11: {
      let out = '';
      const kids = node.childNodes || [];
      for (let i = 0; i < kids.length; i++) out += customSerialize(kids[i]);
      return out;
    }
    default:
      return '';
  }
}

function serializeDocument(doc) {
  let out = '';
  const kids = doc.childNodes || [];
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    // Skip the XML declaration PI: serializeXml emits its own declaration via XML_DECL.
    if (k.nodeType === 7 && (k.target === 'xml' || k.nodeName === 'xml')) continue;
    out += customSerialize(k);
  }
  return out;
}

function serializeElement(el) {
  const tag = el.tagName;
  const attrs = el.attributes;
  let attrStr = '';
  if (attrs && attrs.length) {
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs.item(i);
      attrStr += ' ' + serializeAttribute(a);
    }
  }

  const localName = el.localName || tagWithoutPrefix(tag);
  const isTextRun = localName === 't';
  if (isTextRun) {
    const text = textContent(el);
    if (/^\s|\s$/.test(text) && !hasAttr(el, 'xml:space')) {
      attrStr += ' xml:space="preserve"';
    }
  }

  const kids = el.childNodes || [];
  if (!kids.length) {
    return `<${tag}${attrStr}/>`;
  }
  let inner = '';
  for (let i = 0; i < kids.length; i++) inner += customSerialize(kids[i]);
  return `<${tag}${attrStr}>${inner}</${tag}>`;
}

function serializeAttribute(a) {
  const v = a.value == null ? '' : String(a.value);
  return `${a.name}="${escapeAttr(v)}"`;
}

function escapeText(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;');
}

function hasAttr(el, name) {
  if (typeof el.hasAttribute === 'function') return el.hasAttribute(name);
  if (!el.attributes) return false;
  for (let i = 0; i < el.attributes.length; i++) {
    if (el.attributes.item(i).name === name) return true;
  }
  return false;
}

function textContent(el) {
  let out = '';
  const kids = el.childNodes || [];
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType === 3 || k.nodeType === 4) out += k.nodeValue || '';
    else if (k.nodeType === 1) out += textContent(k);
  }
  return out;
}

function tagWithoutPrefix(tag) {
  if (!tag) return '';
  const i = tag.indexOf(':');
  return i === -1 ? tag : tag.slice(i + 1);
}

// Robust localName: works around xmldom storing 'p:sp' on elements created via
// createElement('p:sp'). Always returns the bare local name.
export function localNameOf(el) {
  if (!el) return '';
  const ln = el.localName;
  if (ln && !ln.includes(':')) return ln;
  return tagWithoutPrefix(el.tagName);
}

// Tiny path matcher for OOXML queries. Each segment is either:
//   '*' (any element)
//   'localName' (matches element with that localName regardless of prefix)
//   'prefix:localName' (matches element with that exact tagName)
// Concatenate segments with '/'. e.g. findFirst(slide, 'cSld/spTree/sp')
export function findFirst(node, path) {
  const segs = path.split('/').filter(Boolean);
  let current = [node];
  for (const seg of segs) {
    const next = [];
    for (const n of current) {
      const kids = n.childNodes || [];
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        if (k.nodeType !== 1) continue;
        if (matches(k, seg)) next.push(k);
      }
    }
    current = next;
    if (!current.length) return null;
  }
  return current[0] || null;
}

export function findAll(node, path) {
  const segs = path.split('/').filter(Boolean);
  let current = [node];
  for (const seg of segs) {
    const next = [];
    for (const n of current) {
      const kids = n.childNodes || [];
      for (let i = 0; i < kids.length; i++) {
        const k = kids[i];
        if (k.nodeType !== 1) continue;
        if (matches(k, seg)) next.push(k);
      }
    }
    current = next;
    if (!current.length) return [];
  }
  return current;
}

function matches(el, seg) {
  if (seg === '*') return true;
  if (seg.includes(':')) return el.tagName === seg;
  const ln = el.localName;
  if (ln && !ln.includes(':')) return ln === seg;
  return tagWithoutPrefix(el.tagName) === seg;
}

export function getAttr(el, name) {
  if (!el) return null;
  if (typeof el.getAttribute === 'function') {
    const v = el.getAttribute(name);
    return v === '' && !hasAttr(el, name) ? null : v;
  }
  return null;
}

export function setAttr(el, name, value) {
  if (!el) return;
  el.setAttribute(name, String(value));
}

export function removeAttr(el, name) {
  if (!el) return;
  if (typeof el.removeAttribute === 'function') el.removeAttribute(name);
}

export function getText(el) {
  if (!el) return '';
  return textContent(el);
}

export function setText(el, str) {
  if (!el) return;
  while (el.firstChild) el.removeChild(el.firstChild);
  if (str !== '' && str != null) {
    const doc = el.ownerDocument;
    el.appendChild(doc.createTextNode(String(str)));
  }
}

export function createElement(doc, tagName, attrs) {
  const el = doc.createElement(tagName);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v != null) el.setAttribute(k, String(v));
    }
  }
  return el;
}

export { XML_DECL };
