// Inline text editing on the canvas.
//
// SVG <text> isn't editable, so we overlay a positioned <textarea> on top
// of the selected text element. Position + size match the element's bbox in
// CSS pixels (computed from the SVG viewport), and the textarea inherits
// font-size / family / weight from the element's first run so the user
// sees visually-equivalent text while editing.
//
// Commit on blur or Cmd+Enter; Escape cancels without committing. Both go
// through runOperation({ op: 'setText' }) so each edit is a real, undoable
// op. While the overlay is open the canvas suppresses the rendered <text>
// (see canvas.js#editingElementId) so the user only sees the textarea.

import { state, render } from '../../state/store.js';
import { findElement, emuToPx } from './deck-view-model.js';

let overlay = null;
let cleanup = null;

export function beginInlineEdit(elementId, { canvasMount, runOperation }) {
  if (!canvasMount) return;
  const deck = state.pptEditor.deck;
  if (!deck) return;
  const slide = deck.slides[state.pptEditor.activeSlideIndex];
  if (!slide) return;
  const el = findElement(slide.view, elementId);
  if (!el || el.type !== 'text') return;

  state.pptEditor.editingElementId = String(elementId);
  state.pptEditor.selectedElementId = String(elementId);
  render();

  // Defer one frame so the canvas has re-rendered with editingElementId set,
  // which makes the underlying <text> hidden — otherwise the textarea would
  // overlap visible glyphs.
  requestAnimationFrame(() => mountOverlay(el, slide.slideId, { canvasMount, runOperation }));
}

function mountOverlay(el, slideId, { canvasMount, runOperation }) {
  const svgWrap = canvasMount.querySelector('.ppt-canvas-svg-wrap');
  const svg = svgWrap && svgWrap.querySelector('svg');
  if (!svg) {
    state.pptEditor.editingElementId = null;
    render();
    return;
  }
  const wrapRect = svgWrap.getBoundingClientRect();
  const svgRect = svg.getBoundingClientRect();

  // The element's bbox in svg user units. Map to CSS px relative to svgWrap.
  const elx = emuToPx(el.x || 0);
  const ely = emuToPx(el.y || 0);
  const elw = emuToPx(el.w || 0);
  const elh = emuToPx(el.h || 0);
  const ctm = svg.getScreenCTM();
  if (!ctm) {
    state.pptEditor.editingElementId = null;
    render();
    return;
  }
  const tl = svg.createSVGPoint(); tl.x = elx; tl.y = ely;
  const br = svg.createSVGPoint(); br.x = elx + elw; br.y = ely + elh;
  const tlScreen = tl.matrixTransform(ctm);
  const brScreen = br.matrixTransform(ctm);
  const left = tlScreen.x - wrapRect.left;
  const top = tlScreen.y - wrapRect.top;
  const width = brScreen.x - tlScreen.x;
  const height = brScreen.y - tlScreen.y;

  // Pick font-size from the first run; scale to match the SVG viewport
  // because the SVG is laid out in 1:1 user-units → px at native zoom.
  const firstRun = ((el.text && el.text.paragraphs) || [])
    .map((p) => (p.runs || [])).flat().find(Boolean) || {};
  const fontSize = (firstRun.fontSize || 18) * (svgRect.width / Number(svg.viewBox.baseVal.width || 1));
  const fontFamily = firstRun.fontFamily || 'Inter, Arial, sans-serif';
  const fontWeight = firstRun.bold ? '700' : '400';
  const fontStyle = firstRun.italic ? 'italic' : 'normal';
  const color = firstRun.color || '#1f2937';

  const initialText = ((el.text && el.text.paragraphs) || [])
    .map((p) => (p.runs || []).map((r) => r.text || '').join('')).join('\n');

  overlay = document.createElement('textarea');
  overlay.className = 'ppt-inline-edit';
  overlay.value = initialText;
  Object.assign(overlay.style, {
    position: 'absolute',
    left: left + 'px',
    top: top + 'px',
    width: width + 'px',
    height: height + 'px',
    fontSize: fontSize + 'px',
    fontFamily,
    fontWeight,
    fontStyle,
    color,
    lineHeight: '1.32'
  });
  svgWrap.appendChild(overlay);
  overlay.focus();
  overlay.setSelectionRange(overlay.value.length, overlay.value.length);

  let committed = false;
  async function commit() {
    if (committed) return;
    committed = true;
    const lines = overlay.value.split('\n');
    teardown();
    state.pptEditor.editingElementId = null;
    render();
    await runOperation({
      op: 'setText',
      slideId,
      elementId: el.id,
      paragraphs: lines
    });
  }
  function cancel() {
    if (committed) return;
    committed = true;
    teardown();
    state.pptEditor.editingElementId = null;
    render();
  }
  function onKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void commit();
    }
  }
  function onBlur() {
    void commit();
  }

  overlay.addEventListener('keydown', onKeydown);
  overlay.addEventListener('blur', onBlur);
  cleanup = () => {
    overlay.removeEventListener('keydown', onKeydown);
    overlay.removeEventListener('blur', onBlur);
  };
}

function teardown() {
  if (cleanup) { cleanup(); cleanup = null; }
  if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
  overlay = null;
}

export function endInlineEdit() {
  teardown();
  state.pptEditor.editingElementId = null;
}

export function isInlineEditing() {
  return state.pptEditor.editingElementId != null;
}
