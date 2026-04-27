// Unified-diff parser. Takes the raw output of `git diff` and returns a
// structured representation suitable for side-by-side or inline rendering
// with line-anchored review comments.
//
// Output shape:
//   files: [
//     {
//       oldPath, newPath, status: 'added'|'deleted'|'modified'|'renamed',
//       hunks: [
//         {
//           oldStart, oldLines, newStart, newLines, header,
//           lines: [
//             { kind: 'context'|'add'|'del'|'meta', text, oldNo?, newNo? }
//           ]
//         }
//       ]
//     }
//   ]
//
// Intentionally tolerant of non-standard prelude lines (mode changes, binary
// notes, similarity index) — anything unrecognised between file headers is
// dropped rather than thrown. The parser is used to render a review UI; it
// should never crash on unusual inputs.

const FILE_HEADER_RE  = /^diff --git a\/(.+?) b\/(.+?)$/;
const OLD_PATH_RE     = /^--- (?:a\/(.+)|\/dev\/null)\s*$/;
const NEW_PATH_RE     = /^\+\+\+ (?:b\/(.+)|\/dev\/null)\s*$/;
const HUNK_HEADER_RE  = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parseUnifiedDiff(raw) {
  const files = [];
  if (typeof raw !== 'string' || !raw.trim()) return { files };

  const lines = raw.split(/\r?\n/);
  let current = null;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    const fileMatch = line.match(FILE_HEADER_RE);
    if (fileMatch) {
      if (current) files.push(current);
      current = {
        oldPath: fileMatch[1],
        newPath: fileMatch[2],
        status: 'modified',
        isBinary: false,
        hunks: []
      };
      hunk = null;
      continue;
    }

    if (!current) continue;

    if (line.startsWith('new file mode')) {
      current.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      current.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from') || line.startsWith('rename to')) {
      current.status = 'renamed';
      continue;
    }
    if (line.startsWith('Binary files') && line.includes('differ')) {
      current.isBinary = true;
      continue;
    }

    const oldPathMatch = line.match(OLD_PATH_RE);
    if (oldPathMatch) {
      if (oldPathMatch[1]) current.oldPath = oldPathMatch[1];
      else current.status = 'added';
      continue;
    }
    const newPathMatch = line.match(NEW_PATH_RE);
    if (newPathMatch) {
      if (newPathMatch[1]) current.newPath = newPathMatch[1];
      else current.status = 'deleted';
      continue;
    }

    const hunkMatch = line.match(HUNK_HEADER_RE);
    if (hunkMatch) {
      hunk = {
        oldStart: parseInt(hunkMatch[1], 10),
        oldLines: hunkMatch[2] ? parseInt(hunkMatch[2], 10) : 1,
        newStart: parseInt(hunkMatch[3], 10),
        newLines: hunkMatch[4] ? parseInt(hunkMatch[4], 10) : 1,
        header: (hunkMatch[5] || '').trim(),
        lines: []
      };
      current.hunks.push(hunk);
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      continue;
    }

    if (!hunk) continue;

    // Body lines. Skip the trailing "\ No newline at end of file" marker —
    // emit it as a meta row the UI can render in muted style rather than
    // counting it against the line numbering.
    if (line.startsWith('\\')) {
      hunk.lines.push({ kind: 'meta', text: line.slice(1).trim() });
      continue;
    }

    if (line.startsWith('+')) {
      hunk.lines.push({ kind: 'add', text: line.slice(1), newNo });
      newNo += 1;
      continue;
    }
    if (line.startsWith('-')) {
      hunk.lines.push({ kind: 'del', text: line.slice(1), oldNo });
      oldNo += 1;
      continue;
    }
    if (line.startsWith(' ') || line === '') {
      hunk.lines.push({ kind: 'context', text: line.startsWith(' ') ? line.slice(1) : line, oldNo, newNo });
      oldNo += 1;
      newNo += 1;
      continue;
    }
    // Unknown line — ignore.
  }

  if (current) files.push(current);
  return { files };
}

// Build a side-by-side representation for a hunk, pairing adjacent del/add
// lines as modified rows and leaving singletons untouched on one side.
export function toSideBySide(hunk) {
  const rows = [];
  const L = hunk.lines;
  let i = 0;
  while (i < L.length) {
    const cur = L[i];
    if (cur.kind === 'meta') {
      rows.push({ left: cur, right: cur, kind: 'meta' });
      i += 1;
      continue;
    }
    if (cur.kind === 'context') {
      rows.push({ left: cur, right: cur, kind: 'context' });
      i += 1;
      continue;
    }
    if (cur.kind === 'del') {
      // Collect a run of del lines, then pair with the adjacent add run.
      const dels = [];
      while (i < L.length && L[i].kind === 'del') { dels.push(L[i]); i += 1; }
      const adds = [];
      while (i < L.length && L[i].kind === 'add') { adds.push(L[i]); i += 1; }
      const max = Math.max(dels.length, adds.length);
      for (let j = 0; j < max; j += 1) {
        rows.push({
          left:  dels[j] || { kind: 'empty', text: '' },
          right: adds[j] || { kind: 'empty', text: '' },
          kind:  dels[j] && adds[j] ? 'modified' : dels[j] ? 'del' : 'add'
        });
      }
      continue;
    }
    if (cur.kind === 'add') {
      const adds = [];
      while (i < L.length && L[i].kind === 'add') { adds.push(L[i]); i += 1; }
      for (const a of adds) {
        rows.push({ left: { kind: 'empty', text: '' }, right: a, kind: 'add' });
      }
      continue;
    }
    i += 1;
  }
  return rows;
}

// Count added / removed lines for a file. Handy for list rendering.
export function fileStats(file) {
  let added = 0, removed = 0;
  for (const hunk of file.hunks || []) {
    for (const line of hunk.lines || []) {
      if (line.kind === 'add') added += 1;
      if (line.kind === 'del') removed += 1;
    }
  }
  return { added, removed };
}

// Ignore-whitespace filter. Returns a cloned hunk where lines whose content
// is identical up to whitespace are collapsed to context, so the UI shows
// them as unchanged. Pure — never mutates the input.
export function applyIgnoreWhitespace(hunk) {
  const collapsed = { ...hunk, lines: [] };
  const lines = hunk.lines || [];
  for (let i = 0; i < lines.length; i += 1) {
    const cur = lines[i];
    if (cur.kind !== 'del' || lines[i + 1]?.kind !== 'add') {
      collapsed.lines.push(cur);
      continue;
    }
    const next = lines[i + 1];
    if (cur.text.replace(/\s+/g, '') === next.text.replace(/\s+/g, '')) {
      collapsed.lines.push({ kind: 'context', text: next.text, oldNo: cur.oldNo, newNo: next.newNo });
      i += 1;
      continue;
    }
    collapsed.lines.push(cur);
  }
  return collapsed;
}
