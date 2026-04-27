// Parsers + writers for OOXML parts we need to mutate.
//
// Coverage:
//   - presentation.xml          (slide list + sldIdLst)
//   - [Content_Types].xml       (Default + Override entries)
//   - *.xml.rels                (Relationship list)
//   - slideN.xml                (sp/pic/graphicFrame trees, partial)
//
// The functions here operate on already-parsed DOMs returned by zip-fs.getXmlDom.
// Mutations are in-place; the caller marks the part touched via setXmlDom.

import { findFirst, findAll, getAttr, setAttr, getText, setText, createElement, parseXml, localNameOf } from './xml-utils.js';

const NS = {
  p: 'http://schemas.openxmlformats.org/presentationml/2006/main',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  ct: 'http://schemas.openxmlformats.org/package/2006/content-types',
  pkg_rel: 'http://schemas.openxmlformats.org/package/2006/relationships'
};

export const RELS_BY_TYPE = {
  slide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide',
  slideLayout: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
  slideMaster: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster',
  notesSlide: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide',
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
  theme: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
  chart: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart'
};

export const CONTENT_TYPES = {
  slide: 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml',
  slideLayout: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml',
  slideMaster: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml',
  notesSlide: 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml',
  presentation: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  chart: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml'
};

// ------------ presentation.xml ------------

export function readSlideOrder(presDom) {
  const root = presDom.documentElement;
  const sldIdLst = findFirst(root, 'sldIdLst');
  if (!sldIdLst) return [];
  const out = [];
  const sldIds = findAll(sldIdLst, 'sldId');
  for (const node of sldIds) {
    out.push({
      slideId: getAttr(node, 'id'),
      rId: getAttr(node, 'r:id')
    });
  }
  return out;
}

export function appendSlideId(presDom, { slideId, rId }) {
  const root = presDom.documentElement;
  const sldIdLst = findFirst(root, 'sldIdLst');
  if (!sldIdLst) throw new Error('presentation.xml: <sldIdLst> not found');
  const el = presDom.createElement('p:sldId');
  el.setAttribute('id', String(slideId));
  el.setAttribute('r:id', String(rId));
  sldIdLst.appendChild(el);
}

export function insertSlideIdAt(presDom, index, { slideId, rId }) {
  const root = presDom.documentElement;
  const sldIdLst = findFirst(root, 'sldIdLst');
  if (!sldIdLst) throw new Error('presentation.xml: <sldIdLst> not found');
  const sldIds = findAll(sldIdLst, 'sldId');
  const el = presDom.createElement('p:sldId');
  el.setAttribute('id', String(slideId));
  el.setAttribute('r:id', String(rId));
  if (index >= sldIds.length || index < 0) {
    sldIdLst.appendChild(el);
  } else {
    sldIdLst.insertBefore(el, sldIds[index]);
  }
}

export function removeSlideId(presDom, rId) {
  const root = presDom.documentElement;
  const sldIdLst = findFirst(root, 'sldIdLst');
  if (!sldIdLst) return false;
  const sldIds = findAll(sldIdLst, 'sldId');
  for (const node of sldIds) {
    if (getAttr(node, 'r:id') === rId) {
      sldIdLst.removeChild(node);
      return true;
    }
  }
  return false;
}

export function reorderSlideIds(presDom, fromIndex, toIndex) {
  const root = presDom.documentElement;
  const sldIdLst = findFirst(root, 'sldIdLst');
  if (!sldIdLst) return;
  const sldIds = findAll(sldIdLst, 'sldId');
  if (fromIndex < 0 || fromIndex >= sldIds.length) return;
  const node = sldIds[fromIndex];
  sldIdLst.removeChild(node);
  const after = findAll(sldIdLst, 'sldId');
  if (toIndex >= after.length) sldIdLst.appendChild(node);
  else sldIdLst.insertBefore(node, after[Math.max(0, toIndex)]);
}

