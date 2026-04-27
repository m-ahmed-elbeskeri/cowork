// Consumer-mode toggle: when on, every coding-only surface is hidden in
// the renderer without the existing developer-mode tests breaking.
//
// What's pinned by these tests:
//
//   1. The resolver in `lib/project-types.js` short-circuits the coding
//      feature keys (git / review / devScripts / terminal / minimap) to
//      `false` regardless of the workspace's project type or override.
//
//   2. The same resolver remaps the legacy `code` project type to
//      `research` for accent, welcome copy, and starter prompts — so a
//      workspace with `projectTypes: ['code']` looks natural for non-devs
//      without a data migration.
//
//   3. The modal chip builder in `lib/project-modal-controls.js` drops
//      the `Code` chip from the create / edit project modal.
//
//   4. The same builder drops the rows for the consumer-force-off
//      features so the user can't try (and fail) to enable them.
//
//   5. The typeahead command filter (mirrored here) removes the developer
//      slash commands.
//
//   6. With consumer mode OFF (the default), every existing assertion in
//      `project-types-resolver.test.mjs` still holds — verified by
//      sandwiching each consumer-on test with a setConsumerMode(false)
//      reset and re-asserting one developer-mode invariant.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  setConsumerMode,
  isConsumerMode,
  CONSUMER_FORCE_OFF_FEATURES,
  CONSUMER_HIDDEN_COMMANDS,
  CONSUMER_DEFAULT_TYPE,
  consumerDefaultProjectTypes,
  remapTypeIdsForConsumer
} from '../renderer/lib/consumer-mode.js';
import {
  isFeatureEnabled,
  accentForWorkspace,
  welcomeCopyForWorkspace,
  startersForWorkspace,
  bodyFeatureClasses,
  activeProjectTypeId
} from '../renderer/lib/project-types.js';
import {
  buildProjectTypeChips,
  buildFeatureOverrideControls
} from '../renderer/lib/project-modal-controls.js';
import {
  PROJECT_TYPES_BY_ID,
  FEATURE_KEYS
} from '../renderer/state/constants.js';

// Always reset around each block — otherwise a failure in one test could
// leak consumer mode into the next, masking real regressions.
function withConsumerMode(fn) {
  setConsumerMode(true);
  try { fn(); } finally { setConsumerMode(false); }
}

// ─── setConsumerMode / isConsumerMode round-trip ─────────────────────────────

test('isConsumerMode defaults to false (developer mode)', () => {
  // Sanity: no other test has poisoned the global state at module load.
  assert.equal(isConsumerMode(), false);
});

test('setConsumerMode flips and is reflected by isConsumerMode', () => {
  setConsumerMode(true);
  assert.equal(isConsumerMode(), true);
  setConsumerMode(false);
  assert.equal(isConsumerMode(), false);
});

// ─── isFeatureEnabled gate ───────────────────────────────────────────────────

test('isFeatureEnabled: consumer mode forces every coding feature off', () => {
  withConsumerMode(() => {
    const ws = { projectTypes: ['code'] };  // would otherwise enable everything
    for (const key of CONSUMER_FORCE_OFF_FEATURES) {
      assert.equal(isFeatureEnabled(ws, key), false, `${key} must be off in consumer mode`);
    }
  });
});

test('isFeatureEnabled: consumer mode beats explicit override', () => {
  withConsumerMode(() => {
    const ws = {
      projectTypes: ['research'],
      featureOverrides: { git: true, terminal: true, minimap: true }
    };
    assert.equal(isFeatureEnabled(ws, 'git'), false, 'override cannot reopen git');
    assert.equal(isFeatureEnabled(ws, 'terminal'), false, 'override cannot reopen terminal');
    assert.equal(isFeatureEnabled(ws, 'minimap'), false, 'override cannot reopen minimap');
  });
});

test('isFeatureEnabled: consumer mode keeps user-facing features available', () => {
  withConsumerMode(() => {
    const ws = { projectTypes: ['research'] };
    assert.equal(isFeatureEnabled(ws, 'artifacts'), true, 'artifacts stays on');
    assert.equal(isFeatureEnabled(ws, 'starters'), true, 'starters stays on');
    // presentations is enabled by writing/presentation but not research:
    assert.equal(isFeatureEnabled(ws, 'presentations'), false);
    const writingWs = { projectTypes: ['writing'] };
    assert.equal(isFeatureEnabled(writingWs, 'presentations'), true, 'writing keeps presentations');
  });
});

