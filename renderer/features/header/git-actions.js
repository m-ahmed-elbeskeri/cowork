// Header git toolbar: primary Commit button + branch picker + overflow ⋯.
//
// Renders into `#gitToolbar` on the right side of the chat header. Three
// states:
//   1. No workspace / standalone chat → toolbar hidden entirely.
//   2. Workspace folder is not a git repo → single "Init repo" button.
//   3. Workspace is a repo → primary Commit + branch picker + overflow.
//
// The primary commit button takes the loud, accent-filled treatment when the
// working tree is dirty (with a count badge), and the disabled-ghost
// treatment when clean. The dropdown menu hosts Push / PR / Diff / New
// branch — secondary actions that don't compete for the user's attention.
//
// State lives in `state.git` and is refreshed via `refreshGitState()`.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { escapeHtml } from '../../lib/format.js';
import { currentWorkspace } from '../../state/helpers.js';
import { parseGitStatusCount, formatChangeBadge } from '../../lib/git-status.js';
import { isFeatureEnabled } from '../../lib/project-types.js';

let menuOutsideClickBound = false;

// Workspaces without a folder (e.g. the system standalone chat bucket) can
// never have git. We also skip the toolbar entirely when no session/workspace
// has been selected yet — the header's still rendering "New chat" then.
//
// Final gate: project-type feature resolver. A research/writing/presentation
// project that doesn't enable `git` (or one that has explicitly overridden
// it off) shouldn't fetch git state at all — belt and suspenders alongside
// the CSS rule that hides the toolbar via the `feat-off-git` body class.
function workspaceIsGitEligible(workspace) {
  if (!workspace) return false;
  if (workspace.id === state.standaloneWorkspaceId) return false;
  if (!(workspace.dataDir || workspace.path)) return false;
  if (!isFeatureEnabled(workspace, 'git')) return false;
  return true;
}

// Map a fetched branches payload onto state.git. Keeps a stable shape even
// when `available: false` so callers don't need to null-check every field.
function applyGitState({ workspaceId, payload, error }) {
  if (error) {
    state.git = {
      ...state.git,
      workspaceId,
      available: false,
      branches: [],
      current: null,
      status: '',
      error,
      loading: false
    };
    return;
  }
  const available = Boolean(payload?.available);
  state.git = {
    ...state.git,
    workspaceId,
    available,
    branches: available ? (payload.branches || []) : [],
    current: available ? (payload.current || null) : null,
    status: available ? (payload.status || '') : '',
    error: available ? null : (payload?.error || null),
    loading: false
  };
}

export async function refreshGitState() {
  const workspace = currentWorkspace();
  if (!workspaceIsGitEligible(workspace)) {
    state.git.workspaceId = null;
    state.git.available = false;
    state.git.menuOpen = false;
    state.git.moreMenuOpen = false;
    renderGitToolbar();
    return;
  }
  const workspaceId = workspace.id;
  state.git.loading = true;
  renderGitToolbar();
  try {
    const payload = await pi.listGitBranches(workspaceId);
    // Workspace may have changed during the await — only apply if still
    // current. Without this guard, fast project-switching causes flicker.
    if (currentWorkspace()?.id !== workspaceId) return;
    applyGitState({ workspaceId, payload });
  } catch (err) {
    if (currentWorkspace()?.id !== workspaceId) return;
    applyGitState({ workspaceId, error: err.message || 'Failed to load git state.' });
  }
  renderGitToolbar();
}

