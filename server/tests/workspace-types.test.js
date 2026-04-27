// Schema tests for the per-workspace projectTypes + featureOverrides fields.
// Two layers: pure normalisation (fast, deterministic) and an integration
// round-trip through a real PiDriver against a tmp catalog directory.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  PiDriver,
  PROJECT_TYPES,
  FEATURE_KEYS,
  DEFAULT_PROJECT_TYPES,
  normalizeProjectTypes,
  normalizeFeatureOverrides
} from '../pi-driver.js';

// ─── exported constants ──────────────────────────────────────────────────────

test('PROJECT_TYPES is the four-mode set', () => {
  assert.ok(PROJECT_TYPES instanceof Set);
  assert.deepEqual(
    [...PROJECT_TYPES].sort(),
    ['code', 'presentation', 'research', 'writing']
  );
});

test('FEATURE_KEYS covers every gateable feature', () => {
  assert.deepEqual(
    [...FEATURE_KEYS].sort(),
    ['artifacts', 'browser', 'devScripts', 'git', 'minimap', 'review', 'starters']
  );
});

test('DEFAULT_PROJECT_TYPES is [code]', () => {
  assert.deepEqual(DEFAULT_PROJECT_TYPES, ['code']);
});

// ─── normalizeProjectTypes ───────────────────────────────────────────────────

test('normalizeProjectTypes defaults to [code] for missing/non-array input', () => {
  assert.deepEqual(normalizeProjectTypes(undefined), ['code']);
  assert.deepEqual(normalizeProjectTypes(null), ['code']);
  assert.deepEqual(normalizeProjectTypes('research'), ['code']);
  assert.deepEqual(normalizeProjectTypes({}), ['code']);
  assert.deepEqual(normalizeProjectTypes(42), ['code']);
});

test('normalizeProjectTypes filters unknown ids and falls back to default when empty', () => {
  assert.deepEqual(normalizeProjectTypes([]), ['code']);
  assert.deepEqual(normalizeProjectTypes(['nope']), ['code']);
  assert.deepEqual(normalizeProjectTypes(['research', 'banana']), ['research']);
  assert.deepEqual(normalizeProjectTypes([null, 0, true, undefined]), ['code']);
});

test('normalizeProjectTypes dedupes while preserving order (first occurrence wins)', () => {
  assert.deepEqual(normalizeProjectTypes(['writing', 'research', 'writing']), ['writing', 'research']);
  assert.deepEqual(
    normalizeProjectTypes(['code', 'presentation', 'research', 'code']),
    ['code', 'presentation', 'research']
  );
});

test('normalizeProjectTypes accepts every valid type', () => {
  const all = ['code', 'research', 'writing', 'presentation'];
  assert.deepEqual(normalizeProjectTypes(all), all);
});

// ─── normalizeFeatureOverrides ───────────────────────────────────────────────

test('normalizeFeatureOverrides returns {} for missing/non-object input', () => {
  assert.deepEqual(normalizeFeatureOverrides(undefined), {});
  assert.deepEqual(normalizeFeatureOverrides(null), {});
  assert.deepEqual(normalizeFeatureOverrides(42), {});
  assert.deepEqual(normalizeFeatureOverrides('git'), {});
  assert.deepEqual(normalizeFeatureOverrides([]), {});
});

test('normalizeFeatureOverrides keeps only known feature keys', () => {
  const out = normalizeFeatureOverrides({ git: true, fakeFeature: false, review: false });
  assert.deepEqual(out, { git: true, review: false });
});

test('normalizeFeatureOverrides drops null/undefined values (sparse semantics)', () => {
  const out = normalizeFeatureOverrides({ git: true, review: null, artifacts: undefined });
  assert.deepEqual(out, { git: true });
});

test('normalizeFeatureOverrides coerces non-boolean values', () => {
  assert.deepEqual(normalizeFeatureOverrides({ git: 1 }), { git: true });
  assert.deepEqual(normalizeFeatureOverrides({ git: 0 }), { git: false });
  assert.deepEqual(normalizeFeatureOverrides({ git: 'yes' }), { git: true });
  assert.deepEqual(normalizeFeatureOverrides({ git: '' }), { git: false });
});

