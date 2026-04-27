import { state, render } from '../../state/store.js';
import { STORAGE_KEYS } from '../../state/constants.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { escapeHtml, formatRelativeTime, formatNumber } from '../../lib/format.js';
import { currentWorkspace, workspaceName } from '../../state/helpers.js';
import { startDraft } from '../session/session.js';
import { renderDiffView } from './diff-view.js';
import { makeComment, sortComments, serializeReviewBatch } from '../../lib/review-batch.js';
import { isFeatureEnabled } from '../../lib/project-types.js';
import { mountTerminalSection, disposeTerminalSection } from '../terminal/terminal-panel.js';

const ALL_REVIEW_TABS = [
  { id: 'kanban',    label: 'Kanban' },
  { id: 'changes',   label: 'Changes' },
  { id: 'logs',      label: 'Logs' },
  { id: 'preview',   label: 'Preview' },
  { id: 'terminal',  label: 'Terminal', requires: 'terminal' },
  { id: 'notes',     label: 'Notes' },
  { id: 'processes', label: 'Processes' },
  { id: 'profiles',  label: 'Profiles' }
];

// Tabs are filtered against the active workspace's project-type features so a
// "research" project doesn't show the Terminal tab. Kanban + Notes always show
// because they predate the gating system; new tabs declare a `requires` key.
function visibleReviewTabs(workspace) {
  return ALL_REVIEW_TABS.filter((tab) => !tab.requires || isFeatureEnabled(workspace, tab.requires));
}

const REVIEW_TABS = ALL_REVIEW_TABS;

const DIFF_OPTIONS_KEY = 'cowork.diffOptions';

let panel = null;
let devPollTimer = null;

export function initWorkspaceReviewPanel() {
  if (panel) return panel;
  panel = document.createElement('aside');
  panel.className = 'workspace-review-panel hidden';
  panel.setAttribute('role', 'complementary');
  panel.setAttribute('aria-label', 'Workspace review');
  panel.innerHTML = `
    <header class="workspace-review-head">
      <div class="workspace-review-title">
        <span class="workspace-review-eyebrow">Workspace</span>
        <h2 data-role="review-title">Board</h2>
      </div>
      <div class="workspace-review-actions">
        <button class="ghost-icon-btn" type="button" data-review-action="refresh" title="Refresh review data" aria-label="Refresh review data">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
        </button>
        <button class="ghost-icon-btn" type="button" data-review-action="close" title="Close" aria-label="Close review panel">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
    </header>
    <nav class="workspace-review-tabs" data-role="review-tabs" aria-label="Workspace review tabs"></nav>
    <section class="workspace-review-body" data-role="review-body"></section>
    <div class="issue-modal-layer hidden" data-role="issue-modal-layer"></div>
    <div class="issue-modal-layer hidden" data-role="rebase-dialog-layer"></div>
    <div class="issue-modal-layer hidden" data-role="pr-dialog-layer"></div>
  `;
  document.body.appendChild(panel);

  panel.addEventListener('click', handlePanelClick);
  panel.addEventListener('submit', handlePanelSubmit);
  panel.addEventListener('change', handlePanelChange);
  panel.addEventListener('input', handlePanelInput);
  return panel;
}

let notesSaveTimer = null;
function handlePanelInput(event) {
  const notesEl = event.target.closest('[data-role="workspace-notes"]');
  if (notesEl) {
    const workspace = activeReviewWorkspace();
    if (!workspace) return;
    const value = notesEl.value;
    if (state.review.snapshot?.workspace) state.review.snapshot.workspace.notes = value;
    clearTimeout(notesSaveTimer);
    notesSaveTimer = setTimeout(async () => {
      try {
        await pi.updateWorkspace(workspace.id, { notes: value });
        state.review.notesSavedAt = new Date().toISOString();
        // Keep the textarea focused — re-render footer only.
        const footer = panel?.querySelector('.review-notes-footer .review-muted:first-child');
        if (footer) footer.textContent = `Saved ${formatRelativeTime(state.review.notesSavedAt)}`;
      } catch (error) {
        showToast(error.message || 'Could not save notes.', 'error');
      }
    }, 600);
  }
}

export function activeReviewWorkspace() {
  return currentWorkspace();
}

export function openWorkspaceReview(tab = 'kanban') {
  initWorkspaceReviewPanel();
  state.review.open = true;
  const candidates = visibleReviewTabs(activeReviewWorkspace());
  state.review.tab = candidates.some((item) => item.id === tab) ? tab : 'kanban';
  state.review.fullscreen = state.review.tab === 'kanban';
  if (!state.review.kanbanScope) state.review.kanbanScope = 'all';
  panel.classList.remove('hidden');
  document.body.classList.add('workspace-review-open');
  renderWorkspaceReview();
  void refreshWorkspaceReview();
}

export function closeWorkspaceReview() {
  state.review.open = false;
  state.review.fullscreen = false;
  panel?.classList.add('hidden');
  document.body.classList.remove('workspace-review-open');
  stopDevPolling();
}

export function toggleWorkspaceReview(tab = state.review.tab || 'kanban') {
  if (state.review.open) closeWorkspaceReview();
  else openWorkspaceReview(tab);
}

export async function refreshWorkspaceReview() {
  const workspace = activeReviewWorkspace();
  if (!workspace) {
    state.review = { ...state.review, loading: false, snapshot: null, error: 'No workspace is selected.' };
    renderWorkspaceReview();
    return;
  }

  state.review.loading = true;
  state.review.error = null;
  state.review.workspaceId = workspace.id;
  renderWorkspaceReview();

  try {
    const snapshot = await pi.getWorkspaceReview(workspace.id);
    if (state.review.kanbanScope === 'all') {
      snapshot.kanban = await pi.listKanban();
    } else if (state.review.kanbanScope === 'unassigned') {
      const all = await pi.listKanban();
      snapshot.kanban = {
        columns: all.columns,
        issues: (all.issues || []).filter((issue) => !issue.workspaceId)
      };
    } else if (state.review.kanbanScope && state.review.kanbanScope !== workspace.id) {
      snapshot.kanban = await pi.listKanban(state.review.kanbanScope);
    }
    if (state.review.workspaceId !== workspace.id) return;
    state.review.snapshot = snapshot;
    state.review.error = null;
    startDevPollingIfNeeded();
  } catch (error) {
    state.review.error = error.message || 'Unable to load workspace review.';
  } finally {
    state.review.loading = false;
    renderWorkspaceReview();
  }
}

