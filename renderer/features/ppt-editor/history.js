// Renderer-side history coordinator.
//
// The server is the source of truth for undo / redo (per-deck stacks held in
// pi-driver.js#applyDeckOperation). This module just exposes a clean
// dispatch surface — `undo()` / `redo()` — and mirrors `undoDepth` /
// `redoDepth` from the snapshot so the UI can disable the affordances when
// nothing is poppable.
//
// We never ship a renderer-only "optimistic" undo: that would diverge from
// the .pptx bytes the server holds and the next save would silently
// re-introduce undone state. The UI is best honest with the user.

import { state, render } from '../../state/store.js';
import { applyOperation } from './services.js';

export function canUndo() {
  return Number(state.pptEditor.undoDepth || 0) > 0;
}

export function canRedo() {
  return Number(state.pptEditor.redoDepth || 0) > 0;
}

export async function undo() {
  if (!state.pptEditor.deckId) return;
  if (!canUndo()) return;
  state.pptEditor.busy = true;
  state.pptEditor.error = null;
  render();
  try {
    await applyOperation(state.pptEditor.deckId, { op: 'undo' });
    // The deck:patch SSE event refreshes the snapshot; we don't bind
    // the result here.
  } catch (err) {
    state.pptEditor.error = err.message || 'Undo failed.';
  } finally {
    state.pptEditor.busy = false;
    render();
  }
}

export async function redo() {
  if (!state.pptEditor.deckId) return;
  if (!canRedo()) return;
  state.pptEditor.busy = true;
  state.pptEditor.error = null;
  render();
  try {
    await applyOperation(state.pptEditor.deckId, { op: 'redo' });
  } catch (err) {
    state.pptEditor.error = err.message || 'Redo failed.';
  } finally {
    state.pptEditor.busy = false;
    render();
  }
}

// Mirror server-reported depths into renderer state. Called from the SSE
// fan-out in index.js after every deck:patch.
export function syncDepths(deck) {
  if (!deck) return;
  if (typeof deck.undoDepth === 'number') state.pptEditor.undoDepth = deck.undoDepth;
  if (typeof deck.redoDepth === 'number') state.pptEditor.redoDepth = deck.redoDepth;
}
