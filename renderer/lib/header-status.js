// Pure formatters for the chat header's live-status row and the project
// breadcrumb. These take plain data (already-resolved session/workspace/git
// objects) and return strings or small descriptors — zero DOM, zero state
// imports — so the unit tests can drive them under Node without polyfills.
//
// Two responsibilities:
//   1. `buildStatusLine`  — turn the active session into a typed status line:
//        { level, label, segments[], pulse }
//      Callers render the segments as `· `-joined inline text and apply the
//      `header-status-dot--pulse` class when `pulse` is true.
//   2. `buildBreadcrumb`  — turn an active workspace/git pair into the
//      folder › branch · changes context strip on row 1 of the header.

import { parseGitStatusCount, formatChangeCount } from './git-status.js';
import { formatRelativeTime, formatNumber, formatCurrency } from './format.js';

// Status level → CSS modifier. Mirrors the existing .status-* class names
// in sidebar.css so dark themes already have palettes for these.
export const STATUS_LEVELS = ['draft', 'idle', 'running', 'compacting', 'error'];

export function classifyStatus(session) {
  if (!session) return 'draft';
  if (session.isStreaming || session.status === 'running') return 'running';
  const raw = String(session.status || 'idle').toLowerCase();
  if (raw === 'compacting') return 'compacting';
  if (raw === 'error' || raw === 'failed') return 'error';
  if (raw === 'idle') return 'idle';
  return 'idle';
}

// Build the per-status copy. Kept as a small dictionary so adding a new
// status (e.g. "queued") is a one-line change.
const LEVEL_LABEL = {
  draft:      'Draft',
  idle:       'Idle',
  running:    'Running',
  compacting: 'Compacting',
  error:      'Error'
};

export function levelLabel(level) {
  return LEVEL_LABEL[level] || 'Idle';
}

// Count how many user turns are in the transcript. Decoupled from
// inferMessageRole so this lib stays pure (no state imports).
export function countUserTurns(transcript) {
  if (!Array.isArray(transcript)) return 0;
  let n = 0;
  for (const message of transcript) {
    const value = String(message?.role || message?.author || message?.type || '').toLowerCase();
    if (value.includes('user')) n += 1;
  }
  return n;
}

export function buildStatusLine({
  session = null,
  transcript = [],
  stats = null,
  errorMessage = '',
  now = Date.now()
} = {}) {
  const level = classifyStatus(session);
  const segments = [];

  // Lead segment is the level itself, in caps so it can carry visual weight
  // even though the line is only 11px. Always present.
  segments.push({ kind: 'level', value: levelLabel(level).toUpperCase() });

  // Compacting and error suppress the rest of the metadata — they're
  // operational states; turn count + cost are noise during them.
  if (level === 'compacting') {
    return { level, segments, pulse: true, label: levelLabel(level) };
  }
  if (level === 'error') {
    if (errorMessage) {
      segments.push({ kind: 'detail', value: truncateDetail(errorMessage, 96) });
    }
    return { level, segments, pulse: false, label: levelLabel(level) };
  }

  const turns = countUserTurns(transcript);
  if (turns > 0) {
    segments.push({ kind: 'turns', value: turns === 1 ? '1 turn' : `${formatNumber(turns)} turns` });
  } else if (level === 'draft') {
    // Draft chats have no transcript; we already labelled them DRAFT,
    // skip the "0 turns" noise.
  }

  // Cost is shown when known, regardless of state — it's the most-asked
  // question the user comes back to the header for.
  const cost = Number(stats?.cost ?? stats?.costUsd ?? stats?.totalCost ?? stats?.totalCostUsd);
  if (Number.isFinite(cost) && cost > 0) {
    segments.push({ kind: 'cost', value: formatCurrency(cost) });
  }

  // Last-activity timestamp. Skip when the session was updated within
  // the last 5 seconds (the relative formatter resolves to "just now"
  // and the line ends up doubling up with RUNNING).
  const updatedAt = session?.updatedAt;
  if (updatedAt && level !== 'running') {
    const date = new Date(updatedAt);
    if (!Number.isNaN(date.getTime()) && now - date.getTime() > 5_000) {
      segments.push({ kind: 'time', value: formatRelativeTime(updatedAt, now) });
    }
  }

  const pulse = level === 'running';
  return { level, segments, pulse, label: levelLabel(level) };
}

function truncateDetail(value, max) {
  const s = String(value || '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// ─── breadcrumb (row 1) ──────────────────────────────────────────────────────
//
// Returns: { kind: 'standalone' | 'project' | 'project-no-git', items[] }
//
//   items: [
//     { kind: 'folder', label, hint? },          // folder pill
//     { kind: 'branch', label, dirty: boolean }, // branch capsule (project only)
//     { kind: 'changes', label, count: number }  // dirty count (omitted when clean)
//   ]
//
// Standalone chat returns kind='standalone' and an empty items[] — the
// renderer hides row 1 entirely in that case.

export function buildBreadcrumb({ workspace = null, git = null } = {}) {
  if (!workspace || workspace.standalone) {
    return { kind: 'standalone', items: [] };
  }

  const items = [];
  items.push({
    kind: 'folder',
    label: workspace.title || workspaceFolderName(workspace) || 'Project',
    hint: workspaceFolderHint(workspace)
  });

  if (!git || !git.available) {
    return { kind: 'project-no-git', items };
  }

  items.push({
    kind: 'branch',
    label: git.current || '(detached)',
    dirty: !!(git.status && git.status.trim().length > 0)
  });

  const counts = parseGitStatusCount(git.status || '');
  if (counts.total > 0) {
    items.push({
      kind: 'changes',
      label: formatChangeCount(counts.total),
      count: counts.total
    });
  }

  return { kind: 'project', items };
}

function workspaceFolderName(workspace) {
  const path = String(workspace?.dataDir || workspace?.path || '');
  if (!path) return '';
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] || '';
}

function workspaceFolderHint(workspace) {
  const path = String(workspace?.dataDir || workspace?.path || '');
  if (!path) return '';
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return path;
  return `…/${parts.slice(-2).join('/')}`;
}