export function nextSlideId(presDom) {
  const ids = readSlideOrder(presDom).map((s) => Number(s.slideId)).filter(Number.isFinite);
  const max = ids.length ? Math.max(...ids) : 255;
  return Math.max(256, max + 1);
}

// ------------ [Content_Types].xml ------------

export function readContentTypes(ctDom) {
  const root = ctDom.documentElement;
  const defaults = findAll(root, 'Default').map((n) => ({
    extension: getAttr(n, 'Extension'),
    contentType: getAttr(n, 'ContentType')
  }));
  const overrides = findAll(root, 'Override').map((n) => ({
    partName: getAttr(n, 'PartName'),
    contentType: getAttr(n, 'ContentType')
  }));
  return { defaults, overrides };
}

export function ensureOverride(ctDom, partName, contentType) {
  if (!partName.startsWith('/')) partName = '/' + partName;
  const root = ctDom.documentElement;
  const overrides = findAll(root, 'Override');
  for (const node of overrides) {
    if (getAttr(node, 'PartName') === partName) {
      setAttr(node, 'ContentType', contentType);
      return;
    }
  }
  const el = ctDom.createElement('Override');
  el.setAttribute('PartName', partName);
  el.setAttribute('ContentType', contentType);
  root.appendChild(el);
}

export function ensureDefault(ctDom, extension, contentType) {
  const root = ctDom.documentElement;
  const defaults = findAll(root, 'Default');
  for (const node of defaults) {
    if ((getAttr(node, 'Extension') || '').toLowerCase() === extension.toLowerCase()) {
      return;
    }
  }
  const el = ctDom.createElement('Default');
  el.setAttribute('Extension', extension);
  el.setAttribute('ContentType', contentType);
  // Defaults precede overrides in PowerPoint output; insert at top.
  if (root.firstChild) root.insertBefore(el, root.firstChild);
  else root.appendChild(el);
}

export function removeOverride(ctDom, partName) {
  if (!partName.startsWith('/')) partName = '/' + partName;
  const root = ctDom.documentElement;
  const overrides = findAll(root, 'Override');
  for (const node of overrides) {
    if (getAttr(node, 'PartName') === partName) {
      root.removeChild(node);
      return true;
    }
  }
  return false;
}

// ------------ *.xml.rels ------------

export function readRels(relsDom) {
  const root = relsDom.documentElement;
  const rels = findAll(root, 'Relationship').map((n) => ({
    id: getAttr(n, 'Id'),
    type: getAttr(n, 'Type'),
    target: getAttr(n, 'Target'),
    targetMode: getAttr(n, 'TargetMode') || null
  }));
  return rels;
}

export function nextRelId(relsDom) {
  const rels = readRels(relsDom);
  const ids = rels
    .map((r) => r.id || '')
    .map((id) => /^rId(\d+)$/.exec(id))
    .filter(Boolean)
    .map((m) => Number(m[1]));
  const max = ids.length ? Math.max(...ids) : 0;
  return `rId${max + 1}`;
}

export function addRel(relsDom, { id, type, target, targetMode }) {
  const root = relsDom.documentElement;
  const el = relsDom.createElement('Relationship');
  el.setAttribute('Id', id);
  el.setAttribute('Type', type);
  el.setAttribute('Target', target);
  if (targetMode) el.setAttribute('TargetMode', targetMode);
  root.appendChild(el);
  return el;
}

export function removeRel(relsDom, id) {
  const root = relsDom.documentElement;
  const rels = findAll(root, 'Relationship');
  for (const node of rels) {
    if (getAttr(node, 'Id') === id) {
      root.removeChild(node);
      return true;
    }
  }
  return false;
}

export function findRelById(relsDom, id) {
  const rels = readRels(relsDom);
  return rels.find((r) => r.id === id) || null;
}

