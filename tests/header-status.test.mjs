import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyStatus,
  levelLabel,
  countUserTurns,
  buildStatusLine,
  buildBreadcrumb,
  STATUS_LEVELS
} from '../renderer/lib/header-status.js';

// ─── classifyStatus ──────────────────────────────────────────────────────────

test('classifyStatus: null/undefined session → draft', () => {
  assert.equal(classifyStatus(null), 'draft');
  assert.equal(classifyStatus(undefined), 'draft');
});

test('classifyStatus: isStreaming wins over status string', () => {
  assert.equal(classifyStatus({ status: 'idle', isStreaming: true }), 'running');
});

test('classifyStatus: explicit running', () => {
  assert.equal(classifyStatus({ status: 'running' }), 'running');
});

test('classifyStatus: compacting / error / failed / idle / unknown', () => {
  assert.equal(classifyStatus({ status: 'compacting' }), 'compacting');
  assert.equal(classifyStatus({ status: 'error' }), 'error');
  assert.equal(classifyStatus({ status: 'failed' }), 'error');
  assert.equal(classifyStatus({ status: 'idle' }), 'idle');
  // Unknown statuses degrade to idle rather than throwing — the header
  // should never end up blank because of a server-side state we haven't
  // taught it about yet.
  assert.equal(classifyStatus({ status: 'queued' }), 'idle');
  assert.equal(classifyStatus({}), 'idle');
});

test('STATUS_LEVELS: complete and stable', () => {
  assert.deepEqual(STATUS_LEVELS, ['draft', 'idle', 'running', 'compacting', 'error']);
  for (const level of STATUS_LEVELS) {
    assert.ok(levelLabel(level).length > 0, `levelLabel(${level}) should be non-empty`);
  }
});

// ─── countUserTurns ──────────────────────────────────────────────────────────

test('countUserTurns: filters by role/author/type, case-insensitive', () => {
  const transcript = [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello' },
    { role: 'User', content: 'follow up' },
    { author: 'USER', content: 'another' },
    { type: 'system', content: 'ignored' }
  ];
  assert.equal(countUserTurns(transcript), 3);
});

test('countUserTurns: tolerates non-array inputs', () => {
  assert.equal(countUserTurns(null), 0);
  assert.equal(countUserTurns(undefined), 0);
  assert.equal(countUserTurns({}), 0);
  assert.equal(countUserTurns('user'), 0);
});

// ─── buildStatusLine ─────────────────────────────────────────────────────────

test('buildStatusLine: draft with no transcript → just the level segment', () => {
  const line = buildStatusLine({ session: null });
  assert.equal(line.level, 'draft');
  assert.equal(line.pulse, false);
  assert.equal(line.segments.length, 1);
  assert.deepEqual(line.segments[0], { kind: 'level', value: 'DRAFT' });
});

test('buildStatusLine: running with turns + cost → pulses', () => {
  const session = { status: 'running' };
  const transcript = [{ role: 'user' }, { role: 'assistant' }, { role: 'user' }];
  const stats = { cost: 0.0431 };
  const line = buildStatusLine({ session, transcript, stats });
  assert.equal(line.level, 'running');
  assert.equal(line.pulse, true);
  const kinds = line.segments.map((s) => s.kind);
  assert.deepEqual(kinds, ['level', 'turns', 'cost']);
  assert.equal(line.segments[1].value, '2 turns');
  assert.match(line.segments[2].value, /\$0\.04/);
});

test('buildStatusLine: idle with one turn and recent updatedAt → time segment', () => {
  const now = 1_700_000_000_000;
  const session = { status: 'idle', updatedAt: now - 90_000 }; // 90s ago
  const line = buildStatusLine({
    session,
    transcript: [{ role: 'user' }],
    stats: null,
    now
  });
  assert.equal(line.level, 'idle');
  assert.equal(line.pulse, false);
  const kinds = line.segments.map((s) => s.kind);
  assert.deepEqual(kinds, ['level', 'turns', 'time']);
  assert.equal(line.segments[1].value, '1 turn');
  assert.match(line.segments[2].value, /m ago|just now/);
});

test('buildStatusLine: running suppresses the time segment', () => {
  const session = { status: 'running', updatedAt: Date.now() - 60_000 };
  const line = buildStatusLine({ session, transcript: [{ role: 'user' }] });
  const kinds = line.segments.map((s) => s.kind);
  assert.ok(!kinds.includes('time'));
});

