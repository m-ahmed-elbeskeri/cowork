// Pure rename helpers for sidebar items. Kept side-effect-free so tests can
// exercise the validation/normalisation rules without spinning up the DOM.
//
// Three states:
//   - `pristine`  : input matches the original title → no-op, just exit edit
//   - `empty`     : input is whitespace-only         → cancel, restore original
//   - `committed` : trimmed value differs            → caller should persist

export function classifyRename(originalTitle, nextTitle) {
  const original = String(originalTitle ?? '');
  const trimmed = String(nextTitle ?? '').trim();
  if (!trimmed) return { kind: 'empty', value: original };
  if (trimmed === original) return { kind: 'pristine', value: original };
  return { kind: 'committed', value: trimmed };
}

// Pure pin-toggling — returns the next array of pinned IDs, normalised so we
// never store duplicates and ordering is stable (most-recently-pinned first).
export function togglePin(pinnedIds, sessionId) {
  if (!sessionId) return pinnedIds.slice();
  const id = String(sessionId);
  const without = pinnedIds.map(String).filter((entry) => entry !== id);
  if (without.length !== pinnedIds.length) return without;
  return [id, ...without];
}

export function isPinned(pinnedIds, sessionId) {
  if (!sessionId) return false;
  return pinnedIds.map(String).includes(String(sessionId));
}

// Splits a flat sessions list into [pinned, others] preserving the input
// ordering inside each bucket. Pinned IDs are looked up against the
// `pinnedIds` whitelist; ones that no longer have a session fall away
// (so a stale pin from a deleted thread doesn't leak into the UI).
export function splitPinned(sessions, pinnedIds) {
  const pinSet = new Set(pinnedIds.map(String));
  const pinned = [];
  const others = [];
  for (const session of sessions) {
    if (pinSet.has(String(session.sessionId))) pinned.push(session);
    else others.push(session);
  }
  // Sort pinned by their position in pinnedIds (most-recently-pinned first).
  const order = new Map(pinnedIds.map((id, i) => [String(id), i]));
  pinned.sort((a, b) => (order.get(String(a.sessionId)) ?? 0) - (order.get(String(b.sessionId)) ?? 0));
  return { pinned, others };
}

// Pure menu-shape builders. The dispatcher in thread-actions.js owns the
// matching action handlers; keeping the shape generation here lets tests
// assert the menu contract without touching state/store.js (which can't be
// imported outside a browser due to its localStorage reads).
export function threadMenuItems({ sessionId, pinnedIds = [] } = {}) {
  const pinned = (pinnedIds || []).map(String).includes(String(sessionId));
  return [
    { id: 'rename', label: 'Rename thread' },
    { id: 'duplicate', label: 'Duplicate thread' },
    { id: pinned ? 'unpin' : 'pin', label: pinned ? 'Unpin from top' : 'Pin to top' },
    { separator: true },
    { id: 'copy-path', label: 'Copy path' },
    { id: 'copy-id', label: 'Copy thread ID' },
    { separator: true },
    { id: 'archive', label: 'Archive', destructive: true }
  ];
}

export function projectMenuItems({ workspaceId, standaloneWorkspaceId } = {}) {
  const isStandalone = workspaceId === standaloneWorkspaceId;
  return [
    { id: 'rename', label: 'Rename project', disabled: isStandalone },
    { id: 'project-settings', label: 'Project settings…', disabled: isStandalone },
    { id: 'new-thread', label: 'New thread in project' },
    { separator: true },
    { id: 'copy-path', label: 'Copy path' },
    { id: 'open-folder', label: 'Open folder' },
    { separator: true },
    { id: 'remove', label: 'Remove project', destructive: true, disabled: isStandalone }
  ];
}
