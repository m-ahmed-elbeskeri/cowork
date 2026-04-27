// Pure helpers for the renderer-side deck view model.
//
// `DeckSnapshot` from the server has shape:
//   { deckId, workspaceId, relativePath, title, layout, slides: [{slideId, partName, view}], dirty, lastSavedAt }
//
// `view` is the SlideView produced by server/lib/pptx/thumbnails.js. We treat
// it as opaque data — no mutation here. Operations always go server-side via
// services.applyOperation and the response includes a fresh snapshot via the
// `deck:patch` SSE event.

export const EMU_PER_INCH = 914400;
export const EMU_PER_PX = 9525; // at 96 DPI

export const SLIDE_DIMS = {
  '16x9':  { w: 9144000, h: 5143500 },
  '4x3':   { w: 9144000, h: 6858000 },
  '16x10': { w: 9144000, h: 5715000 },
  wide:    { w: 12192000, h: 6858000 }
};

export function emuToPx(emu) {
  return emu / EMU_PER_PX;
}

export function pxToEmu(px) {
  return Math.round(px * EMU_PER_PX);
}

export function getSlideDims(layout) {
  return SLIDE_DIMS[layout] || SLIDE_DIMS['16x9'];
}

// Find a slide by id within a deck snapshot. Falls back to first slide.
export function findSlide(deck, slideId) {
  if (!deck || !Array.isArray(deck.slides)) return null;
  if (slideId == null) return deck.slides[0] || null;
  return deck.slides.find((s) => String(s.slideId) === String(slideId)) || deck.slides[0] || null;
}

// Find an element on a slide by id.
export function findElement(view, elementId) {
  if (!view || !Array.isArray(view.elements)) return null;
  if (elementId == null) return null;
  return view.elements.find((e) => String(e.id) === String(elementId)) || null;
}

// Compute the canvas viewport scale for the active slide.
// targetWidth = available CSS pixels in the canvas pane.
export function fitScale(layout, targetWidthPx) {
  const dims = getSlideDims(layout);
  const slidePxW = emuToPx(dims.w);
  if (!targetWidthPx || targetWidthPx <= 0) return 1;
  return Math.min(1.0, targetWidthPx / slidePxW);
}

// First text element with non-empty text — used to derive a thumbnail title.
export function deriveSlideTitle(view) {
  if (!view || !Array.isArray(view.elements)) return '';
  for (const e of view.elements) {
    if (e.type !== 'text' || !e.text) continue;
    const txt = (e.text.runs || []).map((r) => r.text || '').join('').trim();
    if (txt) return txt;
  }
  return '';
}

// Index helper: which slide owns this element?
export function slideForElement(deck, elementId) {
  if (!deck || !Array.isArray(deck.slides)) return null;
  for (const s of deck.slides) {
    if (s.view && Array.isArray(s.view.elements)) {
      if (s.view.elements.some((e) => String(e.id) === String(elementId))) return s;
    }
  }
  return null;
}