test('buildStatusLine: error surfaces a truncated detail segment', () => {
  const session = { status: 'error' };
  const line = buildStatusLine({
    session,
    errorMessage: 'A'.repeat(200)
  });
  assert.equal(line.level, 'error');
  assert.equal(line.pulse, false);
  const detail = line.segments.find((s) => s.kind === 'detail');
  assert.ok(detail, 'expected a detail segment');
  assert.ok(detail.value.length <= 96, `detail truncated: ${detail.value.length}`);
  assert.ok(detail.value.endsWith('…'));
});

test('buildStatusLine: compacting drops turns/cost and pulses', () => {
  const session = { status: 'compacting' };
  const stats = { cost: 0.5 };
  const line = buildStatusLine({ session, transcript: [{ role: 'user' }, { role: 'user' }], stats });
  assert.equal(line.level, 'compacting');
  assert.equal(line.pulse, true);
  assert.deepEqual(line.segments.map((s) => s.kind), ['level']);
});

test('buildStatusLine: cost is omitted when zero or non-finite', () => {
  const session = { status: 'idle', updatedAt: Date.now() };
  const lineZero = buildStatusLine({ session, stats: { cost: 0 } });
  const lineNaN  = buildStatusLine({ session, stats: { cost: 'nope' } });
  assert.ok(!lineZero.segments.some((s) => s.kind === 'cost'));
  assert.ok(!lineNaN.segments.some((s) => s.kind === 'cost'));
});

// ─── buildBreadcrumb ────────────────────────────────────────────────────────

test('buildBreadcrumb: standalone returns empty', () => {
  assert.deepEqual(buildBreadcrumb({ workspace: null, git: null }),       { kind: 'standalone', items: [] });
  assert.deepEqual(buildBreadcrumb({ workspace: undefined, git: null }),  { kind: 'standalone', items: [] });
  assert.deepEqual(buildBreadcrumb({ workspace: { standalone: true } }),  { kind: 'standalone', items: [] });
});

test('buildBreadcrumb: project without git → only the folder pill', () => {
  const result = buildBreadcrumb({
    workspace: { id: 'w', title: 'Acme', dataDir: '/users/a/code/acme' },
    git: { available: false }
  });
  assert.equal(result.kind, 'project-no-git');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].kind, 'folder');
  assert.equal(result.items[0].label, 'Acme');
});

test('buildBreadcrumb: project with clean git → folder + branch, no changes', () => {
  const result = buildBreadcrumb({
    workspace: { id: 'w', title: 'Acme' },
    git: { available: true, current: 'main', status: '' }
  });
  assert.equal(result.kind, 'project');
  const kinds = result.items.map((i) => i.kind);
  assert.deepEqual(kinds, ['folder', 'branch']);
  const branch = result.items.find((i) => i.kind === 'branch');
  assert.equal(branch.label, 'main');
  assert.equal(branch.dirty, false);
});

test('buildBreadcrumb: dirty status → branch.dirty + changes pill with count', () => {
  const status = ' M one.js\n M two.js\n?? new.txt';
  const result = buildBreadcrumb({
    workspace: { id: 'w', title: 'Acme' },
    git: { available: true, current: 'feat/x', status }
  });
  const branch = result.items.find((i) => i.kind === 'branch');
  const changes = result.items.find((i) => i.kind === 'changes');
  assert.equal(branch.dirty, true);
  assert.ok(changes, 'expected a changes pill');
  assert.equal(changes.count, 3);
  assert.equal(changes.label, '3 files');
});

test('buildBreadcrumb: detached HEAD shows the placeholder label', () => {
  const result = buildBreadcrumb({
    workspace: { id: 'w', title: 'Acme' },
    git: { available: true, current: null, status: '' }
  });
  const branch = result.items.find((i) => i.kind === 'branch');
  assert.equal(branch.label, '(detached)');
});

test('buildBreadcrumb: folder name falls back to last segment of dataDir', () => {
  const result = buildBreadcrumb({
    workspace: { id: 'w', dataDir: '/Users/a/code/acme-frontend' },
    git: { available: false }
  });
  assert.equal(result.items[0].label, 'acme-frontend');
});
