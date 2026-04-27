// End-to-end tests for the new git ops added to PiDriver. They build a real
// temp git repo on disk, configure a no-op user identity, and exercise:
//
//   · createWorktreeForWorkspace — branch + path creation, idempotent re-use
//   · listGitBranches            — local + remote branches, current flag, dirty
//   · checkoutGitBranch          — switching, blocked by uncommitted changes
//   · createGitBranch            — name validation, optional checkout
//   · commitWorkspace            — addAll behaviour, "nothing to commit" guard
//   · initGitRepo                — idempotent on already-initialised dirs
//
// Skipped automatically when `git` is not on PATH (e.g. minimal CI). All temp
// dirs are removed in `after()` even on failure.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { PiDriver } from '../pi-driver.js';

const exec = promisify(execFile);

async function gitAvailable() {
  try { await exec('git', ['--version']); return true; }
  catch { return false; }
}

async function gitInit(cwd) {
  // -b main needs git ≥ 2.28; fall back so older runners still pass.
  try { await exec('git', ['init', '-b', 'main'], { cwd }); }
  catch { await exec('git', ['init'], { cwd }); }
  await exec('git', ['config', 'user.email', 'tests@cowork.local'], { cwd });
  await exec('git', ['config', 'user.name', 'cowork tests'], { cwd });
  await exec('git', ['config', 'commit.gpgsign', 'false'], { cwd });
}

async function commitInitial(cwd) {
  await writeFile(join(cwd, 'README.md'), '# initial\n');
  await exec('git', ['add', '-A'], { cwd });
  await exec('git', ['commit', '-m', 'initial'], { cwd });
}

async function makeDriver({ agentDir, projectsRoot, chatsRoot, worktreesRoot }) {
  const driver = new PiDriver({ agentDir, projectsRoot, chatsRoot });
  // Tests pin worktreesRoot to a tempdir so the user's real ~/.cowork/worktrees
  // is never touched. PiDriver doesn't accept it via constructor (it's homedir-
  // scoped by design), so we override the field directly post-construction.
  driver.worktreesRoot = worktreesRoot;
  return driver;
}

function seedWorkspace(driver, { id, dataDir, path: wsPath }) {
  driver.workspaces.set(id, {
    id,
    path: wsPath || dataDir,
    dataDir,
    title: 'Test',
    linked: true,
    devScript: '',
    setupScript: '',
    cleanupScript: '',
    defaultBranch: '',
    kanbanIssueIds: [],
    notes: '',
    worktree: null,
    createdAt: new Date().toISOString()
  });
}

