// Build a SlideView from a slide's parsed XML.
// Pure function — used by the renderer to render thumbnails + canvas.

import { findFirst, findAll, getAttr, getText } from './xml-utils.js';
import {
  listSlideShapes,
  getShapeId,
  getShapeName,
  getShapeTransform,
  readRels,
  findRelsByType,
  RELS_BY_TYPE
} from './parts.js';
import { resolveRelTarget } from './validate.js';
import { SLIDE_DIMS } from './schema.js';

export function readDeckLayout(presDom) {
  const root = presDom.documentElement;
  const sldSize = findFirst(root, 'sldSize');
  if (!sldSize) return '16x9';
  const cx = Number(getAttr(sldSize, 'cx') || 0);
  const cy = Number(getAttr(sldSize, 'cy') || 0);
  let best = '16x9';
  let bestDiff = Infinity;
  for (const [name, dim] of Object.entries(SLIDE_DIMS)) {
    const diff = Math.abs(cx - dim.w) + Math.abs(cy - dim.h);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = name;
    }
  }
  return best;
}

export function buildSlideView(slidePart, slideDom, slideRelsDom, mediaIndex = new Map()) {
  const root = slideDom.documentElement;
  const cSld = findFirst(root, 'cSld');
  const slideId = root.getAttribute('id') || null;
  const elements = [];
  const shapes = listSlideShapes(slideDom);
  for (const shape of shapes) {
    const local = shape.localName ? stripPrefix(shape.localName) : stripPrefix(shape.tagName);
    const id = getShapeId(shape) || `auto_${elements.length}`;
    const name = getShapeName(shape) || '';
    const tx = getShapeTransform(shape);
    if (local === 'sp') {
      elements.push(buildShapeOrText(shape, id, name, tx));
    } else if (local === 'pic') {
      elements.push(buildPic(shape, id, name, tx, slideRelsDom, slidePart, mediaIndex));
    } else if (local === 'graphicFrame') {
      elements.push(buildGraphicFrame(shape, id, name, tx));
    }
  }
  return {
    slideId,
    elements,
    notes: '',
    background: readBackground(cSld)
  };
}

function readBackground(cSld) {
  if (!cSld) return null;
  const bg = findFirst(cSld, 'bg');
  if (!bg) return null;
  const solidFill = findFirst(bg, 'bgPr/solidFill/srgbClr');
  if (solidFill) {
    const v = getAttr(solidFill, 'val');
    return { fill: '#' + (v || 'FFFFFF') };
  }
  return null;
}

function buildShapeOrText(shape, id, name, tx) {
  const text = readText(shape);
  if (text && text.runs.length > 0) {
    return {
      id, type: 'text', name,
      x: tx.x, y: tx.y, w: tx.w, h: tx.h, rotation: tx.rot,
      text
    };
  }
  // No text: treat as shape if prstGeom present
  const prst = findFirst(shape, 'spPr/prstGeom');
  const kindRaw = prst ? (getAttr(prst, 'prst') || 'rect') : 'rect';
  return {
    id, type: 'shape', name,
    x: tx.x, y: tx.y, w: tx.w, h: tx.h, rotation: tx.rot,
    shape: { kind: mapPrstToKind(kindRaw), fill: readSolidFill(shape), stroke: null }
  };
}

function readText(shape) {
  const txBody = findFirst(shape, 'txBody');
  if (!txBody) return null;
  const paragraphs = [];
  const runs = [];
  const ps = findAll(txBody, 'p');
  for (const p of ps) {
    const para = { runs: [], bullet: hasBullet(p) };
    const rs = findAll(p, 'r');
    for (const r of rs) {
      const t = findFirst(r, 't');
      const rPr = findFirst(r, 'rPr');
      const run = {
        text: t ? getText(t) : '',
        bold: rPr ? getAttr(rPr, 'b') === '1' : false,
        italic: rPr ? getAttr(rPr, 'i') === '1' : false,
        underline: rPr ? !!getAttr(rPr, 'u') && getAttr(rPr, 'u') !== 'none' : false,
        fontSize: rPr ? readFontSize(rPr) : null,
        fontFamily: rPr ? readFontFamily(rPr) : null,
        color: rPr ? readRunColor(rPr) : null
      };
      para.runs.push(run);
      runs.push(run);
    }
    paragraphs.push(para);
  }
  return { runs, paragraphs };
}

