// Left rail: project list + recent/standalone chat list + search results.

import { state } from '../../state/store.js';
import { STORAGE_KEYS } from '../../state/constants.js';
import { dom } from '../../ui/dom.js';
import { PLUS } from '../../ui/icons.js';
import { escapeHtml, formatRelativeTime } from '../../lib/format.js';
import { saveJson } from '../../lib/storage.js';
import {
  visibleProjects,
  sessionsForWorkspace,
  sortSessions,
  workspaceName,
  findSession
} from '../../state/helpers.js';
import { workspaceAggregateStatus as aggregateStatus } from '../../lib/workspace-status.js';
import { isPinned, splitPinned } from './rename.js';

export function renderSidebar() {
  renderSidebarMode();
  renderProjects();
  renderRecentChats();
}

export function renderSidebarMode() {
  const mode = sidebarMode();
  document.body.dataset.sidebarMode = mode;
  if (dom.newChatBtn) {
    const projectAction = mode === 'projects';
    dom.newChatBtn.title = projectAction ? 'New thread in current project (Ctrl+N)' : 'New standalone thread (Ctrl+N)';
    dom.newChatBtn.setAttribute('aria-label', projectAction ? 'New thread in current project' : 'New standalone thread');
  }

  const wireButton = (button, value) => {
    if (!button) return;
    const active = mode === value;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  };

  wireButton(dom.sidebarProjectsModeBtn, 'projects');
  wireButton(dom.sidebarChatModeBtn, 'chat');
}

export function setSidebarMode(mode) {
  if (mode !== 'projects' && mode !== 'chat') return;
  state.sidebarMode = mode;
  localStorage.setItem(STORAGE_KEYS.sidebarMode, mode);
  renderSidebarMode();
}

export function toggleProjectCollapsed(workspaceId) {
  const id = String(workspaceId || '');
  if (!id) return;
  const collapsed = new Set((state.collapsedProjectIds || []).map(String));
  if (collapsed.has(id)) collapsed.delete(id);
  else collapsed.add(id);
  state.collapsedProjectIds = Array.from(collapsed);
  saveJson(STORAGE_KEYS.collapsedProjects, state.collapsedProjectIds);
  renderProjects();
}

export function sidebarNewChatWorkspaceId() {
  if (sidebarMode() !== 'projects') return state.standaloneWorkspaceId;

  const activeWorkspaceId = state.activeSession?.workspaceId;
  if (activeWorkspaceId && activeWorkspaceId !== state.standaloneWorkspaceId) return activeWorkspaceId;

  if (state.draftWorkspaceId && state.draftWorkspaceId !== state.standaloneWorkspaceId) {
    return state.draftWorkspaceId;
  }

  return visibleProjects()[0]?.id || state.standaloneWorkspaceId;
}

function sidebarMode() {
  return state.sidebarMode === 'projects' ? 'projects' : 'chat';
}

function projectIsCollapsed(workspaceId) {
  const id = String(workspaceId || '');
  return (state.collapsedProjectIds || []).map(String).includes(id);
}

