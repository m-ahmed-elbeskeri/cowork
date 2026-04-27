import test from 'node:test';
import assert from 'node:assert/strict';
import { workspaceAggregateStatus } from '../renderer/lib/workspace-status.js';

test('workspaceAggregateStatus: running session dominates', () => {
  const result = workspaceAggregateStatus(
    { id: 'w', title: 'X' },
    [{ status: 'idle' }, { status: 'running' }, { status: 'idle' }]
  );
  assert.equal(result.level, 'running');
  assert.equal(result.label, 'Running');
});

test('workspaceAggregateStatus: isStreaming counts as running', () => {
  const result = workspaceAggregateStatus(
    { id: 'w', title: 'X' },
    [{ status: 'idle', isStreaming: true }]
  );
  assert.equal(result.level, 'running');
});

test('workspaceAggregateStatus: compacting wins over idle', () => {
  const result = workspaceAggregateStatus(
    { id: 'w', title: 'X' },
    [{ status: 'idle' }, { status: 'compacting' }]
  );
  assert.equal(result.level, 'compacting');
});

test('workspaceAggregateStatus: worktree shows an Idle badge', () => {
  const result = workspaceAggregateStatus(
    { id: 'w', title: 'X', worktree: { branch: 'cowork/abc-work' } },
    [{ status: 'idle' }]
  );
  assert.equal(result.level, 'idle');
  assert.equal(result.label, 'Idle');
});

test('workspaceAggregateStatus: plain idle returns blank (no pill)', () => {
  const result = workspaceAggregateStatus(
    { id: 'w', title: 'X' },
    [{ status: 'idle' }]
  );
  assert.equal(result.level, '');
  assert.equal(result.label, '');
});

test('workspaceAggregateStatus: empty sessions list is safe', () => {
  const result = workspaceAggregateStatus({ id: 'w' }, []);
  assert.equal(result.level, '');
});

test('workspaceAggregateStatus: error status surfaces', () => {
  const result = workspaceAggregateStatus({ id: 'w' }, [{ status: 'error' }]);
  assert.equal(result.level, 'error');
  assert.equal(result.label, 'Error');
});
