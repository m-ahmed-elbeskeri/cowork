// Resolver semantics: explicit override > union(defaults), with fall-back to
// the default `code` type when a workspace has unknown / missing types. These
// tests are the load-bearing contract for every UI gate that asks "is feature
// X visible for this project?"

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  workspaceTypes,
  isFeatureEnabled,
  startersForWorkspace,
  welcomeCopyForWorkspace,
  accentForWorkspace,
  bodyFeatureClasses,
  activeProjectTypeId
} from '../renderer/lib/project-types.js';
import {
  FEATURE_KEYS,
  PROJECT_TYPES_BY_ID
} from '../renderer/state/constants.js';

// ─── workspaceTypes ──────────────────────────────────────────────────────────

test('workspaceTypes defaults to [code] for missing/empty input', () => {
  assert.deepEqual(workspaceTypes(undefined), ['code']);
  assert.deepEqual(workspaceTypes(null), ['code']);
  assert.deepEqual(workspaceTypes({}), ['code']);
  assert.deepEqual(workspaceTypes({ projectTypes: [] }), ['code']);
  assert.deepEqual(workspaceTypes({ projectTypes: ['banana'] }), ['code']);
});

test('workspaceTypes filters unknown ids and dedupes preserving order', () => {
  assert.deepEqual(
    workspaceTypes({ projectTypes: ['research', 'banana', 'research', 'writing'] }),
    ['research', 'writing']
  );
});

// ─── isFeatureEnabled — union over selected types ────────────────────────────

test('isFeatureEnabled: code project enables every gateable feature', () => {
  const ws = { projectTypes: ['code'] };
  for (const key of FEATURE_KEYS) {
    assert.equal(isFeatureEnabled(ws, key), true, `code.${key} must be on`);
  }
});

test('isFeatureEnabled: research project disables git/review/devScripts/minimap', () => {
  const ws = { projectTypes: ['research'] };
  assert.equal(isFeatureEnabled(ws, 'git'), false);
  assert.equal(isFeatureEnabled(ws, 'review'), false);
  assert.equal(isFeatureEnabled(ws, 'devScripts'), false);
  assert.equal(isFeatureEnabled(ws, 'minimap'), false);
  // research keeps artifacts + starters on
  assert.equal(isFeatureEnabled(ws, 'artifacts'), true);
  assert.equal(isFeatureEnabled(ws, 'starters'), true);
});

test('isFeatureEnabled: union — research + code → git on (code adds it)', () => {
  const ws = { projectTypes: ['research', 'code'] };
  assert.equal(isFeatureEnabled(ws, 'git'), true);
  assert.equal(isFeatureEnabled(ws, 'review'), true);
  assert.equal(isFeatureEnabled(ws, 'artifacts'), true);
});

test('isFeatureEnabled: union order does not affect result', () => {
  const a = { projectTypes: ['research', 'code'] };
  const b = { projectTypes: ['code', 'research'] };
  for (const key of FEATURE_KEYS) {
    assert.equal(isFeatureEnabled(a, key), isFeatureEnabled(b, key), `parity for ${key}`);
  }
});

test('isFeatureEnabled: returns false for unknown feature key', () => {
  const ws = { projectTypes: ['code'] };
  assert.equal(isFeatureEnabled(ws, 'fakeFeature'), false);
});

// ─── isFeatureEnabled — explicit overrides win ───────────────────────────────

test('isFeatureEnabled: explicit override beats type default both ways', () => {
  // research turns git off by default — override forces it on
  assert.equal(
    isFeatureEnabled({ projectTypes: ['research'], featureOverrides: { git: true } }, 'git'),
    true
  );
  // code turns artifacts on by default — override forces it off
  assert.equal(
    isFeatureEnabled({ projectTypes: ['code'], featureOverrides: { artifacts: false } }, 'artifacts'),
    false
  );
});

test('isFeatureEnabled: null/undefined override falls through to type default', () => {
  const ws = { projectTypes: ['code'], featureOverrides: { git: null, artifacts: undefined } };
  assert.equal(isFeatureEnabled(ws, 'git'), true, 'null override should not flip git off');
  assert.equal(isFeatureEnabled(ws, 'artifacts'), true);
});

test('isFeatureEnabled: missing override key falls through', () => {
  const ws = { projectTypes: ['research'], featureOverrides: { artifacts: false } };
  assert.equal(isFeatureEnabled(ws, 'git'), false, 'no git override → research default off');
});

// ─── accentForWorkspace ──────────────────────────────────────────────────────

test('accentForWorkspace: first selected type wins', () => {
  assert.equal(accentForWorkspace({ projectTypes: ['research'] }), PROJECT_TYPES_BY_ID.research.accent);
  assert.equal(accentForWorkspace({ projectTypes: ['research', 'code'] }), PROJECT_TYPES_BY_ID.research.accent);
  assert.equal(accentForWorkspace({ projectTypes: ['code', 'research'] }), PROJECT_TYPES_BY_ID.code.accent);
});

test('accentForWorkspace: missing/unknown falls back to code accent', () => {
  assert.equal(accentForWorkspace(null), PROJECT_TYPES_BY_ID.code.accent);
  assert.equal(accentForWorkspace({ projectTypes: ['banana'] }), PROJECT_TYPES_BY_ID.code.accent);
});

// ─── welcomeCopyForWorkspace ─────────────────────────────────────────────────

