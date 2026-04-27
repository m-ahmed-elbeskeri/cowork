// Pure helpers for parsing `git status --porcelain` output. Used by the chat
// header to show a "Commit N" file-count badge on the primary commit button
// and a `· N changes` segment in the breadcrumb.
//
// Porcelain v1 format: every changed path is a single line whose first two
// characters are the staging-area + working-tree status codes (XY), then a
// space, then the path. Unmerged entries use the same shape; renames use
// `XY src -> dst`. Untracked files start with `??`. Empty/blank lines mean
// no changes.

export function parseGitStatusCount(status) {
  const lines = String(status || '').split(/\r?\n/);
  let modified = 0;
  let untracked = 0;
  let conflicted = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    // Two-char status code at start; everything past column 3 is the path.
    const code = raw.slice(0, 2);
    if (code === '??') {
      untracked += 1;
      continue;
    }
    if (code.includes('U') || code === 'AA' || code === 'DD') {
      conflicted += 1;
      continue;
    }
    modified += 1;
  }
  const total = modified + untracked + conflicted;
  return { total, modified, untracked, conflicted };
}

// Short, glanceable label for the commit button. "3 files" reads better than
// "3" alone; "1 file" is the singular case; we never render this when total
// is zero — callers should hide the badge in that case.
export function formatChangeCount(total) {
  const n = Number(total) || 0;
  if (n <= 0) return '';
  return n === 1 ? '1 file' : `${n} files`;
}

// Short numeric badge for the commit button label suffix. Returns "" when
// zero so the label degrades gracefully when there is nothing to commit.
export function formatChangeBadge(total) {
  const n = Number(total) || 0;
  return n > 0 ? String(n) : '';
}
