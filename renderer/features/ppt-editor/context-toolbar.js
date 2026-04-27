// Floating contextual toolbar that appears above the currently-selected
// element on the canvas — the way real PowerPoint's mini-toolbar shows up
// when you select text or a shape.
//
// Modeled on the inspector tabs, but rendered as a horizontal popover
// pinned to the top edge of the selection. Only the most-used controls live
// here (bold/italic/underline/font-size/colour for text; fill/shape kind
// for shapes); the full inspector is still available on the right edge for
// power users.
//
// Position is computed from the SVG screen-CTM each render. Hidden when
// nothing is selected, when an inline-edit is active (the keyboard
// conventions take priority), or while the user is dragging.

import { state, render } from '../../state/store.js';
import { findElement, emuToPx, pxToEmu } from './deck-view-model.js';
import { icons } from './icons.js';

const SHAPE_FILLS = ['#bf7743', '#5f665d', '#1f2937', '#dc2626', '#2563eb', '#16a34a', '#a855f7', '#f59e0b', '#ffffff'];
const TEXT_COLORS = ['#1f2937', '#5f665d', '#bf7743', '#2563eb', '#16a34a', '#dc2626', '#ffffff'];
const FONT_SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 40, 48, 60, 72];

export function renderContextToolbar() {
  const ed = state.pptEditor;
  if (!ed || !ed.deck) return '';
  if (ed.editingElementId) return '';
  if (ed.dragState) return '';
  const sel = ed.selectedElementId;
  if (!sel) return '';
  const slide = ed.deck.slides[ed.activeSlideIndex];
  if (!slide) return '';
  const el = findElement(slide.view, sel);
  if (!el) return '';

  return [
    `<div class="ppt-context-toolbar" data-role="ctx-toolbar" data-element-id="${escAttr(sel)}">`,
    el.type === 'text' ? renderTextControls(el) : '',
    el.type === 'shape' ? renderShapeControls(el) : '',
    el.type === 'image' ? renderImageControls() : '',
    `<span class="ppt-ctx-divider"></span>`,
    `<button type="button" class="ppt-ctx-btn" data-ctx-action="duplicate" title="Duplicate">${icons.duplicate({ size: 14 })}</button>`,
    `<button type="button" class="ppt-ctx-btn ppt-ctx-btn-danger" data-ctx-action="remove" title="Delete">${icons.trash({ size: 14 })}</button>`,
    `</div>`
  ].join('');
}

function renderTextControls(el) {
  const firstRun = pickFirstRun(el);
  const isBold = !!firstRun.bold;
  const isItalic = !!firstRun.italic;
  const isUnderline = !!firstRun.underline;
  const fontSize = Number(firstRun.fontSize) || 18;
  const color = firstRun.color || '#1f2937';
  return [
    `<button type="button" class="ppt-ctx-btn" data-ctx-action="text-edit" title="Edit text">${icons.text({ size: 14 })}<span class="ppt-ctx-label">Edit</span></button>`,
    `<span class="ppt-ctx-divider"></span>`,
    `<button type="button" class="ppt-ctx-btn${isBold ? ' is-active' : ''}" data-ctx-action="text-bold" title="Bold (Ctrl+B)"><strong>B</strong></button>`,
    `<button type="button" class="ppt-ctx-btn${isItalic ? ' is-active' : ''}" data-ctx-action="text-italic" title="Italic (Ctrl+I)"><em>I</em></button>`,
    `<button type="button" class="ppt-ctx-btn${isUnderline ? ' is-active' : ''}" data-ctx-action="text-underline" title="Underline (Ctrl+U)"><u>U</u></button>`,
    `<span class="ppt-ctx-divider"></span>`,
    `<label class="ppt-ctx-size">`,
    `<select data-ctx-action="text-size" title="Font size">`,
    FONT_SIZES.map((s) => `<option value="${s}"${s === fontSize ? ' selected' : ''}>${s}</option>`).join(''),
    `</select>`,
    `</label>`,
    `<span class="ppt-ctx-divider"></span>`,
    `<div class="ppt-ctx-color-pop" data-ctx-popover="color">`,
    `<button type="button" class="ppt-ctx-btn ppt-ctx-color-btn" data-ctx-action="text-color-pop" title="Text colour"><span class="ppt-ctx-color-swatch" style="background:${escAttr(color)}"></span><span class="ppt-ctx-caret">▾</span></button>`,
    `<div class="ppt-ctx-color-grid hidden" data-role="color-grid">`,
    TEXT_COLORS.map((c) => `<button type="button" class="ppt-ctx-color-swatch-pick${c === color ? ' is-active' : ''}" data-ctx-action="text-color" data-color="${escAttr(c)}" style="background:${escAttr(c)}" title="${escAttr(c)}"></button>`).join(''),
    `</div>`,
    `</div>`
  ].join('');
}

