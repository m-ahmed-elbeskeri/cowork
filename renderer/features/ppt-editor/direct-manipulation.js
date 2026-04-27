// Pointer-driven direct manipulation on the canvas: click-to-select,
// drag-to-move, drag-by-handle to resize. Snaps to slide center and to the
// other elements' edges with a 6 px tolerance so the user can align without
// pixel-perfect mousing.
//
// Why this lives in its own module: the math (EMU ↔ CSS px conversion via
// the SVG viewBox) is non-trivial and I want it both unit-testable and
// re-usable from the keyboard shortcut layer (arrow-nudge / shift-nudge).
//
// All mutations route through `runOperation({ op: 'moveElement', ... })` so
// every drag is a real, undoable presentation_move_element op on the server.
// The renderer never mutates the DeckSnapshot directly.

import { state, render } from '../../state/store.js';
import { emuToPx, pxToEmu, getSlideDims } from './deck-view-model.js';

const SNAP_PX = 6;
const MIN_SIZE_PX = 12;

// Convert a pointer event's clientX/clientY into the slide's EMU coordinate
// system using the SVG's CTM. Works for both <svg> and any <g> child.
export function clientToSvgPoint(svg, clientX, clientY) {
  const pt = svg.createSVGPoint();
  pt.x = clientX;
  pt.y = clientY;
  const ctm = svg.getScreenCTM();
  if (!ctm) return { x: 0, y: 0 };
  const local = pt.matrixTransform(ctm.inverse());
  return { x: local.x, y: local.y };
}

