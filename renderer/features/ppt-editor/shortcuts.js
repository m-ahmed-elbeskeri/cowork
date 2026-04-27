// Keyboard shortcut registry for the editor. Bound on the document while
// the editor is open; unbinds on close. Shortcuts respect text-editing
// contexts: when the user is typing in a textarea/input, app-wide hotkeys
// like Cmd+S still fire, but element-manipulation hotkeys (Backspace,
// arrows) are deferred to the focused control.
//
// Shortcut table — kept short and conventional:
//   Cmd+Z / Ctrl+Z         Undo
//   Cmd+Shift+Z / Ctrl+Y   Redo
//   Cmd+S / Ctrl+S         Save
//   Cmd+D / Ctrl+D         Duplicate active slide
//   Backspace / Delete     Remove selected element (canvas focus only)
//   Arrow keys             Nudge selected element by 1 px
//   Shift+Arrow keys       Nudge selected element by 10 px
//   Tab / Shift+Tab        Cycle through elements on the current slide
//   Esc                    Deselect / cancel inline-edit / close editor
//   Enter                  Inline-edit selected text element

import { state } from '../../state/store.js';
import { undo, redo, canUndo, canRedo } from './history.js';
import { pxToEmu } from './deck-view-model.js';
import { isInlineEditing } from './inline-edit.js';

export function bindShortcuts({ onSave, onClose, onDuplicateSlide, onAddSlide, onRemoveElement, onNudge, onCycleElement, onBeginInlineEdit }) {
  function isTextField(target) {
    if (!target) return false;
    const tag = target.tagName ? target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
    if (target.isContentEditable) return true;
    return false;
  }

  async function onKeydown(e) {
    if (!state.pptEditor.open) return;
    const meta = e.metaKey || e.ctrlKey;

    // App-wide hotkeys: fire even from inside text fields.
    if (meta && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
      if (canUndo()) { e.preventDefault(); await undo(); }
      return;
    }
    if ((meta && e.shiftKey && (e.key === 'z' || e.key === 'Z')) || (meta && (e.key === 'y' || e.key === 'Y'))) {
      if (canRedo()) { e.preventDefault(); await redo(); }
      return;
    }
    if (meta && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      onSave && onSave();
      return;
    }
    if (meta && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      onDuplicateSlide && onDuplicateSlide();
      return;
    }

    // Esc has nuanced behavior: cancel inline edit > deselect > close editor.
    if (e.key === 'Escape') {
      if (isInlineEditing()) return; // inline-edit handler owns it
      if (state.pptEditor.selectedElementId) {
        state.pptEditor.selectedElementId = null;
        // Re-render via the store
        e.preventDefault();
        return;
      }
      onClose && onClose();
      return;
    }

    // Element-manipulation shortcuts only apply outside text fields.
    if (isTextField(e.target)) return;

    if (e.key === 'Backspace' || e.key === 'Delete') {
      if (state.pptEditor.selectedElementId) {
        e.preventDefault();
        onRemoveElement && onRemoveElement();
      }
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      onCycleElement && onCycleElement(e.shiftKey ? -1 : +1);
      return;
    }
    if (e.key === 'Enter' && state.pptEditor.selectedElementId) {
      e.preventDefault();
      onBeginInlineEdit && onBeginInlineEdit();
      return;
    }
    if (e.key.startsWith('Arrow') && state.pptEditor.selectedElementId) {
      const step = e.shiftKey ? 10 : 1;
      let dx = 0, dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      if (dx || dy) {
        e.preventDefault();
        onNudge && onNudge({ dx: pxToEmu(dx), dy: pxToEmu(dy) });
      }
    }
  }

  document.addEventListener('keydown', onKeydown, true);
  return () => document.removeEventListener('keydown', onKeydown, true);
}