export function renderWorkspaceReview() {
  if (!panel || !state.review.open) return;
  const titleEl = panel.querySelector('[data-role="review-title"]');
  const body = panel.querySelector('[data-role="review-body"]');
  const tabs = panel.querySelector('[data-role="review-tabs"]');
  const workspace = activeReviewWorkspace();
  const fullscreen = state.review.fullscreen || state.review.tab === 'kanban';
  panel.classList.toggle('fullscreen', Boolean(fullscreen));

  if (titleEl) titleEl.textContent = workspace?.title || 'Board';
  const visibleTabs = visibleReviewTabs(workspace);
  // If the active tab disappeared (e.g. user changed project type to research
  // while sitting on Terminal), fall back to a known-visible tab so the body
  // doesn't render an empty container.
  if (!visibleTabs.some((item) => item.id === state.review.tab)) {
    state.review.tab = visibleTabs[0]?.id || 'kanban';
  }
  if (tabs) {
    tabs.innerHTML = visibleTabs.map((tab) => `
      <button type="button" class="workspace-review-tab${state.review.tab === tab.id ? ' active' : ''}" data-review-tab="${tab.id}" aria-selected="${state.review.tab === tab.id}">
        ${escapeHtml(tab.label)}
      </button>
    `).join('');
  }

  if (!body) return;
  if (state.review.loading && !state.review.snapshot) {
    body.innerHTML = '<div class="review-empty">Loading workspace data...</div>';
    return;
  }
  if (state.review.error) {
    body.innerHTML = `<div class="review-error">${escapeHtml(state.review.error)}</div>`;
    return;
  }

  const snapshot = state.review.snapshot;
  if (!snapshot) {
    body.innerHTML = '<div class="review-empty">Open a project or chat to inspect the workspace.</div>';
    return;
  }

  if (state.review.tab === 'changes') body.innerHTML = renderChanges(snapshot);
  else if (state.review.tab === 'logs') body.innerHTML = renderLogs(snapshot);
  else if (state.review.tab === 'preview') body.innerHTML = renderPreview(snapshot);
  else if (state.review.tab === 'notes') body.innerHTML = renderNotes(snapshot);
  else if (state.review.tab === 'processes') body.innerHTML = renderProcesses(snapshot);
  else if (state.review.tab === 'profiles') body.innerHTML = renderProfiles(snapshot);
  else if (state.review.tab === 'terminal') {
    // Terminal tab gets a bare host element. The actual xterm instance is
    // mounted asynchronously by terminal-panel — see mountTerminalSection,
    // which caches per-workspace so we don't lose state on re-render.
    body.innerHTML = '<div class="review-terminal-host" data-role="terminal-host"></div>';
    const host = body.querySelector('[data-role="terminal-host"]');
    if (host) {
      void mountTerminalSection(host, workspace).catch((err) => {
        host.innerHTML = `<div class="review-error">${escapeHtml(err.message || 'Could not mount terminal.')}</div>`;
      });
    }
  } else body.innerHTML = renderKanban(snapshot);

  renderIssueModal(snapshot);
  renderRebaseDialog(snapshot);
  renderPrDialog(snapshot);
  // Wire preview browser enhancements if the preview tab is active.
  if (state.review.tab === 'preview') setupPreviewBrowser();
}

// ─── diff options (persisted) ────────────────────────────────────────────────
function loadDiffOptions() {
  try {
    const raw = JSON.parse(localStorage.getItem(DIFF_OPTIONS_KEY) || '{}');
    return {
      mode: raw.mode === 'split' ? 'split' : 'unified',
      wrapLines: Boolean(raw.wrapLines),
      ignoreWhitespace: Boolean(raw.ignoreWhitespace),
      collapsed: new Set(Array.isArray(raw.collapsed) ? raw.collapsed : [])
    };
  } catch {
    return { mode: 'unified', wrapLines: false, ignoreWhitespace: false, collapsed: new Set() };
  }
}

function saveDiffOptions(opts) {
  try {
    localStorage.setItem(DIFF_OPTIONS_KEY, JSON.stringify({
      mode: opts.mode,
      wrapLines: opts.wrapLines,
      ignoreWhitespace: opts.ignoreWhitespace,
      collapsed: [...(opts.collapsed || [])]
    }));
  } catch {}
}

function getDiffOptions() {
  if (!state.review.diffOptions) state.review.diffOptions = loadDiffOptions();
  return state.review.diffOptions;
}

function getReviewComments() {
  if (!Array.isArray(state.review.diffComments)) state.review.diffComments = [];
  return state.review.diffComments;
}

function setReviewComments(next) {
  state.review.diffComments = sortComments(next || []);
}

function renderKanban(snapshot) {
  const columns = snapshot.kanban?.columns || [];
  const issues = snapshot.kanban?.issues || [];
  return `
    <div class="kanban-board-shell">
      <div class="kanban-board-toolbar">
        <label class="kanban-scope">
          <span>Project</span>
          <select data-role="kanban-scope">
            <option value="all"${state.review.kanbanScope === 'all' ? ' selected' : ''}>All projects</option>
            <option value="unassigned"${state.review.kanbanScope === 'unassigned' ? ' selected' : ''}>Unassigned</option>
            ${projectOptions()}
          </select>
        </label>
        <div class="kanban-toolbar-meta">
          <strong>${issues.length}</strong>
          <span>${issues.length === 1 ? 'issue' : 'issues'}</span>
        </div>
        <button class="primary-btn" type="button" data-review-action="open-issue-modal" data-status="${escapeHtml(columns[0]?.id || 'backlog')}">New issue</button>
      </div>
    </div>
    <div class="kanban-board">
      ${columns.map((column) => {
        const cards = issues.filter((issue) => issue.status === column.id);
        return `
          <section class="kanban-column" data-kanban-column="${escapeHtml(column.id)}">
            <header>
              <h3>${escapeHtml(column.title)}</h3>
              <div class="kanban-column-actions">
                <span>${cards.length}</span>
                <button type="button" class="ghost-icon-btn kanban-column-add" data-review-action="open-issue-modal" data-status="${escapeHtml(column.id)}" title="Add issue to ${escapeHtml(column.title)}" aria-label="Add issue to ${escapeHtml(column.title)}">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                </button>
              </div>
            </header>
            <div class="kanban-card-list">
              ${cards.length ? cards.map((issue) => renderIssueCard(issue, columns, workspaceId)).join('') : '<div class="kanban-empty">No issues</div>'}
            </div>
          </section>
        `;
      }).join('')}
    </div>
  `;
}

