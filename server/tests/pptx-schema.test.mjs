import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateDeck,
  validateSlide,
  validateElement,
  validatePatch,
  emuToPx,
  pxToEmu,
  SLIDE_DIMS,
  ELEMENT_TYPES,
  SHAPE_KINDS,
  CHART_KINDS
} from '../lib/pptx/schema.js';

test('validateElement: text element passes', () => {
  const errs = validateElement({
    id: 'e1', type: 'text', x: 0, y: 0, w: 100, h: 50,
    text: { runs: [{ text: 'hi' }] }
  });
  assert.deepEqual(errs, []);
});

test('validateElement: invalid type rejected', () => {
  const errs = validateElement({ id: 'e1', type: 'bogus', x: 0, y: 0, w: 1, h: 1 });
  assert.ok(errs.some((e) => /type/.test(e)));
});

test('validateElement: missing position rejected', () => {
  const errs = validateElement({ id: 'e1', type: 'text', text: { runs: [] } });
  assert.ok(errs.length >= 4);
});

test('validateElement: shape kind required', () => {
  const errs = validateElement({ id: 'e', type: 'shape', x: 0, y: 0, w: 1, h: 1, shape: { kind: 'invalid' } });
  assert.ok(errs.some((e) => /shape\.kind/.test(e)));
});

test('validateSlide: empty elements array', () => {
  const errs = validateSlide({ slideId: 256, elements: [] });
  assert.deepEqual(errs, []);
});

test('validateDeck: valid', () => {
  const errs = validateDeck({
    deckId: 'abc', layout: '16x9',
    slides: [{ slideId: 256, elements: [] }]
  });
  assert.deepEqual(errs, []);
});

test('validateDeck: invalid layout', () => {
  const errs = validateDeck({ deckId: 'abc', layout: 'square', slides: [] });
  assert.ok(errs.some((e) => /layout/.test(e)));
});

test('validatePatch: invalid op', () => {
  assert.ok(validatePatch({ op: 'banana', path: '/x' }).length > 0);
});

test('emuToPx and pxToEmu round-trip at 96 DPI', () => {
  for (const px of [10, 100, 1024]) {
    assert.equal(emuToPx(pxToEmu(px)), px);
  }
});

test('SLIDE_DIMS has all expected layouts', () => {
  assert.ok(SLIDE_DIMS['16x9']);
  assert.ok(SLIDE_DIMS['4x3']);
});

test('constants list expected element/shape/chart kinds', () => {
  assert.ok(ELEMENT_TYPES.includes('text'));
  assert.ok(SHAPE_KINDS.includes('rect'));
  assert.ok(CHART_KINDS.includes('bar'));
});