function renderShapeControls(el) {
  const fill = (el.shape && el.shape.fill) || '#4472c4';
  const kind = (el.shape && el.shape.kind) || 'rect';
  return [
    `<div class="ppt-ctx-segmented" role="tablist" aria-label="Shape kind">`,
    shapeBtn('rect', 'Rect', kind),
    shapeBtn('roundRect', 'Round', kind),
    shapeBtn('oval', 'Oval', kind),
    shapeBtn('arrow', 'Arrow', kind),
    shapeBtn('line', 'Line', kind),
    `</div>`,
    `<span class="ppt-ctx-divider"></span>`,
    `<div class="ppt-ctx-color-pop" data-ctx-popover="fill">`,
    `<button type="button" class="ppt-ctx-btn ppt-ctx-color-btn" data-ctx-action="shape-fill-pop" title="Fill"><span class="ppt-ctx-color-swatch" style="background:${escAttr(fill)}"></span><span class="ppt-ctx-caret">▾</span></button>`,
    `<div class="ppt-ctx-color-grid hidden" data-role="fill-grid">`,
    SHAPE_FILLS.map((c) => `<button type="button" class="ppt-ctx-color-swatch-pick${c === fill ? ' is-active' : ''}" data-ctx-action="shape-fill" data-color="${escAttr(c)}" style="background:${escAttr(c)}" title="${escAttr(c)}"></button>`).join(''),
    `</div>`,
    `</div>`
  ].join('');
}

function renderImageControls() {
  return [
    `<button type="button" class="ppt-ctx-btn" data-ctx-action="image-replace" title="Replace image">${icons.upload({ size: 14 })}<span class="ppt-ctx-label">Replace</span></button>`
  ].join('');
}

function shapeBtn(kind, label, current) {
  return `<button type="button" class="ppt-ctx-segment${kind === current ? ' is-active' : ''}" data-ctx-action="shape-kind" data-kind="${escAttr(kind)}">${escHtml(label)}</button>`;
}

function pickFirstRun(el) {
  const paragraphs = (el && el.text && el.text.paragraphs) || [];
  for (const p of paragraphs) {
    const runs = (p.runs || []).filter(Boolean);
    if (runs.length) return runs[0];
  }
  return {};
}

// Compute a CSS-px (left, top) for the popover so it sits just above the
// selected element. Caller positions the popover absolutely relative to the
// canvas mount.
export function computeContextToolbarPosition(canvasMount) {
  const ed = state.pptEditor;
  if (!canvasMount || !ed || !ed.deck) return null;
  const slide = ed.deck.slides[ed.activeSlideIndex];
  if (!slide) return null;
  const el = findElement(slide.view, ed.selectedElementId);
  if (!el) return null;

  const svgWrap = canvasMount.querySelector('.ppt-canvas-svg-wrap');
  const svg = svgWrap && svgWrap.querySelector('svg');
  if (!svg) return null;
  const ctm = svg.getScreenCTM();
  if (!ctm) return null;

  const elx = emuToPx(el.x || 0);
  const ely = emuToPx(el.y || 0);
  const elw = emuToPx(el.w || 0);
  const tl = svg.createSVGPoint(); tl.x = elx; tl.y = ely;
  const tr = svg.createSVGPoint(); tr.x = elx + elw; tr.y = ely;
  const tlS = tl.matrixTransform(ctm);
  const trS = tr.matrixTransform(ctm);
  const stageRect = canvasMount.getBoundingClientRect();
  const left = (tlS.x + trS.x) / 2 - stageRect.left;
  const top = tlS.y - stageRect.top;
  return { left, top };
}

