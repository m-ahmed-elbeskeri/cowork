import test from 'node:test';
import assert from 'node:assert/strict';
import { parseGitStatusCount, formatChangeCount, formatChangeBadge } from '../renderer/lib/git-status.js';

test('parseGitStatusCount: empty/whitespace input → all zeros', () => {
  assert.deepEqual(parseGitStatusCount(''), { total: 0, modified: 0, untracked: 0, conflicted: 0 });
  assert.deepEqual(parseGitStatusCount('   '), { total: 0, modified: 0, untracked: 0, conflicted: 0 });
  assert.deepEqual(parseGitStatusCount(null), { total: 0, modified: 0, untracked: 0, conflicted: 0 });
  assert.deepEqual(parseGitStatusCount(undefined), { total: 0, modified: 0, untracked: 0, conflicted: 0 });
});

test('parseGitStatusCount: a single modified file', () => {
  const status = ' M renderer/index.html';
  const result = parseGitStatusCount(status);
  assert.equal(result.total, 1);
  assert.equal(result.modified, 1);
  assert.equal(result.untracked, 0);
  assert.equal(result.conflicted, 0);
});

test('parseGitStatusCount: untracked vs modified vs staged', () => {
  const status = [
    'M  staged-modified.js',
    ' M unstaged-modified.js',
    'A  staged-add.js',
    '?? brand-new.txt',
    '?? another-new.md'
  ].join('\n');
  const result = parseGitStatusCount(status);
  assert.equal(result.modified, 3);
  assert.equal(result.untracked, 2);
  assert.equal(result.conflicted, 0);
  assert.equal(result.total, 5);
});

test('parseGitStatusCount: rename and copy entries count once each', () => {
  const status = [
    'R  old.js -> new.js',
    'C  src.js -> dup.js'
  ].join('\n');
  const result = parseGitStatusCount(status);
  assert.equal(result.modified, 2);
  assert.equal(result.total, 2);
});

test('parseGitStatusCount: merge conflicts are categorised separately', () => {
  const status = [
    'UU file-a.txt',
    'AA file-b.txt',
    'DD file-c.txt',
    ' M ordinary.txt'
  ].join('\n');
  const result = parseGitStatusCount(status);
  assert.equal(result.conflicted, 3);
  assert.equal(result.modified, 1);
  assert.equal(result.untracked, 0);
  assert.equal(result.total, 4);
});

test('parseGitStatusCount: ignores blank lines and CRLF endings', () => {
  const status = '\r\n M one.js\r\n\r\n?? two.txt\r\n';
  const result = parseGitStatusCount(status);
  assert.equal(result.total, 2);
});

test('formatChangeCount: pluralisation', () => {
  assert.equal(formatChangeCount(0), '');
  assert.equal(formatChangeCount(1), '1 file');
  assert.equal(formatChangeCount(2), '2 files');
  assert.equal(formatChangeCount(42), '42 files');
});

test('formatChangeCount: defensive on non-numeric input', () => {
  assert.equal(formatChangeCount(null), '');
  assert.equal(formatChangeCount(undefined), '');
  assert.equal(formatChangeCount('seven'), '');
  assert.equal(formatChangeCount(-3), '');
});

test('formatChangeBadge: stringifies positive counts, blanks zero/negative', () => {
  assert.equal(formatChangeBadge(0), '');
  assert.equal(formatChangeBadge(1), '1');
  assert.equal(formatChangeBadge(99), '99');
  assert.equal(formatChangeBadge(-1), '');
  assert.equal(formatChangeBadge(NaN), '');
});
