// Thread actions (rename, duplicate, pin, archive, delete, copy id/path).
// Side-effecting wrappers around the renderer state + the IPC bridge that the
// sidebar context menu and double-click handlers call into.

import { state, render } from '../../state/store.js';
import { STORAGE_KEYS } from '../../state/constants.js';
import { saveJson } from '../../lib/storage.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import {
  upsertSession,
  findSession,
  findWorkspace
} from '../../state/helpers.js';
import { archiveSession, openSession } from '../session/session.js';
import { classifyRename, togglePin, threadMenuItems, projectMenuItems } from './rename.js';

// ─── rename ──────────────────────────────────────────────────────────────────

export function beginRenameSession(sessionId) {
  const session = findSession(sessionId);
  if (!session) return;
  state.renamingSessionId = sessionId;
  state.renamingProjectId = null;
  state.renamingTitle = session.title || '';
  render();
}

export function beginRenameProject(workspaceId) {
  const workspace = findWorkspace(workspaceId);
  if (!workspace || workspaceId === state.standaloneWorkspaceId) return;
  state.renamingProjectId = workspaceId;
  state.renamingSessionId = null;
  state.renamingTitle = workspace.title || '';
  render();
}

export function cancelRename() {
  if (!state.renamingSessionId && !state.renamingProjectId) return;
  state.renamingSessionId = null;
  state.renamingProjectId = null;
  state.renamingTitle = '';
  render();
}

export async function commitRenameSession(sessionId, nextTitle) {
  const session = findSession(sessionId);
  if (!session) {
    cancelRename();
    return;
  }
  const verdict = classifyRename(session.title, nextTitle);
  if (verdict.kind !== 'committed') {
    cancelRename();
    return;
  }
  try {
    await pi.renameSession(sessionId, verdict.value);
    session.title = verdict.value;
    upsertSession(session);
    if (state.activeSessionId === sessionId && state.activeSession) {
      state.activeSession.title = verdict.value;
    }
  } catch (error) {
    showToast(error.message || 'Failed to rename thread.', 'error');
  } finally {
    state.renamingSessionId = null;
    state.renamingTitle = '';
    render();
  }
}

export async function commitRenameProject(workspaceId, nextTitle) {
  const workspace = findWorkspace(workspaceId);
  if (!workspace) {
    cancelRename();
    return;
  }
  const verdict = classifyRename(workspace.title, nextTitle);
  if (verdict.kind !== 'committed') {
    cancelRename();
    return;
  }
  try {
    await pi.renameWorkspace(workspaceId, verdict.value);
    workspace.title = verdict.value;
  } catch (error) {
    showToast(error.message || 'Failed to rename project.', 'error');
  } finally {
    state.renamingProjectId = null;
    state.renamingTitle = '';
    render();
  }
}

// ─── pin ─────────────────────────────────────────────────────────────────────

export function togglePinThread(sessionId) {
  if (!sessionId) return;
  const before = (state.pinnedSessionIds || []).slice();
  state.pinnedSessionIds = togglePin(before, sessionId);
  saveJson(STORAGE_KEYS.pinnedSessions, state.pinnedSessionIds);
  render();
}

// ─── duplicate (server fork) ─────────────────────────────────────────────────

export async function duplicateThread(sessionId) {
  if (!sessionId) return;
  try {
    const snapshot = await pi.forkSession(sessionId, {});
    if (snapshot?.sessionId) {
      upsertSession(snapshot);
      await openSession(snapshot.sessionId);
      showToast('Thread duplicated.');
    }
  } catch (error) {
    showToast(error.message || 'Failed to duplicate thread.', 'error');
  }
}

// ─── delete (forwards to archive on server, also drops the pin) ─────────────

export async function deleteThread(sessionId) {
  if (!sessionId) return;
  // Drop pin before archive so the row vanishes cleanly even on slow servers.
  if ((state.pinnedSessionIds || []).map(String).includes(String(sessionId))) {
    state.pinnedSessionIds = (state.pinnedSessionIds || []).filter((id) => String(id) !== String(sessionId));
    saveJson(STORAGE_KEYS.pinnedSessions, state.pinnedSessionIds);
  }
  await archiveSession(sessionId);
}

