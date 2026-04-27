// Diff renderer for the workspace-review Changes tab. Consumes the pure
// parser in renderer/lib/diff-parser.js, emits HTML for:
//   • unified or side-by-side view
//   • per-line hover comment buttons
//   • ignore-whitespace / wrap-lines toggles
//   • expand/collapse all files
//
// All interactivity lives in the workspace-review.js panel click handler —
// this module returns pure strings.

import { escapeHtml } from '../../lib/format.js';
import { parseUnifiedDiff, toSideBySide, fileStats, applyIgnoreWhitespace } from '../../lib/diff-parser.js';
import { groupByFile } from '../../lib/review-batch.js';

const STATUS_LABEL = {
  added:    'Added',
  deleted:  'Deleted',
  modified: 'Modified',
  renamed:  'Renamed'
};

export function renderDiffView({
  rawDiff,
  mode = 'unified',        // 'unified' | 'split'
  wrapLines = false,
  ignoreWhitespace = false,
  expanded,                // Set<path> — which files are expanded
  comments = [],
  pendingComment = null    // { path, side, line } currently being authored
}) {
  const parsed = parseUnifiedDiff(rawDiff);
  if (!parsed.files.length) {
    return '<div class="review-empty">No patch to show — working tree is clean.</div>';
  }
  const commentsByFile = groupByFile(comments);

  return `
    <div class="diff-view${wrapLines ? ' wrap-lines' : ''}">
      ${parsed.files.map((file) => renderFile(file, {
        mode, ignoreWhitespace,
        expanded: expanded ? expanded.has(file.newPath || file.oldPath) : true,
        comments: commentsByFile.get(file.newPath || file.oldPath) || [],
        pendingComment
      })).join('')}
    </div>
  `;
}

function renderFile(file, { mode, ignoreWhitespace, expanded, comments, pendingComment }) {
  const path = file.newPath && file.newPath !== '/dev/null'
    ? file.newPath
    : (file.oldPath || 'unknown');
  const { added, removed } = fileStats(file);
  const statusLabel = STATUS_LABEL[file.status] || 'Changed';
  const pendingForFile = pendingComment?.path === path ? pendingComment : null;

  return `
    <section class="diff-file${expanded ? ' expanded' : ' collapsed'}" data-diff-path="${escapeHtml(path)}">
      <header class="diff-file-head" data-review-action="toggle-diff-file" data-diff-path="${escapeHtml(path)}">
        <span class="diff-file-caret">${expanded ? '▾' : '▸'}</span>
        <span class="diff-file-status diff-status-${file.status}">${statusLabel}</span>
        <span class="diff-file-path">${escapeHtml(path)}</span>
        <span class="diff-file-stats">
          <span class="diff-stat-added">+${added}</span>
          <span class="diff-stat-removed">−${removed}</span>
          ${comments.length ? `<span class="diff-stat-comments">💬 ${comments.length}</span>` : ''}
        </span>
      </header>
      ${expanded ? renderFileBody(file, { mode, ignoreWhitespace, comments, pendingComment: pendingForFile, path }) : ''}
    </section>
  `;
}

