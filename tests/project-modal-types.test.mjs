// Pure tests for the project modal's type-chip + feature-override builders.
// No DOM — the builders return plain HTML strings, and the read-from-container
// helpers are exercised via a tiny shim that mimics querySelector(All).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProjectTypeChips,
  buildFeatureOverrideControls,
  readSelectedTypesFromContainer,
  readOverridesFromContainer,
  diffOverridesForPatch,
  projectTypeOrDefault,
  FEATURE_LABELS
} from '../renderer/lib/project-modal-controls.js';
import { PROJECT_TYPES, FEATURE_KEYS } from '../renderer/state/constants.js';

// ─── chip rendering ──────────────────────────────────────────────────────────

test('buildProjectTypeChips: renders one chip per registry entry, in order', () => {
  const html = buildProjectTypeChips({ selected: [] });
  for (const type of PROJECT_TYPES) {
    assert.ok(html.includes(`data-project-type="${type.id}"`), `missing chip for ${type.id}`);
    assert.ok(html.includes(`>${type.name}<`), `missing chip name "${type.name}"`);
  }
  // Ordering: research must appear after code (registry order is the contract).
  assert.ok(html.indexOf('data-project-type="code"') < html.indexOf('data-project-type="research"'));
});

test('buildProjectTypeChips: selected chips get aria-pressed=true and is-selected', () => {
  const html = buildProjectTypeChips({ selected: ['research'] });
  // research chip should be pressed
  const researchMatch = html.match(/data-project-type="research"[^>]*aria-pressed="true"/);
  assert.ok(researchMatch, 'research chip should have aria-pressed=true');
  // code chip should NOT be pressed
  const codeMatch = html.match(/data-project-type="code"[^>]*aria-pressed="false"/);
  assert.ok(codeMatch, 'code chip should have aria-pressed=false');
  assert.ok(html.includes('class="project-type-chip is-selected"'), 'selected chip needs is-selected class');
});

test('buildProjectTypeChips: every chip carries its accent as a CSS variable', () => {
  const html = buildProjectTypeChips({ selected: [] });
  for (const type of PROJECT_TYPES) {
    assert.ok(
      html.includes(`--chip-accent:${type.accent}`),
      `chip for ${type.id} should expose accent ${type.accent}`
    );
  }
});

test('buildProjectTypeChips: tolerates missing/non-array selected', () => {
  // Should not throw, should not select anything.
  const html = buildProjectTypeChips({});
  assert.ok(!html.includes('aria-pressed="true"'), 'no chip should be pressed by default');
});

// ─── feature override rendering ──────────────────────────────────────────────

test('buildFeatureOverrideControls: renders one row per FEATURE_KEY with three states', () => {
  const html = buildFeatureOverrideControls({ selectedTypes: ['code'], overrides: {} });
  for (const key of FEATURE_KEYS) {
    assert.ok(html.includes(`data-feature-row="${key}"`), `missing row for ${key}`);
    assert.ok(html.includes(`data-feature-override="${key}" data-feature-state="auto"`));
    assert.ok(html.includes(`data-feature-override="${key}" data-feature-state="on"`));
    assert.ok(html.includes(`data-feature-override="${key}" data-feature-state="off"`));
  }
});

test('buildFeatureOverrideControls: Auto label shows the resolver-effective state', () => {
  // code project → every feature is auto-on
  const codeHtml = buildFeatureOverrideControls({ selectedTypes: ['code'], overrides: {} });
  assert.ok(codeHtml.match(/data-feature-override="git" data-feature-state="auto"[^>]*>Auto · on</));

  // research project → git is auto-off
  const researchHtml = buildFeatureOverrideControls({ selectedTypes: ['research'], overrides: {} });
  assert.ok(researchHtml.match(/data-feature-override="git" data-feature-state="auto"[^>]*>Auto · off</));
});

test('buildFeatureOverrideControls: explicit override renders the matching segment as active', () => {
  const html = buildFeatureOverrideControls({
    selectedTypes: ['research'],
    overrides: { git: true, artifacts: false }
  });
  // git override = true → On segment is active
  assert.ok(html.match(/data-feature-override="git" data-feature-state="on"[^>]*aria-pressed="true"/));
  // artifacts override = false → Off segment is active
  assert.ok(html.match(/data-feature-override="artifacts" data-feature-state="off"[^>]*aria-pressed="true"/));
  // No override on review → Auto is active
  assert.ok(html.match(/data-feature-override="review" data-feature-state="auto"[^>]*aria-pressed="true"/));
});

test('FEATURE_LABELS covers every gateable feature with non-empty copy', () => {
  for (const key of FEATURE_KEYS) {
    assert.ok(FEATURE_LABELS[key], `missing label for ${key}`);
    assert.ok(FEATURE_LABELS[key].name, `${key} label needs a name`);
    assert.ok(FEATURE_LABELS[key].hint, `${key} label needs a hint`);
  }
});

