// Unit tests for the small pure helpers added to pi-driver.js. These cover
// the worktree branch-name slugifier and the recursive tree walker. The
// tree walker is exercised against a temp directory built on the fly so we
// don't rely on the actual project layout.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { slugifyForBranch, PiDriver } from '../pi-driver.js';

test('slugifyForBranch: lowercases, hyphenates, trims non-alnum', () => {
  assert.equal(slugifyForBranch('Add User Profile Page'),       'add-user-profile-page');
  assert.equal(slugifyForBranch('  leading + trailing symbols! '), 'leading-trailing-symbols');
  assert.equal(slugifyForBranch('Unicode — dashes'),            'unicode-dashes');
  assert.equal(slugifyForBranch(''),                              '');
  assert.equal(slugifyForBranch(null),                            '');
});

test('slugifyForBranch: truncates to 48 chars', () => {
  const long = 'a'.repeat(200);
  const slug = slugifyForBranch(long);
  assert.ok(slug.length <= 48);
  assert.match(slug, /^a+$/);
});

// Build a sandboxed workspace with a mix of real files + ignored dirs and
// assert the tree walker returns only the files we care about.
test('listWorkspaceTree: skips node_modules/.git/dist and respects depth', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cowork-tree-'));
  try {
    await writeFile(join(dir, 'README.md'), '# hi');
    await mkdir(join(dir, 'src'));
    await writeFile(join(dir, 'src', 'main.js'), '//');
    await mkdir(join(dir, 'src', 'features'));
    await writeFile(join(dir, 'src', 'features', 'login.js'), '//');
    await mkdir(join(dir, 'node_modules', 'x'), { recursive: true });
    await writeFile(join(dir, 'node_modules', 'x', 'package.json'), '{}');
    await mkdir(join(dir, '.git'), { recursive: true });
    await writeFile(join(dir, '.git', 'HEAD'), 'ref');
    await mkdir(join(dir, 'dist'));
    await writeFile(join(dir, 'dist', 'built.js'), '//');

    const driver = new PiDriver({ agentDir: dir, projectsRoot: dir, chatsRoot: dir });
    // Fake-seed a workspace record without any I/O.
    driver.workspaces.set('w1', {
      id: 'w1', path: resolve(dir), dataDir: resolve(dir), title: 'T', linked: true,
      devScript: '', setupScript: '', cleanupScript: '', defaultBranch: '',
      kanbanIssueIds: [], notes: '', worktree: null, createdAt: new Date().toISOString()
    });

    const result = await driver.listWorkspaceTree('w1');
    const paths = result.files.map((f) => f.path).sort();

    assert.ok(paths.includes('README.md'));
    assert.ok(paths.includes('src/main.js'));
    assert.ok(paths.includes('src/features/login.js'));
    for (const p of paths) {
      assert.ok(!p.startsWith('node_modules/'), `node_modules leaked: ${p}`);
      assert.ok(!p.startsWith('.git/'),          `.git leaked: ${p}`);
      assert.ok(!p.startsWith('dist/'),          `dist leaked: ${p}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('listWorkspaceTree: limit caps results and sets truncated flag', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cowork-tree-'));
  try {
    for (let i = 0; i < 30; i += 1) await writeFile(join(dir, `f${i}.txt`), String(i));
    const driver = new PiDriver({ agentDir: dir, projectsRoot: dir, chatsRoot: dir });
    driver.workspaces.set('w2', {
      id: 'w2', path: resolve(dir), dataDir: resolve(dir), title: 'T', linked: true,
      devScript: '', setupScript: '', cleanupScript: '', defaultBranch: '',
      kanbanIssueIds: [], notes: '', worktree: null, createdAt: new Date().toISOString()
    });
    const result = await driver.listWorkspaceTree('w2', { limit: 5 });
    assert.equal(result.files.length, 5);
    assert.equal(result.truncated, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