test('welcomeCopyForWorkspace: first selected type wins, returns a fresh object', () => {
  const copy = welcomeCopyForWorkspace({ projectTypes: ['writing'] });
  assert.equal(copy.headline, PROJECT_TYPES_BY_ID.writing.welcome.headline);
  assert.equal(copy.sub, PROJECT_TYPES_BY_ID.writing.welcome.sub);
  // Caller may not safely mutate the registry through this return value.
  copy.headline = 'mutated';
  assert.notEqual(PROJECT_TYPES_BY_ID.writing.welcome.headline, 'mutated');
});

// ─── startersForWorkspace ────────────────────────────────────────────────────

test('startersForWorkspace: returns the selected type starters in order', () => {
  const got = startersForWorkspace({ projectTypes: ['code'] });
  const expected = PROJECT_TYPES_BY_ID.code.starters;
  assert.deepEqual(got.map((s) => s.label), expected.map((s) => s.label));
});

test('startersForWorkspace: unions across selected types and dedupes by prompt', () => {
  // Research now ships zero starters by design (its welcome-tools row in
  // the hero-card carries the editor entry points instead), so a
  // research+writing union just surfaces the writing starters. The
  // contract under test is still "no duplicates, cap at 6, contributes
  // from every type that has starters" — we just substitute a type with
  // a non-empty list (`code`) for the existence assertion below.
  const got = startersForWorkspace({ projectTypes: ['code', 'writing'] });
  const prompts = got.map((s) => s.prompt);
  // No duplicate prompt slipped through.
  assert.equal(new Set(prompts).size, prompts.length);
  // Cap at 6.
  assert.ok(got.length <= 6, `starter list capped at 6, got ${got.length}`);
  // Includes at least one starter from each type.
  const codePrompts    = new Set(PROJECT_TYPES_BY_ID.code.starters.map((s) => s.prompt));
  const writingPrompts = new Set(PROJECT_TYPES_BY_ID.writing.starters.map((s) => s.prompt));
  assert.ok(prompts.some((p) => codePrompts.has(p)),    'expected ≥1 code starter');
  assert.ok(prompts.some((p) => writingPrompts.has(p)), 'expected ≥1 writing starter');
});

test('startersForWorkspace: research alone returns an empty list', () => {
  // Sanity check on the new "research has no starters" contract: the
  // welcome-tools row carries the affordances, so the resolver returns
  // [] and the welcome view collapses the starter grid.
  assert.deepEqual(startersForWorkspace({ projectTypes: ['research'] }), []);
});

test('startersForWorkspace: starters override off → empty list', () => {
  const ws = { projectTypes: ['code'], featureOverrides: { starters: false } };
  assert.deepEqual(startersForWorkspace(ws), []);
});

test('startersForWorkspace: caps at 6 even when many types are selected', () => {
  const ws = { projectTypes: ['code', 'research', 'writing', 'presentation'] };
  const got = startersForWorkspace(ws);
  assert.equal(got.length, 6);
  // Still no duplicate prompts.
  const prompts = got.map((s) => s.prompt);
  assert.equal(new Set(prompts).size, prompts.length);
});

// ─── bodyFeatureClasses ──────────────────────────────────────────────────────

test('bodyFeatureClasses: emits exactly one feat-on/off-X per FEATURE_KEY', () => {
  const ws = { projectTypes: ['code'] };
  const classes = bodyFeatureClasses(ws);
  assert.equal(classes.length, FEATURE_KEYS.length);
  for (const key of FEATURE_KEYS) {
    const onCls = `feat-on-${key}`;
    const offCls = `feat-off-${key}`;
    const hasOn = classes.includes(onCls);
    const hasOff = classes.includes(offCls);
    assert.equal(hasOn || hasOff, true, `missing class for ${key}`);
    assert.notEqual(hasOn && hasOff, true, `${key} cannot be both on and off`);
  }
});

test('bodyFeatureClasses: code project marks every feature on', () => {
  const classes = bodyFeatureClasses({ projectTypes: ['code'] });
  for (const key of FEATURE_KEYS) {
    assert.ok(classes.includes(`feat-on-${key}`), `code should enable ${key}`);
  }
});

test('bodyFeatureClasses: research project marks git/review/devScripts/minimap off', () => {
  const classes = bodyFeatureClasses({ projectTypes: ['research'] });
  for (const key of ['git', 'review', 'devScripts', 'minimap']) {
    assert.ok(classes.includes(`feat-off-${key}`), `research should disable ${key}`);
  }
  for (const key of ['artifacts', 'starters']) {
    assert.ok(classes.includes(`feat-on-${key}`), `research should keep ${key}`);
  }
});

test('bodyFeatureClasses: explicit override flips the class', () => {
  const ws = { projectTypes: ['research'], featureOverrides: { git: true } };
  const classes = bodyFeatureClasses(ws);
  assert.ok(classes.includes('feat-on-git'), 'git override should win');
  assert.ok(!classes.includes('feat-off-git'));
});

// ─── activeProjectTypeId ─────────────────────────────────────────────────────

test('activeProjectTypeId: first selected wins; falls back to code', () => {
  assert.equal(activeProjectTypeId({ projectTypes: ['writing', 'research'] }), 'writing');
  assert.equal(activeProjectTypeId(null), 'code');
  assert.equal(activeProjectTypeId({ projectTypes: ['banana'] }), 'code');
});
