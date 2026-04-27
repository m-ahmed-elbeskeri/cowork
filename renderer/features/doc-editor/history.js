// Renderer-side undo/redo coordinator. The server owns the authoritative
// history stack — this module just knows how to fire { op: 'undo' } /
// { op: 'redo' } and read the depths from the snapshot so the toolbar
// buttons reflect the actual state.

import { state } from '../../state/store.js';
import { applyOperation } from './services.js';

export function canUndo() {
  return (state.docEditor.undoDepth || 0) > 0;
}

export function canRedo() {
  return (state.docEditor.redoDepth || 0) > 0;
}

export async function undo() {
  if (!canUndo() || !state.docEditor.docId) return;
  await applyOperation(state.docEditor.docId, { op: 'undo' });
}

export async function redo() {
  if (!canRedo() || !state.docEditor.docId) return;
  await applyOperation(state.docEditor.docId, { op: 'redo' });
}

export function syncDepths(snapshot) {
  if (!snapshot) return;
  state.docEditor.undoDepth = snapshot.undoDepth || 0;
  state.docEditor.redoDepth = snapshot.redoDepth || 0;
}
