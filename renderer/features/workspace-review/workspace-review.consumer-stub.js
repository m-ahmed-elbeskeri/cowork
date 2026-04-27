// Consumer-mode stub for workspace-review.js. Aliased in by
// `vite.config.js` when CONSUMER_MODE is on. Drops the entire workspace
// drawer (~1.2k lines) and its transitive dependencies (diff-view,
// terminal-panel + xterm) out of the bundle.
//
// The Board entry button (#workspaceReviewBtn) is hidden via the
// `feat-off-review` body class set by the resolver in
// `lib/project-types.js`. Palette commands that would open the drawer
// are filtered out by `features/actions/actions.js` (also via the
// resolver gate). So nothing in the running app ever calls these stubs;
// they exist purely so static imports in main.js / actions.js /
// productivity.js still resolve.

export function initWorkspaceReviewPanel() { return null; }
export function activeReviewWorkspace() { return null; }
export function openWorkspaceReview() {}
export function closeWorkspaceReview() {}
export function toggleWorkspaceReview() {}
export async function refreshWorkspaceReview() {}
export function renderWorkspaceReview() {}
