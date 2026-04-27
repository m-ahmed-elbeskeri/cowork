// Onboarding chips drive first-time UX, so we lock down their content +
// triggers. The renderer reads ONBOARDING when the deck is empty/untouched;
// contextualSuggestions runs in two modes — with state.pptEditor.deck.
//
// Pure-data tests: no DOM, no event bus.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ONBOARDING, contextualSuggestions } from '../renderer/features/ppt-editor/prompt-chips.js';
import { state } from '../renderer/state/store.js';

test('ONBOARDING ships exactly three starter cards with concrete prompts', () => {
  assert.equal(ONBOARDING.length, 3);
  for (const c of ONBOARDING) {
    assert.ok(c.label && c.label.length > 0, 'each card needs a label');
    assert.ok(c.prompt && c.prompt.length > 30, 'prompts must be concrete');
    assert.ok(c.glyph, 'each card needs an icon glyph');
  }
});

test('ONBOARDING covers the expected archetypes', () => {
  const labels = ONBOARDING.map((c) => c.label.toLowerCase());
  // The labels we ship should cover pitch / quarterly / workshop. We don't
  // hard-code the exact strings so future copy edits stay frictionless.
  assert.ok(labels.some((l) => l.includes('pitch')));
  assert.ok(labels.some((l) => l.includes('quarter') || l.includes('review')));
  assert.ok(labels.some((l) => l.includes('workshop') || l.includes('intro')));
});

test('contextualSuggestions returns [] when no deck is loaded', () => {
  state.pptEditor.deck = null;
  assert.deepEqual(contextualSuggestions(), []);
});

test('contextualSuggestions reflects the active slide number', () => {
  state.pptEditor.deck = {
    deckId: 'd', slides: [
      { slideId: 's1', view: { elements: [] } },
      { slideId: 's2', view: { elements: [] } },
      { slideId: 's3', view: { elements: [] } }
    ]
  };
  state.pptEditor.activeSlideIndex = 1;
  const out = contextualSuggestions();
  assert.ok(out.length >= 3);
  // At least one suggestion mentions slide 2 (1-indexed).
  assert.ok(out.some((s) => /slide 2/i.test(s.prompt) || /slide 2/i.test(s.label)));
  state.pptEditor.deck = null;
  state.pptEditor.activeSlideIndex = 0;
});
