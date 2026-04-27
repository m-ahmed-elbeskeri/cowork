// Menu shape contract for the sidebar right-click context menu. Pure
// builders — `state` is passed in, never read from a global — so these
// tests don't need a DOM or localStorage shim.

import test from 'node:test';
import assert from 'node:assert/strict';
import { threadMenuItems, projectMenuItems } from '../renderer/features/sidebar/rename.js';

// ─── threadMenuItems ─────────────────────────────────────────────────────────

test('threadMenuItems: includes Rename, Duplicate, Pin, Copy path, Copy ID, Archive', () => {
  const items = threadMenuItems({ sessionId: 'a', pinnedIds: [] });
  const ids = items.filter((i) => i.id).map((i) => i.id);
  assert.deepEqual(ids, ['rename', 'duplicate', 'pin', 'copy-path', 'copy-id', 'archive']);
});

test('threadMenuItems: pinned thread shows "Unpin from top"', () => {
  const items = threadMenuItems({ sessionId: 'a', pinnedIds: ['a'] });
  const pinItem = items.find((i) => i.id === 'unpin' || i.id === 'pin');
  assert.equal(pinItem.id, 'unpin');
  assert.equal(pinItem.label, 'Unpin from top');
});

test('threadMenuItems: archive is destructive', () => {
  const items = threadMenuItems({ sessionId: 'a' });
  const archive = items.find((i) => i.id === 'archive');
  assert.equal(archive.destructive, true);
});

test('threadMenuItems: contains separators (visual grouping)', () => {
  const items = threadMenuItems({ sessionId: 'a' });
  const seps = items.filter((i) => i.separator);
  assert.ok(seps.length >= 2, 'expected at least two separators');
});

test('threadMenuItems: tolerates missing pinnedIds', () => {
  const items = threadMenuItems({ sessionId: 'a' });
  assert.ok(items.find((i) => i.id === 'pin'), 'falls back to "Pin to top"');
});

test('threadMenuItems: ID matching coerces both sides to strings', () => {
  const items = threadMenuItems({ sessionId: 1, pinnedIds: ['1'] });
  assert.ok(items.find((i) => i.id === 'unpin'));
});

// ─── projectMenuItems ────────────────────────────────────────────────────────

test('projectMenuItems: includes Rename, Project settings, New thread, Copy path, Open folder, Remove', () => {
  const items = projectMenuItems({ workspaceId: 'p1', standaloneWorkspaceId: 'standalone' });
  const ids = items.filter((i) => i.id).map((i) => i.id);
  assert.deepEqual(ids, ['rename', 'project-settings', 'new-thread', 'copy-path', 'open-folder', 'remove']);
});

test('projectMenuItems: Project settings entry is labelled and reachable', () => {
  const items = projectMenuItems({ workspaceId: 'p1', standaloneWorkspaceId: 'standalone' });
  const entry = items.find((i) => i.id === 'project-settings');
  assert.ok(entry, 'project-settings entry must exist');
  assert.match(entry.label, /Project settings/);
  assert.equal(entry.disabled, false);
});

test('projectMenuItems: standalone workspace cannot rename, edit settings, or remove', () => {
  const items = projectMenuItems({ workspaceId: 'standalone', standaloneWorkspaceId: 'standalone' });
  assert.equal(items.find((i) => i.id === 'rename').disabled, true);
  assert.equal(items.find((i) => i.id === 'project-settings').disabled, true);
  assert.equal(items.find((i) => i.id === 'remove').disabled, true);
});

test('projectMenuItems: real project allows rename, project-settings, and remove', () => {
  const items = projectMenuItems({ workspaceId: 'p1', standaloneWorkspaceId: 'standalone' });
  assert.equal(items.find((i) => i.id === 'rename').disabled, false);
  assert.equal(items.find((i) => i.id === 'project-settings').disabled, false);
  assert.equal(items.find((i) => i.id === 'remove').disabled, false);
});

test('projectMenuItems: remove is destructive', () => {
  const items = projectMenuItems({ workspaceId: 'p1' });
  assert.equal(items.find((i) => i.id === 'remove').destructive, true);
});