function hasBullet(p) {
  const pPr = findFirst(p, 'pPr');
  if (!pPr) return false;
  if (findFirst(pPr, 'buNone')) return false;
  return !!(findFirst(pPr, 'buChar') || findFirst(pPr, 'buAutoNum'));
}

function readFontSize(rPr) {
  const sz = getAttr(rPr, 'sz');
  if (sz == null) return null;
  return Number(sz) / 100;
}

function readFontFamily(rPr) {
  const latin = findFirst(rPr, 'latin');
  return latin ? getAttr(latin, 'typeface') : null;
}

function readRunColor(rPr) {
  const clr = findFirst(rPr, 'solidFill/srgbClr');
  return clr ? '#' + (getAttr(clr, 'val') || '000000') : null;
}

function readSolidFill(shape) {
  const fill = findFirst(shape, 'spPr/solidFill/srgbClr');
  if (!fill) return null;
  return '#' + (getAttr(fill, 'val') || 'FFFFFF');
}

function buildPic(shape, id, name, tx, relsDom, slidePart, mediaIndex) {
  const blip = findFirst(shape, 'blipFill/blip');
  let mediaPart = null;
  let mime = null;
  if (blip && relsDom) {
    const rId = blip.getAttribute && (blip.getAttribute('r:embed') || blip.getAttribute('xmlns:rembed'));
    if (rId) {
      const rels = readRels(relsDom);
      const rel = rels.find((r) => r.id === rId);
      if (rel && rel.target) {
        mediaPart = resolveRelTarget(slidePart, rel.target);
        mime = guessMimeFromPart(mediaPart);
      }
    }
  }
  return {
    id, type: 'image', name,
    x: tx.x, y: tx.y, w: tx.w, h: tx.h, rotation: tx.rot,
    image: { mediaPart, mime, alt: name, fit: 'contain' }
  };
}

function buildGraphicFrame(shape, id, name, tx) {
  const tbl = findFirst(shape, 'graphic/graphicData/tbl');
  if (tbl) {
    const rows = readTable(tbl);
    return {
      id, type: 'table', name,
      x: tx.x, y: tx.y, w: tx.w, h: tx.h, rotation: tx.rot,
      table: { rows: rows.length, cols: rows[0] ? rows[0].length : 0, cells: rows }
    };
  }
  const chart = findFirst(shape, 'graphic/graphicData/chart');
  if (chart) {
    return {
      id, type: 'chart', name,
      x: tx.x, y: tx.y, w: tx.w, h: tx.h, rotation: tx.rot,
      chart: { kind: 'bar', categories: [], series: [] }
    };
  }
  return {
    id, type: 'shape', name,
    x: tx.x, y: tx.y, w: tx.w, h: tx.h, rotation: tx.rot,
    shape: { kind: 'rect', fill: null, stroke: null }
  };
}

function readTable(tbl) {
  const trs = findAll(tbl, 'tr');
  const out = [];
  for (const tr of trs) {
    const tcs = findAll(tr, 'tc');
    const row = [];
    for (const tc of tcs) {
      const txBody = findFirst(tc, 'txBody');
      let text = '';
      if (txBody) {
        const ps = findAll(txBody, 'p');
        const lines = [];
        for (const p of ps) {
          const rs = findAll(p, 'r');
          let line = '';
          for (const r of rs) {
            const t = findFirst(r, 't');
            if (t) line += getText(t);
          }
          lines.push(line);
        }
        text = lines.join('\n');
      }
      row.push({ text });
    }
    out.push(row);
  }
  return out;
}

function mapPrstToKind(prst) {
  switch (prst) {
    case 'rect': return 'rect';
    case 'ellipse': return 'oval';
    case 'roundRect': return 'roundRect';
    case 'line':
    case 'straightConnector1': return 'line';
    case 'rightArrow':
    case 'leftArrow': return 'arrow';
    default: return 'rect';
  }
}

function guessMimeFromPart(part) {
  if (!part) return null;
  const ext = part.toLowerCase().split('.').pop();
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

function stripPrefix(tag) {
  if (!tag) return '';
  const i = tag.indexOf(':');
  return i === -1 ? tag : tag.slice(i + 1);
}