export function renderGitToolbar() {
  const toolbar = dom.gitToolbar;
  if (!toolbar) return;
  const workspace = currentWorkspace();
  const eligible = workspaceIsGitEligible(workspace);

  if (!eligible) {
    toolbar.classList.add('hidden');
    return;
  }
  toolbar.classList.remove('hidden');

  const git = state.git;
  // Loading on first ever fetch — show a skeleton-ish state on the branch
  // button so the toolbar doesn't pop in. Subsequent loads keep the previous
  // state visible and just refresh in place.
  const isInitialLoad = git.loading && !git.workspaceId;

  if (!git.available && !isInitialLoad) {
    toolbar.classList.add('git-toolbar-needs-init');
    toolbar.innerHTML = renderInitState(git);
    return;
  }
  toolbar.classList.remove('git-toolbar-needs-init');

  const counts = parseGitStatusCount(git.status || '');
  const dirty = counts.total > 0;
  const badge = formatChangeBadge(counts.total);
  const commitTitle = dirty
    ? `Commit ${counts.total} change${counts.total === 1 ? '' : 's'}`
    : 'Nothing to commit (working tree is clean)';

  toolbar.innerHTML = `
    <button class="ghost-icon-btn git-action-btn ${dirty ? 'is-dirty' : ''}" id="gitCommitBtn" type="button" title="${commitTitle}" ${dirty ? '' : 'disabled'}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <circle cx="12" cy="12" r="3"/>
        <line x1="3" y1="12" x2="9" y2="12"/>
        <line x1="15" y1="12" x2="21" y2="12"/>
      </svg>
      <span class="git-action-label">Commit</span>
      ${badge ? `<span class="git-action-badge" id="gitDirtyBadge" aria-hidden="true">${escapeHtml(badge)}</span>` : '<span class="git-action-badge hidden" id="gitDirtyBadge" aria-hidden="true"></span>'}
    </button>

    <div class="branch-picker" id="branchPicker">
      <button class="branch-picker-btn" id="branchPickerBtn" type="button" aria-haspopup="menu" aria-expanded="${git.menuOpen ? 'true' : 'false'}" title="Switch branch">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <circle cx="6" cy="5" r="1.6"/>
          <circle cx="6" cy="19" r="1.6"/>
          <circle cx="18" cy="9" r="1.6"/>
          <path d="M6 6.6v10.8"/>
          <path d="M6 13.5c0-3.5 12-1.6 12-5"/>
        </svg>
        <span class="branch-picker-name" id="branchPickerName">${escapeHtml(git.current || '(detached)')}</span>
        ${dirty ? '<span class="branch-picker-dot" aria-label="Uncommitted changes"></span>' : ''}
        <svg class="branch-picker-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <polyline points="6 9 12 15 18 9"/>
        </svg>
      </button>
      ${git.menuOpen ? renderBranchMenu(git) : '<div class="branch-picker-menu hidden" id="branchPickerMenu" role="menu" aria-label="Branches"></div>'}
    </div>

    <button class="ghost-icon-btn git-action-btn git-more-btn" id="gitMoreBtn" type="button" aria-haspopup="menu" aria-expanded="${git.moreMenuOpen ? 'true' : 'false'}" title="More git actions">
      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="12" cy="6" r="1.6"/>
        <circle cx="12" cy="12" r="1.6"/>
        <circle cx="12" cy="18" r="1.6"/>
      </svg>
    </button>
    ${git.moreMenuOpen ? renderMoreMenu() : '<div class="git-more-menu hidden" id="gitMoreMenu" role="menu" aria-label="More git actions"></div>'}
  `;

  positionFloatingMenus();
}

// Anchor the overflow menu under the ⋯ button via JS — the more-menu uses
// position: absolute inside the toolbar; we set top/right manually so the
// menu floats to the correct spot regardless of how many siblings precede
// it. (CSS-only positioning would require a wrapping div per button.)
function positionFloatingMenus() {
  const moreMenu = document.getElementById('gitMoreMenu');
  const moreBtn = document.getElementById('gitMoreBtn');
  if (moreMenu && moreBtn) {
    moreMenu.style.top = `${moreBtn.offsetTop + moreBtn.offsetHeight + 4}px`;
    moreMenu.style.right = '0';
  }
}