function renderIssueModal(snapshot) {
  const layer = panel?.querySelector('[data-role="issue-modal-layer"]');
  if (!layer) return;
  if (!state.review.issueModalOpen) {
    layer.classList.add('hidden');
    layer.innerHTML = '';
    return;
  }

  const columns = snapshot?.kanban?.columns || [];
  const selectedStatus = columns.some((column) => column.id === state.review.issueModalStatus)
    ? state.review.issueModalStatus
    : (columns[0]?.id || 'backlog');
  const selectedWorkspaceId = currentKanbanCreateWorkspaceId(snapshot || {});

  layer.classList.remove('hidden');
  layer.innerHTML = `
    <div class="issue-modal-card" role="dialog" aria-modal="true" aria-label="New kanban issue">
      <div class="issue-modal-head">
        <div>
          <span class="workspace-review-eyebrow">Kanban</span>
          <h3>New issue</h3>
        </div>
        <button class="ghost-icon-btn" type="button" data-review-action="close-issue-modal" title="Close" aria-label="Close">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <form class="issue-modal-form" data-review-form="create-issue">
        <label>
          <span>Title</span>
          <input type="text" name="title" placeholder="Implement settings import" required>
        </label>
        <label>
          <span>Description</span>
          <textarea name="description" rows="4" placeholder="Context, acceptance criteria, or agent instructions"></textarea>
        </label>
        <div class="issue-modal-grid">
          <label>
            <span>Status</span>
            <select name="status">
              ${columns.map((column) => `<option value="${escapeHtml(column.id)}"${column.id === selectedStatus ? ' selected' : ''}>${escapeHtml(column.title)}</option>`).join('')}
            </select>
          </label>
          <label>
            <span>Project</span>
            <select name="workspaceId">
              <option value="">Unassigned</option>
              ${state.workspaces
                .filter((workspace) => workspace.id !== state.standaloneWorkspaceId)
                .map((workspace) => `<option value="${escapeHtml(workspace.id)}"${workspace.id === selectedWorkspaceId ? ' selected' : ''}>${escapeHtml(workspace.title)}</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <div class="modal-actions issue-modal-actions">
          <button class="secondary-btn" type="button" data-review-action="close-issue-modal">Cancel</button>
          <button class="primary-btn" type="submit">Create issue</button>
        </div>
      </form>
    </div>
  `;
  requestAnimationFrame(() => layer.querySelector('input[name="title"]')?.focus());
}

function projectOptions() {
  return state.workspaces
    .filter((workspace) => workspace.id !== state.standaloneWorkspaceId)
    .map((workspace) => `<option value="${escapeHtml(workspace.id)}"${state.review.kanbanScope === workspace.id ? ' selected' : ''}>${escapeHtml(workspace.title)}</option>`)
    .join('');
}

function currentKanbanCreateWorkspaceId(snapshot) {
  if (state.review.kanbanScope && state.review.kanbanScope !== 'all' && state.review.kanbanScope !== 'unassigned') {
    return state.review.kanbanScope;
  }
  return snapshot.workspace?.id && snapshot.workspace.id !== state.standaloneWorkspaceId ? snapshot.workspace.id : '';
}

function renderIssueCard(issue, columns, workspaceId) {
  const currentIndex = Math.max(0, columns.findIndex((column) => column.id === issue.status));
  const prev = columns[currentIndex - 1];
  const next = columns[currentIndex + 1];
  const linked = issue.sessionId ? 'Linked to chat' : (issue.workspaceId ? workspaceName(issue.workspaceId) : 'Unassigned');
  return `
    <article class="kanban-card" data-issue-id="${escapeHtml(issue.id)}">
      <div class="kanban-card-top">
        <strong>${escapeHtml(issue.title)}</strong>
        <button type="button" class="ghost-icon-btn kanban-delete" data-review-action="delete-issue" data-issue-id="${escapeHtml(issue.id)}" title="Delete issue" aria-label="Delete issue">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>
        </button>
      </div>
      ${issue.description ? `<p>${escapeHtml(issue.description)}</p>` : ''}
      <div class="kanban-card-meta">
        <span>${escapeHtml(linked)}</span>
        <span>${escapeHtml(formatRelativeTime(issue.updatedAt))}</span>
      </div>
      <div class="kanban-card-actions">
        ${prev ? `<button type="button" class="secondary-btn mini" data-review-action="move-issue" data-issue-id="${escapeHtml(issue.id)}" data-status="${escapeHtml(prev.id)}">Back</button>` : ''}
        ${next ? `<button type="button" class="secondary-btn mini" data-review-action="move-issue" data-issue-id="${escapeHtml(issue.id)}" data-status="${escapeHtml(next.id)}">Next</button>` : ''}
        <button type="button" class="secondary-btn mini" data-review-action="start-issue-chat" data-issue-id="${escapeHtml(issue.id)}" data-workspace-id="${escapeHtml(issue.workspaceId || workspaceId)}">Chat</button>
        <button type="button" class="secondary-btn mini" data-review-action="link-issue-chat" data-issue-id="${escapeHtml(issue.id)}">Link</button>
      </div>
    </article>
  `;
}

function renderChanges(snapshot) {
  const git = snapshot.git || {};
  if (!git.available) {
    return `<div class="review-empty">Git is not available for this workspace.${git.error ? `<br>${escapeHtml(git.error)}` : ''}</div>`;
  }
  const options = getDiffOptions();
  const comments = getReviewComments();
  const pendingComment = state.review.pendingDiffComment || null;
  const ws = snapshot.workspace || {};
  const worktreeBadge = ws.worktree
    ? `<span class="review-badge review-badge-worktree" title="Git worktree isolates this task on branch ${escapeHtml(ws.worktree.branch)}">worktree · ${escapeHtml(ws.worktree.branch || '')}</span>`
    : '';

  return `
    <div class="review-toolbar">
      <div class="review-branch">
        <span>Branch</span>
        <strong>${escapeHtml(git.branch || '')}</strong>
        ${worktreeBadge}
      </div>
      <div class="diff-options" role="toolbar" aria-label="Diff view options">
        <button class="secondary-btn mini${options.mode === 'unified' ? ' active' : ''}" type="button" data-review-action="set-diff-mode" data-mode="unified">Unified</button>
        <button class="secondary-btn mini${options.mode === 'split' ? ' active' : ''}" type="button" data-review-action="set-diff-mode" data-mode="split">Split</button>
        <label class="review-check"><input type="checkbox" data-review-action="toggle-diff-option" data-option="wrapLines"${options.wrapLines ? ' checked' : ''}> Wrap</label>
        <label class="review-check"><input type="checkbox" data-review-action="toggle-diff-option" data-option="ignoreWhitespace"${options.ignoreWhitespace ? ' checked' : ''}> Ignore WS</label>
        <button class="secondary-btn mini" type="button" data-review-action="diff-expand-all">Expand all</button>
        <button class="secondary-btn mini" type="button" data-review-action="diff-collapse-all">Collapse all</button>
      </div>
      <div class="review-git-actions">
        <button class="secondary-btn" type="button" data-review-action="open-pr-dialog">Create PR…</button>
        <button class="secondary-btn" type="button" data-review-action="open-rebase-dialog">Rebase…</button>
        <button class="secondary-btn" type="button" data-review-action="merge-branch">Merge</button>
      </div>
    </div>

    ${renderReviewBatch(comments)}

    ${renderDiffView({
      rawDiff: git.diff || '',
      mode: options.mode,
      wrapLines: options.wrapLines,
      ignoreWhitespace: options.ignoreWhitespace,
      expanded: invertCollapsed(options.collapsed, git.diff),
      comments,
      pendingComment
    })}

    ${git.status && git.status.trim()
      ? `<section class="diff-summary"><h3>Status</h3><pre>${escapeHtml(git.status)}</pre></section>`
      : ''}
  `;
}

// expanded := all files NOT in collapsed
function invertCollapsed(collapsed, rawDiff) {
  const expanded = new Set();
  const match = String(rawDiff || '').matchAll(/^diff --git a\/(.+?) b\/(.+?)$/gm);
  for (const m of match) {
    const path = m[2] || m[1];
    if (!collapsed || !collapsed.has(path)) expanded.add(path);
  }
  return expanded;
}

function renderReviewBatch(comments) {
  if (!comments.length) return '';
  return `
    <aside class="review-batch">
      <div class="review-batch-head">
        <strong>${comments.length} review comment${comments.length === 1 ? '' : 's'}</strong>
        <span class="review-muted">Sent with your next message to the agent.</span>
      </div>
      <div class="review-batch-actions">
        <button class="primary-btn mini" type="button" data-review-action="send-review-batch">Send review</button>
        <button class="secondary-btn mini" type="button" data-review-action="clear-review-batch">Clear</button>
      </div>
    </aside>
  `;
}

function renderLogs(snapshot) {
  const dev = snapshot.devServer || {};
  const command = snapshot.workspace?.devScript || dev.command || '';
  return `
    <form class="dev-script-form" data-review-form="save-dev-script">
      <label>
        <span>Dev server command</span>
        <input name="command" type="text" value="${escapeHtml(command)}" placeholder="npm run dev">
      </label>
      <button class="secondary-btn" type="submit">Save</button>
      <button class="primary-btn" type="button" data-review-action="${dev.running ? 'stop-dev-server' : 'start-dev-server'}">${dev.running ? 'Stop' : 'Start'}</button>
    </form>
    <div class="dev-server-state">
      <span class="status-dot status-${dev.running ? 'running' : 'idle'}"></span>
      <span>${dev.running ? `Running${dev.pid ? ` as ${dev.pid}` : ''}` : (dev.exitCode != null ? `Stopped (${dev.exitCode})` : 'Stopped')}</span>
      ${dev.url ? `<a href="${escapeHtml(dev.url)}" data-review-action="open-preview-url">${escapeHtml(dev.url)}</a>` : ''}
    </div>
    <pre class="dev-server-log">${escapeHtml(dev.logs || 'No dev server logs yet.')}</pre>
  `;
}

function renderPreview(snapshot) {
  const dev = snapshot.devServer || {};
  const command = snapshot.workspace?.devScript || dev.command || '';
  const viewport = state.review.previewViewport || 'desktop';
  const inspectOn = Boolean(state.review.previewInspect);
  const devtoolsOn = Boolean(state.review.previewDevtools);

  return `
    <div class="preview-toolbar">
      <input class="preview-command-input" data-role="preview-command" type="text" value="${escapeHtml(command)}" placeholder="npm run dev">
      <button class="primary-btn" type="button" data-review-action="${dev.running ? 'stop-dev-server' : 'start-dev-server'}">${dev.running ? 'Stop' : 'Start'}</button>
      <button class="secondary-btn" type="button" data-review-action="refresh-preview" title="Reload preview frame">⟳</button>
      <span class="preview-toolbar-spacer"></span>
      <div class="preview-viewport-group" role="group" aria-label="Viewport">
        <button class="secondary-btn mini${viewport === 'desktop' ? ' active' : ''}" type="button" data-review-action="set-preview-viewport" data-viewport="desktop" title="Desktop viewport">Desktop</button>
        <button class="secondary-btn mini${viewport === 'tablet' ? ' active' : ''}" type="button" data-review-action="set-preview-viewport" data-viewport="tablet" title="Tablet viewport (768×1024)">Tablet</button>
        <button class="secondary-btn mini${viewport === 'mobile' ? ' active' : ''}" type="button" data-review-action="set-preview-viewport" data-viewport="mobile" title="Mobile viewport (390×844)">Mobile</button>
      </div>
      <button class="secondary-btn mini${inspectOn ? ' active' : ''}" type="button" data-review-action="toggle-preview-inspect" title="Click-to-component inspect mode">Inspect</button>
      <button class="secondary-btn mini${devtoolsOn ? ' active' : ''}" type="button" data-review-action="toggle-preview-devtools" title="Inject Eruda devtools">DevTools</button>
      ${dev.url ? `<button class="secondary-btn mini" type="button" data-review-action="open-preview-url" data-href="${escapeHtml(dev.url)}" title="Open in external browser">Open ↗</button>` : ''}
    </div>
    ${dev.url
      ? `<div class="preview-stage preview-stage-${viewport}">
          <iframe class="workspace-preview-frame"
                  data-role="preview-frame"
                  src="${escapeHtml(dev.url)}"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
                  title="Workspace preview"></iframe>
        </div>`
      : `<div class="review-empty">Start the dev server and Cowork will load the first localhost URL it prints.</div>`}
  `;
}

// ─── notes tab ──────────────────────────────────────────────────────────────
function renderNotes(snapshot) {
  const ws = snapshot.workspace || {};
  const savedAt = state.review.notesSavedAt
    ? `Saved ${formatRelativeTime(state.review.notesSavedAt)}`
    : ws.notes ? 'Loaded from catalog' : '';
  return `
    <div class="review-notes">
      <p class="review-muted">Anything you want to remember about this workspace. Auto-saves as you type.</p>
      <textarea class="workspace-notes-input"
                data-role="workspace-notes"
                rows="18"
                placeholder="Constraints, decisions, test credentials, links…">${escapeHtml(ws.notes || '')}</textarea>
      <div class="review-notes-footer">
        <span class="review-muted">${escapeHtml(savedAt)}</span>
        <span class="review-muted">${formatNumber((ws.notes || '').length)} chars</span>
      </div>
    </div>
  `;
}

// ─── processes tab ──────────────────────────────────────────────────────────
function renderProcesses(snapshot) {
  const dev = snapshot.devServer || {};
  const sessions = (state.sessions || [])
    .filter((session) => !snapshot.workspace || session.workspaceId === snapshot.workspace.id);

  const rows = [];
  if (dev.running || dev.exitCode != null) {
    rows.push({
      kind: 'dev-server',
      label: 'Dev server',
      state: dev.running ? 'running' : (dev.exitCode === 0 ? 'exited' : 'error'),
      detail: dev.command || '',
      extra: dev.url ? `<a href="${escapeHtml(dev.url)}" data-review-action="open-preview-url" data-href="${escapeHtml(dev.url)}">${escapeHtml(dev.url)}</a>` : (dev.exitCode != null ? `exit ${dev.exitCode}` : ''),
      action: dev.running
        ? { label: 'Stop', action: 'stop-dev-server' }
        : (dev.command ? { label: 'Start', action: 'start-dev-server' } : null)
    });
  }
  for (const session of sessions) {
    rows.push({
      kind: 'chat',
      label: session.title || 'Chat',
      state: session.isStreaming || session.status === 'running' ? 'running' : (session.status || 'idle'),
      detail: session.model || '',
      extra: session.updatedAt ? formatRelativeTime(session.updatedAt) : '',
      action: null,
      sessionId: session.sessionId
    });
  }

  if (!rows.length) {
    return '<div class="review-empty">No running processes in this workspace.</div>';
  }

  return `
    <div class="process-list">
      ${rows.map((row) => `
        <div class="process-row process-row-${row.kind} process-row-${row.state}">
          <span class="status-dot status-${row.state}"></span>
          <div class="process-row-copy">
            <strong>${escapeHtml(row.label)}</strong>
            <span class="review-muted">${escapeHtml(row.detail)}</span>
          </div>
          <div class="process-row-meta">${row.extra || ''}</div>
          <div class="process-row-actions">
            ${row.action ? `<button class="secondary-btn mini" type="button" data-review-action="${escapeHtml(row.action.action)}">${escapeHtml(row.action.label)}</button>` : ''}
            ${row.sessionId ? `<button class="secondary-btn mini" type="button" data-review-action="focus-session" data-session-id="${escapeHtml(row.sessionId)}">Open</button>` : ''}
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

// ─── rebase dialog ──────────────────────────────────────────────────────────
function renderRebaseDialog(snapshot) {
  const layer = panel?.querySelector('[data-role="rebase-dialog-layer"]');
  if (!layer) return;
  if (!state.review.rebaseDialogOpen) {
    layer.classList.add('hidden');
    layer.innerHTML = '';
    return;
  }
  const ws = snapshot.workspace || {};
  const git = snapshot.git || {};
  const target = state.review.rebaseTarget || ws.defaultBranch || 'main';
  const result = state.review.rebaseResult;

  layer.classList.remove('hidden');
  layer.innerHTML = `
    <div class="review-dialog" role="dialog" aria-modal="true" aria-label="Rebase">
      <div class="review-dialog-head">
        <div>
          <span class="workspace-review-eyebrow">Git</span>
          <h3>Rebase onto target</h3>
        </div>
        <button class="ghost-icon-btn" type="button" data-review-action="close-rebase-dialog" title="Close" aria-label="Close">✕</button>
      </div>
      <form class="review-dialog-form" data-review-form="rebase">
        <label>
          <span>Target branch</span>
          <input name="targetBranch" type="text" value="${escapeHtml(target)}" placeholder="main">
        </label>
        <p class="review-muted">Runs <code>git fetch origin &lt;target&gt; &amp;&amp; git rebase &lt;target&gt;</code> in <code>${escapeHtml(git.branch || '')}</code>.</p>
        ${result?.conflict ? `
          <div class="review-conflict">
            <strong>Conflicts</strong>
            <p class="review-muted">Resolve these files, commit, then continue the rebase from a terminal.</p>
            <ul>${(result.conflictedFiles || []).map((f) => `<li>${escapeHtml(f)}</li>`).join('')}</ul>
            <div class="review-dialog-actions">
              <button class="secondary-btn" type="button" data-review-action="rebase-abort">Abort rebase</button>
            </div>
          </div>
        ` : ''}
        ${result?.rebased ? `<p class="review-success">Rebased onto ${escapeHtml(result.target)}.</p>` : ''}
        <div class="review-dialog-actions">
          <button class="secondary-btn" type="button" data-review-action="close-rebase-dialog">Close</button>
          <button class="primary-btn" type="submit">Rebase</button>
        </div>
      </form>
    </div>
  `;
}

// ─── PR dialog ──────────────────────────────────────────────────────────────
function renderPrDialog(snapshot) {
  const layer = panel?.querySelector('[data-role="pr-dialog-layer"]');
  if (!layer) return;
  if (!state.review.prDialogOpen) {
    layer.classList.add('hidden');
    layer.innerHTML = '';
    return;
  }
  const draft = state.review.prDraft || { title: '', body: '', draft: false, autoDescribe: true };
  layer.classList.remove('hidden');
  layer.innerHTML = `
    <div class="review-dialog" role="dialog" aria-modal="true" aria-label="Create pull request">
      <div class="review-dialog-head">
        <div>
          <span class="workspace-review-eyebrow">GitHub</span>
          <h3>Create pull request</h3>
        </div>
        <button class="ghost-icon-btn" type="button" data-review-action="close-pr-dialog" title="Close" aria-label="Close">✕</button>
      </div>
      <form class="review-dialog-form" data-review-form="create-pr">
        <label>
          <span>Title</span>
          <input name="title" type="text" value="${escapeHtml(draft.title || '')}" placeholder="Leave blank to auto-generate">
        </label>
        <label>
          <span>Body</span>
          <textarea name="body" rows="10" placeholder="Leave blank and Cowork will draft one from the diff.">${escapeHtml(draft.body || '')}</textarea>
        </label>
        <label class="review-check">
          <input name="autoDescribe" type="checkbox"${draft.autoDescribe ? ' checked' : ''}>
          Auto-generate description with AI if fields are empty
        </label>
        <label class="review-check">
          <input name="draft" type="checkbox"${draft.draft ? ' checked' : ''}>
          Create as draft
        </label>
        <div class="review-dialog-actions">
          <button class="secondary-btn" type="button" data-review-action="generate-pr-description">Draft with AI</button>
          <button class="secondary-btn" type="button" data-review-action="close-pr-dialog">Cancel</button>
          <button class="primary-btn" type="submit">Create PR</button>
        </div>
      </form>
    </div>
  `;
}

// ─── preview browser (inspect + eruda + viewport) ───────────────────────────
function setupPreviewBrowser() {
  const frame = panel?.querySelector('[data-role="preview-frame"]');
  if (!frame) return;
  // Listen once per render — the listener is removed when the iframe is
  // replaced because the DOM node itself goes away.
  frame.addEventListener('load', () => {
    void injectPreviewHelpers(frame);
  }, { once: true });
  if (frame.dataset.coworkReady === '1') {
    void injectPreviewHelpers(frame);
  }
}

async function injectPreviewHelpers(frame) {
  try {
    const doc = frame.contentDocument;
    if (!doc) return; // cross-origin iframe, cannot inject
    frame.dataset.coworkReady = '1';
    ensurePreviewMessageBridge();

    if (state.review.previewDevtools && !doc.querySelector('[data-cowork-eruda]')) {
      await injectEruda(doc);
    }

    if (state.review.previewInspect && !doc.querySelector('[data-cowork-inspect]')) {
      injectInspectOverlay(doc);
    }
  } catch {
    // swallow — dev servers with strict CSP may block injection
  }
}

function ensurePreviewMessageBridge() {
  if (window.__coworkPreviewBridge) return;
  window.__coworkPreviewBridge = true;
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.source !== 'cowork-inspect') return;
    if (data.type !== 'pick') return;
    const snippet = String(data.outerHTML || '').slice(0, 2000);
    const label = data.selector ? `\`${data.selector}\`` : 'selected element';
    const insertion = `\n\nPicked ${label} in preview:\n\n\`\`\`html\n${snippet}\n\`\`\`\n`;
    if (dom.composerInput) {
      dom.composerInput.value = `${dom.composerInput.value}${insertion}`;
      dom.composerInput.dispatchEvent(new Event('input'));
      dom.composerInput.focus();
    }
    showToast('Pasted selected element into composer.');
    state.review.previewInspect = false;
    renderWorkspaceReview();
  });
}