// Update a transform `{ x, y, w, h }` (in EMU) given a pointer delta in slide
// pixels and an active drag kind ('move' or one of the 8 handle directions).
// Width/height are clamped so the user can't shrink an element below
// MIN_SIZE_PX in either dimension.
export function applyDrag(start, deltaPx, kind) {
  const dx = pxToEmu(deltaPx.dx);
  const dy = pxToEmu(deltaPx.dy);
  const minSizeEmu = pxToEmu(MIN_SIZE_PX);
  let { x, y, w, h } = start;
  if (kind === 'move') {
    x += dx;
    y += dy;
  } else {
    if (kind.includes('w')) { x += dx; w -= dx; }
    if (kind.includes('e')) { w += dx; }
    if (kind.includes('n')) { y += dy; h -= dy; }
    if (kind.includes('s')) { h += dy; }
    if (w < minSizeEmu) {
      if (kind.includes('w')) x -= (minSizeEmu - w);
      w = minSizeEmu;
    }
    if (h < minSizeEmu) {
      if (kind.includes('n')) y -= (minSizeEmu - h);
      h = minSizeEmu;
    }
  }
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

// Given a candidate position {x, y, w, h} in EMU and the deck layout, return
// a snapped version that hugs the slide center / edges and the bounding
// boxes of *other* elements on the slide. Snap tolerance is SNAP_PX in CSS
// pixel space (independent of slide width).
export function snap({ x, y, w, h }, layout, others) {
  const dims = getSlideDims(layout);
  const tolEmu = pxToEmu(SNAP_PX);
  let bestDx = 0, bestDxDist = Infinity;
  let bestDy = 0, bestDyDist = Infinity;

  // Build a list of vertical guides (x-positions to snap left/center/right
  // edges to) and horizontal guides (y-positions for top/middle/bottom).
  const vGuides = [0, dims.w / 2, dims.w];
  const hGuides = [0, dims.h / 2, dims.h];
  for (const o of others || []) {
    if (!o) continue;
    vGuides.push(o.x, o.x + o.w / 2, o.x + o.w);
    hGuides.push(o.y, o.y + o.h / 2, o.y + o.h);
  }
  const myXs = [x, x + w / 2, x + w];
  const myYs = [y, y + h / 2, y + h];

  for (const me of myXs) {
    for (const g of vGuides) {
      const d = me - g;
      const ad = Math.abs(d);
      if (ad <= tolEmu && ad < bestDxDist) {
        bestDxDist = ad;
        bestDx = -d;
      }
    }
  }
  for (const me of myYs) {
    for (const g of hGuides) {
      const d = me - g;
      const ad = Math.abs(d);
      if (ad <= tolEmu && ad < bestDyDist) {
        bestDyDist = ad;
        bestDy = -d;
      }
    }
  }
  return {
    x: Math.round(x + bestDx),
    y: Math.round(y + bestDy),
    w: Math.round(w),
    h: Math.round(h),
    snappedX: bestDxDist !== Infinity,
    snappedY: bestDyDist !== Infinity,
    guideX: bestDxDist !== Infinity ? Math.round(x + bestDx + (myXs[0] === x ? 0 : 0)) : null,
    guideY: bestDyDist !== Infinity ? Math.round(y + bestDy) : null
  };
}

// Wire up pointer-driven move / resize on a canvas SVG. The caller passes
// `runOperation` so we don't import the full editor index here (avoids a
// circular dep — direct-manipulation is also used from shortcuts.js).
export function bindCanvasPointer(svg, { runOperation, getSlide, getDeckLayout }) {
  if (!svg) return () => {};
  let active = null; // { kind, elementId, startBox, startPt }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    if (state.pptEditor.editingElementId) return; // inline-edit owns the canvas
    const handle = e.target.closest('[data-handle]');
    if (handle) {
      const dir = handle.getAttribute('data-handle');
      const id = state.pptEditor.selectedElementId;
      if (!id) return;
      startDrag(e, dir, id);
      return;
    }
    const elNode = e.target.closest('[data-element-id]');
    if (!elNode) {
      state.pptEditor.selectedElementId = null;
      render();
      return;
    }
    const id = elNode.getAttribute('data-element-id');
    if (id === '__bg__') {
      state.pptEditor.selectedElementId = null;
      render();
      return;
    }
    state.pptEditor.selectedElementId = id;
    render();
    startDrag(e, 'move', id);
  }

  function startDrag(e, kind, elementId) {
    const slide = getSlide();
    if (!slide) return;
    const el = (slide.view.elements || []).find((x) => String(x.id) === String(elementId));
    if (!el) return;
    const startPt = clientToSvgPoint(svg, e.clientX, e.clientY);
    active = {
      kind,
      elementId,
      startBox: { x: el.x || 0, y: el.y || 0, w: el.w || 0, h: el.h || 0 },
      startPt,
      slideId: slide.slideId,
      lastBox: null,
      moved: false
    };
    state.pptEditor.dragState = { kind, elementId };
    svg.setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!active) return;
    const cur = clientToSvgPoint(svg, e.clientX, e.clientY);
    const deltaSvgX = cur.x - active.startPt.x; // svg user units = px
    const deltaSvgY = cur.y - active.startPt.y;
    const next = applyDrag(active.startBox, { dx: deltaSvgX, dy: deltaSvgY }, active.kind);
    const slide = getSlide();
    const others = (slide && slide.view.elements) ? slide.view.elements.filter((x) => String(x.id) !== String(active.elementId)) : [];
    const snapped = snap(next, getDeckLayout(), others);
    active.lastBox = { x: snapped.x, y: snapped.y, w: snapped.w, h: snapped.h };
    if (Math.hypot(deltaSvgX, deltaSvgY) > 2) active.moved = true;
    // Live ghost: write transient transform onto the in-memory view so the
    // canvas re-renders at the new position without a server round-trip.
    if (slide) {
      const live = (slide.view.elements || []).find((x) => String(x.id) === String(active.elementId));
      if (live) {
        live.x = snapped.x; live.y = snapped.y; live.w = snapped.w; live.h = snapped.h;
        render();
      }
    }
  }

  async function onPointerUp(e) {
    if (!active) return;
    try { svg.releasePointerCapture(e.pointerId); } catch {}
    const final = active.lastBox;
    const moved = active.moved;
    const slideId = active.slideId;
    const elementId = active.elementId;
    state.pptEditor.dragState = null;
    active = null;
    if (moved && final) {
      await runOperation({
        op: 'moveElement',
        slideId, elementId,
        x: final.x, y: final.y, w: final.w, h: final.h
      });
    } else {
      render();
    }
  }

  function onPointerCancel(e) {
    if (!active) return;
    try { svg.releasePointerCapture(e.pointerId); } catch {}
    state.pptEditor.dragState = null;
    active = null;
    render();
  }

  svg.addEventListener('pointerdown', onPointerDown);
  svg.addEventListener('pointermove', onPointerMove);
  svg.addEventListener('pointerup', onPointerUp);
  svg.addEventListener('pointercancel', onPointerCancel);
  return () => {
    svg.removeEventListener('pointerdown', onPointerDown);
    svg.removeEventListener('pointermove', onPointerMove);
    svg.removeEventListener('pointerup', onPointerUp);
    svg.removeEventListener('pointercancel', onPointerCancel);
  };
}