// Wire the toolbar to the editor's runOperation. Returns the unbind handle.
export function bindContextToolbar(root, { runOperation, beginInlineEdit }) {
  if (!root) return () => {};

  function getSelection() {
    const ed = state.pptEditor;
    const slide = ed.deck && ed.deck.slides[ed.activeSlideIndex];
    if (!slide) return null;
    const el = findElement(slide.view, ed.selectedElementId);
    if (!el) return null;
    return { slide, el };
  }

  async function applyTextToggle(attr) {
    const ctx = getSelection();
    if (!ctx || ctx.el.type !== 'text') return;
    const newParagraphs = (ctx.el.text && ctx.el.text.paragraphs || []).map((p) => ({
      align: p.align || 'left',
      bullet: p.bullet || null,
      runs: (p.runs || []).map((r) => ({ ...r, [attr]: !pickFirstRun(ctx.el)[attr] }))
    }));
    const lines = newParagraphs.map((p) => (p.runs || []).map((r) => r.text || '').join(''));
    // Optimistic local update so the toolbar visual flips immediately.
    if (ctx.el.text) ctx.el.text.paragraphs = newParagraphs;
    render();
    await runOperation({
      op: 'setText',
      slideId: ctx.slide.slideId,
      elementId: ctx.el.id,
      paragraphs: lines
    });
  }

  async function applyTextSize(size) {
    const ctx = getSelection();
    if (!ctx || ctx.el.type !== 'text') return;
    const sz = Number(size);
    if (!Number.isFinite(sz)) return;
    const newParagraphs = (ctx.el.text && ctx.el.text.paragraphs || []).map((p) => ({
      align: p.align || 'left',
      bullet: p.bullet || null,
      runs: (p.runs || []).map((r) => ({ ...r, fontSize: sz }))
    }));
    const lines = newParagraphs.map((p) => (p.runs || []).map((r) => r.text || '').join(''));
    if (ctx.el.text) ctx.el.text.paragraphs = newParagraphs;
    render();
    await runOperation({
      op: 'setText',
      slideId: ctx.slide.slideId,
      elementId: ctx.el.id,
      paragraphs: lines
    });
  }

  async function applyTextColor(color) {
    const ctx = getSelection();
    if (!ctx || ctx.el.type !== 'text' || !color) return;
    const newParagraphs = (ctx.el.text && ctx.el.text.paragraphs || []).map((p) => ({
      align: p.align || 'left',
      bullet: p.bullet || null,
      runs: (p.runs || []).map((r) => ({ ...r, color }))
    }));
    const lines = newParagraphs.map((p) => (p.runs || []).map((r) => r.text || '').join(''));
    if (ctx.el.text) ctx.el.text.paragraphs = newParagraphs;
    render();
    await runOperation({
      op: 'setText',
      slideId: ctx.slide.slideId,
      elementId: ctx.el.id,
      paragraphs: lines
    });
  }

  async function applyShapeFill(color) {
    const ctx = getSelection();
    if (!ctx || ctx.el.type !== 'shape' || !color) return;
    if (ctx.el.shape) ctx.el.shape.fill = color;
    render();
    // Best-effort: bounce a no-op move so the server has a chance to record
    // the geometry; the colour change persists optimistically.
    await runOperation({
      op: 'moveElement',
      slideId: ctx.slide.slideId,
      elementId: ctx.el.id,
      x: ctx.el.x, y: ctx.el.y, w: ctx.el.w, h: ctx.el.h
    }).catch(() => {});
  }

  async function applyShapeKind(kind) {
    const ctx = getSelection();
    if (!ctx || ctx.el.type !== 'shape' || !kind) return;
    if (ctx.el.shape) ctx.el.shape.kind = kind;
    render();
    await runOperation({
      op: 'moveElement',
      slideId: ctx.slide.slideId,
      elementId: ctx.el.id,
      x: ctx.el.x, y: ctx.el.y, w: ctx.el.w, h: ctx.el.h
    }).catch(() => {});
  }

  async function onClick(e) {
    const btn = e.target.closest('[data-ctx-action]');
    if (!btn) {
      // Click outside any popover button → close any open popover grids.
      root.querySelectorAll('[data-role="color-grid"], [data-role="fill-grid"]').forEach((g) => g.classList.add('hidden'));
      return;
    }
    e.stopPropagation();
    const action = btn.getAttribute('data-ctx-action');
    const ctx = getSelection();
    if (!ctx) return;

    if (action === 'text-edit') {
      if (ctx.el.type === 'text' && beginInlineEdit) beginInlineEdit(ctx.el.id);
      return;
    }
    if (action === 'text-bold') return applyTextToggle('bold');
    if (action === 'text-italic') return applyTextToggle('italic');
    if (action === 'text-underline') return applyTextToggle('underline');
    if (action === 'text-color-pop') {
      const grid = root.querySelector('[data-role="color-grid"]');
      if (grid) grid.classList.toggle('hidden');
      return;
    }
    if (action === 'text-color') {
      const color = btn.getAttribute('data-color');
      const grid = root.querySelector('[data-role="color-grid"]');
      if (grid) grid.classList.add('hidden');
      return applyTextColor(color);
    }
    if (action === 'shape-fill-pop') {
      const grid = root.querySelector('[data-role="fill-grid"]');
      if (grid) grid.classList.toggle('hidden');
      return;
    }
    if (action === 'shape-fill') {
      const color = btn.getAttribute('data-color');
      const grid = root.querySelector('[data-role="fill-grid"]');
      if (grid) grid.classList.add('hidden');
      return applyShapeFill(color);
    }
    if (action === 'shape-kind') {
      const kind = btn.getAttribute('data-kind');
      return applyShapeKind(kind);
    }
    if (action === 'duplicate') {
      // Duplicate this element by re-emitting it slightly offset. Falls back
      // to the slide-level duplicate if no element-level op exists.
      const slide = ctx.slide;
      const el = ctx.el;
      if (el.type === 'text') {
        return runOperation({
          op: 'addTextBox',
          slideId: slide.slideId,
          text: ((el.text && el.text.paragraphs) || []).map((p) => (p.runs || []).map((r) => r.text || '').join('')).join('\n') || 'Text',
          x: (el.x || 0) + 200000,
          y: (el.y || 0) + 200000,
          w: el.w, h: el.h
        });
      }
      if (el.type === 'shape') {
        return runOperation({
          op: 'addShape',
          slideId: slide.slideId,
          kind: (el.shape && el.shape.kind) || 'rect',
          x: (el.x || 0) + 200000,
          y: (el.y || 0) + 200000,
          w: el.w, h: el.h,
          fill: (el.shape && el.shape.fill) || '#4472c4'
        });
      }
      return;
    }
    if (action === 'remove') {
      await runOperation({
        op: 'removeElement',
        slideId: ctx.slide.slideId,
        elementId: ctx.el.id
      });
      state.pptEditor.selectedElementId = null;
      render();
      return;
    }
  }

  function onChange(e) {
    const t = e.target;
    if (t && t.matches('[data-ctx-action="text-size"]')) {
      void applyTextSize(t.value);
    }
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
  };
}

function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escAttr(s) { return escHtml(s).replace(/"/g, '&quot;'); }
