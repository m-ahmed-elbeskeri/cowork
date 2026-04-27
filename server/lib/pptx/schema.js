// Schema constants and shape validators for DeckView / SlideView / ElementView.
// These are deliberately lightweight: each validator returns an array of error
// strings (empty = valid). Used by tool input validation and by patch validation.

export const ELEMENT_TYPES = ['text', 'shape', 'image', 'table', 'chart'];
export const SHAPE_KINDS = ['rect', 'oval', 'line', 'arrow', 'roundRect'];
export const CHART_KINDS = ['bar', 'line', 'pie', 'doughnut', 'scatter'];
export const LAYOUTS = ['16x9', '4x3', '16x10', 'wide'];

// EMU constants
export const EMU_PER_INCH = 914400;
export const EMU_PER_PX_AT_96DPI = 9525;

export const SLIDE_DIMS = {
  '16x9': { w: 9144000, h: 5143500 },
  '4x3': { w: 9144000, h: 6858000 },
  '16x10': { w: 9144000, h: 5715000 },
  wide: { w: 12192000, h: 6858000 }
};

export function emuToPx(emu) {
  return emu / EMU_PER_PX_AT_96DPI;
}
export function pxToEmu(px) {
  return Math.round(px * EMU_PER_PX_AT_96DPI);
}

export function validateElement(el, errs = [], path = 'element') {
  if (!el || typeof el !== 'object') {
    errs.push(`${path}: must be object`);
    return errs;
  }
  if (typeof el.id !== 'string' || !el.id) errs.push(`${path}.id: required string`);
  if (!ELEMENT_TYPES.includes(el.type)) errs.push(`${path}.type: must be one of ${ELEMENT_TYPES.join(',')}`);
  for (const k of ['x', 'y', 'w', 'h']) {
    if (typeof el[k] !== 'number' || !Number.isFinite(el[k])) errs.push(`${path}.${k}: required number`);
  }
  if (el.rotation != null && typeof el.rotation !== 'number') {
    errs.push(`${path}.rotation: must be number when present`);
  }
  if (el.type === 'text') {
    if (!el.text || !Array.isArray(el.text.runs)) errs.push(`${path}.text.runs: required array`);
  } else if (el.type === 'shape') {
    if (!el.shape || !SHAPE_KINDS.includes(el.shape.kind)) {
      errs.push(`${path}.shape.kind: required, one of ${SHAPE_KINDS.join(',')}`);
    }
  } else if (el.type === 'image') {
    if (!el.image || typeof el.image.mediaPart !== 'string') {
      errs.push(`${path}.image.mediaPart: required string`);
    }
  } else if (el.type === 'table') {
    if (!el.table || !Number.isInteger(el.table.rows) || !Number.isInteger(el.table.cols)) {
      errs.push(`${path}.table: required {rows, cols, cells}`);
    }
  } else if (el.type === 'chart') {
    if (!el.chart || !CHART_KINDS.includes(el.chart.kind)) {
      errs.push(`${path}.chart.kind: required, one of ${CHART_KINDS.join(',')}`);
    }
  }
  return errs;
}

export function validateSlide(slide, errs = [], path = 'slide') {
  if (!slide || typeof slide !== 'object') {
    errs.push(`${path}: must be object`);
    return errs;
  }
  if (typeof slide.slideId !== 'string' && typeof slide.slideId !== 'number') {
    errs.push(`${path}.slideId: required string|number`);
  }
  if (!Array.isArray(slide.elements)) errs.push(`${path}.elements: required array`);
  else {
    slide.elements.forEach((el, i) => validateElement(el, errs, `${path}.elements[${i}]`));
  }
  return errs;
}

export function validateDeck(deck, errs = [], path = 'deck') {
  if (!deck || typeof deck !== 'object') {
    errs.push(`${path}: must be object`);
    return errs;
  }
  if (typeof deck.deckId !== 'string') errs.push(`${path}.deckId: required string`);
  if (!LAYOUTS.includes(deck.layout)) errs.push(`${path}.layout: must be one of ${LAYOUTS.join(',')}`);
  if (!Array.isArray(deck.slides)) errs.push(`${path}.slides: required array`);
  else deck.slides.forEach((s, i) => validateSlide(s, errs, `${path}.slides[${i}]`));
  return errs;
}

// JSON-Patch op shape used by operations.js.
export function validatePatch(patch, errs = [], path = 'patch') {
  if (!patch || typeof patch !== 'object') {
    errs.push(`${path}: must be object`);
    return errs;
  }
  if (!['add', 'remove', 'replace', 'move', 'copy', 'test'].includes(patch.op)) {
    errs.push(`${path}.op: invalid`);
  }
  if (typeof patch.path !== 'string') errs.push(`${path}.path: required string`);
  return errs;
}
