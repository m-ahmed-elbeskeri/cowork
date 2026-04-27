// Pure aggregation helper for the sidebar + workspace list. Takes a
// workspace record plus the sessions that belong to it, and returns a
// level + label suitable for rendering a status pill.
//
// Level values map 1:1 to `.status-<level>` CSS classes the rest of the
// app already uses.

export function workspaceAggregateStatus(workspace, sessions) {
  const statuses = (sessions || []).map((session) => String(session?.status || '').toLowerCase());
  const isStreaming = (sessions || []).some((session) => session?.isStreaming);

  if (isStreaming || statuses.includes('running')) {
    return { level: 'running', label: 'Running' };
  }
  if (statuses.includes('compacting')) {
    return { level: 'compacting', label: 'Compacting' };
  }
  if (statuses.includes('error')) {
    return { level: 'error', label: 'Error' };
  }
  if (workspace?.worktree?.branch) {
    return { level: 'idle', label: 'Idle' };
  }
  return { level: '', label: '' };
}