test('isFeatureEnabled: developer mode (default) preserves the original contract', () => {
  // Mirrors the load-bearing assertion in project-types-resolver.test.mjs —
  // proving consumer mode cleanly toggles without bleeding into dev runs.
  setConsumerMode(false);
  const ws = { projectTypes: ['code'] };
  for (const key of FEATURE_KEYS) {
    assert.equal(isFeatureEnabled(ws, key), true, `dev mode: ${key} must be on for code`);
  }
});

// ─── code → research remap for accent / welcome / starters / activeId ────────

test('accentForWorkspace: consumer mode remaps `code` to research accent', () => {
  withConsumerMode(() => {
    assert.equal(
      accentForWorkspace({ projectTypes: ['code'] }),
      PROJECT_TYPES_BY_ID.research.accent
    );
  });
});

test('accentForWorkspace: consumer mode preserves non-code first-selected type', () => {
  withConsumerMode(() => {
    assert.equal(
      accentForWorkspace({ projectTypes: ['writing', 'code'] }),
      PROJECT_TYPES_BY_ID.writing.accent
    );
  });
});

test('welcomeCopyForWorkspace: consumer mode remaps `code` to research copy', () => {
  withConsumerMode(() => {
    const copy = welcomeCopyForWorkspace({ projectTypes: ['code'] });
    assert.equal(copy.headline, PROJECT_TYPES_BY_ID.research.welcome.headline);
    assert.equal(copy.sub, PROJECT_TYPES_BY_ID.research.welcome.sub);
  });
});

test('welcomeCopyForWorkspace: consumer mode falls back to research for empty/missing', () => {
  withConsumerMode(() => {
    assert.equal(welcomeCopyForWorkspace(undefined).headline, PROJECT_TYPES_BY_ID.research.welcome.headline);
    assert.equal(welcomeCopyForWorkspace({}).headline,        PROJECT_TYPES_BY_ID.research.welcome.headline);
    assert.equal(welcomeCopyForWorkspace({ projectTypes: [] }).headline, PROJECT_TYPES_BY_ID.research.welcome.headline);
  });
});

test('startersForWorkspace: consumer mode swaps coding starters for research starters', () => {
  withConsumerMode(() => {
    // Research mode now ships zero starters by design — the welcome
    // hero-card carries the Presentation / Document editor entry points
    // through `.welcome-tools` instead. The consumer-mode contract under
    // test is "code projectTypes get remapped to research" — and after
    // the remap the resolver should return whatever research returns,
    // which is now an empty list. The important guarantee is that NONE
    // of the developer starters leak through.
    const starters = startersForWorkspace({ projectTypes: ['code'] });
    const researchPrompts = new Set(PROJECT_TYPES_BY_ID.research.starters.map((s) => s.prompt));
    for (const starter of starters) {
      assert.ok(researchPrompts.has(starter.prompt), `unexpected starter prompt: ${starter.prompt}`);
    }
    // None of the developer starters leak through.
    const codePrompts = PROJECT_TYPES_BY_ID.code.starters.map((s) => s.prompt);
    for (const codePrompt of codePrompts) {
      assert.ok(!starters.some((s) => s.prompt === codePrompt), `code starter leaked: ${codePrompt}`);
    }
    // Mirrors the registry contract: research is the one zero-starter type.
    assert.equal(starters.length, PROJECT_TYPES_BY_ID.research.starters.length);
  });
});

test('activeProjectTypeId: consumer mode reports `research` for `code` workspaces', () => {
  withConsumerMode(() => {
    assert.equal(activeProjectTypeId({ projectTypes: ['code'] }), 'research');
    assert.equal(activeProjectTypeId({ projectTypes: ['code', 'writing'] }), 'writing',
      'a co-selected non-code type wins');
    assert.equal(activeProjectTypeId(null), 'research', 'fallback');
  });
});

test('bodyFeatureClasses: consumer mode emits feat-off for every coding feature', () => {
  withConsumerMode(() => {
    const classes = bodyFeatureClasses({ projectTypes: ['code'] });
    for (const key of CONSUMER_FORCE_OFF_FEATURES) {
      assert.ok(classes.includes(`feat-off-${key}`), `missing feat-off-${key}`);
      assert.ok(!classes.includes(`feat-on-${key}`), `must not include feat-on-${key}`);
    }
    // User-facing features stay on (artifacts, starters).
    assert.ok(classes.includes('feat-on-artifacts'));
    assert.ok(classes.includes('feat-on-starters'));
  });
});

