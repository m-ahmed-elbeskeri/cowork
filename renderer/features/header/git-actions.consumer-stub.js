// Consumer-mode stub for git-actions.js. Aliased in by `vite.config.js`
// when CONSUMER_MODE is on, so the real ~600-line module + its DOM/IPC
// surface drop out of the bundle entirely. Every export here is a no-op
// that matches the real module's signature, so existing static imports
// in main.js / header.js still resolve and the call sites need no
// conditional checks.
//
// The git toolbar (#gitToolbar) is hidden by CSS via the `feat-off-git`
// body class set by the resolver in `lib/project-types.js`, so users
// never see — and never click — anything that would invoke these stubs.

export async function refreshGitState() {}
export function renderGitToolbar() {}
export function toggleBranchMenu() {}
export function toggleMoreMenu() {}
export async function handleGitToolbarClick() {}
export async function openCommitModal() {}
export function closeCommitModal() {}
export async function handleCommitSubmit(event) { event?.preventDefault?.(); }
export function openCreateBranchModal() {}
export function closeCreateBranchModal() {}
export async function handleCreateBranchSubmit(event) { event?.preventDefault?.(); }
export function openPushModal() {}
export function closePushModal() {}
export async function handlePushSubmit(event) { event?.preventDefault?.(); }
export function gitModalsHaveOpen() { return false; }
export function closeAllGitModals() {}
