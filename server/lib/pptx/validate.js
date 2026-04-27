// Lean structural validator for an in-memory ZipFs deck.
// Catches: malformed XML, missing Content-Types entry, dangling rIds,
// duplicate slide IDs, orphan media.

import { parseXml, findAll, findFirst, getAttr } from './xml-utils.js';
import { readContentTypes, readSlideOrder, readRels } from './parts.js';

export function validateDeckZip(zipFs) {
  const errors = [];
  const warnings = [];

  const parts = zipFs.listParts();

  // 1. [Content_Types].xml exists and is well-formed.
  if (!parts.includes('[Content_Types].xml')) {
    errors.push('Missing [Content_Types].xml');
    return { errors, warnings };
  }
  let ctDom;
  try {
    ctDom = zipFs.getXmlDom('[Content_Types].xml');
  } catch (e) {
    errors.push(`[Content_Types].xml malformed: ${e.message}`);
    return { errors, warnings };
  }

  // 2. presentation.xml exists.
  if (!parts.includes('ppt/presentation.xml')) {
    errors.push('Missing ppt/presentation.xml');
    return { errors, warnings };
  }
  let presDom;
  try {
    presDom = zipFs.getXmlDom('ppt/presentation.xml');
  } catch (e) {
    errors.push(`ppt/presentation.xml malformed: ${e.message}`);
    return { errors, warnings };
  }

  // 3. Slide IDs unique.
  const slideOrder = readSlideOrder(presDom);
  const seen = new Set();
  for (const s of slideOrder) {
    if (seen.has(s.slideId)) errors.push(`Duplicate slideId ${s.slideId}`);
    seen.add(s.slideId);
  }

  // 4. presentation.xml.rels — every rId in sldIdLst resolves.
  const presRelsPath = 'ppt/_rels/presentation.xml.rels';
  if (!parts.includes(presRelsPath)) {
    errors.push(`Missing ${presRelsPath}`);
  } else {
    let relsDom;
    try {
      relsDom = zipFs.getXmlDom(presRelsPath);
    } catch (e) {
      errors.push(`${presRelsPath} malformed: ${e.message}`);
      return { errors, warnings };
    }
    const rels = readRels(relsDom);
    const relMap = new Map(rels.map((r) => [r.id, r]));
    for (const s of slideOrder) {
      if (!relMap.has(s.rId)) {
        errors.push(`presentation.xml sldId ${s.slideId} has dangling rId ${s.rId}`);
      }
    }

    // 5. Each slide rel target exists as a part and has Override.
    const overrides = new Map();
    for (const o of readContentTypes(ctDom).overrides) {
      overrides.set(o.partName, o.contentType);
    }
    for (const s of slideOrder) {
      const rel = relMap.get(s.rId);
      if (!rel) continue;
      const target = resolveRelTarget('ppt/presentation.xml', rel.target);
      if (!parts.includes(target)) errors.push(`Slide rel target missing: ${target}`);
      const ovrKey = '/' + target;
      if (!overrides.has(ovrKey)) errors.push(`Missing Content-Types Override for ${ovrKey}`);
    }
  }

  // 6. Every part with a .xml.rels — every Target resolves.
  for (const part of parts) {
    if (!part.endsWith('.xml.rels')) continue;
    let relsDom;
    try {
      relsDom = zipFs.getXmlDom(part);
    } catch (e) {
      errors.push(`${part} malformed: ${e.message}`);
      continue;
    }
    const owner = part.replace('/_rels/', '/').replace(/\.rels$/, '');
    const rels = readRels(relsDom);
    for (const r of rels) {
      if (r.targetMode === 'External') continue;
      const target = resolveRelTarget(owner, r.target);
      if (!parts.includes(target)) {
        errors.push(`${part}: rId ${r.id} target missing: ${target}`);
      }
    }
  }

  // 7. Media: every ppt/media/* should be referenced by at least one rels.
  const mediaParts = parts.filter((p) => p.startsWith('ppt/media/'));
  if (mediaParts.length) {
    const referenced = new Set();
    for (const part of parts) {
      if (!part.endsWith('.xml.rels')) continue;
      let relsDom;
      try {
        relsDom = zipFs.getXmlDom(part);
      } catch {
        continue;
      }
      const owner = part.replace('/_rels/', '/').replace(/\.rels$/, '');
      for (const r of readRels(relsDom)) {
        if (r.targetMode === 'External') continue;
        const t = resolveRelTarget(owner, r.target);
        if (t.startsWith('ppt/media/')) referenced.add(t);
      }
    }
    for (const m of mediaParts) {
      if (!referenced.has(m)) warnings.push(`Orphan media: ${m}`);
    }
  }

  // 8. Every other XML part is well-formed.
  for (const part of parts) {
    if (!part.endsWith('.xml') || part.endsWith('.xml.rels')) continue;
    if (part === '[Content_Types].xml') continue;
    if (part === 'ppt/presentation.xml') continue;
    try {
      zipFs.getXmlDom(part);
    } catch (e) {
      errors.push(`${part} malformed: ${e.message}`);
    }
  }

  return { errors, warnings };
}

// Resolve a relationship target to its absolute part name in the zip.
// owner is the part that owns the rels (e.g. 'ppt/presentation.xml').
export function resolveRelTarget(owner, target) {
  if (!target) return '';
  if (target.startsWith('/')) return target.replace(/^\//, '');
  const segs = owner.split('/').slice(0, -1);
  const tsegs = target.split('/');
  for (const seg of tsegs) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') segs.pop();
    else segs.push(seg);
  }
  return segs.join('/');
}
