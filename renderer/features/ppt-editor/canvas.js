// Pure-function SVG renderer for a SlideView. Both the main canvas and the
// thumbnails consume this — same code path, different sizing.
//
// Selection visuals follow modern editor conventions: a thin solid 1.5px
// stroke around the bounding box plus eight square anchor handles that the
// drag layer hit-tests. The handles' role is encoded via data-handle so the
// pointer-driven move/resize layer can distinguish them from the body.
//
// Text rendering walks every paragraph and every run, honouring per-run
// font-size, weight, italic, underline, color, and per-paragraph alignment
// + bullets. We render bullet markers as simple disc / dash / numeric glyphs.
// PowerPoint's full bullet typography (custom fonts, Wingdings, hanging
// indents) is intentionally out of scope — we render *legibly*, not
// pixel-identical.

import { getSlideDims, emuToPx } from './deck-view-model.js';

export function renderSlideToSvg(view, deck, opts = {}) {
  const layout = (deck && deck.layout) || '16x9';
  const dims = getSlideDims(layout);
  const slideW = emuToPx(dims.w);
  const slideH = emuToPx(dims.h);
  const selectedId = opts.selectedElementId != null ? String(opts.selectedElementId) : null;
  const editingId = opts.editingElementId != null ? String(opts.editingElementId) : null;

  const bg = (view && view.background && view.background.fill) || '#ffffff';
  const elements = (view && view.elements) || [];

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${slideW} ${slideH}" `,
    `preserveAspectRatio="xMidYMid meet" class="ppt-slide-svg" `,
    `data-slide-id="${esc(view && view.slideId)}">`,
    `<rect x="0" y="0" width="${slideW}" height="${slideH}" fill="${esc(bg)}" data-role="bg" data-element-id="__bg__"/>`
  ];

  for (const el of elements) {
    const isSelected = selectedId === String(el.id);
    const isEditing = editingId === String(el.id);
    parts.push(renderElement(el, { isSelected, isEditing }));
  }
  parts.push('</svg>');
  return parts.join('');
}

function renderElement(el, { isSelected, isEditing }) {
  const x = emuToPx(el.x || 0);
  const y = emuToPx(el.y || 0);
  const w = emuToPx(el.w || 0);
  const h = emuToPx(el.h || 0);
  const idAttr = `data-element-id="${esc(el.id)}"`;
  const typeAttr = `data-element-type="${esc(el.type)}"`;
  const stateAttr = (isSelected ? ' data-selected="true"' : '') + (isEditing ? ' data-editing="true"' : '');
  switch (el.type) {
    case 'text':
      return renderText(el, x, y, w, h, idAttr, typeAttr, stateAttr, { isSelected, isEditing });
    case 'shape':
      return renderShape(el, x, y, w, h, idAttr, typeAttr, stateAttr, { isSelected });
    case 'image':
      return renderImage(el, x, y, w, h, idAttr, typeAttr, stateAttr, { isSelected });
    case 'table':
      return renderTable(el, x, y, w, h, idAttr, typeAttr, stateAttr, { isSelected });
    case 'chart':
      return renderChart(el, x, y, w, h, idAttr, typeAttr, stateAttr, { isSelected });
    default:
      return '';
  }
}

// ── text ────────────────────────────────────────────────────────────────

