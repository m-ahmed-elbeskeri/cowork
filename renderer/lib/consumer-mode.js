// Consumer-mode toggle. The single switch that hides every coding-related
// surface in the renderer:
//
//   - Git toolbar (#gitToolbar) + commit / branch / push modals
//   - Workspace board entry button (#workspaceReviewBtn) and the entire
//     kanban / changes / logs / preview / terminal / processes drawer
//   - Embedded terminal panel (xterm) — never mounts when off
//   - Conversation minimap
//   - Dev / setup / cleanup script controls
//   - "Code" chip in the project create / edit modal
//   - Coding starter prompts on the welcome screen (replaced with the
//     research / writing / presentation type's starters)
//   - `/init`, `/review`, `/security-review` typeahead commands
//
// How the switch fans out:
//
//   1. `lib/project-types.js` consults `isConsumerMode()` to short-circuit
//      coding-only `FEATURE_KEYS` (git / review / devScripts / terminal /
//      minimap) to `false`. Existing CSS rules
//      (`body.feat-off-git #gitToolbar`, `body.feat-off-review
//      #workspaceReviewBtn`, etc.) hide the chrome automatically.
//
//   2. The same module remaps `projectTypes: ['code']` → effective `research`
//      for accent, welcome copy, and starter prompts. Workspaces already
//      tagged `code` therefore look natural for non-devs without a data
//      migration.
//
//   3. UI-layer modules (project modal chips, composer typeahead, etc.)
//      filter their lists when `isConsumerMode()` returns `true`.
//
// Tests do not call `setConsumerMode`, so they observe the original
// (developer) behaviour. The renderer's `main.js` enables consumer mode at
// boot from the `CONSUMER_MODE` constant in `state/constants.js` — flip that
// constant to `false` to restore the developer experience exactly as it was.

let _enabled = false;

export function setConsumerMode(value) {
  _enabled = Boolean(value);
}

export function isConsumerMode() {
  return _enabled;
}

// Feature keys that consumer mode forces off, regardless of project type or
// per-workspace override. Mirrors the coding-only entries in `FEATURE_KEYS`
// (`renderer/state/constants.js`). `artifacts`, `starters`, and
// `presentations` stay user-facing and are NOT in this set.
export const CONSUMER_FORCE_OFF_FEATURES = new Set([
  'git',
  'review',
  'devScripts',
  'terminal',
  'minimap'
]);

// Built-in slash commands that don't make sense outside a coding workflow.
// Filtered out of `BUILTIN_COMMANDS` in the composer typeahead when
// consumer mode is active. `/compact` stays — it's about token usage, not
// code. `/local` and `/remote` stay — environment switching is general.
export const CONSUMER_HIDDEN_COMMANDS = new Set([
  '/init',
  '/review',
  '/security-review'
]);

// Project type that consumer mode treats as the new default and as the
// fallback whenever it remaps `code`. Matches an existing entry in
// `PROJECT_TYPES` so all the per-type plumbing (welcome copy, starters,
// accent) "just works".
export const CONSUMER_DEFAULT_TYPE = 'research';

// New-project default for the create modal. Returned as a fresh array so
// callers can mutate without disturbing this module.
export function consumerDefaultProjectTypes() {
  return [CONSUMER_DEFAULT_TYPE];
}

// Map a workspace's `projectTypes` into what the resolver should treat them
// as for accent / welcome copy / starters in consumer mode. Drops the
// hidden `code` entry; if nothing is left, falls back to the consumer
// default. Unchanged when consumer mode is off.
export function remapTypeIdsForConsumer(typeIds) {
  if (!_enabled) return typeIds;
  if (!Array.isArray(typeIds) || typeIds.length === 0) return [CONSUMER_DEFAULT_TYPE];
  const filtered = typeIds.filter((id) => id !== 'code');
  return filtered.length ? filtered : [CONSUMER_DEFAULT_TYPE];
}
