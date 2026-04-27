// High-level document mutations.
//
// Each operation:
//   - mutates the in-memory ZipFs and DocSession.paragraphs in place
//   - marks the relevant parts as touched (so toBuffer re-serialises them)
//   - returns { result?, inverse } describing what changed for undo/redo
//
// The DocSession is the source of truth; the renderer consumes the DocView
// projection produced by parts.buildDocView. After any mutation, callers
// must re-read the paragraph list from `parts.readParagraphs(record.zip)`
// and assign to `record.paragraphs` so server-emitted snapshots reflect
// the post-mutation state.

import {
  readParagraphs,
  writeParagraphs,
  readDocTitle,
  setDocTitle,
  isKnownStyle,
  STYLES
} from './parts.js';

// ─── Helpers ─────────────────────────────────────────────────────────────

function refresh(record) {
  record.paragraphs = readParagraphs(record.zip);
  return record.paragraphs;
}

function findParagraphIndex(paragraphs, paragraphId) {
  return paragraphs.findIndex((p) => p.id === paragraphId);
}

function snapshotParagraphs(paragraphs) {
  // Deep clone so the inverse is immune to subsequent mutation.
  return paragraphs.map((p) => ({
    id: p.id,
    style: p.style,
    alignment: p.alignment,
    listLevel: p.listLevel,
    runs: (p.runs || []).map((r) => ({ ...r }))
  }));
}

function commit(record, paragraphs) {
  writeParagraphs(record.zip, paragraphs);
  refresh(record);
  record.dirty = true;
}

// ─── Paragraph-level operations ──────────────────────────────────────────

export function setParagraphText(record, { paragraphId, paragraphs: bodies, runs }) {
  const list = readParagraphs(record.zip);
  const idx = findParagraphIndex(list, paragraphId);
  if (idx < 0) throw new Error(`setParagraphText: paragraph ${paragraphId} not found`);

  const before = snapshotParagraphs([list[idx]])[0];
  const target = list[idx];

  if (Array.isArray(runs)) {
    target.runs = runs.map((r) => ({
      text: String(r.text == null ? '' : r.text),
      bold: !!r.bold,
      italic: !!r.italic,
      underline: !!r.underline,
      strike: !!r.strike
    }));
  } else if (Array.isArray(bodies)) {
    // Flatten array-of-strings into a single newline-joined run.
    target.runs = [{ text: bodies.join('\n') }];
  } else {
    throw new Error('setParagraphText: provide either `runs` or `paragraphs`');
  }

  commit(record, list);
  return {
    paragraphId,
    inverse: { op: 'restoreParagraph', snapshot: before, index: idx }
  };
}

export function setParagraphStyle(record, { paragraphId, style, alignment, listLevel }) {
  const list = readParagraphs(record.zip);
  const idx = findParagraphIndex(list, paragraphId);
  if (idx < 0) throw new Error(`setParagraphStyle: paragraph ${paragraphId} not found`);

  const before = snapshotParagraphs([list[idx]])[0];
  const target = list[idx];

  if (style !== undefined) {
    if (style != null && !isKnownStyle(style)) {
      throw new Error(`setParagraphStyle: unknown style "${style}". Known: ${STYLES.KNOWN.join(', ')}`);
    }
    target.style = style || 'Normal';
  }
  if (alignment !== undefined) target.alignment = alignment || null;
  if (listLevel !== undefined) {
    target.listLevel = (typeof listLevel === 'number' && Number.isFinite(listLevel))
      ? Math.max(0, Math.floor(listLevel))
      : null;
  }

  commit(record, list);
  return {
    paragraphId,
    inverse: { op: 'restoreParagraph', snapshot: before, index: idx }
  };
}

export function insertParagraph(record, { afterParagraphId, atIndex, style = 'Normal', text = '', alignment = null, listLevel = null }) {
  const list = readParagraphs(record.zip);

  let insertAt;
  if (typeof atIndex === 'number' && Number.isFinite(atIndex)) {
    insertAt = Math.max(0, Math.min(list.length, Math.floor(atIndex)));
  } else if (afterParagraphId === null || afterParagraphId === undefined) {
    insertAt = list.length;
  } else {
    const idx = findParagraphIndex(list, afterParagraphId);
    if (idx < 0) throw new Error(`insertParagraph: paragraph ${afterParagraphId} not found`);
    insertAt = idx + 1;
  }

  if (style && !isKnownStyle(style)) {
    throw new Error(`insertParagraph: unknown style "${style}"`);
  }

  // Synthesise a new paragraph. id is regenerated on the next refresh.
  const newP = {
    id: `_pending_${Date.now()}`,
    style: style || 'Normal',
    alignment: alignment || null,
    listLevel: typeof listLevel === 'number' ? listLevel : null,
    runs: text ? [{ text }] : []
  };
  list.splice(insertAt, 0, newP);
  commit(record, list);

  // After commit, re-read; the inserted paragraph now has a stable id at index insertAt.
  const insertedId = record.paragraphs[insertAt] ? record.paragraphs[insertAt].id : null;
  return {
    inserted: { paragraphId: insertedId, index: insertAt },
    inverse: { op: 'deleteParagraphAt', index: insertAt }
  };
}

