// The Terminal tab in the workspace-review drawer is gated on the project-type
// `terminal` feature. This regression test pins which project types light it
// up by default so that adding a new project type (or changing an existing
// one) doesn't silently flip the gate.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isFeatureEnabled,
  bodyFeatureClasses,
  workspaceTypes
} from '../renderer/lib/project-types.js';
import { FEATURE_KEYS, PROJECT_TYPES_BY_ID } from '../renderer/state/constants.js';

test('terminal is in the feature key registry', () => {
  assert.ok(FEATURE_KEYS.includes('terminal'), 'terminal must be a registered feature key');
});

test('every project type declares an explicit terminal default (no implicit on/off)', () => {
  for (const [id, type] of Object.entries(PROJECT_TYPES_BY_ID)) {
    assert.ok('terminal' in (type.defaults || {}),
      `${id}.defaults must declare a terminal value`);
    assert.equal(typeof type.defaults.terminal, 'boolean',
      `${id}.defaults.terminal must be a boolean`);
  }
});

test('code project enables terminal by default', () => {
  assert.equal(isFeatureEnabled({ projectTypes: ['code'] }, 'terminal'), true);
});

test('non-code project types disable terminal by default', () => {
  for (const id of ['research', 'writing', 'presentation']) {
    assert.equal(
      isFeatureEnabled({ projectTypes: [id] }, 'terminal'),
      false,
      `${id} should NOT enable terminal by default`
    );
  }
});

test('terminal lights up when code is co-selected with another type', () => {
  assert.equal(isFeatureEnabled({ projectTypes: ['research', 'code'] }, 'terminal'), true);
  assert.equal(isFeatureEnabled({ projectTypes: ['writing', 'presentation'] }, 'terminal'), false);
});

test('explicit override beats the union', () => {
  // research project, but user manually turned terminal on
  assert.equal(
    isFeatureEnabled({ projectTypes: ['research'], featureOverrides: { terminal: true } }, 'terminal'),
    true
  );
  // code project, but user turned terminal off
  assert.equal(
    isFeatureEnabled({ projectTypes: ['code'], featureOverrides: { terminal: false } }, 'terminal'),
    false
  );
});

test('bodyFeatureClasses emits feat-on-terminal / feat-off-terminal', () => {
  const codeClasses = bodyFeatureClasses({ projectTypes: ['code'] });
  assert.ok(codeClasses.includes('feat-on-terminal'));
  assert.ok(!codeClasses.includes('feat-off-terminal'));
  const writingClasses = bodyFeatureClasses({ projectTypes: ['writing'] });
  assert.ok(writingClasses.includes('feat-off-terminal'));
  assert.ok(!writingClasses.includes('feat-on-terminal'));
});

test('missing/empty workspace falls back to code defaults (terminal on)', () => {
  assert.equal(isFeatureEnabled(null, 'terminal'), true);
  assert.equal(isFeatureEnabled({}, 'terminal'), true);
  assert.equal(isFeatureEnabled({ projectTypes: [] }, 'terminal'), true);
  assert.deepEqual(workspaceTypes(null), ['code']);
});
