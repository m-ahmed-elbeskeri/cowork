// Cleanup pass: remove orphan slides, layouts, masters, media, charts.
// Loops until stable. Updates [Content_Types].xml.

import { readContentTypes, removeOverride, readRels, RELS_BY_TYPE } from './parts.js';
import { resolveRelTarget } from './validate.js';

export function cleanDeck(zipFs) {
  let changed = true;
  let iterations = 0;
  const removed = { parts: [] };
  while (changed && iterations < 10) {
    changed = false;
    iterations++;
    if (sweepOrphanMedia(zipFs, removed)) changed = true;
    if (sweepOrphanCharts(zipFs, removed)) changed = true;
    if (sweepOrphanContentTypes(zipFs, removed)) changed = true;
  }
  return { iterations, removed: removed.parts };
}

// Build the set of parts referenced by any rels file.
function buildReferenceSet(zipFs) {
  const refs = new Set();
  for (const part of zipFs.listParts()) {
    if (!part.endsWith('.xml.rels')) continue;
    let dom;
    try {
      dom = zipFs.getXmlDom(part);
    } catch {
      continue;
    }
    const owner = part.replace('/_rels/', '/').replace(/\.rels$/, '');
    for (const r of readRels(dom)) {
      if (r.targetMode === 'External') continue;
      const target = resolveRelTarget(owner, r.target);
      if (target) refs.add(target);
    }
  }
  return refs;
}

function sweepOrphanMedia(zipFs, removed) {
  const refs = buildReferenceSet(zipFs);
  let changed = false;
  for (const part of zipFs.listParts()) {
    if (!part.startsWith('ppt/media/')) continue;
    if (!refs.has(part)) {
      zipFs.removePart(part);
      removed.parts.push(part);
      changed = true;
    }
  }
  return changed;
}

function sweepOrphanCharts(zipFs, removed) {
  const refs = buildReferenceSet(zipFs);
  let changed = false;
  for (const part of zipFs.listParts()) {
    if (!/^ppt\/charts\/chart\d+\.xml$/.test(part)) continue;
    if (!refs.has(part)) {
      zipFs.removePart(part);
      removed.parts.push(part);
      const relsPart = part.replace(/\/charts\//, '/charts/_rels/') + '.rels';
      if (zipFs.hasPart(relsPart)) {
        zipFs.removePart(relsPart);
        removed.parts.push(relsPart);
      }
      changed = true;
    }
  }
  return changed;
}

function sweepOrphanContentTypes(zipFs, removed) {
  if (!zipFs.hasPart('[Content_Types].xml')) return false;
  const ctDom = zipFs.getXmlDom('[Content_Types].xml');
  const { overrides } = readContentTypes(ctDom);
  let changed = false;
  for (const o of overrides) {
    const partName = o.partName.replace(/^\//, '');
    if (!zipFs.hasPart(partName)) {
      removeOverride(ctDom, o.partName);
      removed.parts.push(`Override ${o.partName}`);
      changed = true;
    }
  }
  if (changed) zipFs.setXmlDom('[Content_Types].xml', ctDom);
  return changed;
}

// When a slide is deleted, fully remove its part + rels + notes + slideLayout
// override entry (only if no other slide uses the same layout).
export function deleteSlideArtifacts(zipFs, slidePart) {
  const removed = [];
  if (zipFs.hasPart(slidePart)) {
    zipFs.removePart(slidePart);
    removed.push(slidePart);
  }
  const relsPart = slidePart.replace('/slides/', '/slides/_rels/') + '.rels';
  if (zipFs.hasPart(relsPart)) {
    let dom;
    try { dom = zipFs.getXmlDom(relsPart); } catch {}
    if (dom) {
      const owner = slidePart;
      for (const r of readRels(dom)) {
        if (r.targetMode === 'External') continue;
        const target = resolveRelTarget(owner, r.target);
        if (r.type === RELS_BY_TYPE.notesSlide && zipFs.hasPart(target)) {
          zipFs.removePart(target);
          removed.push(target);
          const nrels = target.replace('/notesSlides/', '/notesSlides/_rels/') + '.rels';
          if (zipFs.hasPart(nrels)) {
            zipFs.removePart(nrels);
            removed.push(nrels);
          }
        }
      }
    }
    zipFs.removePart(relsPart);
    removed.push(relsPart);
  }
  if (zipFs.hasPart('[Content_Types].xml')) {
    const ctDom = zipFs.getXmlDom('[Content_Types].xml');
    if (removeOverride(ctDom, '/' + slidePart)) {
      removed.push('Override /' + slidePart);
      zipFs.setXmlDom('[Content_Types].xml', ctDom);
    }
  }
  return removed;
}
