// Tests for the renderer-side history coordinator.
//
// We don't go through the IPC bridge — services.js is small enough that
// stubbing applyOperation directly is cleaner. The coordinator's job is
// to short-circuit when stacks are empty and to mirror server-reported
// depths into state.

import test from 'node:test';
import assert from 'node:assert/strict';

import { state } from '../renderer/state/store.js';
import { canUndo, canRedo, syncDepths } from '../renderer/features/ppt-editor/history.js';

test('canUndo / canRedo: false when depth is zero', () => {
  state.pptEditor.undoDepth = 0;
  state.pptEditor.redoDepth = 0;
  assert.equal(canUndo(), false);
  assert.equal(canRedo(), false);
});

test('canUndo / canRedo: true when depth > 0', () => {
  state.pptEditor.undoDepth = 3;
  state.pptEditor.redoDepth = 1;
  assert.equal(canUndo(), true);
  assert.equal(canRedo(), true);
});

test('syncDepths writes server-reported numbers into state', () => {
  state.pptEditor.undoDepth = 0;
  state.pptEditor.redoDepth = 0;
  syncDepths({ undoDepth: 7, redoDepth: 4 });
  assert.equal(state.pptEditor.undoDepth, 7);
  assert.equal(state.pptEditor.redoDepth, 4);
});

test('syncDepths is a no-op when fields are missing', () => {
  state.pptEditor.undoDepth = 5;
  state.pptEditor.redoDepth = 2;
  syncDepths({ /* no depths */ });
  assert.equal(state.pptEditor.undoDepth, 5);
  assert.equal(state.pptEditor.redoDepth, 2);
});

test('syncDepths tolerates a null deck', () => {
  state.pptEditor.undoDepth = 9;
  syncDepths(null);
  assert.equal(state.pptEditor.undoDepth, 9);
});
