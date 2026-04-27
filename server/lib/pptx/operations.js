// High-level deck mutations.
//
// Each operation:
//   - mutates the in-memory ZipFs and DeckSession.slides[] in place
//   - marks the relevant parts as touched (so toBuffer re-serialises them)
//   - returns { patches, inverse } describing what changed for undo/redo
//
// The DeckSession is the source of truth; the renderer consumes the SlideView
// projection produced by thumbnails.buildSlideView.

import {
  appendSlideId,
  insertSlideIdAt,
  nextSlideId,
  reorderSlideIds,
  removeSlideId,
  ensureOverride,
  ensureDefault,
  readRels,
  nextRelId,
  addRel,
  removeRel,
  buildBlankSlideXml,
  listSlideShapes,
  getShapeId,
  getShapeText,
  setShapeText,
  setShapeTransform,
  CONTENT_TYPES,
  RELS_BY_TYPE,
  NS
} from './parts.js';
import { findFirst, findAll, getAttr, setAttr, parseXml, serializeXml } from './xml-utils.js';
import { deleteSlideArtifacts } from './clean.js';

// ---- Slide-level operations ----

export function addSlide(record, { position = -1, title = '', body = [] } = {}) {
  const presDom = ensurePresentation(record);
  const presRelsDom = ensurePresentationRels(record);
  const ctDom = ensureContentTypes(record);

  const slideId = nextSlideId(presDom);
  const slidePartIndex = nextSlidePartIndex(record);
  const slidePart = `ppt/slides/slide${slidePartIndex}.xml`;
  const relsPart = `ppt/slides/_rels/slide${slidePartIndex}.xml.rels`;
  const slideDom = buildBlankSlideXml({ title, body });

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELS_BY_TYPE.slideLayout}" Target="../slideLayouts/slideLayout1.xml"/></Relationships>`;

  record.zip.setXmlDom(slidePart, slideDom);
  record.zip.setXmlString(relsPart, relsXml);

  const rId = nextRelId(presRelsDom);
  addRel(presRelsDom, { id: rId, type: RELS_BY_TYPE.slide, target: `slides/slide${slidePartIndex}.xml` });
  record.zip.setXmlDom('ppt/_rels/presentation.xml.rels', presRelsDom);

  const insertIndex = position < 0 ? record.slides.length : Math.min(position, record.slides.length);
  if (insertIndex >= record.slides.length) {
    appendSlideId(presDom, { slideId, rId });
  } else {
    insertSlideIdAt(presDom, insertIndex, { slideId, rId });
  }
  record.zip.setXmlDom('ppt/presentation.xml', presDom);

  ensureOverride(ctDom, '/' + slidePart, CONTENT_TYPES.slide);
  record.zip.setXmlDom('[Content_Types].xml', ctDom);

  const entry = {
    slideId: String(slideId),
    rId,
    partName: slidePart,
    layoutPart: 'ppt/slideLayouts/slideLayout1.xml',
    notesPart: null,
    viewCache: null
  };
  record.slides.splice(insertIndex, 0, entry);
  record.dirty = true;

  return {
    inserted: { slideId, rId, partName: slidePart, index: insertIndex },
    inverse: { op: 'deleteSlide', slideId: String(slideId) }
  };
}

export function duplicateSlide(record, slideId) {
  const presDom = ensurePresentation(record);
  const ctDom = ensureContentTypes(record);
  const presRelsDom = ensurePresentationRels(record);

  const idx = record.slides.findIndex((s) => String(s.slideId) === String(slideId));
  if (idx < 0) throw new Error(`duplicateSlide: slide ${slideId} not found`);
  const src = record.slides[idx];

  const newPartIndex = nextSlidePartIndex(record);
  const newPart = `ppt/slides/slide${newPartIndex}.xml`;
  const newRelsPart = `ppt/slides/_rels/slide${newPartIndex}.xml.rels`;
  const newSlideId = nextSlideId(presDom);

  record.zip.setXmlString(newPart, record.zip.getXmlString(src.partName));
  const srcRelsPart = src.partName.replace('/slides/', '/slides/_rels/') + '.rels';
  if (record.zip.hasPart(srcRelsPart)) {
    record.zip.setXmlString(newRelsPart, record.zip.getXmlString(srcRelsPart));
  }
  ensureOverride(ctDom, '/' + newPart, CONTENT_TYPES.slide);
  record.zip.setXmlDom('[Content_Types].xml', ctDom);

  const rId = nextRelId(presRelsDom);
  addRel(presRelsDom, { id: rId, type: RELS_BY_TYPE.slide, target: `slides/slide${newPartIndex}.xml` });
  record.zip.setXmlDom('ppt/_rels/presentation.xml.rels', presRelsDom);

  insertSlideIdAt(presDom, idx + 1, { slideId: newSlideId, rId });
  record.zip.setXmlDom('ppt/presentation.xml', presDom);

  const entry = {
    slideId: String(newSlideId),
    rId,
    partName: newPart,
    layoutPart: src.layoutPart,
    notesPart: null,
    viewCache: null
  };
  record.slides.splice(idx + 1, 0, entry);
  record.dirty = true;
  return {
    duplicated: { slideId: newSlideId, sourceSlideId: slideId, index: idx + 1 },
    inverse: { op: 'deleteSlide', slideId: String(newSlideId) }
  };
}

