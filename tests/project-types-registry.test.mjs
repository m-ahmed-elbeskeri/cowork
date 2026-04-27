// Sanity checks on the PROJECT_TYPES registry. Every entry must have the
// fields the resolver, modal builder, and welcome view expect — these tests
// catch a typo or a missing default before it surfaces as a runtime
// "undefined.starters" deep in a feature.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT_TYPES,
  PROJECT_TYPES_BY_ID,
  PROJECT_TYPE_IDS,
  DEFAULT_PROJECT_TYPES,
  FEATURE_KEYS
} from '../renderer/state/constants.js';

test('PROJECT_TYPES has the four expected entries in stable order', () => {
  assert.deepEqual(
    PROJECT_TYPES.map((type) => type.id),
    ['code', 'research', 'writing', 'presentation']
  );
});

test('DEFAULT_PROJECT_TYPES references a valid type', () => {
  for (const id of DEFAULT_PROJECT_TYPES) {
    assert.ok(PROJECT_TYPE_IDS.has(id), `default type "${id}" must exist in PROJECT_TYPES`);
  }
});

test('PROJECT_TYPES_BY_ID covers every entry', () => {
  for (const type of PROJECT_TYPES) {
    assert.equal(PROJECT_TYPES_BY_ID[type.id], type, `lookup for ${type.id} must return the same object`);
  }
});

test('FEATURE_KEYS lists exactly the gateable features', () => {
  assert.deepEqual(
    [...FEATURE_KEYS].sort(),
    ['artifacts', 'browser', 'devScripts', 'git', 'minimap', 'presentations', 'review', 'starters', 'terminal']
  );
});

test('every type has a 7-char hex accent', () => {
  for (const type of PROJECT_TYPES) {
    assert.match(type.accent, /^#[0-9a-fA-F]{6}$/, `${type.id} accent must be #RRGGBB`);
  }
});

test('every type has a non-empty name + tagline', () => {
  for (const type of PROJECT_TYPES) {
    assert.ok(type.name && typeof type.name === 'string', `${type.id} name`);
    assert.ok(type.tagline && typeof type.tagline === 'string', `${type.id} tagline`);
  }
});

test('every type has a welcome { headline, sub }', () => {
  for (const type of PROJECT_TYPES) {
    assert.ok(type.welcome?.headline, `${type.id} welcome.headline`);
    assert.ok(type.welcome?.sub, `${type.id} welcome.sub`);
  }
});

test('every type defaults map covers every FEATURE_KEY', () => {
  for (const type of PROJECT_TYPES) {
    for (const key of FEATURE_KEYS) {
      assert.equal(
        typeof type.defaults?.[key],
        'boolean',
        `${type.id}.defaults.${key} must be a boolean`
      );
    }
  }
});

test('code type enables every feature by default (preserves current behaviour)', () => {
  const code = PROJECT_TYPES_BY_ID.code;
  for (const key of FEATURE_KEYS) {
    assert.equal(code.defaults[key], true, `code.defaults.${key} must be true`);
  }
});

test('every type has a starters array; non-research types ship ≥3 prompts', () => {
  // Research mode is the one intentional zero-starter type — its hero-card
  // surfaces the Presentation / Document editor entry points through the
  // welcome-tools row instead. Every other type still owes ≥3 prompts so
  // its welcome view doesn't render an empty grid.
  for (const type of PROJECT_TYPES) {
    assert.ok(Array.isArray(type.starters), `${type.id} starters must be an array`);
    if (type.id !== 'research') {
      assert.ok(type.starters.length >= 3, `${type.id} needs ≥3 starters, got ${type.starters.length}`);
    }
    for (const starter of type.starters) {
      assert.ok(starter.label && typeof starter.label === 'string', `${type.id} starter missing label`);
      assert.ok(starter.prompt && typeof starter.prompt === 'string', `${type.id} starter missing prompt`);
    }
  }
});

test('non-code types disable git + review + devScripts + minimap by default', () => {
  for (const type of PROJECT_TYPES) {
    if (type.id === 'code') continue;
    assert.equal(type.defaults.git, false, `${type.id}.defaults.git must default off`);
    assert.equal(type.defaults.review, false, `${type.id}.defaults.review must default off`);
    assert.equal(type.defaults.devScripts, false, `${type.id}.defaults.devScripts must default off`);
    assert.equal(type.defaults.minimap, false, `${type.id}.defaults.minimap must default off`);
  }
});