function renderInitState(git) {
  const reason = git.error
    ? escapeHtml(git.error)
    : 'Not a git repository.';
  return `
    <button class="ghost-icon-btn git-action-btn git-init-btn" id="gitInitBtn" type="button" title="${reason}" ${git.initializing ? 'disabled' : ''}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
        <line x1="12" y1="5" x2="12" y2="19"/>
        <line x1="5" y1="12" x2="19" y2="12"/>
      </svg>
      <span class="git-action-label">${git.initializing ? 'Initializing…' : 'Init repo'}</span>
    </button>
  `;
}

function renderBranchMenu(git) {
  const local = git.branches.filter((b) => !b.isRemote);
  const remote = git.branches.filter((b) => b.isRemote);
  const items = [];

  if (local.length) {
    items.push('<div class="branch-menu-heading">Local</div>');
    for (const branch of local) {
      items.push(`
        <button type="button" class="branch-menu-item ${branch.current ? 'is-current' : ''}" data-branch-action="checkout" data-branch="${escapeHtml(branch.name)}" ${branch.current ? 'disabled' : ''}>
          <span class="branch-menu-name">${escapeHtml(branch.name)}</span>
          ${branch.current ? '<span class="branch-menu-tag">current</span>' : ''}
        </button>
      `);
    }
  }

  if (remote.length) {
    items.push('<div class="branch-menu-heading">Remote (origin)</div>');
    for (const branch of remote) {
      items.push(`
        <button type="button" class="branch-menu-item is-remote" data-branch-action="checkout" data-branch="${escapeHtml(branch.name)}">
          <span class="branch-menu-name">${escapeHtml(branch.name)}</span>
          <span class="branch-menu-tag">remote</span>
        </button>
      `);
    }
  }

  return `
    <div class="branch-picker-menu" id="branchPickerMenu" role="menu">
      <div class="branch-menu-scroll">
        ${items.length ? items.join('') : '<div class="branch-menu-empty">No branches.</div>'}
      </div>
      <div class="branch-menu-foot">
        <button type="button" class="secondary-btn mini" data-branch-action="open-create">+ New branch…</button>
      </div>
    </div>
  `;
}

function renderMoreMenu() {
  return `
    <div class="git-more-menu" id="gitMoreMenu" role="menu" aria-label="More git actions">
      <button class="git-menu-item" id="gitPushBtn" type="button" role="menuitem">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <path d="M12 5v12"/>
          <polyline points="6 11 12 5 18 11"/>
          <line x1="4" y1="20" x2="20" y2="20"/>
        </svg>
        <span class="git-menu-label">Push</span>
        <span class="git-menu-hint">to origin</span>
      </button>
      <button class="git-menu-item" id="gitPrBtn" type="button" role="menuitem">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <circle cx="6" cy="5" r="1.6"/>
          <circle cx="6" cy="19" r="1.6"/>
          <circle cx="18" cy="19" r="1.6"/>
          <path d="M6 6.6v10.8"/>
          <path d="M18 17.4V8.5"/>
          <polyline points="15 11 18 8 21 11"/>
        </svg>
        <span class="git-menu-label">Pull request</span>
        <span class="git-menu-hint">open draft</span>
      </button>
      <button class="git-menu-item" id="gitDiffToggleBtn" type="button" role="menuitem">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <path d="M10 3 4 9l6 6"/>
          <path d="M14 21l6-6-6-6"/>
        </svg>
        <span class="git-menu-label">Diff panel</span>
        <span class="git-menu-hint">toggle</span>
      </button>
      <div class="git-menu-divider" role="separator"></div>
      <button class="git-menu-item" id="gitNewBranchBtn" type="button" role="menuitem">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19"/>
          <line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
        <span class="git-menu-label">New branch…</span>
      </button>
    </div>
  `;
}

// ─── menu open/close ─────────────────────────────────────────────────────────

export function toggleBranchMenu(force) {
  const next = typeof force === 'boolean' ? force : !state.git.menuOpen;
  state.git.menuOpen = next;
  if (next) state.git.moreMenuOpen = false; // mutually exclusive popovers
  renderGitToolbar();
  bindMenuOutsideClickOnce();
}