if (!(await gitAvailable())) {
  test('git ops: skipped (git binary not on PATH)', () => {
    assert.ok(true);
  });
} else {
  test('createWorktreeForWorkspace: creates branch + worktree under worktreesRoot', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const sourceRepo = join(tmp, 'repo');
      const worktreesRoot = join(tmp, 'worktrees');
      await mkdir(sourceRepo, { recursive: true });
      await mkdir(worktreesRoot, { recursive: true });
      await gitInit(sourceRepo);
      await commitInitial(sourceRepo);

      const driver = await makeDriver({
        agentDir: tmp,
        projectsRoot: join(tmp, 'projects'),
        chatsRoot: join(tmp, 'chats'),
        worktreesRoot
      });

      const result = await driver.createWorktreeForWorkspace({
        sourceRepo,
        title: 'Add User Profile Page',
        workspaceId: 'ws-abc'
      });

      assert.equal(result.branch, 'cowork/add-user-profile-page');
      assert.equal(result.createdBranch, true);
      assert.ok(result.worktreePath.startsWith(worktreesRoot));
      assert.ok(existsSync(result.worktreePath), 'worktree dir should exist');

      // The branch must show up in the source repo's local branch list.
      const branches = await exec('git', ['branch', '--list'], { cwd: sourceRepo });
      assert.match(branches.stdout, /cowork\/add-user-profile-page/);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('createWorktreeForWorkspace: refuses if target path already exists', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const sourceRepo = join(tmp, 'repo');
      const worktreesRoot = join(tmp, 'worktrees');
      await mkdir(sourceRepo, { recursive: true });
      await gitInit(sourceRepo);
      await commitInitial(sourceRepo);

      const driver = await makeDriver({
        agentDir: tmp,
        projectsRoot: join(tmp, 'projects'),
        chatsRoot: join(tmp, 'chats'),
        worktreesRoot
      });

      const first = await driver.createWorktreeForWorkspace({
        sourceRepo, title: 'one', workspaceId: 'ws-1'
      });
      assert.ok(existsSync(first.worktreePath));

      // Calling again with the same workspaceId+title should fail because the
      // target dir already exists. The catalog layer would normally not retry.
      await assert.rejects(
        driver.createWorktreeForWorkspace({ sourceRepo, title: 'one', workspaceId: 'ws-1' }),
        /already exists/i
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('createWorktreeForWorkspace: rejects non-git source dir', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const sourceRepo = join(tmp, 'plain');
      await mkdir(sourceRepo, { recursive: true });
      const driver = await makeDriver({
        agentDir: tmp, projectsRoot: tmp, chatsRoot: tmp, worktreesRoot: join(tmp, 'wt')
      });
      await assert.rejects(
        driver.createWorktreeForWorkspace({ sourceRepo, title: 't', workspaceId: 'w' }),
        /not a git repository/i
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('listGitBranches: returns local branches + current + dirty flag', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const repo = join(tmp, 'repo');
      await mkdir(repo, { recursive: true });
      await gitInit(repo);
      await commitInitial(repo);
      await exec('git', ['branch', 'feature/x'], { cwd: repo });
      await writeFile(join(repo, 'dirty.txt'), 'wip');

      const driver = await makeDriver({
        agentDir: tmp, projectsRoot: tmp, chatsRoot: tmp, worktreesRoot: join(tmp, 'wt')
      });
      seedWorkspace(driver, { id: 'w1', dataDir: repo });

      const result = await driver.listGitBranches('w1');
      assert.equal(result.available, true);
      assert.ok(['main', 'master'].includes(result.current));
      const names = result.branches.filter((b) => !b.isRemote).map((b) => b.name);
      assert.ok(names.includes('feature/x'));
      assert.equal(result.dirty, true);
      assert.match(result.status, /dirty\.txt/);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('listGitBranches: available:false when not a git repo', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const driver = await makeDriver({
        agentDir: tmp, projectsRoot: tmp, chatsRoot: tmp, worktreesRoot: join(tmp, 'wt')
      });
      seedWorkspace(driver, { id: 'w1', dataDir: tmp }); // tmp itself, no git
      const result = await driver.listGitBranches('w1');
      assert.equal(result.available, false);
      assert.ok(result.error);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('checkoutGitBranch: switches and refuses with dirty tree', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const repo = join(tmp, 'repo');
      await mkdir(repo, { recursive: true });
      await gitInit(repo);
      await commitInitial(repo);
      await exec('git', ['branch', 'feature/y'], { cwd: repo });

      const driver = await makeDriver({
        agentDir: tmp, projectsRoot: tmp, chatsRoot: tmp, worktreesRoot: join(tmp, 'wt')
      });
      seedWorkspace(driver, { id: 'w1', dataDir: repo });

      const ok = await driver.checkoutGitBranch('w1', { branch: 'feature/y' });
      assert.equal(ok.branch, 'feature/y');

      // Dirty tree → refuse
      await writeFile(join(repo, 'wip.txt'), 'x');
      await assert.rejects(
        driver.checkoutGitBranch('w1', { branch: 'main' }),
        /uncommitted changes/i
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('createGitBranch: validates name and supports optional checkout', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const repo = join(tmp, 'repo');
      await mkdir(repo, { recursive: true });
      await gitInit(repo);
      await commitInitial(repo);

      const driver = await makeDriver({
        agentDir: tmp, projectsRoot: tmp, chatsRoot: tmp, worktreesRoot: join(tmp, 'wt')
      });
      seedWorkspace(driver, { id: 'w1', dataDir: repo });

      // Bad name (contains space) → reject
      await assert.rejects(
        driver.createGitBranch('w1', { name: 'no spaces here' }),
        /letters, digits/i
      );

      const noCheckout = await driver.createGitBranch('w1', { name: 'plain' });
      assert.equal(noCheckout.branch, 'plain');
      assert.equal(noCheckout.checkedOut, false);

      const withCheckout = await driver.createGitBranch('w1', { name: 'feature/co', checkout: true });
      assert.equal(withCheckout.branch, 'feature/co');

      const current = await exec('git', ['branch', '--show-current'], { cwd: repo });
      assert.equal(current.stdout.trim(), 'feature/co');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('commitWorkspace: addAll commits all changes, refuses on clean tree', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const repo = join(tmp, 'repo');
      await mkdir(repo, { recursive: true });
      await gitInit(repo);
      await commitInitial(repo);

      const driver = await makeDriver({
        agentDir: tmp, projectsRoot: tmp, chatsRoot: tmp, worktreesRoot: join(tmp, 'wt')
      });
      seedWorkspace(driver, { id: 'w1', dataDir: repo });

      // Clean tree → refuse
      await assert.rejects(
        driver.commitWorkspace('w1', { message: 'noop', addAll: true }),
        /nothing to commit/i
      );

      // Dirty tree + addAll → succeeds
      await writeFile(join(repo, 'a.txt'), 'one');
      await writeFile(join(repo, 'b.txt'), 'two');
      const result = await driver.commitWorkspace('w1', { message: 'add a + b', addAll: true });
      assert.equal(result.committed, true);
      assert.match(result.sha || '', /^[0-9a-f]{40}$/);

      // Working tree should now be clean.
      const status = await exec('git', ['status', '--short'], { cwd: repo });
      assert.equal(status.stdout.trim(), '');
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('commitWorkspace: addAll:false uses already-staged changes', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const repo = join(tmp, 'repo');
      await mkdir(repo, { recursive: true });
      await gitInit(repo);
      await commitInitial(repo);

      const driver = await makeDriver({
        agentDir: tmp, projectsRoot: tmp, chatsRoot: tmp, worktreesRoot: join(tmp, 'wt')
      });
      seedWorkspace(driver, { id: 'w1', dataDir: repo });

      await writeFile(join(repo, 'a.txt'), 'one');
      await writeFile(join(repo, 'b.txt'), 'two');
      // Only stage a.txt — b.txt should remain unstaged after the commit.
      await exec('git', ['add', 'a.txt'], { cwd: repo });

      const result = await driver.commitWorkspace('w1', { message: 'a only', addAll: false });
      assert.equal(result.committed, true);

      const status = await exec('git', ['status', '--short'], { cwd: repo });
      assert.match(status.stdout, /b\.txt/);   // still untracked
      assert.doesNotMatch(status.stdout, /a\.txt/); // committed
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  test('initGitRepo: initialises plain folder, idempotent on existing repo', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'cowork-git-'));
    try {
      const folder = join(tmp, 'plain');
      await mkdir(folder, { recursive: true });
      const driver = await makeDriver({
        agentDir: tmp, projectsRoot: tmp, chatsRoot: tmp, worktreesRoot: join(tmp, 'wt')
      });
      seedWorkspace(driver, { id: 'w1', dataDir: folder });

      const first = await driver.initGitRepo('w1');
      assert.equal(first.initialized, true);
      assert.ok(existsSync(join(folder, '.git')));

      const second = await driver.initGitRepo('w1');
      assert.equal(second.initialized, false);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
}
