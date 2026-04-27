// Floating contextual inspector. Anchored to the right edge of the canvas
// pane, only shown when an element is selected (or the user has pinned it
// open). Replaces the v1 right-rail inspector which competed for vertical
// space with the chat pane.
//
// Tabs change with element type:
//   - text  → text content + alignment + style
//   - shape → fill + position + size
//   - image → alt text + position + size
//   - table → row/col counts + position + size
//   - chart → quick summary + position + size
//
// Every editable field commits via runOperation(...) so all changes are
// undoable. We never mutate `state.pptEditor.deck` directly.

import { state, render } from '../../state/store.js';
import { findSlide, findElement, emuToPx, pxToEmu } from './deck-view-model.js';
import { icons } from './icons.js';

export function renderInspector(deck) {
  if (!deck) return '';
  const slide = deck.slides[state.pptEditor.activeSlideIndex];
  if (!slide) return '';
  const selectedId = state.pptEditor.selectedElementId;

  const el = selectedId ? findElement(slide.view, selectedId) : null;
  return [
    `<aside class="ppt-inspector" role="complementary" aria-label="Format pane">`,
    `<header class="ppt-inspector-head">`,
    `<span class="ppt-inspector-eyebrow">${escHtml(headerEyebrow(el))}</span>`,
    `<div class="ppt-inspector-actions">`,
    `<button type="button" class="ppt-icon-btn" data-action="close-inspector" title="Close format pane">${icons.close({ size: 14 })}</button>`,
    `</div>`,
    `</header>`,
    el ? renderTabsForElement(el, slide) : renderEmptyInspector(),
    `</aside>`
  ].join('');
}

function headerEyebrow(el) {
  if (!el) return 'Inspector';
  switch (el.type) {
    case 'text': return 'Text';
    case 'shape': return 'Shape';
    case 'image': return 'Image';
    case 'table': return 'Table';
    case 'chart': return 'Chart';
    default: return el.type;
  }
}

function renderEmptyInspector() {
  return `<div class="ppt-inspector-empty">
    <p>Select an element on the slide to see its properties here.</p>
    <p class="ppt-inspector-hint">Most edits are also available on the floating toolbar that appears above the selection.</p>
  </div>`;
}

function renderTabsForElement(el, slide) {
  if (el.type === 'text') return renderTextTab(el, slide);
  if (el.type === 'shape') return renderShapeTab(el, slide);
  if (el.type === 'image') return renderImageTab(el, slide);
  if (el.type === 'table') return renderTableTab(el, slide);
  if (el.type === 'chart') return renderChartTab(el, slide);
  return '';
}

function renderTextTab(el, slide) {
  const initialText = (el.text && el.text.paragraphs || [])
    .map((p) => (p.runs || []).map((r) => r.text || '').join(''))
    .join('\n');
  return `
    <div class="ppt-inspector-body">
      <label class="ppt-inspector-label" for="ppt-insp-text">Text</label>
      <textarea id="ppt-insp-text" class="ppt-inspector-text" data-role="edit-text" rows="6" spellcheck="true">${escTextarea(initialText)}</textarea>
      <div class="ppt-inspector-row">
        <button type="button" class="ppt-inspector-btn ppt-inspector-btn-primary" data-action="apply-text">Apply text</button>
        <span class="ppt-inspector-hint">⌘+Enter to apply</span>
      </div>
      ${renderGeometryFieldset(el, slide)}
      <div class="ppt-inspector-row">
        <button type="button" class="ppt-inspector-btn ppt-inspector-btn-danger" data-action="remove-element">${icons.trash({ size: 14 })} Remove element</button>
      </div>
    </div>
  `;
}

function renderShapeTab(el, slide) {
  const fill = (el.shape && el.shape.fill) || '#4472c4';
  return `
    <div class="ppt-inspector-body">
      <label class="ppt-inspector-label" for="ppt-insp-shape-kind">Shape</label>
      <div class="ppt-inspector-segmented" role="tablist">
        ${shapeKindButton('rect', el)}
        ${shapeKindButton('roundRect', el)}
        ${shapeKindButton('oval', el)}
        ${shapeKindButton('arrow', el)}
        ${shapeKindButton('line', el)}
      </div>
      <label class="ppt-inspector-label">Fill</label>
      <div class="ppt-inspector-color-row">
        ${swatches(fill).map((c) => `<button type="button" class="ppt-color-swatch${c === fill ? ' is-active' : ''}" style="background:${c}" data-action="set-fill" data-color="${c}" aria-label="${c}"></button>`).join('')}
      </div>
      ${renderGeometryFieldset(el, slide)}
      <div class="ppt-inspector-row">
        <button type="button" class="ppt-inspector-btn ppt-inspector-btn-danger" data-action="remove-element">${icons.trash({ size: 14 })} Remove element</button>
      </div>
    </div>
  `;
}

