// Welcome-view starter prompts: assert that the renderStarterPrompts helper
// emits the right buttons for a given workspace and obeys the starters
// feature override. The renderer is pulled in directly — we avoid loading
// conversation.js (which imports state/store and the DOM) by exercising
// the resolver-derived list through a minimal stand-in renderer that mirrors
// the production HTML shape.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  startersForWorkspace,
  welcomeCopyForWorkspace,
  isFeatureEnabled
} from '../renderer/lib/project-types.js';
import { PROJECT_TYPES_BY_ID } from '../renderer/state/constants.js';

// Minimal collector that mirrors the production renderer's button shape
// (data-starter attribute carrying the prompt). Pulled into this file so
// the test stays a self-contained unit — no jsdom needed.
function collectStarterButtons(workspace) {
  if (!isFeatureEnabled(workspace, 'starters')) return [];
  return startersForWorkspace(workspace).map((s) => ({
    label: s.label,
    hint: s.hint,
    prompt: s.prompt,
    icon: s.icon
  }));
}

test('renderStarterPrompts (logical): code workspace renders all 4 code starters', () => {
  const ws = { projectTypes: ['code'] };
  const buttons = collectStarterButtons(ws);
  const expected = PROJECT_TYPES_BY_ID.code.starters;
  assert.deepEqual(buttons.map((b) => b.label), expected.map((s) => s.label));
  for (const b of buttons) assert.ok(b.prompt && b.label);
});

test('renderStarterPrompts (logical): research workspace renders research starters only', () => {
  // Research mode intentionally ships zero starter prompts — the welcome
  // hero-card surfaces editor entry points (Presentation / Document)
  // through `.welcome-tools` instead. The contract we enforce here is
  // "no foreign starters leak in", not a minimum count: any button that
  // ends up rendered must trace back to research's starters list.
  const ws = { projectTypes: ['research'] };
  const buttons = collectStarterButtons(ws);
  const researchPrompts = new Set(PROJECT_TYPES_BY_ID.research.starters.map((s) => s.prompt));
  for (const b of buttons) {
    assert.ok(researchPrompts.has(b.prompt), `unexpected prompt for research-only project: ${b.prompt}`);
  }
  assert.equal(buttons.length, PROJECT_TYPES_BY_ID.research.starters.length);
});

test('renderStarterPrompts (logical): multi-type project unions starters and caps at 6', () => {
  const ws = { projectTypes: ['research', 'writing'] };
  const buttons = collectStarterButtons(ws);
  assert.ok(buttons.length <= 6);
  const labels = buttons.map((b) => b.label);
  assert.equal(new Set(labels).size, labels.length, 'no duplicate labels');
});

test('renderStarterPrompts (logical): starters override off → empty list', () => {
  const ws = { projectTypes: ['code'], featureOverrides: { starters: false } };
  assert.deepEqual(collectStarterButtons(ws), []);
});

test('welcomeCopyForWorkspace mirrors the active type copy', () => {
  for (const id of ['code', 'research', 'writing', 'presentation']) {
    const copy = welcomeCopyForWorkspace({ projectTypes: [id] });
    assert.equal(copy.headline, PROJECT_TYPES_BY_ID[id].welcome.headline);
    assert.equal(copy.sub, PROJECT_TYPES_BY_ID[id].welcome.sub);
  }
});

test('welcomeCopyForWorkspace returns code copy as ultimate fallback', () => {
  const copy = welcomeCopyForWorkspace(undefined);
  assert.equal(copy.headline, PROJECT_TYPES_BY_ID.code.welcome.headline);
});

// Production renderer integration check: every starter the resolver emits
// must carry a non-empty `prompt` field (the data-starter attribute) so
// the click handler can fire. This catches a regression where someone
// adds a starter without a prompt — the button would be silently dead.
test('every type starter exposes a non-empty prompt for the data-starter attr', () => {
  for (const type of Object.values(PROJECT_TYPES_BY_ID)) {
    for (const starter of type.starters) {
      assert.ok(
        typeof starter.prompt === 'string' && starter.prompt.length > 0,
        `${type.id} starter "${starter.label}" needs a non-empty prompt`
      );
    }
  }
});