export function toggleMoreMenu(force) {
  const next = typeof force === 'boolean' ? force : !state.git.moreMenuOpen;
  state.git.moreMenuOpen = next;
  if (next) state.git.menuOpen = false;
  renderGitToolbar();
  bindMenuOutsideClickOnce();
}

function bindMenuOutsideClickOnce() {
  if (menuOutsideClickBound) return;
  menuOutsideClickBound = true;
  document.addEventListener('click', (event) => {
    if (state.git.menuOpen && !event.target.closest('#branchPicker')) {
      state.git.menuOpen = false;
      renderGitToolbar();
    }
    if (state.git.moreMenuOpen && !event.target.closest('#gitMoreBtn') && !event.target.closest('#gitMoreMenu')) {
      state.git.moreMenuOpen = false;
      renderGitToolbar();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    let dirty = false;
    if (state.git.menuOpen) { state.git.menuOpen = false; dirty = true; }
    if (state.git.moreMenuOpen) { state.git.moreMenuOpen = false; dirty = true; }
    if (dirty) renderGitToolbar();
  });
}

// ─── action handlers (delegated from main.js) ────────────────────────────────

export async function handleGitToolbarClick(event) {
  const initBtn = event.target.closest('#gitInitBtn');
  if (initBtn) {
    await initRepoForActiveWorkspace();
    return;
  }

  const branchBtn = event.target.closest('#branchPickerBtn');
  if (branchBtn) {
    toggleBranchMenu();
    return;
  }

  const moreBtn = event.target.closest('#gitMoreBtn');
  if (moreBtn) {
    toggleMoreMenu();
    return;
  }

  const newBranchBtn = event.target.closest('#gitNewBranchBtn');
  if (newBranchBtn) {
    toggleMoreMenu(false);
    openCreateBranchModal();
    return;
  }

  const menuItem = event.target.closest('[data-branch-action]');
  if (menuItem) {
    const action = menuItem.dataset.branchAction;
    if (action === 'checkout') {
      await checkoutBranchFromMenu(menuItem.dataset.branch);
    } else if (action === 'open-create') {
      toggleBranchMenu(false);
      openCreateBranchModal();
    }
    return;
  }

  if (event.target.closest('#gitCommitBtn')) {
    await openCommitModal();
    return;
  }
  if (event.target.closest('#gitPushBtn')) {
    toggleMoreMenu(false);
    openPushModal({ requireUpstream: false });
    return;
  }
  if (event.target.closest('#gitPrBtn')) {
    toggleMoreMenu(false);
    const { openWorkspaceReview, renderWorkspaceReview } = await import('../workspace-review/workspace-review.js');
    openWorkspaceReview('changes');
    state.review.prDialogOpen = true;
    state.review.prDraft = { title: '', body: '', autoDescribe: true, draft: false };
    renderWorkspaceReview();
    return;
  }
  if (event.target.closest('#gitDiffToggleBtn')) {
    toggleMoreMenu(false);
    const { openWorkspaceReview, closeWorkspaceReview } = await import('../workspace-review/workspace-review.js');
    if (state.review.open && state.review.tab === 'changes') closeWorkspaceReview();
    else openWorkspaceReview('changes');
    return;
  }
}

async function initRepoForActiveWorkspace() {
  const workspace = currentWorkspace();
  if (!workspace) return;
  state.git.initializing = true;
  renderGitToolbar();
  try {
    const result = await pi.initGitRepo(workspace.id);
    showToast(result.initialized ? 'Initialized git repository.' : 'Folder is already inside a git repository.');
    await refreshGitState();
  } catch (err) {
    showToast(err.message || 'Could not initialize repository.', 'error');
    state.git.initializing = false;
    renderGitToolbar();
  }
}

async function checkoutBranchFromMenu(branchName) {
  const workspace = currentWorkspace();
  if (!workspace || !branchName) return;
  state.git.menuOpen = false;
  renderGitToolbar();
  try {
    const result = await pi.checkoutGitBranch(workspace.id, { branch: branchName });
    showToast(`Switched to ${result.branch}${result.created ? ' (tracking remote)' : ''}.`);
    await refreshGitState();
  } catch (err) {
    showToast(err.message || `Could not check out ${branchName}.`, 'error');
  }
}

// ─── commit modal ────────────────────────────────────────────────────────────

export async function openCommitModal() {
  const workspace = currentWorkspace();
  if (!workspace) return;

  // Pull a fresh status snapshot so the file list in the modal isn't stale.
  await refreshGitState();
  const dirty = state.git.status.trim().length > 0;
  if (!dirty) {
    showToast('Nothing to commit — the working tree is clean.');
    return;
  }

  state.commitModal = { open: true, busy: false };
  if (dom.commitMessageInput) dom.commitMessageInput.value = '';
  if (dom.commitAddAllInput) dom.commitAddAllInput.checked = true;
  if (dom.commitModalBranch) dom.commitModalBranch.textContent = state.git.current || '(detached)';
  if (dom.commitFilesList) dom.commitFilesList.textContent = state.git.status || 'No changes detected.';
  if (dom.commitModal) dom.commitModal.classList.remove('hidden');
  setTimeout(() => dom.commitMessageInput?.focus(), 0);
}

export function closeCommitModal() {
  state.commitModal.open = false;
  state.commitModal.busy = false;
  dom.commitModal?.classList.add('hidden');
}

export async function handleCommitSubmit(event) {
  event.preventDefault();
  const workspace = currentWorkspace();
  if (!workspace) return;
  const message = (dom.commitMessageInput?.value || '').trim();
  if (!message) {
    showToast('Commit message is required.', 'error');
    return;
  }
  const addAll = Boolean(dom.commitAddAllInput?.checked);

  state.commitModal.busy = true;
  if (dom.commitSubmitBtn) {
    dom.commitSubmitBtn.disabled = true;
    dom.commitSubmitBtn.textContent = 'Committing…';
  }

  try {
    const result = await pi.commitWorkspace(workspace.id, { message, addAll });
    showToast(`Committed ${result.sha ? result.sha.slice(0, 7) : 'changes'}.`);
    closeCommitModal();
    await refreshGitState();
    // If the diff panel is open, it has stale data — refresh it.
    if (state.review.open) {
      const { refreshWorkspaceReview } = await import('../workspace-review/workspace-review.js');
      await refreshWorkspaceReview();
    }
  } catch (err) {
    showToast(err.message || 'Commit failed.', 'error');
  } finally {
    state.commitModal.busy = false;
    if (dom.commitSubmitBtn) {
      dom.commitSubmitBtn.disabled = false;
      dom.commitSubmitBtn.textContent = 'Commit';
    }
  }
}

// ─── create-branch modal ────────────────────────────────────────────────────

export function openCreateBranchModal() {
  state.branchModal = { open: true, busy: false, base: state.git.current || '' };
  // Populate base select with the local branches we already know about.
  if (dom.branchBaseSelect) {
    const local = state.git.branches.filter((b) => !b.isRemote);
    const options = ['<option value="">(current HEAD)</option>']
      .concat(local.map((b) => `<option value="${escapeHtml(b.name)}"${b.name === state.git.current ? ' selected' : ''}>${escapeHtml(b.name)}</option>`));
    dom.branchBaseSelect.innerHTML = options.join('');
  }
  if (dom.branchNameInput) dom.branchNameInput.value = '';
  if (dom.branchCheckoutInput) dom.branchCheckoutInput.checked = true;
  dom.branchModal?.classList.remove('hidden');
  setTimeout(() => dom.branchNameInput?.focus(), 0);
}

export function closeCreateBranchModal() {
  state.branchModal.open = false;
  state.branchModal.busy = false;
  dom.branchModal?.classList.add('hidden');
}

export async function handleCreateBranchSubmit(event) {
  event.preventDefault();
  const workspace = currentWorkspace();
  if (!workspace) return;
  const name = (dom.branchNameInput?.value || '').trim();
  if (!name) {
    showToast('Branch name is required.', 'error');
    return;
  }
  const base = dom.branchBaseSelect?.value || '';
  const checkout = Boolean(dom.branchCheckoutInput?.checked);

  state.branchModal.busy = true;
  if (dom.branchSubmitBtn) {
    dom.branchSubmitBtn.disabled = true;
    dom.branchSubmitBtn.textContent = 'Creating…';
  }
  try {
    await pi.createGitBranch(workspace.id, { name, base, checkout });
    showToast(checkout ? `Created and switched to ${name}.` : `Created ${name}.`);
    closeCreateBranchModal();
    await refreshGitState();
  } catch (err) {
    showToast(err.message || 'Could not create branch.', 'error');
  } finally {
    state.branchModal.busy = false;
    if (dom.branchSubmitBtn) {
      dom.branchSubmitBtn.disabled = false;
      dom.branchSubmitBtn.textContent = 'Create branch';
    }
  }
}

// ─── push modal ──────────────────────────────────────────────────────────────

export function openPushModal({ requireUpstream = false } = {}) {
  state.pushModal = { open: true, busy: false, requireUpstream };
  if (dom.pushSetUpstreamInput) dom.pushSetUpstreamInput.checked = requireUpstream;
  if (dom.pushForceInput) dom.pushForceInput.checked = false;
  if (dom.pushNoUpstreamNote) {
    dom.pushNoUpstreamNote.classList.toggle('hidden', !requireUpstream);
  }
  if (dom.pushModalSubhead) {
    dom.pushModalSubhead.textContent = requireUpstream
      ? `No upstream set for ${state.git.current || 'this branch'}.`
      : `Push ${state.git.current || 'the current branch'} to origin.`;
  }
  dom.pushModal?.classList.remove('hidden');
}

export function closePushModal() {
  state.pushModal.open = false;
  state.pushModal.busy = false;
  dom.pushModal?.classList.add('hidden');
}

export async function handlePushSubmit(event) {
  event.preventDefault();
  const workspace = currentWorkspace();
  if (!workspace) return;
  const setUpstream = Boolean(dom.pushSetUpstreamInput?.checked);
  const force = Boolean(dom.pushForceInput?.checked);

  state.pushModal.busy = true;
  if (dom.pushSubmitBtn) {
    dom.pushSubmitBtn.disabled = true;
    dom.pushSubmitBtn.textContent = 'Pushing…';
  }
  try {
    const result = await pi.pushWorkspace(workspace.id, { setUpstream, force });
    showToast(result.setUpstream ? `Pushed and set upstream to origin/${result.branch}.` : `Pushed ${result.branch}.`);
    closePushModal();
  } catch (err) {
    if (err.code === 'NO_UPSTREAM') {
      // Re-open the modal in upstream-required mode so the user just clicks
      // Push again with the right toggle on.
      closePushModal();
      openPushModal({ requireUpstream: true });
    } else {
      showToast(err.message || 'Push failed.', 'error');
    }
  } finally {
    state.pushModal.busy = false;
    if (dom.pushSubmitBtn) {
      dom.pushSubmitBtn.disabled = false;
      dom.pushSubmitBtn.textContent = 'Push';
    }
  }
}

// Shared by main.js for keyboard close handlers.
export function gitModalsHaveOpen() {
  return state.commitModal.open || state.branchModal.open || state.pushModal.open;
}

export function closeAllGitModals() {
  if (state.commitModal.open) closeCommitModal();
  if (state.branchModal.open) closeCreateBranchModal();
  if (state.pushModal.open) closePushModal();
  if (state.git.menuOpen || state.git.moreMenuOpen) {
    state.git.menuOpen = false;
    state.git.moreMenuOpen = false;
    renderGitToolbar();
  }
}