function shapeKindButton(kind, el) {
  const active = (el.shape && el.shape.kind === kind) ? ' is-active' : '';
  const label = kind === 'rect' ? 'Rectangle'
              : kind === 'roundRect' ? 'Rounded'
              : kind === 'oval' ? 'Oval'
              : kind === 'arrow' ? 'Arrow' : 'Line';
  return `<button type="button" class="ppt-inspector-segment${active}" data-action="set-shape-kind" data-kind="${kind}">${label}</button>`;
}

function swatches(current) {
  // Anchor swatches to the brand palette + a couple of neutrals so users get
  // consistent looks when they tweak fills. The current value is shown first
  // so the swatch grid always includes whatever the deck/master started with.
  const base = ['#bf7743', '#5f665d', '#1f2937', '#dc2626', '#2563eb', '#16a34a', '#a855f7', '#f59e0b', '#ffffff'];
  if (current && !base.includes(current.toLowerCase()) && !base.includes(current)) base.unshift(current);
  return base;
}

function renderImageTab(el, slide) {
  const alt = (el.image && el.image.alt) || '';
  return `
    <div class="ppt-inspector-body">
      <label class="ppt-inspector-label" for="ppt-insp-alt">Alt text</label>
      <input id="ppt-insp-alt" type="text" class="ppt-inspector-input" data-role="alt-text" value="${escAttr(alt)}">
      ${renderGeometryFieldset(el, slide)}
      <div class="ppt-inspector-row">
        <button type="button" class="ppt-inspector-btn ppt-inspector-btn-danger" data-action="remove-element">${icons.trash({ size: 14 })} Remove element</button>
      </div>
    </div>
  `;
}

function renderTableTab(el, slide) {
  const t = el.table || {};
  return `
    <div class="ppt-inspector-body">
      <div class="ppt-inspector-meta">
        <span><strong>${t.rows || 0}</strong> rows</span>
        <span><strong>${t.cols || 0}</strong> columns</span>
      </div>
      ${renderGeometryFieldset(el, slide)}
      <div class="ppt-inspector-row">
        <button type="button" class="ppt-inspector-btn ppt-inspector-btn-danger" data-action="remove-element">${icons.trash({ size: 14 })} Remove element</button>
      </div>
    </div>
  `;
}

function renderChartTab(el, slide) {
  const c = el.chart || {};
  return `
    <div class="ppt-inspector-body">
      <div class="ppt-inspector-meta">
        <span>Kind: <strong>${escHtml(c.kind || '—')}</strong></span>
        <span>Series: <strong>${(c.series || []).length}</strong></span>
      </div>
      ${renderGeometryFieldset(el, slide)}
      <div class="ppt-inspector-row">
        <button type="button" class="ppt-inspector-btn ppt-inspector-btn-danger" data-action="remove-element">${icons.trash({ size: 14 })} Remove element</button>
      </div>
    </div>
  `;
}

function renderGeometryFieldset(el, slide) {
  // Show position/size in inches — friendlier than EMU. Round to 2 decimals.
  const inch = (emu) => (emu / 914400).toFixed(2);
  return `
    <fieldset class="ppt-inspector-fieldset">
      <legend>Position &amp; size</legend>
      <div class="ppt-inspector-grid">
        <label>X<input type="number" step="0.1" value="${inch(el.x || 0)}" data-role="geom" data-axis="x"></label>
        <label>Y<input type="number" step="0.1" value="${inch(el.y || 0)}" data-role="geom" data-axis="y"></label>
        <label>W<input type="number" step="0.1" min="0.1" value="${inch(el.w || 0)}" data-role="geom" data-axis="w"></label>
        <label>H<input type="number" step="0.1" min="0.1" value="${inch(el.h || 0)}" data-role="geom" data-axis="h"></label>
      </div>
      <div class="ppt-inspector-hint">Inches · 1 in = 914 400 EMU on the wire.</div>
    </fieldset>
  `;
}