export function deleteParagraph(record, { paragraphId }) {
  const list = readParagraphs(record.zip);
  const idx = findParagraphIndex(list, paragraphId);
  if (idx < 0) throw new Error(`deleteParagraph: paragraph ${paragraphId} not found`);

  const removed = snapshotParagraphs([list[idx]])[0];

  // Don't allow deleting the last paragraph — Word requires at least one
  // <w:p> before <w:sectPr>. Empty it instead.
  if (list.length === 1) {
    const before = snapshotParagraphs([list[0]])[0];
    list[0].runs = [];
    list[0].style = 'Normal';
    list[0].alignment = null;
    list[0].listLevel = null;
    commit(record, list);
    return {
      removed: { paragraphId, index: idx, lastEmptied: true },
      inverse: { op: 'restoreParagraph', snapshot: before, index: 0 }
    };
  }

  list.splice(idx, 1);
  commit(record, list);
  return {
    removed: { paragraphId, index: idx },
    inverse: { op: 'insertParagraphAt', snapshot: removed, index: idx }
  };
}

export function moveParagraph(record, { paragraphId, toIndex }) {
  const list = readParagraphs(record.zip);
  const fromIdx = findParagraphIndex(list, paragraphId);
  if (fromIdx < 0) throw new Error(`moveParagraph: paragraph ${paragraphId} not found`);
  const target = Math.max(0, Math.min(list.length - 1, Math.floor(toIndex)));
  if (target === fromIdx) return { paragraphId, inverse: null };

  const [picked] = list.splice(fromIdx, 1);
  list.splice(target, 0, picked);
  commit(record, list);
  // Paragraph ids are positional (re-assigned p1..pN on every read), so the
  // moved paragraph's id changes after the commit. Use the post-commit id at
  // `target` for the inverse so a follow-up move can find it.
  const newId = record.paragraphs[target] ? record.paragraphs[target].id : paragraphId;
  return {
    paragraphId: newId,
    inverse: { op: 'moveParagraph', paragraphId: newId, toIndex: fromIdx }
  };
}

export function setTitle(record, title) {
  const before = readDocTitle(record.zip);
  setDocTitle(record.zip, title || '');
  record.dirty = true;
  return {
    title: title || '',
    inverse: { op: 'setTitle', title: before }
  };
}

// ─── Undo helpers ────────────────────────────────────────────────────────

export function restoreParagraph(record, { snapshot, index }) {
  const list = readParagraphs(record.zip);
  if (index < 0 || index >= list.length) {
    throw new Error(`restoreParagraph: index ${index} out of range`);
  }
  const before = snapshotParagraphs([list[index]])[0];
  list[index] = {
    id: list[index].id,                 // keep current id so subsequent ops still address it
    style: snapshot.style,
    alignment: snapshot.alignment,
    listLevel: snapshot.listLevel,
    runs: (snapshot.runs || []).map((r) => ({ ...r }))
  };
  commit(record, list);
  return {
    paragraphId: list[index].id,
    inverse: { op: 'restoreParagraph', snapshot: before, index }
  };
}

export function insertParagraphAt(record, { snapshot, index }) {
  const list = readParagraphs(record.zip);
  const at = Math.max(0, Math.min(list.length, index));
  list.splice(at, 0, {
    id: `_pending_${Date.now()}`,
    style: snapshot.style,
    alignment: snapshot.alignment,
    listLevel: snapshot.listLevel,
    runs: (snapshot.runs || []).map((r) => ({ ...r }))
  });
  commit(record, list);
  const insertedId = record.paragraphs[at] ? record.paragraphs[at].id : null;
  return {
    inserted: { paragraphId: insertedId, index: at },
    inverse: { op: 'deleteParagraphAt', index: at }
  };
}

export function deleteParagraphAt(record, { index }) {
  const list = readParagraphs(record.zip);
  if (index < 0 || index >= list.length) {
    throw new Error(`deleteParagraphAt: index ${index} out of range`);
  }
  if (list.length === 1) {
    const before = snapshotParagraphs([list[0]])[0];
    list[0].runs = [];
    list[0].style = 'Normal';
    list[0].alignment = null;
    list[0].listLevel = null;
    commit(record, list);
    return {
      removed: { index, lastEmptied: true },
      inverse: { op: 'restoreParagraph', snapshot: before, index: 0 }
    };
  }
  const removed = snapshotParagraphs([list[index]])[0];
  list.splice(index, 1);
  commit(record, list);
  return {
    removed: { index },
    inverse: { op: 'insertParagraphAt', snapshot: removed, index }
  };
}

// ─── Op dispatcher ───────────────────────────────────────────────────────

export function applyDocOperationInternal(record, op) {
  if (!op || !op.op) throw new Error('applyDocOperation: { op } required');
  switch (op.op) {
    case 'setParagraphText':  return setParagraphText(record, op);
    case 'setParagraphStyle': return setParagraphStyle(record, op);
    case 'insertParagraph':   return insertParagraph(record, op);
    case 'deleteParagraph':   return deleteParagraph(record, op);
    case 'moveParagraph':     return moveParagraph(record, op);
    case 'setTitle':          return setTitle(record, op.title);
    case 'restoreParagraph':  return restoreParagraph(record, op);
    case 'insertParagraphAt': return insertParagraphAt(record, op);
    case 'deleteParagraphAt': return deleteParagraphAt(record, op);
    default:
      throw new Error(`applyDocOperation: unknown op "${op.op}"`);
  }
}

export function describeOp(op) {
  if (!op || !op.op) return 'edit';
  switch (op.op) {
    case 'setParagraphText':  return 'Set text';
    case 'setParagraphStyle': return 'Set paragraph style';
    case 'insertParagraph':   return 'Insert paragraph';
    case 'deleteParagraph':   return 'Delete paragraph';
    case 'moveParagraph':     return 'Move paragraph';
    case 'setTitle':          return 'Set document title';
    default:                  return op.op;
  }
}