function renderText(el, x, y, w, h, idAttr, typeAttr, sel, { isSelected, isEditing }) {
  const paragraphs = (el.text && el.text.paragraphs) || [];
  const lines = [];
  // Cursor walks down the bbox; each paragraph starts at the *top* of its
  // line so dominant-baseline="hanging" keeps glyphs inside the box.
  const padding = 4;
  let cursorY = y + padding;
  let bulletNum = 1;

  for (const p of paragraphs) {
    const align = (p.align || 'left');
    const bullet = p.bullet || null;
    const runs = (p.runs || []).filter((r) => r != null);
    const fontSize = pickFontSize(runs);
    const lineHeight = Math.max(fontSize * 1.32, 14);
    const fontFamily = (runs[0] && runs[0].fontFamily) || 'Inter, Arial, sans-serif';
    const textColor = (runs[0] && runs[0].color) || '#1f2937';

    if (!runs.length) {
      cursorY += lineHeight;
      continue;
    }

    const baseX = bullet ? x + 22 + padding : x + padding;
    const innerW = Math.max(40, w - (baseX - x) - padding);

    // Bullet marker (rendered as a separate <text> so it can use a different
    // font-size from the body — bullets at body size look right.)
    if (bullet === 'disc' || bullet === 'square' || bullet === 'arrow') {
      const glyph = bullet === 'square' ? '▪' : (bullet === 'arrow' ? '›' : '•');
      lines.push(
        `<text x="${x + padding + 4}" y="${cursorY}" fill="${esc(textColor)}" font-family="${esc(fontFamily)}" font-size="${fontSize}" dominant-baseline="hanging" class="ppt-bullet">${glyph}</text>`
      );
    } else if (bullet === 'numeric') {
      lines.push(
        `<text x="${x + padding}" y="${cursorY}" fill="${esc(textColor)}" font-family="${esc(fontFamily)}" font-size="${fontSize}" dominant-baseline="hanging" class="ppt-bullet">${bulletNum}.</text>`
      );
      bulletNum++;
    }

    // Text alignment: SVG <text> doesn't word-wrap natively. We do best-effort
    // greedy word wrap into multiple <text> rows so multi-line paragraphs in
    // a tall text element render readably (matching PowerPoint's default
    // wrapping behavior, modulo the lack of hyphenation). After wrapping we
    // merge consecutive same-style tokens back into single tspans so the
    // rendered text stays searchable as a contiguous string.
    const wrapped = greedyWrapRuns(runs, innerW, fontSize, fontFamily);
    for (const lineRuns of wrapped) {
      const merged = mergeAdjacentRuns(lineRuns);
      const anchor = align === 'center' ? 'middle' : (align === 'right' ? 'end' : 'start');
      const tx = align === 'center' ? baseX + innerW / 2
              : (align === 'right' ? baseX + innerW
              : baseX);
      const segs = merged.map((r) => renderRun(r));
      lines.push(
        `<text x="${tx}" y="${cursorY}" text-anchor="${anchor}" fill="${esc(textColor)}" `,
        `font-family="${esc(fontFamily)}" font-size="${fontSize}" `,
        `dominant-baseline="hanging">${segs.join('')}</text>`
      );
      cursorY += lineHeight;
    }
  }

  return [
    `<g class="ppt-element ppt-element-text" ${idAttr} ${typeAttr}${sel}>`,
    `<rect class="ppt-element-hit" x="${x}" y="${y}" width="${w}" height="${h}" fill="transparent" stroke="none" pointer-events="all"/>`,
    isEditing ? '' : lines.join(''),
    isSelected && !isEditing ? selectionFrame(x, y, w, h) : '',
    `</g>`
  ].join('');
}

function pickFontSize(runs) {
  for (const r of runs) {
    if (r && r.fontSize) return Number(r.fontSize);
  }
  return 18;
}

function renderRun(run) {
  const t = String(run.text || '');
  const weight = run.bold ? ' font-weight="700"' : '';
  const style = run.italic ? ' font-style="italic"' : '';
  const decor = run.underline ? ' text-decoration="underline"' : '';
  const fill = run.color ? ` fill="${esc(run.color)}"` : '';
  const size = run.fontSize ? ` font-size="${run.fontSize}"` : '';
  return `<tspan${weight}${style}${decor}${fill}${size}>${esc(t)}</tspan>`;
}

// Approximate per-character advance width using the heuristic that the
// average glyph in a sans-serif font is ~0.55em wide. Good enough for
// preview wrapping; the canonical wrapping happens at PowerPoint render
// time when the file is opened.
function approxAdvance(text, fontSize) {
  return text.length * fontSize * 0.55;
}

// Two adjacent tokens share styling if every formatting attribute matches.
// We compare the small set the renderer cares about — wider style attrs
// would just over-fragment without affecting the rendered output.
function sameStyle(a, b) {
  return !!a && !!b
    && a.bold === b.bold
    && a.italic === b.italic
    && a.underline === b.underline
    && a.color === b.color
    && a.fontSize === b.fontSize
    && a.fontFamily === b.fontFamily;
}

function mergeAdjacentRuns(line) {
  const out = [];
  for (const run of line) {
    const last = out[out.length - 1];
    if (last && sameStyle(last, run)) {
      out[out.length - 1] = { ...last, text: (last.text || '') + (run.text || '') };
    } else {
      out.push({ ...run });
    }
  }
  return out;
}

function greedyWrapRuns(runs, innerW, fontSize, fontFamily) {
  // Concatenate runs into a flat token stream, then greedy-pack tokens onto
  // lines until the next token would overflow innerW. Each output line is a
  // list of runs (subsets of the input) so font weight/colour is preserved.
  const tokens = [];
  for (const r of runs) {
    const text = String(r.text || '');
    // Tokenise on whitespace but keep the whitespace.
    const parts = text.split(/(\s+)/);
    for (const p of parts) {
      if (!p) continue;
      tokens.push({ ...r, text: p, isSpace: /^\s+$/.test(p) });
    }
  }
  if (!tokens.length) return [[]];
  const lines = [];
  let line = [];
  let lineW = 0;
  for (const tok of tokens) {
    const advance = approxAdvance(tok.text, tok.fontSize || fontSize);
    if (lineW + advance > innerW && line.length && !tok.isSpace) {
      lines.push(line);
      line = [];
      lineW = 0;
    }
    if (line.length === 0 && tok.isSpace) continue; // trim leading space
    line.push(tok);
    lineW += advance;
  }
  if (line.length) lines.push(line);
  return lines;
}