// ─── clipboard helpers ───────────────────────────────────────────────────────

export async function copyThreadId(sessionId) {
  if (!sessionId) return;
  await writeClipboard(String(sessionId), 'Thread ID copied.', 'Failed to copy thread ID.');
}

export async function copyThreadPath(sessionId) {
  const session = findSession(sessionId);
  const workspace = session ? findWorkspace(session.workspaceId) : null;
  const path = session?.workspacePath || workspace?.path;
  if (!path) {
    showToast('Thread has no workspace path.', 'error');
    return;
  }
  await writeClipboard(path, 'Path copied.', 'Failed to copy path.');
}

export async function copyProjectPath(workspaceId) {
  const workspace = findWorkspace(workspaceId);
  if (!workspace?.path) {
    showToast('Project has no path.', 'error');
    return;
  }
  await writeClipboard(workspace.path, 'Path copied.', 'Failed to copy path.');
}

async function writeClipboard(text, success, failure) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(success);
  } catch {
    showToast(failure, 'error');
  }
}

// ─── menu builders (thin wrappers over the pure factories in rename.js) ─────

export function buildThreadMenuItems(sessionId) {
  return threadMenuItems({ sessionId, pinnedIds: state.pinnedSessionIds || [] });
}

export function buildProjectMenuItems(workspaceId) {
  return projectMenuItems({ workspaceId, standaloneWorkspaceId: state.standaloneWorkspaceId });
}

export async function dispatchThreadMenu(actionId, sessionId) {
  switch (actionId) {
    case 'rename':
      beginRenameSession(sessionId);
      return;
    case 'duplicate':
      await duplicateThread(sessionId);
      return;
    case 'pin':
    case 'unpin':
      togglePinThread(sessionId);
      return;
    case 'copy-id':
      await copyThreadId(sessionId);
      return;
    case 'copy-path':
      await copyThreadPath(sessionId);
      return;
    case 'archive':
      await deleteThread(sessionId);
      return;
    default:
      // unknown action — drop silently so a future menu addition without a
      // matching dispatch case doesn't crash the renderer.
  }
}

export async function dispatchProjectMenu(actionId, workspaceId) {
  const workspace = findWorkspace(workspaceId);
  if (!workspace) return;
  switch (actionId) {
    case 'rename':
      beginRenameProject(workspaceId);
      return;
    case 'project-settings': {
      const { openProjectEditModal } = await import('../settings/settings.js');
      openProjectEditModal(workspaceId);
      return;
    }
    case 'new-thread': {
      const { startDraft } = await import('../session/session.js');
      startDraft(workspaceId);
      return;
    }
    case 'copy-path':
      await copyProjectPath(workspaceId);
      return;
    case 'open-folder':
      try {
        if (workspace.path) await pi.openPath(workspace.path);
      } catch (err) {
        showToast(err.message || 'Failed to open folder.', 'error');
      }
      return;
    case 'remove':
      await removeProject(workspaceId);
      return;
    default:
  }
}

async function removeProject(workspaceId) {
  if (!workspaceId || workspaceId === state.standaloneWorkspaceId) return;
  const ws = findWorkspace(workspaceId);
  if (!ws) return;
  const ok = confirm(`Remove project "${ws.title}"?\nChats are kept but the project link is dropped.`);
  if (!ok) return;
  try {
    await pi.removeWorkspace(workspaceId);
    // Drop any open xterm instance + WebSocket for this workspace before the
    // server-side workspace record disappears, so we don't leak a process or
    // surface a confusing "no such terminal" error on the next render.
    try {
      const { disposeTerminalSection } = await import('../terminal/terminal-panel.js');
      disposeTerminalSection(workspaceId);
    } catch { /* terminal feature not loaded yet */ }
    state.workspaces = state.workspaces.filter((entry) => entry.id !== workspaceId);
    if (state.draftWorkspaceId === workspaceId) state.draftWorkspaceId = state.standaloneWorkspaceId;
    render();
    showToast('Project removed.');
  } catch (err) {
    showToast(err.message || 'Failed to remove project.', 'error');
  }
}