function renderFileBody(file, { mode, ignoreWhitespace, comments, pendingComment, path }) {
  if (file.isBinary) {
    return '<div class="diff-hunk-empty">Binary file — diff not shown.</div>';
  }
  if (!file.hunks.length) {
    return '<div class="diff-hunk-empty">No textual changes.</div>';
  }
  const hunks = ignoreWhitespace ? file.hunks.map(applyIgnoreWhitespace) : file.hunks;
  const byLine = buildCommentIndex(comments);

  return hunks.map((hunk) => {
    const header = hunk.header ? `  ${hunk.header}` : '';
    const hunkHead = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@${header}`;
    const body = mode === 'split'
      ? renderSplit(hunk, { path, byLine, pendingComment })
      : renderUnified(hunk, { path, byLine, pendingComment });
    return `
      <div class="diff-hunk">
        <div class="diff-hunk-head">${escapeHtml(hunkHead)}</div>
        ${body}
      </div>
    `;
  }).join('');
}

function renderUnified(hunk, { path, byLine, pendingComment }) {
  return `<table class="diff-table diff-unified">${hunk.lines.map((line) => {
    if (line.kind === 'meta') {
      return `<tr class="diff-row meta"><td colspan="4" class="diff-meta">${escapeHtml(line.text || '')}</td></tr>`;
    }
    const oldNo = line.oldNo ?? '';
    const newNo = line.newNo ?? '';
    const side = line.kind === 'del' ? 'old' : 'new';
    const lineNo = line.kind === 'del' ? line.oldNo : line.newNo;
    const anchor = lineNo ? `${path}#${side}#${lineNo}` : '';
    const inlineComments = lineNo ? (byLine.get(`${side}:${lineNo}`) || []) : [];
    const isPending = pendingComment && pendingComment.side === side && pendingComment.line === lineNo;
    return `
      <tr class="diff-row diff-row-${line.kind}" ${anchor ? `data-diff-anchor="${escapeHtml(anchor)}"` : ''}>
        <td class="diff-gutter diff-gutter-old">${oldNo}</td>
        <td class="diff-gutter diff-gutter-new">${newNo}</td>
        <td class="diff-marker">${markerChar(line.kind)}</td>
        <td class="diff-content">
          <span class="diff-content-text">${escapeHtml(line.text || '')}</span>
          ${lineNo ? `<button type="button" class="diff-comment-btn" data-review-action="start-diff-comment" data-path="${escapeHtml(path)}" data-side="${side}" data-line="${lineNo}" title="Add review comment" aria-label="Add review comment">💬</button>` : ''}
          ${inlineComments.length ? renderInlineComments(inlineComments) : ''}
          ${isPending ? renderCommentEditor({ path, side, line: lineNo }) : ''}
        </td>
      </tr>
    `;
  }).join('')}</table>`;
}

function renderSplit(hunk, { path, byLine, pendingComment }) {
  const rows = toSideBySide(hunk);
  return `<table class="diff-table diff-split">${rows.map((row) => {
    if (row.kind === 'meta') {
      return `<tr class="diff-row meta"><td colspan="6" class="diff-meta">${escapeHtml(row.left.text || '')}</td></tr>`;
    }
    return `
      <tr class="diff-row diff-row-${row.kind}">
        ${renderSplitCell(row.left, 'old', path, byLine, pendingComment)}
        ${renderSplitCell(row.right, 'new', path, byLine, pendingComment)}
      </tr>
    `;
  }).join('')}</table>`;
}

function renderSplitCell(cell, side, path, byLine, pendingComment) {
  if (!cell || cell.kind === 'empty') {
    return `<td class="diff-gutter diff-gutter-${side}"></td><td class="diff-marker"></td><td class="diff-content diff-empty"></td>`;
  }
  const lineNo = side === 'old' ? cell.oldNo : cell.newNo;
  const anchor = lineNo ? `${path}#${side}#${lineNo}` : '';
  const inlineComments = lineNo ? (byLine.get(`${side}:${lineNo}`) || []) : [];
  const isPending = pendingComment && pendingComment.side === side && pendingComment.line === lineNo;
  return `
    <td class="diff-gutter diff-gutter-${side}">${lineNo ?? ''}</td>
    <td class="diff-marker">${markerChar(cell.kind)}</td>
    <td class="diff-content" ${anchor ? `data-diff-anchor="${escapeHtml(anchor)}"` : ''}>
      <span class="diff-content-text">${escapeHtml(cell.text || '')}</span>
      ${lineNo ? `<button type="button" class="diff-comment-btn" data-review-action="start-diff-comment" data-path="${escapeHtml(path)}" data-side="${side}" data-line="${lineNo}" title="Add review comment" aria-label="Add review comment">💬</button>` : ''}
      ${inlineComments.length ? renderInlineComments(inlineComments) : ''}
      ${isPending ? renderCommentEditor({ path, side, line: lineNo }) : ''}
    </td>
  `;
}

function renderInlineComments(comments) {
  return `
    <ul class="diff-comments" role="list">
      ${comments.map((c) => `
        <li class="diff-comment" data-comment-id="${escapeHtml(c.id)}">
          <span class="diff-comment-text">${escapeHtml(c.text)}</span>
          <button type="button" class="ghost-icon-btn diff-comment-remove" data-review-action="remove-diff-comment" data-comment-id="${escapeHtml(c.id)}" title="Remove comment" aria-label="Remove comment">×</button>
        </li>
      `).join('')}
    </ul>
  `;
}

function renderCommentEditor({ path, side, line }) {
  return `
    <form class="diff-comment-editor" data-review-form="save-diff-comment" data-path="${escapeHtml(path)}" data-side="${side}" data-line="${line}">
      <textarea name="text" rows="2" placeholder="Write a review comment…" autofocus></textarea>
      <div class="diff-comment-actions">
        <button type="button" class="secondary-btn mini" data-review-action="cancel-diff-comment">Cancel</button>
        <button type="submit" class="primary-btn mini">Add comment</button>
      </div>
    </form>
  `;
}

function buildCommentIndex(comments) {
  const map = new Map();
  for (const c of comments) {
    const key = `${c.side}:${c.line}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(c);
  }
  return map;
}

function markerChar(kind) {
  if (kind === 'add') return '+';
  if (kind === 'del') return '−';
  if (kind === 'modified') return '±';
  return ' ';
}