async function injectEruda(doc) {
  const existing = doc.querySelector('[data-cowork-eruda]');
  if (existing) return;
  const script = doc.createElement('script');
  script.dataset.coworkEruda = '1';
  script.src = 'https://cdn.jsdelivr.net/npm/eruda@3.4.1/eruda.min.js';
  script.onload = () => {
    try {
      doc.defaultView?.eruda?.init();
      doc.defaultView?.eruda?.show();
    } catch {}
  };
  doc.body.appendChild(script);
}

function injectInspectOverlay(doc) {
  if (doc.querySelector('[data-cowork-inspect]')) return;
  const style = doc.createElement('style');
  style.dataset.coworkInspect = '1';
  style.textContent = `
    .__cowork-inspect-hover__ { outline: 2px dashed #d97706 !important; outline-offset: 1px !important; cursor: crosshair !important; }
    .__cowork-inspect-lock__  { cursor: crosshair !important; }
  `;
  doc.head.appendChild(style);

  const script = doc.createElement('script');
  script.dataset.coworkInspect = '1';
  script.textContent = `
    (function() {
      var last;
      function clear() {
        if (last) last.classList.remove('__cowork-inspect-hover__');
        last = null;
      }
      function over(e) {
        clear();
        last = e.target;
        if (last && last.classList) last.classList.add('__cowork-inspect-hover__');
      }
      function click(e) {
        e.preventDefault();
        e.stopPropagation();
        var el = e.target;
        var selector = el.tagName.toLowerCase();
        if (el.id) selector += '#' + el.id;
        else if (el.className && typeof el.className === 'string') selector += '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.');
        window.parent.postMessage({ source: 'cowork-inspect', type: 'pick', selector: selector, outerHTML: el.outerHTML }, '*');
        document.body.classList.remove('__cowork-inspect-lock__');
        document.removeEventListener('mouseover', over, true);
        document.removeEventListener('click', click, true);
        clear();
      }
      document.body.classList.add('__cowork-inspect-lock__');
      document.addEventListener('mouseover', over, true);
      document.addEventListener('click', click, true);
    })();
  `;
  doc.body.appendChild(script);
}