export function deleteSlide(record, slideId) {
  const presDom = ensurePresentation(record);
  const presRelsDom = ensurePresentationRels(record);

  const idx = record.slides.findIndex((s) => String(s.slideId) === String(slideId));
  if (idx < 0) throw new Error(`deleteSlide: slide ${slideId} not found`);
  const entry = record.slides[idx];

  // Capture every part that deleteSlideArtifacts is about to remove so that
  // restoreSlide can put the slide back byte-for-byte. We walk the slide's
  // rels file (if any) the same way deleteSlideArtifacts does — the slide
  // part itself + its rels + linked notesSlide + notesSlide rels — and
  // snapshot each one's bytes (XML or binary).
  const partsBefore = collectSlideArtifactParts(record.zip, entry.partName);
  const captured = {};
  for (const part of partsBefore) {
    if (!record.zip.hasPart(part)) continue;
    captured[part] = record.zip.getXmlString(part);
  }
  const snapshot = {
    slideId: String(entry.slideId),
    rId: entry.rId,
    partName: entry.partName,
    layoutPart: entry.layoutPart,
    index: idx,
    parts: captured
  };

  removeSlideId(presDom, entry.rId);
  record.zip.setXmlDom('ppt/presentation.xml', presDom);
  removeRel(presRelsDom, entry.rId);
  record.zip.setXmlDom('ppt/_rels/presentation.xml.rels', presRelsDom);

  deleteSlideArtifacts(record.zip, entry.partName);
  record.slides.splice(idx, 1);
  record.dirty = true;
  return {
    removed: { slideId: String(slideId), partName: entry.partName, index: idx },
    inverse: { op: 'restoreSlide', snapshot }
  };
}

// Walk the slide's rels file to enumerate every part deleteSlideArtifacts
// will sweep. Mirrors clean.js#deleteSlideArtifacts so the snapshot covers
// the same set.
function collectSlideArtifactParts(zip, slidePart) {
  const parts = [slidePart];
  const slideRelsPart = slidePart.replace('/slides/', '/slides/_rels/') + '.rels';
  if (zip.hasPart(slideRelsPart)) {
    parts.push(slideRelsPart);
    let dom;
    try { dom = zip.getXmlDom(slideRelsPart); } catch {}
    if (dom) {
      for (const r of readRels(dom)) {
        if (r.targetMode === 'External') continue;
        if (r.type !== RELS_BY_TYPE.notesSlide) continue;
        // Resolve relative target against the slide part directory.
        const resolved = resolveSlideRelTarget(slidePart, r.target);
        if (resolved && zip.hasPart(resolved)) {
          parts.push(resolved);
          const notesRels = resolved.replace('/notesSlides/', '/notesSlides/_rels/') + '.rels';
          if (zip.hasPart(notesRels)) parts.push(notesRels);
        }
      }
    }
  }
  return parts;
}

function resolveSlideRelTarget(slidePart, target) {
  // Slide part lives at ppt/slides/slideN.xml. Targets are like
  // "../notesSlides/notesSlide1.xml" → resolve to "ppt/notesSlides/...".
  const base = slidePart.split('/').slice(0, -1).join('/'); // ppt/slides
  const segments = (base + '/' + target).split('/');
  const out = [];
  for (const s of segments) {
    if (s === '..') out.pop();
    else if (s !== '.' && s !== '') out.push(s);
  }
  return out.join('/');
}