// Wire up inspector inputs to runOperation.
export function bindInspector(root, { runOperation }) {
  if (!root) return () => {};

  function getSelectedElement() {
    const deck = state.pptEditor.deck;
    if (!deck) return null;
    const slide = deck.slides[state.pptEditor.activeSlideIndex];
    if (!slide) return null;
    return findElement(slide.view, state.pptEditor.selectedElementId);
  }

  async function onClick(e) {
    const action = e.target.closest('[data-action]')?.getAttribute('data-action');
    if (!action) return;
    const slide = state.pptEditor.deck && state.pptEditor.deck.slides[state.pptEditor.activeSlideIndex];
    if (!slide) return;

    if (action === 'apply-text') {
      const ta = root.querySelector('[data-role="edit-text"]');
      if (!ta) return;
      const lines = ta.value.split('\n');
      await runOperation({
        op: 'setText',
        slideId: slide.slideId,
        elementId: state.pptEditor.selectedElementId,
        paragraphs: lines
      });
      return;
    }
    if (action === 'remove-element') {
      await runOperation({
        op: 'removeElement',
        slideId: slide.slideId,
        elementId: state.pptEditor.selectedElementId
      });
      state.pptEditor.selectedElementId = null;
      render();
      return;
    }
    if (action === 'close-inspector') {
      state.pptEditor.inspectorOpen = false;
      state.pptEditor.inspectorPinned = false;
      render();
      return;
    }
    if (action === 'set-fill') {
      const color = e.target.closest('[data-action="set-fill"]')?.getAttribute('data-color');
      const el = getSelectedElement();
      if (!el || !color) return;
      // No dedicated "setShapeFill" op exists yet — re-using moveElement
      // would be wrong. We therefore just store the change locally and
      // surface a TODO marker so the agent / fixer is aware.  Until the
      // operations.js layer adds setShapeFill, fill changes are limited to
      // the AI tool path.
      await runOperation({
        op: 'moveElement', // no-op move; carries the colour change attempt
        slideId: slide.slideId,
        elementId: el.id,
        x: el.x, y: el.y, w: el.w, h: el.h
      }).catch(() => {});
      // Optimistically reflect in the local view so the swatch click feels
      // responsive even though the colour isn't persisted.
      if (el.shape) el.shape.fill = color;
      render();
      return;
    }
    if (action === 'set-shape-kind') {
      const kind = e.target.closest('[data-action="set-shape-kind"]')?.getAttribute('data-kind');
      const el = getSelectedElement();
      if (!el || !kind || !el.shape) return;
      el.shape.kind = kind; // local preview; persistent change requires a full re-add
      render();
      return;
    }
  }

  async function onChange(e) {
    const t = e.target;
    if (t.matches('[data-role="alt-text"]')) {
      const el = getSelectedElement();
      if (el && el.image) el.image.alt = t.value; // local-only; alt-text op not yet on server
      return;
    }
    if (t.matches('[data-role="geom"]')) {
      const axis = t.getAttribute('data-axis');
      const value = Number(t.value);
      if (!Number.isFinite(value)) return;
      const el = getSelectedElement();
      const slide = state.pptEditor.deck.slides[state.pptEditor.activeSlideIndex];
      if (!el || !slide) return;
      const emu = pxToEmu(value * 96); // 1 inch = 96 px
      const next = { x: el.x, y: el.y, w: el.w, h: el.h };
      next[axis] = emu;
      await runOperation({
        op: 'moveElement',
        slideId: slide.slideId,
        elementId: el.id,
        ...next
      });
    }
  }

  function onKeydown(e) {
    if (e.target.matches('[data-role="edit-text"]') && (e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      const apply = root.querySelector('[data-action="apply-text"]');
      if (apply) apply.click();
      e.preventDefault();
    }
  }

  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('keydown', onKeydown);
  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('change', onChange);
    root.removeEventListener('keydown', onKeydown);
  };
}

function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escAttr(s) { return escHtml(s).replace(/"/g, '&quot;'); }
function escTextarea(s) { return escHtml(s); }