export function renderProjects() {
  const projects = visibleProjects();
  if (!projects.length) {
    dom.projectList.innerHTML = `
      <div class="empty-block">
        <p>No projects yet.</p>
        <p>Create one to group related threads.</p>
      </div>
    `;
    return;
  }

  dom.projectList.innerHTML = projects
    .map((workspace) => {
      const workspaceSessions = sessionsForWorkspace(workspace.id);
      const hasSessions = workspaceSessions.length > 0;
      const targetClass = !state.activeSessionId && state.draftWorkspaceId === workspace.id ? ' targeted' : '';
      const activeClass = state.activeSession?.workspaceId === workspace.id ? ' active' : '';
      const collapsed = hasSessions && projectIsCollapsed(workspace.id);
      const aggregate = aggregateStatus(workspace, workspaceSessions);
      const showStatusDot = aggregate.level === 'running'
        || aggregate.level === 'error'
        || aggregate.level === 'compacting';
      const statusDot = showStatusDot
        ? `<span class="status-dot status-${aggregate.level} project-status-dot" title="${escapeHtml(aggregate.label)}" aria-label="${escapeHtml(aggregate.label)}"></span>`
        : '';
      const isRenaming = state.renamingProjectId === workspace.id;
      const nameNode = isRenaming
        ? `<input class="project-rename-input" type="text" data-rename-input data-rename-project-id="${escapeHtml(workspace.id)}" value="${escapeHtml(state.renamingTitle || '')}" autocomplete="off" spellcheck="false">`
        : `<span class="project-name" data-project-name="${escapeHtml(workspace.id)}">${escapeHtml(workspace.title)}</span>`;
      const projectHeaderInner = `
        ${hasSessions ? `
          <svg class="project-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <polyline points="6 9 12 15 18 9"/>
          </svg>
        ` : '<span class="project-caret-spacer" aria-hidden="true"></span>'}
        ${nameNode}
        ${hasSessions ? `<span class="project-count">${workspaceSessions.length}</span>` : ''}
        ${statusDot}
      `;

      return `
        <article class="project-card${targetClass}${activeClass}${collapsed ? ' collapsed' : ''}" data-workspace-id="${escapeHtml(workspace.id)}">
          <div class="project-card-top">
            ${hasSessions
              ? `<button class="project-toggle-btn" type="button" data-action="toggle-project" data-workspace-id="${escapeHtml(workspace.id)}" data-project-row aria-expanded="${String(!collapsed)}">${projectHeaderInner}</button>`
              : `<div class="project-toggle-btn no-children" data-project-row data-workspace-id="${escapeHtml(workspace.id)}">${projectHeaderInner}</div>`}
            <button class="project-add-btn" data-action="draft-project" data-workspace-id="${escapeHtml(workspace.id)}" title="New thread in project">
              ${PLUS}
            </button>
          </div>
          ${hasSessions ? `
            <div class="project-session-stack${collapsed ? ' is-collapsed' : ''}">
              ${workspaceSessions.map((session) => renderSidebarSession(session, true)).join('')}
            </div>
          ` : ''}
        </article>
      `;
    })
    .join('');
}

export function renderRecentChats() {
  const showingSearch = Boolean(state.searchQuery);
  dom.recentHeading.textContent = showingSearch ? 'Search results' : 'Threads';

  const items = showingSearch
    ? state.searchResults.map((result) => ({
        sessionId: result.sessionId,
        title: result.title,
        workspaceId: result.workspaceId,
        workspaceTitle: result.workspaceTitle,
        updatedAt: result.updatedAt,
        status: findSession(result.sessionId)?.status || 'idle',
        snippet: result.snippet || ''
      }))
    : sortSessions(state.sessions.filter((s) => s.workspaceId === state.standaloneWorkspaceId));

  if (!items.length) {
    dom.recentChatList.innerHTML = `
      <div class="empty-block">
        <p>${showingSearch ? 'No threads matched your search.' : 'No threads yet.'}</p>
        ${showingSearch ? '<p>Try a keyword from a thread title or message.</p>' : ''}
      </div>
    `;
    return;
  }

  // Pinned sub-group only shows in non-search view; pinning during search would
  // be confusing because the list filtering can hide pinned rows.
  if (!showingSearch) {
    const { pinned, others } = splitPinned(items, state.pinnedSessionIds || []);
    const pinnedBlock = pinned.length
      ? `
          <div class="sidebar-subgroup">
            <h3 class="sidebar-subgroup-heading">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                <path d="M12 2v8"/>
                <path d="M5 9h14l-2 5H7L5 9z"/>
                <path d="M12 14v8"/>
              </svg>
              Pinned
            </h3>
            ${pinned.map((item) => renderSidebarSession(item, false, false)).join('')}
          </div>`
      : '';
    const othersBlock = others.length
      ? `
          ${pinned.length ? '<div class="sidebar-subgroup-divider" aria-hidden="true"></div>' : ''}
          ${others.map((item) => renderSidebarSession(item, false, false)).join('')}
        `
      : '';
    dom.recentChatList.innerHTML = `${pinnedBlock}${othersBlock}`;
    return;
  }

  dom.recentChatList.innerHTML = items
    .map((item) => renderSidebarSession(item, false, showingSearch))
    .join('');
}

