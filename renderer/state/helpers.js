// Selectors / small derivations over `state`. Pure reads — never mutate store.

import { state } from './store.js';
import { resolveContextWindowFrom, computeContextStats } from '../lib/context-stats.js';

export { computeContextStats };

export function visibleProjects() {
  return state.workspaces.filter((workspace) => workspace.id !== state.standaloneWorkspaceId);
}

export function sessionsForWorkspace(workspaceId) {
  return sortSessions(state.sessions.filter((session) => session.workspaceId === workspaceId));
}

export function currentWorkspace() {
  if (state.activeSession?.workspaceId) {
    return findWorkspace(state.activeSession.workspaceId) || findWorkspace(state.draftWorkspaceId);
  }
  return findWorkspace(state.draftWorkspaceId) || findWorkspace(state.standaloneWorkspaceId);
}

// The workspace that drives mode-aware UI (welcome copy, accent colour,
// feature visibility). Same chain as currentWorkspace() — kept as a named
// alias so feature modules read like prose ("activeWorkspace" mirrors the
// language used by the project-types resolver).
export function activeWorkspace() {
  return currentWorkspace();
}

export function findWorkspace(workspaceId) {
  return state.workspaces.find((workspace) => workspace.id === workspaceId) || null;
}

export function findSession(sessionId) {
  return state.sessions.find((session) => session.sessionId === sessionId) || null;
}

export function workspaceName(workspaceId) {
  return findWorkspace(workspaceId)?.title || 'Standalone';
}

export function upsertSession(snapshot) {
  const next = state.sessions.filter((session) => session.sessionId !== snapshot.sessionId);
  next.push(snapshot);
  state.sessions = sortSessions(next);
}

export function sortSessions(sessions) {
  return [...sessions].sort((left, right) => {
    return new Date(right.updatedAt || 0) - new Date(left.updatedAt || 0);
  });
}

export function firstVisibleWorkspaceId() {
  return state.standaloneWorkspaceId || state.workspaces[0]?.id || null;
}

export function resolveContextWindow(modelKey) {
  return resolveContextWindowFrom(modelKey, state.models);
}

// ─── Message block normalization ─────────────────────────────────────────────
// These read only the message argument — kept here so conversation/ and
// artifacts/ and markdown-export/ share a canonical view of block shapes.

export function inferMessageRole(message) {
  const value = String(message?.role || message?.author || message?.type || '').toLowerCase();
  if (value.includes('user')) return 'user';
  if (value.includes('system')) return 'system';
  return 'assistant';
}

export function normalizeMessageBlocks(message) {
  const content = message?.content;
  if (typeof content === 'string') return [{ kind: 'markdown', value: content }];
  if (!Array.isArray(content)) return [{ kind: 'markdown', value: String(content ?? '') }];
  return content.flatMap((block) => normalizeBlock(block));
}

export function normalizeBlock(block) {
  if (!block) return [];
  if (typeof block === 'string') return [{ kind: 'markdown', value: block }];

  if (typeof block.text === 'string' && (block.type === 'text' || !block.type)) {
    return [{ kind: 'markdown', value: block.text }];
  }
  if (typeof block.thinking === 'string') {
    return [{ kind: 'thinking', value: block.thinking }];
  }
  if (block.type === 'thinking' && typeof block.text === 'string') {
    return [{ kind: 'thinking', value: block.text }];
  }
  if (block.type === 'toolCall' || block.type === 'tool_call' || block.name || block.toolName) {
    const args = block.arguments || block.input || null;
    return [{
      kind: 'tool',
      id: block.id || null,
      name: block.name || block.toolName || 'Tool call',
      args,
      preview: args ? truncatePreview(args) : null
    }];
  }
  if (block.type === 'image' && typeof block.url === 'string') {
    return [{ kind: 'image', src: block.url, alt: block.alt || 'Image attachment' }];
  }
  return [{ kind: 'json', value: stringifyForJson(block) }];
}

function stringifyForJson(value) {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2); }
  catch { return String(value); }
}

function truncatePreview(args) {
  const s = stringifyForJson(args);
  return s.length > 480 ? `${s.slice(0, 477)}...` : s;
}

export function extractQueueText(value) {
  if (typeof value === 'string') return value;
  if (typeof value?.text === 'string') return value.text;
  return stringifyForJson(value);
}

export function formatStatus(session) {
  if (!session) return 'Draft';
  if (session.isStreaming || session.status === 'running') return 'Running';
  if (session.status === 'compacting') return 'Compacting';
  return humanizeStatusToken(session.status || 'idle');
}

export function formatStatusClass(session) {
  if (!session) return 'draft';
  if (session.isStreaming || session.status === 'running') return 'running';
  return String(session.status || 'idle').toLowerCase();
}

function humanizeStatusToken(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function standaloneWorkspaceStorageKey(activeServerUrl) {
  return `cowork.standaloneWorkspace.${encodeURIComponent(activeServerUrl || '')}`;
}
