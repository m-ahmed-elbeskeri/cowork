import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMU_PER_INCH,
  EMU_PER_PX,
  SLIDE_DIMS,
  emuToPx,
  pxToEmu,
  getSlideDims,
  findSlide,
  findElement,
  fitScale,
  deriveSlideTitle,
  slideForElement
} from '../renderer/features/ppt-editor/deck-view-model.js';

test('EMU constants', () => {
  assert.equal(EMU_PER_INCH, 914400);
  assert.equal(EMU_PER_PX, 9525);
});

test('emuToPx and pxToEmu round-trip', () => {
  for (const px of [1, 10, 100, 720, 1024]) {
    assert.equal(emuToPx(pxToEmu(px)), px);
  }
});

test('SLIDE_DIMS includes layouts', () => {
  assert.ok(SLIDE_DIMS['16x9']);
  assert.ok(SLIDE_DIMS['4x3']);
  assert.ok(SLIDE_DIMS['16x10']);
  assert.ok(SLIDE_DIMS.wide);
});

test('getSlideDims returns 16x9 for unknown layout', () => {
  assert.equal(getSlideDims('unknown').w, SLIDE_DIMS['16x9'].w);
  assert.equal(getSlideDims('4x3').w, SLIDE_DIMS['4x3'].w);
});

test('fitScale respects target width', () => {
  // 16:9 = 9144000 EMU = 960 px at 96 DPI
  assert.equal(fitScale('16x9', 960), 1);
  assert.ok(fitScale('16x9', 480) < 1);
});

const fakeDeck = {
  deckId: 'd1',
  layout: '16x9',
  slides: [
    { slideId: '256', view: { slideId: '256', elements: [{ id: 'e1', type: 'text', text: { runs: [{ text: 'Hello' }] } }] } },
    { slideId: '257', view: { slideId: '257', elements: [{ id: 'e2', type: 'shape', shape: { kind: 'rect' } }] } }
  ]
};

test('findSlide by id; falls back to first', () => {
  assert.equal(findSlide(fakeDeck, '257').slideId, '257');
  assert.equal(findSlide(fakeDeck, null).slideId, '256');
  assert.equal(findSlide(fakeDeck, '999').slideId, '256');
});

test('findElement by id', () => {
  const view = fakeDeck.slides[0].view;
  assert.equal(findElement(view, 'e1').id, 'e1');
  assert.equal(findElement(view, 'missing'), null);
});

test('deriveSlideTitle finds first text', () => {
  assert.equal(deriveSlideTitle(fakeDeck.slides[0].view), 'Hello');
  assert.equal(deriveSlideTitle(fakeDeck.slides[1].view), '');
});

test('slideForElement walks all slides', () => {
  assert.equal(slideForElement(fakeDeck, 'e2').slideId, '257');
  assert.equal(slideForElement(fakeDeck, 'nope'), null);
});