// Re-insert a deleted slide using the snapshot captured by deleteSlide. Every
// captured part (slide xml, slide rels, notes slide, notes rels) is restored
// verbatim, then the presentation.xml slide list, presentation.rels rel, and
// content-types override are rebuilt.
export function restoreSlide(record, snapshot) {
  if (!snapshot || !snapshot.partName || !snapshot.parts || !snapshot.parts[snapshot.partName]) {
    throw new Error('restoreSlide: snapshot must include partName + parts[partName]');
  }
  if (record.slides.some((s) => String(s.slideId) === String(snapshot.slideId))) {
    throw new Error(`restoreSlide: slide ${snapshot.slideId} already exists`);
  }

  for (const [partName, xml] of Object.entries(snapshot.parts)) {
    record.zip.setXmlString(partName, xml);
  }

  const ctDom = ensureContentTypes(record);
  ensureOverride(ctDom, '/' + snapshot.partName, CONTENT_TYPES.slide);
  // If the slide had a notes slide, restore that override too.
  for (const partName of Object.keys(snapshot.parts)) {
    if (partName.startsWith('ppt/notesSlides/') && partName.endsWith('.xml')) {
      ensureOverride(ctDom, '/' + partName, CONTENT_TYPES.notesSlide || 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml');
    }
  }
  record.zip.setXmlDom('[Content_Types].xml', ctDom);

  const presRelsDom = ensurePresentationRels(record);
  // Reuse the original rId if it's free; otherwise mint a fresh one.
  let rId = snapshot.rId;
  const rels = readRels(presRelsDom);
  if (rels.some((r) => r.id === rId)) rId = nextRelId(presRelsDom);
  const target = snapshot.partName.replace(/^ppt\//, '');
  addRel(presRelsDom, { id: rId, type: RELS_BY_TYPE.slide, target });
  record.zip.setXmlDom('ppt/_rels/presentation.xml.rels', presRelsDom);

  const presDom = ensurePresentation(record);
  const insertIndex = Math.max(0, Math.min(Number(snapshot.index) || 0, record.slides.length));
  if (insertIndex >= record.slides.length) {
    appendSlideId(presDom, { slideId: snapshot.slideId, rId });
  } else {
    insertSlideIdAt(presDom, insertIndex, { slideId: snapshot.slideId, rId });
  }
  record.zip.setXmlDom('ppt/presentation.xml', presDom);

  const entry = {
    slideId: String(snapshot.slideId),
    rId,
    partName: snapshot.partName,
    layoutPart: snapshot.layoutPart || 'ppt/slideLayouts/slideLayout1.xml',
    notesPart: null,
    viewCache: null
  };
  record.slides.splice(insertIndex, 0, entry);
  record.dirty = true;

  return {
    restored: { slideId: snapshot.slideId, index: insertIndex },
    inverse: { op: 'deleteSlide', slideId: String(snapshot.slideId) }
  };
}

export function reorderSlide(record, slideId, toIndex) {
  const presDom = ensurePresentation(record);
  const fromIndex = record.slides.findIndex((s) => String(s.slideId) === String(slideId));
  if (fromIndex < 0) throw new Error(`reorderSlide: slide ${slideId} not found`);
  const target = Math.max(0, Math.min(toIndex, record.slides.length - 1));
  reorderSlideIds(presDom, fromIndex, target);
  record.zip.setXmlDom('ppt/presentation.xml', presDom);
  const [entry] = record.slides.splice(fromIndex, 1);
  record.slides.splice(target, 0, entry);
  record.dirty = true;
  return {
    moved: { slideId, fromIndex, toIndex: target },
    inverse: { op: 'reorderSlide', slideId: String(slideId), toIndex: fromIndex }
  };
}

export function setSlideHidden(record, slideId, hidden) {
  const idx = record.slides.findIndex((s) => String(s.slideId) === String(slideId));
  if (idx < 0) throw new Error(`setSlideHidden: slide ${slideId} not found`);
  const entry = record.slides[idx];
  const dom = record.zip.getXmlDom(entry.partName);
  const root = dom.documentElement;
  if (hidden) {
    setAttr(root, 'show', '0');
  } else if (root.removeAttribute) {
    root.removeAttribute('show');
  }
  record.zip.setXmlDom(entry.partName, dom);
  record.dirty = true;
  return {
    hidden: { slideId, value: hidden },
    inverse: { op: 'setSlideHidden', slideId: String(slideId), hidden: !hidden }
  };
}

export function setTitle(record, title) {
  const before = readDeckTitle(record);
  const corePart = 'docProps/core.xml';
  if (record.zip.hasPart(corePart)) {
    const dom = record.zip.getXmlDom(corePart);
    const t = findFirst(dom.documentElement, 'title');
    if (t) {
      while (t.firstChild) t.removeChild(t.firstChild);
      t.appendChild(dom.createTextNode(String(title)));
    } else {
      const el = dom.createElement('dc:title');
      el.appendChild(dom.createTextNode(String(title)));
      dom.documentElement.appendChild(el);
    }
    record.zip.setXmlDom(corePart, dom);
  }
  record.dirty = true;
  return { title, inverse: { op: 'setTitle', title: before } };
}

function readDeckTitle(record) {
  const corePart = 'docProps/core.xml';
  if (!record.zip.hasPart(corePart)) return '';
  try {
    const dom = record.zip.getXmlDom(corePart);
    const t = findFirst(dom.documentElement, 'title');
    if (!t) return '';
    let out = '';
    for (let i = 0; i < t.childNodes.length; i++) {
      const k = t.childNodes[i];
      if (k.nodeType === 3 || k.nodeType === 4) out += k.nodeValue || '';
    }
    return out;
  } catch {
    return '';
  }
}

// ---- Element-level operations ----

export function setText(record, slideId, elementId, paragraphs) {
  const slideEntry = findSlide(record, slideId);
  const dom = record.zip.getXmlDom(slideEntry.partName);
  const shape = findShapeById(dom, elementId);
  if (!shape) throw new Error(`setText: element ${elementId} not found on slide ${slideId}`);
  const before = getShapeText(shape).split('\n');
  const normalised = normaliseParagraphs(paragraphs);
  setShapeText(dom, shape, normalised);
  record.zip.setXmlDom(slideEntry.partName, dom);
  record.dirty = true;
  return {
    text: { slideId, elementId, paragraphs: normalised },
    inverse: { op: 'setText', slideId: String(slideId), elementId: String(elementId), paragraphs: before }
  };
}

export function moveElement(record, slideId, elementId, { x, y, w, h, rot } = {}) {
  const slideEntry = findSlide(record, slideId);
  const dom = record.zip.getXmlDom(slideEntry.partName);
  const shape = findShapeById(dom, elementId);
  if (!shape) throw new Error(`moveElement: element ${elementId} not found`);
  const before = currentTransform(shape);
  setShapeTransform(dom, shape, { x, y, w, h, rot });
  record.zip.setXmlDom(slideEntry.partName, dom);
  record.dirty = true;
  return {
    moved: { slideId, elementId, x, y, w, h, rot },
    inverse: { op: 'moveElement', slideId: String(slideId), elementId: String(elementId), ...before }
  };
}

export function removeElement(record, slideId, elementId) {
  const slideEntry = findSlide(record, slideId);
  const dom = record.zip.getXmlDom(slideEntry.partName);
  const shape = findShapeById(dom, elementId);
  if (!shape) throw new Error(`removeElement: element ${elementId} not found`);

  // Capture the serialised shape XML and its position in spTree so undo
  // (restoreElement) can put it back in the right z-order.
  const parent = shape.parentNode;
  const siblings = parent.childNodes;
  let shapeIndex = 0;
  for (let i = 0; i < siblings.length; i++) {
    if (siblings[i] === shape) { shapeIndex = i; break; }
  }
  const snapshot = {
    slideId: String(slideId),
    elementId: String(elementId),
    partName: slideEntry.partName,
    shapeXml: serializeXml(shape),
    siblingIndex: shapeIndex
  };

  parent.removeChild(shape);
  record.zip.setXmlDom(slideEntry.partName, dom);
  record.dirty = true;
  return {
    removed: { slideId: String(slideId), elementId: String(elementId) },
    inverse: { op: 'restoreElement', snapshot }
  };
}

// Re-insert a removed element using the snapshot captured by removeElement.
// The shape XML is parsed back as a fragment of the slide DOM and inserted
// at its original position in spTree.
export function restoreElement(record, snapshot) {
  if (!snapshot || !snapshot.partName || !snapshot.shapeXml) {
    throw new Error('restoreElement: snapshot must include partName + shapeXml');
  }
  const slideEntry = record.slides.find((s) => s.partName === snapshot.partName);
  if (!slideEntry) throw new Error(`restoreElement: slide part ${snapshot.partName} not found`);
  const dom = record.zip.getXmlDom(slideEntry.partName);
  const spTree = findFirst(dom.documentElement, 'cSld/spTree');
  if (!spTree) throw new Error('restoreElement: spTree not found');
  // serializeXml prepends an <?xml?> declaration; parseFragment wraps the
  // input in a synthetic root, which would put the PI off-position. Strip it.
  const cleanXml = String(snapshot.shapeXml).replace(/^\s*<\?xml[^?]*\?>\s*/, '');
  const fragment = parseFragment(dom, cleanXml);
  const desired = Math.max(0, Math.min(Number(snapshot.siblingIndex) || 0, spTree.childNodes.length));
  const ref = spTree.childNodes[desired] || null;
  if (ref) spTree.insertBefore(fragment, ref);
  else spTree.appendChild(fragment);
  record.zip.setXmlDom(slideEntry.partName, dom);
  record.dirty = true;
  return {
    restored: { slideId: snapshot.slideId, elementId: snapshot.elementId },
    inverse: { op: 'removeElement', slideId: snapshot.slideId, elementId: snapshot.elementId }
  };
}

export function addTextBox(record, slideId, { x = 914400, y = 914400, w = 4572000, h = 914400, text = '' } = {}) {
  const slideEntry = findSlide(record, slideId);
  const dom = record.zip.getXmlDom(slideEntry.partName);
  const spTree = findFirst(dom.documentElement, 'cSld/spTree');
  if (!spTree) throw new Error('addTextBox: spTree not found');
  const id = nextElementId(spTree);
  const sp = dom.createElement('p:sp');
  sp.appendChild(parseFragment(dom, `<p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`));
  sp.appendChild(parseFragment(dom, `<p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(w)}" cy="${Math.round(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`));
  sp.appendChild(parseFragment(dom, `<p:txBody><a:bodyPr wrap="square" rtlCol="0"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" dirty="0"/><a:t>${escapeXml(text)}</a:t></a:r></a:p></p:txBody>`));
  spTree.appendChild(sp);
  record.zip.setXmlDom(slideEntry.partName, dom);
  record.dirty = true;
  return {
    added: { slideId, elementId: String(id) },
    inverse: { op: 'removeElement', slideId: String(slideId), elementId: String(id) }
  };
}

export function addShape(record, slideId, { x = 914400, y = 914400, w = 1828800, h = 914400, kind = 'rect' } = {}) {
  const slideEntry = findSlide(record, slideId);
  const dom = record.zip.getXmlDom(slideEntry.partName);
  const spTree = findFirst(dom.documentElement, 'cSld/spTree');
  const id = nextElementId(spTree);
  const prst = mapKindToPrst(kind);
  const sp = dom.createElement('p:sp');
  sp.appendChild(parseFragment(dom, `<p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`));
  sp.appendChild(parseFragment(dom, `<p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(w)}" cy="${Math.round(h)}"/></a:xfrm><a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></p:spPr>`));
  sp.appendChild(parseFragment(dom, `<p:txBody><a:bodyPr wrap="square" rtlCol="0" anchor="ctr"/><a:lstStyle/><a:p/></p:txBody>`));
  spTree.appendChild(sp);
  record.zip.setXmlDom(slideEntry.partName, dom);
  record.dirty = true;
  return {
    added: { slideId, elementId: String(id), kind },
    inverse: { op: 'removeElement', slideId: String(slideId), elementId: String(id) }
  };
}

export function addImage(record, slideId, { x = 914400, y = 914400, w = 2743200, h = 2057400, mediaPart, mime } = {}) {
  if (!mediaPart) throw new Error('addImage: mediaPart required');
  const slideEntry = findSlide(record, slideId);
  const dom = record.zip.getXmlDom(slideEntry.partName);
  const spTree = findFirst(dom.documentElement, 'cSld/spTree');
  const id = nextElementId(spTree);

  const slideRelsPart = slideEntry.partName.replace('/slides/', '/slides/_rels/') + '.rels';
  const relsDom = ensureSlideRels(record, slideRelsPart);

  const target = '../media/' + mediaPart.replace(/^ppt\/media\//, '');
  const rId = nextRelId(relsDom);
  addRel(relsDom, { id: rId, type: RELS_BY_TYPE.image, target });
  record.zip.setXmlDom(slideRelsPart, relsDom);

  const ctDom = ensureContentTypes(record);
  const ext = mediaPart.split('.').pop().toLowerCase();
  ensureDefault(ctDom, ext, mime || guessMime(ext));
  record.zip.setXmlDom('[Content_Types].xml', ctDom);

  const pic = dom.createElement('p:pic');
  pic.appendChild(parseFragment(dom, `<p:nvPicPr><p:cNvPr id="${id}" name="Image ${id}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>`));
  pic.appendChild(parseFragment(dom, `<p:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>`));
  pic.appendChild(parseFragment(dom, `<p:spPr><a:xfrm><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(w)}" cy="${Math.round(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>`));
  spTree.appendChild(pic);
  record.zip.setXmlDom(slideEntry.partName, dom);
  record.dirty = true;
  return {
    added: { slideId, elementId: String(id), mediaPart },
    inverse: { op: 'removeElement', slideId: String(slideId), elementId: String(id) }
  };
}

export function registerMediaExtension(record, ext, mime) {
  const ctDom = ensureContentTypes(record);
  ensureDefault(ctDom, ext, mime);
  record.zip.setXmlDom('[Content_Types].xml', ctDom);
}

// ---- helpers ----

function findSlide(record, slideId) {
  const e = record.slides.find((s) => String(s.slideId) === String(slideId));
  if (!e) throw new Error(`slide ${slideId} not found`);
  return e;
}

function findShapeById(slideDom, elementId) {
  const id = String(elementId);
  for (const s of listSlideShapes(slideDom)) {
    if (String(getShapeId(s)) === id) return s;
  }
  return null;
}

function nextElementId(spTree) {
  let max = 1;
  const all = spTree.getElementsByTagName ? spTree.getElementsByTagName('*') : [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (!el.tagName) continue;
    const local = el.localName ? stripPrefix(el.localName) : stripPrefix(el.tagName);
    if (local !== 'cNvPr') continue;
    const idAttr = el.getAttribute && el.getAttribute('id');
    if (idAttr) {
      const n = Number(idAttr);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return max + 1;
}

function nextSlidePartIndex(record) {
  let max = 0;
  for (const s of record.slides) {
    const m = /slide(\d+)\.xml$/.exec(s.partName);
    if (m) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
  }
  for (const part of record.zip.listParts('ppt/slides/')) {
    const m = /slide(\d+)\.xml$/.exec(part);
    if (m) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
  }
  return max + 1;
}

function ensurePresentation(record) {
  return record.zip.getXmlDom('ppt/presentation.xml');
}
function ensurePresentationRels(record) {
  return record.zip.getXmlDom('ppt/_rels/presentation.xml.rels');
}
function ensureContentTypes(record) {
  return record.zip.getXmlDom('[Content_Types].xml');
}

function ensureSlideRels(record, slideRelsPart) {
  if (record.zip.hasPart(slideRelsPart)) {
    return record.zip.getXmlDom(slideRelsPart);
  }
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
  record.zip.setXmlString(slideRelsPart, xml);
  return record.zip.getXmlDom(slideRelsPart);
}

function currentTransform(shape) {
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

function normaliseParagraphs(input) {
  if (Array.isArray(input)) {
    return input.map((p) => {
      if (typeof p === 'string') return p;
      if (p && Array.isArray(p.runs)) return p;
      return '';
    });
  }
  if (typeof input === 'string') return [input];
  return [''];
}

function mapKindToPrst(kind) {
  switch (kind) {
    case 'rect': return 'rect';
    case 'oval': return 'ellipse';
    case 'roundRect': return 'roundRect';
    case 'line': return 'line';
    case 'arrow': return 'rightArrow';
    default: return 'rect';
  }
}

function guessMime(ext) {
  switch (ext) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'svg': return 'image/svg+xml';
    case 'bmp': return 'image/bmp';
    default: return 'application/octet-stream';
  }
}

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function stripPrefix(tag) {
  const i = tag.indexOf(':');
  return i === -1 ? tag : tag.slice(i + 1);
}

function parseFragment(doc, xml) {
  const wrap = `<wrap xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}">${xml}</wrap>`;
  const tmp = parseXml(wrap);
  const root = tmp.documentElement;
  let first = null;
  for (let i = 0; i < root.childNodes.length; i++) {
    if (root.childNodes[i].nodeType === 1) { first = root.childNodes[i]; break; }
  }
  return doc.importNode(first, true);
}