function renderProfiles() {
  const profiles = state.agentProfiles || [];
  const selected = state.selectedAgentProfileId || 'default';
  return `
    <div class="profiles-panel">
      <p class="review-muted">Profiles apply to new chats. They can set thinking level and add profile-specific instructions.</p>
      <div class="profile-list">
        ${profiles.map((profile) => `
          <button type="button" class="profile-card${profile.id === selected ? ' active' : ''}" data-review-action="select-profile" data-profile-id="${escapeHtml(profile.id)}">
            <strong>${escapeHtml(profile.name)}</strong>
            <span>${escapeHtml(profile.description || 'No description')}</span>
            ${profile.thinkingLevel ? `<em>${escapeHtml(profile.thinkingLevel)} thinking</em>` : ''}
          </button>
        `).join('')}
      </div>
      <form class="profile-create" data-review-form="save-profile">
        <input name="name" type="text" placeholder="Profile name" required>
        <input name="description" type="text" placeholder="When to use it">
        <select name="thinkingLevel">
          <option value="">Default thinking</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
        </select>
        <textarea name="systemPrompt" rows="4" placeholder="Extra instructions for this profile"></textarea>
        <button class="primary-btn" type="submit">Save profile</button>
      </form>
    </div>
  `;
}

async function handlePanelSubmit(event) {
  const form = event.target.closest('[data-review-form]');
  if (!form) return;
  event.preventDefault();
  const workspace = activeReviewWorkspace();
  const formData = new FormData(form);

  try {
    if (form.dataset.reviewForm === 'create-issue') {
      await pi.createKanbanIssue({
        title: formData.get('title'),
        description: formData.get('description'),
        status: formData.get('status') || state.review.issueModalStatus || 'backlog',
        workspaceId: formData.get('workspaceId') || null
      });
      state.review.issueModalOpen = false;
      form.reset();
      await refreshWorkspaceReview();
      showToast('Issue added.');
    } else if (form.dataset.reviewForm === 'save-dev-script') {
      if (!workspace) throw new Error('No workspace selected.');
      await pi.updateWorkspace(workspace.id, { devScript: formData.get('command') || '' });
      await refreshWorkspaceReview();
      showToast('Dev server command saved.');
    } else if (form.dataset.reviewForm === 'save-profile') {
      const profile = await pi.saveAgentProfile({
        name: formData.get('name'),
        description: formData.get('description'),
        thinkingLevel: formData.get('thinkingLevel'),
        systemPrompt: formData.get('systemPrompt')
      });
      state.agentProfiles = (await pi.listAgentProfiles()).profiles || [];
      state.selectedAgentProfileId = profile.id;
      localStorage.setItem(STORAGE_KEYS.selectedAgentProfile, profile.id);
      form.reset();
      render();
      renderWorkspaceReview();
      showToast('Profile saved.');
    } else if (form.dataset.reviewForm === 'save-diff-comment') {
      const text = formData.get('text');
      const path = form.dataset.path;
      const side = form.dataset.side;
      const line = Number(form.dataset.line);
      try {
        const comment = makeComment({ path, side, line, text });
        setReviewComments([...getReviewComments(), comment]);
        state.review.pendingDiffComment = null;
        renderWorkspaceReview();
      } catch (err) {
        showToast(err.message, 'error');
      }
    } else if (form.dataset.reviewForm === 'rebase') {
      if (!workspace) throw new Error('No workspace selected.');
      const targetBranch = (formData.get('targetBranch') || '').toString().trim() || 'main';
      state.review.rebaseTarget = targetBranch;
      const result = await pi.rebaseWorkspaceBranch(workspace.id, { targetBranch });
      state.review.rebaseResult = result;
      if (result?.conflict) {
        showToast(`Rebase hit ${result.conflictedFiles?.length || 0} conflict(s).`, 'error');
        renderWorkspaceReview();
      } else if (result?.rebased) {
        showToast(`Rebased onto ${result.target}.`);
        await refreshWorkspaceReview();
        state.review.rebaseDialogOpen = false;
        renderWorkspaceReview();
      } else {
        showToast('Rebase returned an unexpected result.', 'error');
        renderWorkspaceReview();
      }
    } else if (form.dataset.reviewForm === 'create-pr') {
      if (!workspace) throw new Error('No workspace selected.');
      const options = {
        title: (formData.get('title') || '').toString().trim() || undefined,
        body:  (formData.get('body')  || '').toString() || undefined,
        autoDescribe: Boolean(formData.get('autoDescribe')),
        draft:        Boolean(formData.get('draft'))
      };
      state.review.prDraft = { ...(state.review.prDraft || {}), ...options };
      const result = await pi.createWorkspacePr(workspace.id, options);
      state.review.prDialogOpen = false;
      state.review.prDraft = null;
      await refreshWorkspaceReview();
      showToast(result?.output || 'Pull request created.');
    }
  } catch (error) {
    showToast(error.message || 'Action failed.', 'error');
  }
}