export function findRelsByType(relsDom, type) {
  return readRels(relsDom).filter((r) => r.type === type);
}

// ------------ slideN.xml shapes ------------

export function listSlideShapes(slideDom) {
  const root = slideDom.documentElement;
  const spTree = findFirst(root, 'cSld/spTree');
  if (!spTree) return [];
  const out = [];
  const kids = spTree.childNodes || [];
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType !== 1) continue;
    const local = localNameOf(k);
    if (local === 'sp' || local === 'pic' || local === 'graphicFrame' || local === 'cxnSp' || local === 'grpSp') {
      out.push(k);
    }
  }
  return out;
}

export function getShapeId(shape) {
  const nvSp = findFirst(shape, 'nvSpPr/cNvPr')
    || findFirst(shape, 'nvPicPr/cNvPr')
    || findFirst(shape, 'nvGraphicFramePr/cNvPr')
    || findFirst(shape, 'nvCxnSpPr/cNvPr')
    || findFirst(shape, 'nvGrpSpPr/cNvPr');
  if (!nvSp) return null;
  return getAttr(nvSp, 'id');
}

export function getShapeName(shape) {
  const nvSp = findFirst(shape, 'nvSpPr/cNvPr')
    || findFirst(shape, 'nvPicPr/cNvPr')
    || findFirst(shape, 'nvGraphicFramePr/cNvPr')
    || findFirst(shape, 'nvCxnSpPr/cNvPr')
    || findFirst(shape, 'nvGrpSpPr/cNvPr');
  if (!nvSp) return null;
  return getAttr(nvSp, 'name');
}

export function getShapeTransform(shape) {
  const xfrm = findFirst(shape, 'spPr/xfrm') || findFirst(shape, 'grpSpPr/xfrm');
  if (!xfrm) return { x: 0, y: 0, w: 0, h: 0, rot: 0 };
  const off = findFirst(xfrm, 'off');
  const ext = findFirst(xfrm, 'ext');
  return {
    x: off ? Number(getAttr(off, 'x') || 0) : 0,
    y: off ? Number(getAttr(off, 'y') || 0) : 0,
    w: ext ? Number(getAttr(ext, 'cx') || 0) : 0,
    h: ext ? Number(getAttr(ext, 'cy') || 0) : 0,
    rot: Number(getAttr(xfrm, 'rot') || 0)
  };
}

export function setShapeTransform(slideDom, shape, { x, y, w, h, rot }) {
  let xfrm = findFirst(shape, 'spPr/xfrm') || findFirst(shape, 'grpSpPr/xfrm');
  if (!xfrm) {
    const spPr = findFirst(shape, 'spPr') || findFirst(shape, 'grpSpPr');
    if (!spPr) return;
    xfrm = slideDom.createElement('a:xfrm');
    if (spPr.firstChild) spPr.insertBefore(xfrm, spPr.firstChild);
    else spPr.appendChild(xfrm);
  }
  let off = findFirst(xfrm, 'off');
  if (!off) {
    off = slideDom.createElement('a:off');
    xfrm.appendChild(off);
  }
  let ext = findFirst(xfrm, 'ext');
  if (!ext) {
    ext = slideDom.createElement('a:ext');
    xfrm.appendChild(ext);
  }
  if (x != null) setAttr(off, 'x', Math.round(x));
  if (y != null) setAttr(off, 'y', Math.round(y));
  if (w != null) setAttr(ext, 'cx', Math.round(w));
  if (h != null) setAttr(ext, 'cy', Math.round(h));
  if (rot != null) setAttr(xfrm, 'rot', Math.round(rot));
}

// Read first text run of a shape (for shape thumbnails / preview).
export function getShapeText(shape) {
  const txBody = findFirst(shape, 'txBody');
  if (!txBody) return '';
  const paragraphs = findAll(txBody, 'p');
  const lines = [];
  for (const p of paragraphs) {
    const runs = findAll(p, 'r');
    if (!runs.length) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const r of runs) {
      const t = findFirst(r, 't');
      if (t) line += getText(t);
    }
    lines.push(line);
  }
  return lines.join('\n');
}