// ─── modal chip / override row filter ────────────────────────────────────────

test('buildProjectTypeChips: consumer mode hides the Code chip', () => {
  withConsumerMode(() => {
    const html = buildProjectTypeChips({ selected: [] });
    assert.ok(!html.includes('data-project-type="code"'), 'code chip must be removed');
    // Other chips remain.
    for (const id of ['research', 'writing', 'presentation']) {
      assert.ok(html.includes(`data-project-type="${id}"`), `${id} chip must remain`);
    }
  });
});

test('buildProjectTypeChips: developer mode renders the Code chip (default)', () => {
  setConsumerMode(false);
  const html = buildProjectTypeChips({ selected: ['code'] });
  assert.ok(html.includes('data-project-type="code"'));
});

test('buildFeatureOverrideControls: consumer mode hides force-off feature rows', () => {
  withConsumerMode(() => {
    const html = buildFeatureOverrideControls({ selectedTypes: ['research'], overrides: {} });
    for (const key of CONSUMER_FORCE_OFF_FEATURES) {
      assert.ok(!html.includes(`data-feature-row="${key}"`), `${key} row must be hidden`);
    }
    // User-facing feature rows remain.
    assert.ok(html.includes('data-feature-row="artifacts"'));
    assert.ok(html.includes('data-feature-row="starters"'));
    assert.ok(html.includes('data-feature-row="presentations"'));
  });
});

// ─── typeahead command filter (logical mirror of typeahead.js's rule) ────────

test('CONSUMER_HIDDEN_COMMANDS is exactly the developer-only slash commands', () => {
  assert.deepEqual(
    [...CONSUMER_HIDDEN_COMMANDS].sort(),
    ['/init', '/review', '/security-review']
  );
});

test('typeahead command filter: consumer mode drops developer commands, keeps the rest', () => {
  // Mirror the small filter in features/composer/typeahead.js so we don't
  // need to spin up the whole composer module just to assert the contract.
  const builtins = [
    { cmd: '/compact' },
    { cmd: '/review' },
    { cmd: '/security-review' },
    { cmd: '/init' },
    { cmd: '/local' },
    { cmd: '/remote' }
  ];
  withConsumerMode(() => {
    const visible = builtins.filter((entry) => !CONSUMER_HIDDEN_COMMANDS.has(entry.cmd));
    const cmds = visible.map((entry) => entry.cmd);
    assert.deepEqual(cmds.sort(), ['/compact', '/local', '/remote']);
  });
});

// ─── consumerDefaultProjectTypes / remapTypeIdsForConsumer ───────────────────

test('CONSUMER_DEFAULT_TYPE refers to a real project type', () => {
  assert.ok(PROJECT_TYPES_BY_ID[CONSUMER_DEFAULT_TYPE], 'must be a known type');
  assert.equal(CONSUMER_DEFAULT_TYPE, 'research');
});

test('consumerDefaultProjectTypes returns a fresh array each call', () => {
  const a = consumerDefaultProjectTypes();
  const b = consumerDefaultProjectTypes();
  assert.deepEqual(a, b);
  assert.notEqual(a, b, 'caller must be safe to mutate');
  a.push('code');
  assert.deepEqual(consumerDefaultProjectTypes(), [CONSUMER_DEFAULT_TYPE]);
});

test('remapTypeIdsForConsumer is a no-op when consumer mode is off', () => {
  setConsumerMode(false);
  assert.deepEqual(remapTypeIdsForConsumer(['code']), ['code']);
  assert.deepEqual(remapTypeIdsForConsumer(['code', 'writing']), ['code', 'writing']);
});

test('remapTypeIdsForConsumer drops `code`; falls back to research when nothing visible remains', () => {
  withConsumerMode(() => {
    assert.deepEqual(remapTypeIdsForConsumer(['code']), ['research']);
    assert.deepEqual(remapTypeIdsForConsumer(['code', 'writing']), ['writing']);
    assert.deepEqual(remapTypeIdsForConsumer(['writing', 'code']), ['writing']);
    assert.deepEqual(remapTypeIdsForConsumer([]), ['research']);
    assert.deepEqual(remapTypeIdsForConsumer(undefined), ['research']);
  });
});