// ─── DOM-shim parsers ────────────────────────────────────────────────────────
// Tiny in-process shim: just enough querySelector/querySelectorAll for the
// reader helpers. Avoids pulling jsdom into tests.

class Element {
  constructor(attrs = {}) { this.attrs = { ...attrs }; }
  getAttribute(key) { return key in this.attrs ? this.attrs[key] : null; }
}

class Container {
  constructor(elements) { this.elements = elements; }
  querySelectorAll(selector) {
    return this.elements.filter((el) => matchesSimple(el, selector));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

// Selector grammar we need: `[attr="value"]` segments concatenated. The
// real renderer will use a real browser; this shim only has to satisfy
// the readers' actual queries.
function matchesSimple(element, selector) {
  const matches = selector.matchAll(/\[([\w-]+)(?:="([^"]+)")?\]/g);
  for (const [, attr, value] of matches) {
    const actual = element.getAttribute(attr);
    if (value === undefined) {
      if (actual === null) return false;
    } else {
      if (actual !== value) return false;
    }
  }
  return true;
}

test('readSelectedTypesFromContainer: returns ids of pressed chips in order', () => {
  const container = new Container([
    new Element({ 'data-project-type': 'code', 'aria-pressed': 'false' }),
    new Element({ 'data-project-type': 'research', 'aria-pressed': 'true' }),
    new Element({ 'data-project-type': 'writing', 'aria-pressed': 'true' }),
    new Element({ 'data-project-type': 'presentation', 'aria-pressed': 'false' })
  ]);
  assert.deepEqual(readSelectedTypesFromContainer(container), ['research', 'writing']);
});

test('readSelectedTypesFromContainer: tolerates missing container', () => {
  assert.deepEqual(readSelectedTypesFromContainer(null), []);
  assert.deepEqual(readSelectedTypesFromContainer(undefined), []);
});

test('readOverridesFromContainer: returns sparse map; auto rows are absent', () => {
  const container = new Container([
    // git: pressed=on
    new Element({ 'data-feature-override': 'git', 'data-feature-state': 'auto', 'aria-pressed': 'false' }),
    new Element({ 'data-feature-override': 'git', 'data-feature-state': 'on',   'aria-pressed': 'true' }),
    new Element({ 'data-feature-override': 'git', 'data-feature-state': 'off',  'aria-pressed': 'false' }),
    // review: pressed=off
    new Element({ 'data-feature-override': 'review', 'data-feature-state': 'auto', 'aria-pressed': 'false' }),
    new Element({ 'data-feature-override': 'review', 'data-feature-state': 'on',   'aria-pressed': 'false' }),
    new Element({ 'data-feature-override': 'review', 'data-feature-state': 'off',  'aria-pressed': 'true' }),
    // artifacts: pressed=auto → should NOT appear in the sparse map
    new Element({ 'data-feature-override': 'artifacts', 'data-feature-state': 'auto', 'aria-pressed': 'true' }),
    new Element({ 'data-feature-override': 'artifacts', 'data-feature-state': 'on',   'aria-pressed': 'false' }),
    new Element({ 'data-feature-override': 'artifacts', 'data-feature-state': 'off',  'aria-pressed': 'false' })
  ]);
  assert.deepEqual(readOverridesFromContainer(container), { git: true, review: false });
});

// ─── diffOverridesForPatch ───────────────────────────────────────────────────

test('diffOverridesForPatch: new overrides become explicit booleans', () => {
  const patch = diffOverridesForPatch({}, { git: true, review: false });
  assert.deepEqual(patch, { git: true, review: false });
});

test('diffOverridesForPatch: keys removed from next become explicit nulls (kept keys re-asserted)', () => {
  const patch = diffOverridesForPatch({ git: true, review: false }, { git: true });
  // git is re-asserted (idempotent re-write — see test below for rationale);
  // review is sent as null so the server clears the override.
  assert.deepEqual(patch, { git: true, review: null });
});

test('diffOverridesForPatch: unchanged keys appear (server tolerates idempotent re-write)', () => {
  // The patch always re-asserts present keys — fine for the merge-semantics
  // server, and avoids accidentally dropping a value when the previousOverrides
  // snapshot races against another writer.
  const patch = diffOverridesForPatch({ git: true }, { git: true, artifacts: false });
  assert.deepEqual(patch, { git: true, artifacts: false });
});

test('diffOverridesForPatch: empty → empty produces no patch', () => {
  assert.deepEqual(diffOverridesForPatch({}, {}), {});
});

// ─── projectTypeOrDefault ────────────────────────────────────────────────────

test('projectTypeOrDefault returns the matching entry, falls back to code', () => {
  assert.equal(projectTypeOrDefault('research').id, 'research');
  assert.equal(projectTypeOrDefault('banana').id, 'code');
  assert.equal(projectTypeOrDefault(undefined).id, 'code');
});
