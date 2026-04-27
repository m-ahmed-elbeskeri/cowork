// Real modal dialogs for save-as and discard-changes — replaces the
// `window.prompt` / `window.confirm` calls the v1 editor used.
//
// Both dialogs are rendered into the same #pptDialogRoot mount in
// index.html. We render via innerHTML and bind a small set of handlers;
// no virtual DOM, no framework, just a focus trap and Escape-to-close.
//
// The modals use a <dialog> element so the browser handles modal stacking,
// inert content underneath, and the Esc key. On older WebViews (<dialog>
// support) we fall back to a positioned div with manual focus management.

import { state, render } from '../../state/store.js';
import { activeWorkspace } from '../../state/helpers.js';
import { saveDeck, getSnapshot, listWorkspacePptxFiles } from './services.js';
import { icons } from './icons.js';

let dialogRoot = null;
let dialogEl = null;
let lastFocused = null;

function ensureMount() {
  if (dialogRoot) return dialogRoot;
  dialogRoot = document.getElementById('pptDialogRoot');
  if (!dialogRoot) {
    dialogRoot = document.createElement('div');
    dialogRoot.id = 'pptDialogRoot';
    document.body.appendChild(dialogRoot);
  }
  return dialogRoot;
}

function open(html) {
  ensureMount();
  lastFocused = document.activeElement;
  dialogRoot.innerHTML = html;
  dialogEl = dialogRoot.querySelector('dialog');
  if (dialogEl) {
    if (typeof dialogEl.showModal === 'function') {
      try { dialogEl.showModal(); } catch { dialogEl.setAttribute('open', ''); }
    } else {
      dialogEl.setAttribute('open', '');
    }
    const focusTarget = dialogEl.querySelector('[data-autofocus]') || dialogEl.querySelector('input,button,textarea,select');
    if (focusTarget) {
      requestAnimationFrame(() => focusTarget.focus());
    }
    dialogEl.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  }
  return dialogEl;
}

export function close() {
  if (dialogEl) {
    if (typeof dialogEl.close === 'function') dialogEl.close();
    else dialogEl.removeAttribute('open');
  }
  if (dialogRoot) dialogRoot.innerHTML = '';
  dialogEl = null;
  if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
  lastFocused = null;
}

// ── save-as ─────────────────────────────────────────────────────────────

export async function openSaveDialog() {
  const deck = state.pptEditor.deck;
  if (!deck) return;
  if (deck.relativePath) {
    // Already saved — reuse the path. Just commit silently.
    await commitSave(null);
    return;
  }
  const ws = activeWorkspace();
  let existingFiles = [];
  try {
    if (ws) existingFiles = await listWorkspacePptxFiles(ws.id);
  } catch { /* non-fatal */ }
  const suggested = `presentations/${slugifyForPath(deck.title || 'deck')}.pptx`;
  state.pptEditor.saveDialog = {
    open: true,
    relativePath: suggested,
    busy: false,
    error: null,
    existing: existingFiles
  };
  renderSaveDialog();
}

function renderSaveDialog() {
  const sd = state.pptEditor.saveDialog;
  if (!sd || !sd.open) { close(); return; }
  const conflict = sd.existing && sd.existing.includes(sd.relativePath);
  const html = `
    <dialog class="ppt-dialog ppt-save-dialog" aria-labelledby="ppt-save-title">
      <form method="dialog" class="ppt-dialog-card" data-role="save-form">
        <header class="ppt-dialog-header">
          <h2 class="ppt-dialog-title" id="ppt-save-title">Save presentation</h2>
          <button type="button" class="ppt-dialog-close" data-action="cancel" aria-label="Close">${icons.close({ size: 18 })}</button>
        </header>
        <div class="ppt-dialog-body">
          <label class="ppt-dialog-label" for="ppt-save-path">Save as (relative to workspace)</label>
          <div class="ppt-dialog-input-wrap">
            <input type="text"
                   id="ppt-save-path"
                   class="ppt-dialog-input"
                   data-role="save-path"
                   data-autofocus
                   value="${escAttr(sd.relativePath)}"
                   spellcheck="false"
                   autocomplete="off"
                   ${sd.busy ? 'disabled' : ''}
            >
            <span class="ppt-dialog-hint">Files land under <code>${escHtml(activeWorkspaceLabel())}/</code>. Must end in <code>.pptx</code>.</span>
          </div>
          ${conflict ? `<div class="ppt-dialog-warn" role="status">A file named <strong>${escHtml(sd.relativePath)}</strong> already exists — saving will replace it.</div>` : ''}
          ${sd.error ? `<div class="ppt-dialog-error" role="alert">${escHtml(sd.error)}</div>` : ''}
          <div class="ppt-dialog-meta">
            <span>${(state.pptEditor.deck.slides || []).length} slide${(state.pptEditor.deck.slides || []).length === 1 ? '' : 's'}</span>
            <span>${escHtml(state.pptEditor.deck.title || 'Untitled deck')}</span>
          </div>
        </div>
        <footer class="ppt-dialog-footer">
          <button type="button" class="ppt-dialog-btn" data-action="cancel" ${sd.busy ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="ppt-dialog-btn ppt-dialog-btn-primary" data-action="save" ${sd.busy ? 'disabled' : ''}>
            ${sd.busy ? icons.spinner() : ''} ${sd.busy ? 'Saving…' : 'Save'}
          </button>
        </footer>
      </form>
    </dialog>
  `;
  open(html);
  bindSaveDialog();
}