// ── shape ───────────────────────────────────────────────────────────────

function renderShape(el, x, y, w, h, idAttr, typeAttr, sel, { isSelected }) {
  const fill = (el.shape && el.shape.fill) || '#4472c4';
  const kind = el.shape && el.shape.kind;
  let inner = '';
  switch (kind) {
    case 'oval':
      inner = `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${Math.max(1, w / 2)}" ry="${Math.max(1, h / 2)}" fill="${esc(fill)}"/>`;
      break;
    case 'roundRect':
      inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(w, h) * 0.1}" fill="${esc(fill)}"/>`;
      break;
    case 'line':
      inner = `<line x1="${x}" y1="${y + h / 2}" x2="${x + w}" y2="${y + h / 2}" stroke="${esc(fill)}" stroke-width="3"/>`;
      break;
    case 'arrow':
      inner = `<path d="M ${x} ${y + h * 0.3} L ${x + w * 0.7} ${y + h * 0.3} L ${x + w * 0.7} ${y} L ${x + w} ${y + h / 2} L ${x + w * 0.7} ${y + h} L ${x + w * 0.7} ${y + h * 0.7} L ${x} ${y + h * 0.7} Z" fill="${esc(fill)}"/>`;
      break;
    default:
      inner = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${esc(fill)}"/>`;
  }
  return [
    `<g class="ppt-element ppt-element-shape" ${idAttr} ${typeAttr}${sel}>`,
    inner,
    isSelected ? selectionFrame(x, y, w, h) : '',
    `</g>`
  ].join('');
}

// ── image ───────────────────────────────────────────────────────────────

function renderImage(el, x, y, w, h, idAttr, typeAttr, sel, { isSelected }) {
  const alt = (el.image && el.image.alt) || 'image';
  const dataUrl = el.image && el.image.dataUrl; // only if the editor pre-loaded the bytes
  const inner = dataUrl
    ? `<image x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" href="${esc(dataUrl)}"/>`
    : (
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#eef0f3" stroke="#9ca3af" stroke-dasharray="6,4"/>` +
      `<text x="${x + w / 2}" y="${y + h / 2}" text-anchor="middle" dominant-baseline="middle" font-family="Inter, Arial" font-size="${Math.max(11, Math.min(20, h / 6))}" fill="#6b7280">${esc(alt)}</text>`
    );
  return [
    `<g class="ppt-element ppt-element-image" ${idAttr} ${typeAttr}${sel}>`,
    inner,
    isSelected ? selectionFrame(x, y, w, h) : '',
    `</g>`
  ].join('');
}

// ── table ───────────────────────────────────────────────────────────────

function renderTable(el, x, y, w, h, idAttr, typeAttr, sel, { isSelected }) {
  const rows = (el.table && el.table.cells) || [];
  const nRows = el.table && el.table.rows ? el.table.rows : rows.length;
  const nCols = el.table && el.table.cols ? el.table.cols : (rows[0] ? rows[0].length : 1);
  const rowH = nRows > 0 ? h / nRows : h;
  const colW = nCols > 0 ? w / nCols : w;
  const lines = [`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff" stroke="#9ca3af"/>`];
  // Header row tint.
  if (nRows > 1) {
    lines.push(`<rect x="${x}" y="${y}" width="${w}" height="${rowH}" fill="#f3f4f6"/>`);
  }
  for (let r = 1; r < nRows; r++) {
    const yy = y + r * rowH;
    lines.push(`<line x1="${x}" y1="${yy}" x2="${x + w}" y2="${yy}" stroke="#d1d5db"/>`);
  }
  for (let c = 1; c < nCols; c++) {
    const xx = x + c * colW;
    lines.push(`<line x1="${xx}" y1="${y}" x2="${xx}" y2="${y + h}" stroke="#d1d5db"/>`);
  }
  for (let r = 0; r < nRows; r++) {
    for (let c = 0; c < nCols; c++) {
      const cell = rows[r] && rows[r][c];
      const txt = cell && (cell.text || '');
      if (!txt) continue;
      const fontSize = Math.max(11, Math.min(16, rowH / 2.6));
      const weight = r === 0 ? ' font-weight="600"' : '';
      lines.push(
        `<text x="${x + c * colW + 6}" y="${y + r * rowH + rowH / 2}" `,
        `font-family="Inter, Arial" font-size="${fontSize}" dominant-baseline="middle" fill="#111827"${weight}>${esc(String(txt).slice(0, 80))}</text>`
      );
    }
  }
  return [
    `<g class="ppt-element ppt-element-table" ${idAttr} ${typeAttr}${sel}>`,
    lines.join(''),
    isSelected ? selectionFrame(x, y, w, h) : '',
    `</g>`
  ].join('');
}