export function renderSidebarSession(sessionLike, nested, showingSearch = false) {
  const workspaceTitle = sessionLike.workspaceTitle || workspaceName(sessionLike.workspaceId);
  const isStandalone = sessionLike.workspaceId === state.standaloneWorkspaceId || workspaceTitle === 'Standalone';
  const isActive = sessionLike.sessionId === state.activeSessionId;
  const status = String(sessionLike.status || 'idle').toLowerCase();
  const statusLabel = sidebarStatusLabel(status);
  const showWorkspaceChip = showingSearch && !nested && !isStandalone;
  const snippet = showingSearch && sessionLike.snippet
    ? `<span class="session-snippet">${escapeHtml(sessionLike.snippet)}</span>`
    : '';
  const renaming = state.renamingSessionId === sessionLike.sessionId;
  const pinned = isPinned(state.pinnedSessionIds || [], sessionLike.sessionId);
  const pinIcon = pinned
    ? `<span class="session-pin-mark" title="Pinned" aria-label="Pinned">
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.5 6.5H21l-5.3 4 2.1 7.5L12 16l-5.8 4 2.1-7.5L3 8.5h6.5L12 2z"/></svg>
      </span>`
    : '';

  const titleNode = renaming
    ? `<input class="session-rename-input" type="text" data-rename-input data-rename-session-id="${escapeHtml(sessionLike.sessionId)}" value="${escapeHtml(state.renamingTitle || '')}" autocomplete="off" spellcheck="false">`
    : `<span class="session-title-text" data-session-title="${escapeHtml(sessionLike.sessionId)}">${escapeHtml(sessionLike.title || 'Untitled thread')}</span>`;

  return `
    <div class="session-row-shell${pinned ? ' is-pinned' : ''}${renaming ? ' is-renaming' : ''}" data-session-row="${escapeHtml(sessionLike.sessionId)}" tabindex="-1">
      <button class="session-row${nested ? ' nested' : ''}${isActive ? ' active' : ''}" data-action="open-session" data-session-id="${escapeHtml(sessionLike.sessionId)}">
        <span class="session-row-top">
          <span class="status-dot status-${escapeHtml(status)}" title="${escapeHtml(statusLabel)}" aria-label="${escapeHtml(statusLabel)}"></span>
          ${titleNode}
          ${pinIcon}
        </span>
        <span class="session-row-bottom">
          ${showWorkspaceChip ? `<span class="workspace-chip">${escapeHtml(workspaceTitle || 'Project')}</span>` : ''}
          <span class="session-time">${formatRelativeTime(sessionLike.updatedAt)}</span>
        </span>
        ${snippet}
      </button>
      <button class="archive-chat-btn" type="button" data-action="archive-session" data-session-id="${escapeHtml(sessionLike.sessionId)}" title="Archive thread">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <polyline points="21 8 21 21 3 21 3 8"/>
          <rect x="1" y="3" width="22" height="5"/>
          <line x1="10" y1="12" x2="14" y2="12"/>
        </svg>
      </button>
    </div>
  `;
}

function sidebarStatusLabel(status) {
  if (status === 'running') return 'Running';
  if (status === 'compacting') return 'Compacting';
  if (status === 'draft') return 'Draft';
  return 'Idle';
}

// Re-export the pure aggregator so existing call sites keep working.
export { workspaceAggregateStatus } from '../../lib/workspace-status.js';