// Replace the entire <a:txBody> content with paragraphs of plain text.
// Preserves the leading <a:bodyPr> and <a:lstStyle> children if present.
export function setShapeText(slideDom, shape, paragraphs) {
  let txBody = findFirst(shape, 'txBody');
  if (!txBody) {
    const spPr = findFirst(shape, 'spPr');
    if (!spPr) return;
    txBody = slideDom.createElement('p:txBody');
    spPr.parentNode.insertBefore(txBody, spPr.nextSibling);
    const bodyPr = slideDom.createElement('a:bodyPr');
    txBody.appendChild(bodyPr);
    const lstStyle = slideDom.createElement('a:lstStyle');
    txBody.appendChild(lstStyle);
  }
  const keepers = [];
  const removeMe = [];
  const kids = txBody.childNodes;
  for (let i = 0; i < kids.length; i++) {
    const k = kids[i];
    if (k.nodeType !== 1) continue;
    const local = localNameOf(k);
    if (local === 'bodyPr' || local === 'lstStyle') keepers.push(k);
    else removeMe.push(k);
  }
  for (const r of removeMe) txBody.removeChild(r);
  for (const para of paragraphs) {
    const pNode = slideDom.createElement('a:p');
    if (typeof para === 'string') {
      const r = makeRun(slideDom, para, {});
      pNode.appendChild(r);
    } else if (para && Array.isArray(para.runs)) {
      if (para.bullet === false) {
        const pPr = slideDom.createElement('a:pPr');
        const buNone = slideDom.createElement('a:buNone');
        pPr.appendChild(buNone);
        pNode.appendChild(pPr);
      }
      for (const run of para.runs) {
        pNode.appendChild(makeRun(slideDom, run.text || '', run));
      }
    } else if (para === '') {
      const r = makeRun(slideDom, '', {});
      pNode.appendChild(r);
    }
    txBody.appendChild(pNode);
  }
}

function makeRun(slideDom, text, fmt) {
  const r = slideDom.createElement('a:r');
  const rPr = slideDom.createElement('a:rPr');
  rPr.setAttribute('lang', 'en-US');
  rPr.setAttribute('dirty', '0');
  if (fmt.bold) rPr.setAttribute('b', '1');
  if (fmt.italic) rPr.setAttribute('i', '1');
  if (fmt.underline) rPr.setAttribute('u', 'sng');
  if (fmt.fontSize != null) rPr.setAttribute('sz', String(Math.round(fmt.fontSize * 100)));
  if (fmt.color) {
    const fill = slideDom.createElement('a:solidFill');
    const clr = slideDom.createElement('a:srgbClr');
    clr.setAttribute('val', String(fmt.color).replace(/^#/, '').toUpperCase());
    fill.appendChild(clr);
    rPr.appendChild(fill);
  }
  if (fmt.fontFamily) {
    const latin = slideDom.createElement('a:latin');
    latin.setAttribute('typeface', String(fmt.fontFamily));
    rPr.appendChild(latin);
  }
  r.appendChild(rPr);
  const t = slideDom.createElement('a:t');
  setText(t, text == null ? '' : String(text));
  r.appendChild(t);
  return r;
}

// Build a fresh slideN.xml DOM for a blank slide layout=2 (Title+Content)
export function buildBlankSlideXml({ title = '', body = [] } = {}) {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<p:sld xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t>${escapeXml(title)}</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Content Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${bodyParagraphs(body)}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  return parseXml(xml);
}

function bodyParagraphs(body) {
  if (!body || !body.length) return '<a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t></a:t></a:r></a:p>';
  return body.map((line) => `<a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t>${escapeXml(line)}</a:t></a:r></a:p>`).join('');
}

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export { NS };
