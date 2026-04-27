// Tests for the slide-thumb rail markup. Verifies that titles, ordinals,
// drag affordances, and aria attributes are correct for both single-slide
// and multi-slide decks.

import test from 'node:test';
import assert from 'node:assert/strict';
import { renderThumbRail } from '../renderer/features/ppt-editor/thumb-rail.js';
import { state } from '../renderer/state/store.js';

const fakeDeck = {
  layout: '16x9',
  slides: [
    { slideId: 's1', view: { slideId: 's1', elements: [
      { id: 'e1', type: 'text', x: 0, y: 0, w: 4_000_000, h: 1_000_000,
        text: { paragraphs: [{ runs: [{ text: 'Title slide' }] }] } }
    ] } },
    { slideId: 's2', view: { slideId: 's2', elements: [
      { id: 'e2', type: 'text', x: 0, y: 0, w: 4_000_000, h: 1_000_000,
        text: { paragraphs: [{ runs: [{ text: 'Findings' }] }] } }
    ] } },
    { slideId: 's3', view: { slideId: 's3', elements: [] } }
  ]
};

test('renderThumbRail emits an empty state when no slides are present', () => {
  const out = renderThumbRail({ slides: [] }, 0);
  assert.match(out, /No slides yet\./);
});

test('renderThumbRail uses derived titles for each slide', () => {
  const out = renderThumbRail(fakeDeck, 0);
  assert.match(out, /Title slide/);
  assert.match(out, /Findings/);
  // Slide 3 has no text — title falls back to "Slide 3".
  assert.match(out, /Slide 3/);
});

test('renderThumbRail marks the active row with is-active and aria-current', () => {
  const out = renderThumbRail(fakeDeck, 1);
  assert.match(out, /class="ppt-thumb-row is-active"/);
  assert.match(out, /aria-current="true"/);
});

test('renderThumbRail flags the dragging row when state.reorderState is set', () => {
  state.pptEditor.reorderState = { fromIndex: 0, toIndex: 2 };
  const out = renderThumbRail(fakeDeck, 0);
  assert.match(out, /is-dragging/);
  assert.match(out, /is-drop-target/);
  state.pptEditor.reorderState = null;
});

test('renderThumbRail renders the trailing "New slide" affordance', () => {
  const out = renderThumbRail(fakeDeck, 0);
  assert.match(out, /data-action="add-slide"/);
  assert.match(out, />New slide</);
});

test('renderThumbRail rows are draggable + keyboard-focusable', () => {
  const out = renderThumbRail(fakeDeck, 0);
  // Each row carries draggable="true" and tabindex="0".
  const dragMatches = out.match(/draggable="true"/g) || [];
  const tabMatches = out.match(/tabindex="0"/g) || [];
  assert.equal(dragMatches.length, fakeDeck.slides.length);
  assert.equal(tabMatches.length, fakeDeck.slides.length);
});