// ─── normalizeWorkspace integration (via load → save round-trip) ────────────
// Use a real PiDriver against a tmp dir so we exercise the full path.

async function makeDriver() {
  const dir = await mkdtemp(join(tmpdir(), 'cowork-types-'));
  const driver = new PiDriver({
    agentDir: dir,
    catalogPath: join(dir, 'cowork-catalog.json'),
    projectsRoot: join(dir, 'projects'),
    chatsRoot: join(dir, 'chats')
  });
  await mkdir(driver.projectsRoot, { recursive: true });
  await mkdir(driver.chatsRoot, { recursive: true });
  return { driver, dir };
}

test('addWorkspace persists projectTypes + featureOverrides through save/load', async () => {
  const { driver, dir } = await makeDriver();
  const projectFolder = join(dir, 'demo');
  await mkdir(projectFolder, { recursive: true });
  try {
    await driver.initialize();
    const ws = await driver.addWorkspace({
      path: projectFolder,
      title: 'Demo',
      projectTypes: ['research', 'writing'],
      featureOverrides: { git: true, artifacts: false }
    });
    assert.deepEqual(ws.projectTypes, ['research', 'writing']);
    assert.deepEqual(ws.featureOverrides, { git: true, artifacts: false });

    // Reload from disk in a fresh driver to confirm catalog persistence.
    const driver2 = new PiDriver({
      agentDir: driver.agentDir,
      catalogPath: driver.catalogPath,
      projectsRoot: driver.projectsRoot,
      chatsRoot: driver.chatsRoot
    });
    await driver2.loadCatalog();
    const reloaded = driver2.workspaces.get(ws.id);
    assert.ok(reloaded, 'workspace must reload from catalog');
    assert.deepEqual(reloaded.projectTypes, ['research', 'writing']);
    assert.deepEqual(reloaded.featureOverrides, { git: true, artifacts: false });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('addWorkspace defaults missing projectTypes to [code]', async () => {
  const { driver, dir } = await makeDriver();
  const projectFolder = join(dir, 'demo');
  await mkdir(projectFolder, { recursive: true });
  try {
    await driver.initialize();
    const ws = await driver.addWorkspace({ path: projectFolder, title: 'Demo' });
    assert.deepEqual(ws.projectTypes, ['code']);
    assert.deepEqual(ws.featureOverrides, {});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Auto-worktree default: when the renderer (or any caller) omits
// `useWorktree`, addWorkspace probes the folder and turns it on for git
// repos and off for plain folders. This is the new default workflow —
// the worktree checkbox was removed from the project modal.
test('addWorkspace omits useWorktree → plain workspace for non-git folders', async () => {
  const { driver, dir } = await makeDriver();
  const projectFolder = join(dir, 'plain');
  await mkdir(projectFolder, { recursive: true });
  try {
    await driver.initialize();
    const ws = await driver.addWorkspace({ path: projectFolder, title: 'Plain' });
    // Non-git folder ⇒ no worktree was created, dataDir stayed at the path.
    assert.equal(ws.worktree, null, 'plain folder should not produce a worktree record');
    assert.equal(ws.dataDir, ws.path, 'plain folder dataDir should equal path');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('addWorkspace omits useWorktree → auto-creates worktree for git repos', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const exec = promisify(execFile);

  // Skip if git isn't on PATH so we don't fail in stripped CI containers.
  let hasGit = false;
  try { await exec('git', ['--version']); hasGit = true; } catch {}
  if (!hasGit) return;

  const { driver, dir } = await makeDriver();
  const repoFolder = join(dir, 'real-repo');
  await mkdir(repoFolder, { recursive: true });
  try {
    await driver.initialize();
    // Initialise a real repo with one commit so git has something to base from.
    await exec('git', ['init', '-q', '-b', 'main'], { cwd: repoFolder });
    await exec('git', ['config', 'user.email', 'test@example.com'], { cwd: repoFolder });
    await exec('git', ['config', 'user.name', 'Test'], { cwd: repoFolder });
    await exec('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoFolder });

    const ws = await driver.addWorkspace({ path: repoFolder, title: 'Repo' });
    assert.ok(ws.worktree, 'git repo should auto-produce a worktree record');
    assert.equal(ws.worktree.sourceRepo, ws.path);
    assert.match(ws.worktree.branch, /^cowork\//, 'auto branch should be cowork/<slug>');
    assert.notEqual(ws.dataDir, ws.path, 'worktree dataDir should differ from source path');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('addWorkspace honours explicit useWorktree:false even on a git repo', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const exec = promisify(execFile);

  let hasGit = false;
  try { await exec('git', ['--version']); hasGit = true; } catch {}
  if (!hasGit) return;

  const { driver, dir } = await makeDriver();
  const repoFolder = join(dir, 'opt-out');
  await mkdir(repoFolder, { recursive: true });
  try {
    await driver.initialize();
    await exec('git', ['init', '-q'], { cwd: repoFolder });

    const ws = await driver.addWorkspace({
      path: repoFolder,
      title: 'OptOut',
      useWorktree: false
    });
    assert.equal(ws.worktree, null, 'explicit false must skip worktree even on a repo');
    assert.equal(ws.dataDir, ws.path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('updateWorkspace patches projectTypes wholesale and re-normalises', async () => {
  const { driver, dir } = await makeDriver();
  const projectFolder = join(dir, 'demo');
  await mkdir(projectFolder, { recursive: true });
  try {
    await driver.initialize();
    const ws = await driver.addWorkspace({
      path: projectFolder,
      title: 'Demo',
      projectTypes: ['research']
    });

    const patched = await driver.updateWorkspace(ws.id, {
      projectTypes: ['presentation', 'unknown', 'presentation', 'writing']
    });
    assert.deepEqual(patched.projectTypes, ['presentation', 'writing']);

    // Empty array → falls back to ['code']
    const cleared = await driver.updateWorkspace(ws.id, { projectTypes: [] });
    assert.deepEqual(cleared.projectTypes, ['code']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('updateWorkspace merges featureOverrides; null deletes a key', async () => {
  const { driver, dir } = await makeDriver();
  const projectFolder = join(dir, 'demo');
  await mkdir(projectFolder, { recursive: true });
  try {
    await driver.initialize();
    const ws = await driver.addWorkspace({
      path: projectFolder,
      title: 'Demo',
      featureOverrides: { git: false, review: true }
    });

    // Add one key, update one, leave one untouched.
    const patched = await driver.updateWorkspace(ws.id, {
      featureOverrides: { artifacts: false, git: true }
    });
    assert.deepEqual(patched.featureOverrides, { git: true, review: true, artifacts: false });

    // Null clears.
    const reset = await driver.updateWorkspace(ws.id, {
      featureOverrides: { review: null, artifacts: null }
    });
    assert.deepEqual(reset.featureOverrides, { git: true });

    // Unknown keys are silently ignored.
    const unchanged = await driver.updateWorkspace(ws.id, {
      featureOverrides: { fakeFeature: true }
    });
    assert.deepEqual(unchanged.featureOverrides, { git: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('legacy catalog without the new fields loads with defaults', async () => {
  const { driver, dir } = await makeDriver();
  try {
    // Seed the catalog directly with a legacy-shape workspace and reload.
    const { writeFile } = await import('node:fs/promises');
    const projectFolder = join(dir, 'legacy');
    await mkdir(projectFolder, { recursive: true });
    const legacyCatalog = {
      schemaVersion: 2,
      workspaces: [{
        id: 'legacy-1',
        path: resolve(projectFolder),
        dataDir: resolve(projectFolder),
        title: 'Legacy',
        linked: true,
        devScript: '',
        setupScript: '',
        cleanupScript: '',
        defaultBranch: '',
        kanbanIssueIds: [],
        notes: '',
        worktree: null,
        createdAt: new Date().toISOString()
        // ← projectTypes and featureOverrides intentionally absent
      }],
      kanbanColumns: [],
      kanbanIssues: [],
      agentProfiles: []
    };
    await writeFile(driver.catalogPath, JSON.stringify(legacyCatalog), 'utf8');

    await driver.loadCatalog();
    const ws = driver.workspaces.get('legacy-1');
    assert.ok(ws);
    assert.deepEqual(ws.projectTypes, ['code']);
    assert.deepEqual(ws.featureOverrides, {});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