// ── chart ───────────────────────────────────────────────────────────────

// Render a real preview for bar / column charts. Falls back to the styled
// placeholder for kinds we don't synthesise.
function renderChart(el, x, y, w, h, idAttr, typeAttr, sel, { isSelected }) {
  const chart = el.chart || {};
  const kind = chart.kind || 'bar';
  const inset = { l: 30, r: 12, t: 16, b: 24 };
  const plotX = x + inset.l;
  const plotY = y + inset.t;
  const plotW = Math.max(20, w - inset.l - inset.r);
  const plotH = Math.max(20, h - inset.t - inset.b);

  const series = Array.isArray(chart.series) ? chart.series : [];
  const allValues = [];
  for (const s of series) {
    for (const v of (s.values || [])) {
      if (Number.isFinite(v)) allValues.push(v);
    }
  }
  const max = allValues.length ? Math.max(...allValues, 0) : 0;
  const min = allValues.length ? Math.min(...allValues, 0) : 0;
  const range = (max - min) || 1;

  const lines = [
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#ffffff" stroke="#e5e7eb"/>`
  ];

  // Axes
  lines.push(`<line x1="${plotX}" y1="${plotY + plotH}" x2="${plotX + plotW}" y2="${plotY + plotH}" stroke="#9ca3af"/>`);
  lines.push(`<line x1="${plotX}" y1="${plotY}" x2="${plotX}" y2="${plotY + plotH}" stroke="#9ca3af"/>`);

  if (allValues.length && (kind === 'bar' || kind === 'column' || !kind)) {
    const palette = ['#bf7743', '#5f665d', '#3b82f6', '#10b981', '#a855f7'];
    const cats = (chart.categories || []).length || (series[0] && series[0].values && series[0].values.length) || 1;
    const groupW = plotW / cats;
    const barW = (groupW * 0.7) / Math.max(1, series.length);
    for (let cat = 0; cat < cats; cat++) {
      for (let s = 0; s < series.length; s++) {
        const v = series[s].values && series[s].values[cat];
        if (!Number.isFinite(v)) continue;
        const ratio = (v - Math.min(0, min)) / range;
        const bh = ratio * plotH;
        const bx = plotX + cat * groupW + (groupW * 0.15) + s * barW;
        const by = plotY + plotH - bh;
        lines.push(`<rect x="${bx}" y="${by}" width="${Math.max(2, barW - 2)}" height="${Math.max(0, bh)}" fill="${palette[s % palette.length]}"/>`);
      }
    }
  } else {
    // Fallback: subtle "chart" stub when we have no series data.
    lines.push(`<text x="${x + w / 2}" y="${y + h / 2}" text-anchor="middle" dominant-baseline="middle" font-family="Inter, Arial" font-size="${Math.max(11, Math.min(18, h / 7))}" fill="#9ca3af">chart</text>`);
  }
  return [
    `<g class="ppt-element ppt-element-chart" ${idAttr} ${typeAttr}${sel}>`,
    lines.join(''),
    isSelected ? selectionFrame(x, y, w, h) : '',
    `</g>`
  ].join('');
}

// ── selection visuals ───────────────────────────────────────────────────

const HANDLE_DIRS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

function selectionFrame(x, y, w, h) {
  // 1.5px stroke is the modern editor convention. We draw the frame *inside*
  // a 0.75px inset so it visually sits on the bbox edge regardless of zoom.
  const inset = 0.75;
  const fx = x - inset, fy = y - inset, fw = w + inset * 2, fh = h + inset * 2;
  const positions = [
    { dir: 'nw', cx: x,         cy: y },
    { dir: 'n',  cx: x + w / 2, cy: y },
    { dir: 'ne', cx: x + w,     cy: y },
    { dir: 'e',  cx: x + w,     cy: y + h / 2 },
    { dir: 'se', cx: x + w,     cy: y + h },
    { dir: 's',  cx: x + w / 2, cy: y + h },
    { dir: 'sw', cx: x,         cy: y + h },
    { dir: 'w',  cx: x,         cy: y + h / 2 }
  ];
  const handles = positions.map((p) => (
    `<rect class="ppt-handle" data-handle="${p.dir}" x="${p.cx - 4}" y="${p.cy - 4}" width="8" height="8" rx="1.5"/>`
  )).join('');
  return [
    `<rect class="ppt-selection-frame" x="${fx}" y="${fy}" width="${fw}" height="${fh}" pointer-events="none" fill="none"/>`,
    handles
  ].join('');
}

// Exposed for tests and the drag layer.
export { HANDLE_DIRS };

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