async function handlePanelChange(event) {
  const scope = event.target.closest('[data-role="kanban-scope"]');
  if (scope) {
    state.review.kanbanScope = scope.value || 'all';
    await refreshWorkspaceReview();
    return;
  }
  const diffOpt = event.target.closest('[data-review-action="toggle-diff-option"]');
  if (diffOpt) {
    const opts = getDiffOptions();
    opts[diffOpt.dataset.option] = diffOpt.checked;
    saveDiffOptions(opts);
    renderWorkspaceReview();
  }
}

async function handlePanelClick(event) {
  if (event.target?.matches?.('[data-role="issue-modal-layer"]')) {
    state.review.issueModalOpen = false;
    renderWorkspaceReview();
    return;
  }

  const tab = event.target.closest('[data-review-tab]');
  if (tab) {
    state.review.tab = tab.dataset.reviewTab;
    state.review.fullscreen = state.review.tab === 'kanban';
    renderWorkspaceReview();
    return;
  }

  const button = event.target.closest('[data-review-action]');
  if (!button) return;
  const action = button.dataset.reviewAction;
  const workspace = activeReviewWorkspace();

  try {
    if (action === 'close') {
      closeWorkspaceReview();
    } else if (action === 'open-issue-modal') {
      state.review.issueModalOpen = true;
      state.review.issueModalStatus = button.dataset.status || state.review.issueModalStatus || 'backlog';
      renderWorkspaceReview();
    } else if (action === 'close-issue-modal') {
      state.review.issueModalOpen = false;
      renderWorkspaceReview();
    } else if (action === 'refresh') {
      await refreshWorkspaceReview();
    } else if (action === 'move-issue') {
      await pi.updateKanbanIssue(button.dataset.issueId, { status: button.dataset.status });
      await refreshWorkspaceReview();
    } else if (action === 'delete-issue') {
      if (!confirm('Delete this issue?')) return;
      await pi.deleteKanbanIssue(button.dataset.issueId);
      await refreshWorkspaceReview();
    } else if (action === 'start-issue-chat') {
      const issue = findIssue(button.dataset.issueId);
      startDraft(button.dataset.workspaceId || workspace?.id);
      if (issue && dom.composerInput) {
        dom.composerInput.value = `Work on kanban issue: ${issue.title}${issue.description ? `\n\n${issue.description}` : ''}`;
        dom.composerInput.dispatchEvent(new Event('input'));
        dom.composerInput.focus();
      }
    } else if (action === 'link-issue-chat') {
      await pi.updateKanbanIssue(button.dataset.issueId, {
        sessionId: state.activeSessionId || null,
        workspaceId: state.activeSession?.workspaceId || workspace?.id || null
      });
      await refreshWorkspaceReview();
      showToast(state.activeSessionId ? 'Issue linked to active chat.' : 'Issue linked to workspace.');
    } else if (action === 'start-dev-server') {
      if (!workspace) throw new Error('No workspace selected.');
      const command = panel.querySelector('[data-role="preview-command"]')?.value ||
        panel.querySelector('.dev-script-form input[name="command"]')?.value ||
        workspace.devScript;
      await pi.startDevServer(workspace.id, command);
      await refreshWorkspaceReview();
      showToast('Dev server started.');
    } else if (action === 'stop-dev-server') {
      if (!workspace) throw new Error('No workspace selected.');
      await pi.stopDevServer(workspace.id);
      await refreshWorkspaceReview();
      showToast('Dev server stopped.');
    } else if (action === 'create-pr') {
      if (!workspace) throw new Error('No workspace selected.');
      const result = await pi.createWorkspacePr(workspace.id);
      await refreshWorkspaceReview();
      showToast(result?.output || 'Pull request created.');
    } else if (action === 'merge-branch') {
      if (!workspace) throw new Error('No workspace selected.');
      const targetBranch = prompt('Merge current branch into which target branch?', workspace.defaultBranch || 'main');
      if (!targetBranch) return;
      const result = await pi.mergeWorkspaceBranch(workspace.id, targetBranch);
      await refreshWorkspaceReview();
      showToast(result?.output || 'Branch merged.');
    } else if (action === 'select-profile') {
      state.selectedAgentProfileId = button.dataset.profileId || 'default';
      localStorage.setItem(STORAGE_KEYS.selectedAgentProfile, state.selectedAgentProfileId);
      render();
      renderWorkspaceReview();
      showToast('Agent profile selected for new chats.');
    } else if (action === 'open-preview-url') {
      event.preventDefault();
      const href = button.dataset.href || button.getAttribute('href');
      if (href) await pi.openExternal(href);
    } else if (action === 'refresh-preview') {
      const frame = panel?.querySelector('[data-role="preview-frame"]');
      if (frame) {
        frame.dataset.coworkReady = '0';
        frame.src = frame.src;
      }
    } else if (action === 'set-diff-mode') {
      const opts = getDiffOptions();
      opts.mode = button.dataset.mode === 'split' ? 'split' : 'unified';
      saveDiffOptions(opts);
      renderWorkspaceReview();
    } else if (action === 'toggle-diff-file') {
      const opts = getDiffOptions();
      const path = button.dataset.diffPath;
      if (opts.collapsed.has(path)) opts.collapsed.delete(path);
      else opts.collapsed.add(path);
      saveDiffOptions(opts);
      renderWorkspaceReview();
    } else if (action === 'diff-expand-all') {
      const opts = getDiffOptions();
      opts.collapsed = new Set();
      saveDiffOptions(opts);
      renderWorkspaceReview();
    } else if (action === 'diff-collapse-all') {
      const opts = getDiffOptions();
      const rawDiff = state.review.snapshot?.git?.diff || '';
      const all = new Set();
      for (const m of String(rawDiff).matchAll(/^diff --git a\/(.+?) b\/(.+?)$/gm)) all.add(m[2] || m[1]);
      opts.collapsed = all;
      saveDiffOptions(opts);
      renderWorkspaceReview();
    } else if (action === 'start-diff-comment') {
      state.review.pendingDiffComment = {
        path: button.dataset.path,
        side: button.dataset.side,
        line: Number(button.dataset.line)
      };
      renderWorkspaceReview();
    } else if (action === 'cancel-diff-comment') {
      state.review.pendingDiffComment = null;
      renderWorkspaceReview();
    } else if (action === 'remove-diff-comment') {
      setReviewComments(getReviewComments().filter((c) => c.id !== button.dataset.commentId));
      renderWorkspaceReview();
    } else if (action === 'send-review-batch') {
      const comments = getReviewComments();
      if (!comments.length) return;
      const block = serializeReviewBatch(comments);
      if (dom.composerInput) {
        const sep = dom.composerInput.value ? '\n\n' : '';
        dom.composerInput.value = `${dom.composerInput.value}${sep}${block}\n\n`;
        dom.composerInput.dispatchEvent(new Event('input'));
        dom.composerInput.focus();
      }
      setReviewComments([]);
      renderWorkspaceReview();
      showToast('Review comments pasted into composer.');
    } else if (action === 'clear-review-batch') {
      setReviewComments([]);
      renderWorkspaceReview();
    } else if (action === 'open-rebase-dialog') {
      state.review.rebaseDialogOpen = true;
      state.review.rebaseResult = null;
      renderWorkspaceReview();
    } else if (action === 'close-rebase-dialog') {
      state.review.rebaseDialogOpen = false;
      renderWorkspaceReview();
    } else if (action === 'rebase-abort') {
      if (!workspace) throw new Error('No workspace selected.');
      await pi.rebaseWorkspaceBranch(workspace.id, { abort: true });
      state.review.rebaseResult = null;
      renderWorkspaceReview();
      showToast('Rebase aborted.');
    } else if (action === 'open-pr-dialog') {
      state.review.prDialogOpen = true;
      state.review.prDraft = { title: '', body: '', autoDescribe: true, draft: false };
      renderWorkspaceReview();
    } else if (action === 'close-pr-dialog') {
      state.review.prDialogOpen = false;
      state.review.prDraft = null;
      renderWorkspaceReview();
    } else if (action === 'generate-pr-description') {
      if (!workspace) throw new Error('No workspace selected.');
      showToast('Drafting PR description with AI…');
      const draft = await pi.generatePrDescription(workspace.id, {});
      if (draft?.title || draft?.body) {
        state.review.prDraft = {
          ...(state.review.prDraft || {}),
          title: draft.title || state.review.prDraft?.title || '',
          body:  draft.body  || state.review.prDraft?.body  || ''
        };
        renderWorkspaceReview();
        showToast('AI draft added — review, then Create PR.');
      } else {
        showToast('Could not generate a description. Fill it in manually.', 'error');
      }
    } else if (action === 'set-preview-viewport') {
      state.review.previewViewport = button.dataset.viewport || 'desktop';
      renderWorkspaceReview();
    } else if (action === 'toggle-preview-inspect') {
      state.review.previewInspect = !state.review.previewInspect;
      if (state.review.previewInspect) state.review.previewDevtools = false; // mutex
      renderWorkspaceReview();
    } else if (action === 'toggle-preview-devtools') {
      state.review.previewDevtools = !state.review.previewDevtools;
      renderWorkspaceReview();
    } else if (action === 'focus-session') {
      const sessionId = button.dataset.sessionId;
      if (sessionId) {
        const { openSession } = await import('../session/session.js');
        await openSession(sessionId);
        closeWorkspaceReview();
      }
    }
  } catch (error) {
    showToast(error.message || 'Action failed.', 'error');
  }
}

function findIssue(issueId) {
  return (state.review.snapshot?.kanban?.issues || []).find((issue) => issue.id === issueId) || null;
}

function startDevPollingIfNeeded() {
  const dev = state.review.snapshot?.devServer;
  if (!dev?.running) {
    stopDevPolling();
    return;
  }
  if (devPollTimer) return;
  devPollTimer = setInterval(async () => {
    const workspace = activeReviewWorkspace();
    if (!workspace || !state.review.open) return;
    try {
      const devServer = await pi.getDevServer(workspace.id);
      if (state.review.snapshot && state.review.workspaceId === workspace.id) {
        state.review.snapshot = { ...state.review.snapshot, devServer };
        renderWorkspaceReview();
      }
      if (!devServer.running) stopDevPolling();
    } catch {
      stopDevPolling();
    }
  }, 1500);
}

function stopDevPolling() {
  if (devPollTimer) clearInterval(devPollTimer);
  devPollTimer = null;
}