function bindSaveDialog() {
  if (!dialogEl) return;
  const form = dialogEl.querySelector('[data-role="save-form"]');
  const input = dialogEl.querySelector('[data-role="save-path"]');
  if (input) {
    input.addEventListener('input', () => {
      state.pptEditor.saveDialog.relativePath = input.value;
      // Don't full-render — just toggle the conflict warning if needed.
      const sd = state.pptEditor.saveDialog;
      const conflict = sd.existing && sd.existing.includes(sd.relativePath);
      const warnEl = dialogEl.querySelector('.ppt-dialog-warn');
      if (conflict && !warnEl) {
        const div = document.createElement('div');
        div.className = 'ppt-dialog-warn';
        div.setAttribute('role', 'status');
        div.innerHTML = `A file named <strong>${escHtml(sd.relativePath)}</strong> already exists — saving will replace it.`;
        dialogEl.querySelector('.ppt-dialog-input-wrap').after(div);
      } else if (!conflict && warnEl) {
        warnEl.remove();
      } else if (conflict && warnEl) {
        warnEl.querySelector('strong').textContent = sd.relativePath;
      }
    });
  }
  dialogEl.querySelectorAll('[data-action="cancel"]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      state.pptEditor.saveDialog = { open: false, relativePath: '', busy: false, error: null };
      close();
    });
  });
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const sd = state.pptEditor.saveDialog;
      const path = sanitisePath(sd.relativePath);
      if (!path) {
        sd.error = 'Enter a relative path ending in .pptx';
        renderSaveDialog();
        return;
      }
      sd.busy = true;
      sd.relativePath = path;
      sd.error = null;
      renderSaveDialog();
      const ok = await commitSave(path);
      if (ok) {
        sd.open = false;
        close();
      } else {
        sd.busy = false;
        sd.error = state.pptEditor.error || 'Save failed.';
        renderSaveDialog();
      }
    });
  }
}

async function commitSave(target) {
  const id = state.pptEditor.deckId;
  if (!id) return false;
  state.pptEditor.busy = true;
  state.pptEditor.error = null;
  render();
  try {
    await saveDeck(id, target);
    state.pptEditor.dirty = false;
    state.pptEditor.lastSavedAt = Date.now();
    const fresh = await getSnapshot(id).catch(() => null);
    if (fresh) bindSnapshot(fresh);
    return true;
  } catch (err) {
    state.pptEditor.error = err.message || 'Save failed.';
    return false;
  } finally {
    state.pptEditor.busy = false;
    render();
  }
}

function bindSnapshot(deck) {
  state.pptEditor.deckId = deck.deckId;
  state.pptEditor.deck = deck;
  if (state.pptEditor.activeSlideIndex >= deck.slides.length) {
    state.pptEditor.activeSlideIndex = Math.max(0, deck.slides.length - 1);
  }
  if (typeof deck.undoDepth === 'number') state.pptEditor.undoDepth = deck.undoDepth;
  if (typeof deck.redoDepth === 'number') state.pptEditor.redoDepth = deck.redoDepth;
}

// ── confirm-discard ─────────────────────────────────────────────────────

// Returns a Promise<boolean>. Replaces window.confirm for the unsaved-close
// flow: a sheet with a clear "Save" / "Discard" / "Cancel" trio.
export function confirmDiscard({ title = 'Discard unsaved changes?', body = 'You have unsaved edits. Closing the editor will lose them.', confirmLabel = 'Discard', cancelLabel = 'Cancel', saveLabel = 'Save first', allowSave = true } = {}) {
  return new Promise((resolvePromise) => {
    state.pptEditor.confirmDialog = { open: true, title, body, allowSave, resolve: resolvePromise };
    const html = `
      <dialog class="ppt-dialog ppt-confirm-dialog" aria-labelledby="ppt-confirm-title">
        <div class="ppt-dialog-card">
          <header class="ppt-dialog-header">
            <h2 class="ppt-dialog-title" id="ppt-confirm-title">${escHtml(title)}</h2>
          </header>
          <div class="ppt-dialog-body">
            <p class="ppt-dialog-body-text">${escHtml(body)}</p>
          </div>
          <footer class="ppt-dialog-footer">
            <button type="button" class="ppt-dialog-btn" data-confirm="cancel" data-autofocus>${escHtml(cancelLabel)}</button>
            ${allowSave ? `<button type="button" class="ppt-dialog-btn" data-confirm="save">${escHtml(saveLabel)}</button>` : ''}
            <button type="button" class="ppt-dialog-btn ppt-dialog-btn-danger" data-confirm="discard">${escHtml(confirmLabel)}</button>
          </footer>
        </div>
      </dialog>
    `;
    const el = open(html);
    if (!el) {
      resolvePromise(false);
      state.pptEditor.confirmDialog = { open: false, message: '', resolve: null };
      return;
    }
    el.querySelectorAll('[data-confirm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const choice = btn.getAttribute('data-confirm');
        state.pptEditor.confirmDialog = { open: false, message: '', resolve: null };
        close();
        resolvePromise(choice);
      });
    });
  });
}

// ── helpers ─────────────────────────────────────────────────────────────

function activeWorkspaceLabel() {
  const ws = activeWorkspace();
  return ws ? (ws.title || ws.path || 'workspace') : 'workspace';
}

function sanitisePath(input) {
  if (!input || typeof input !== 'string') return '';
  let p = input.trim().replace(/^\/+/, '').replace(/\\/g, '/');
  if (!p) return '';
  if (!/\.pptx$/i.test(p)) p = `${p}.pptx`;
  if (p.includes('..')) return '';
  return p;
}

function slugifyForPath(input) {
  return String(input || 'deck')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s.-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'deck';
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escAttr(s) {
  return escHtml(s).replace(/"/g, '&quot;');
}

// Exposed for tests.
export { sanitisePath, slugifyForPath };
