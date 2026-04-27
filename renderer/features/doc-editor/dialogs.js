// Save-as + discard-changes dialogs for the document editor.
// Mirrors features/ppt-editor/dialogs.js architecture (native <dialog>,
// focus trap, escape handling, no framework).

import { state, render } from '../../state/store.js';
import { activeWorkspace } from '../../state/helpers.js';
import { saveDoc, listWorkspaceDocxFiles } from './services.js';
import { sanitisePath } from './doc-view-model.js';
import { icons } from './icons.js';

let dialogRoot = null;
let dialogEl = null;
let lastFocused = null;

function ensureMount() {
  if (dialogRoot) return dialogRoot;
  dialogRoot = document.getElementById('docDialogRoot');
  if (!dialogRoot) {
    dialogRoot = document.createElement('div');
    dialogRoot.id = 'docDialogRoot';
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
    if (focusTarget) requestAnimationFrame(() => focusTarget.focus());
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

// ── save-as ───────────────────────────────────────────────────────────────

export async function openSaveDialog() {
  const doc = state.docEditor.doc;
  if (!doc) return;
  if (doc.relativePath) {
    await commitSave(null);
    return;
  }
  const ws = activeWorkspace();
  let existingFiles = [];
  try { if (ws) existingFiles = await listWorkspaceDocxFiles(ws.id); } catch { /* non-fatal */ }
  const suggested = `documents/${slugifyForPath(doc.title || 'document')}.docx`;
  state.docEditor.saveDialog = {
    open: true,
    relativePath: suggested,
    busy: false,
    error: null,
    existing: existingFiles
  };
  renderSaveDialog();
}

function renderSaveDialog() {
  const sd = state.docEditor.saveDialog;
  if (!sd || !sd.open) { close(); return; }
  const conflict = sd.existing && sd.existing.includes(sd.relativePath);
  const paragraphs = (state.docEditor.doc && state.docEditor.doc.paragraphs) || [];
  const html = `
    <dialog class="doc-dialog doc-save-dialog" aria-labelledby="doc-save-title">
      <form method="dialog" class="doc-dialog-card" data-role="save-form">
        <header class="doc-dialog-header">
          <h2 class="doc-dialog-title" id="doc-save-title">Save document</h2>
          <button type="button" class="doc-dialog-close" data-action="cancel" aria-label="Close">${icons.close({ size: 18 })}</button>
        </header>
        <div class="doc-dialog-body">
          <label class="doc-dialog-label" for="doc-save-path">Save as (relative to workspace)</label>
          <div class="doc-dialog-input-wrap">
            <input type="text"
                   id="doc-save-path"
                   class="doc-dialog-input"
                   data-role="save-path"
                   data-autofocus
                   value="${escAttr(sd.relativePath)}"
                   spellcheck="false"
                   autocomplete="off"
                   ${sd.busy ? 'disabled' : ''}
            >
            <span class="doc-dialog-hint">Files land under <code>${escHtml(activeWorkspaceLabel())}/</code>. Must end in <code>.docx</code>.</span>
          </div>
          ${conflict ? `<div class="doc-dialog-warn" role="status">A file named <strong>${escHtml(sd.relativePath)}</strong> already exists — saving will replace it.</div>` : ''}
          ${sd.error ? `<div class="doc-dialog-error" role="alert">${escHtml(sd.error)}</div>` : ''}
          <div class="doc-dialog-meta">
            <span>${paragraphs.length} paragraph${paragraphs.length === 1 ? '' : 's'}</span>
            <span>${escHtml(state.docEditor.doc.title || 'Untitled document')}</span>
          </div>
        </div>
        <footer class="doc-dialog-footer">
          <button type="button" class="doc-dialog-btn ghost" data-action="cancel" ${sd.busy ? 'disabled' : ''}>Cancel</button>
          <button type="submit" class="doc-dialog-btn primary" data-action="confirm" ${sd.busy ? 'disabled' : ''}>${sd.busy ? icons.spinner() + ' Saving…' : 'Save'}</button>
        </footer>
      </form>
    </dialog>
  `;
  open(html);

  const form = dialogEl.querySelector('[data-role="save-form"]');
  const input = dialogEl.querySelector('[data-role="save-path"]');
  if (input) {
    input.addEventListener('input', () => {
      sd.relativePath = input.value;
      // Cheap re-render — just update conflict warning visibility.
      renderSaveDialog();
    });
  }
  for (const btn of dialogEl.querySelectorAll('[data-action="cancel"]')) {
    btn.addEventListener('click', () => {
      sd.open = false;
      close();
    });
  }
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      let target;
      try { target = sanitisePath(sd.relativePath); }
      catch (err) { sd.error = err.message; renderSaveDialog(); return; }
      sd.busy = true;
      sd.error = null;
      renderSaveDialog();
      try {
        await commitSave(target);
        sd.open = false;
        close();
      } catch (err) {
        sd.busy = false;
        sd.error = err.message || 'Save failed.';
        renderSaveDialog();
      }
    });
  }
}

async function commitSave(target) {
  const docId = state.docEditor.docId;
  if (!docId) throw new Error('No document loaded.');
  await saveDoc(docId, target || undefined);
  // The driver's doc:saved SSE event will flip dirty/lastSavedAt — no
  // optimistic update needed here.
}

function slugifyForPath(s) {
  return String(s || 'document').toLowerCase().replace(/[^\w\s.-]/g, '').replace(/\s+/g, '-').slice(0, 60) || 'document';
}

function activeWorkspaceLabel() {
  const ws = activeWorkspace();
  return ws ? ws.title : 'workspace';
}

// ── discard-changes confirmation ──────────────────────────────────────────

// Returns one of: 'cancel' | 'save' | 'discard'.
export function confirmDiscard({ title, body, cancelLabel = 'Cancel', saveLabel = 'Save & close', confirmLabel = 'Discard' } = {}) {
  return new Promise((resolve) => {
    state.docEditor.confirmDialog = { open: true, message: body, resolve };
    const html = `
      <dialog class="doc-dialog doc-confirm-dialog" aria-labelledby="doc-confirm-title">
        <div class="doc-dialog-card">
          <header class="doc-dialog-header">
            <h2 class="doc-dialog-title" id="doc-confirm-title">${escHtml(title || 'Are you sure?')}</h2>
          </header>
          <div class="doc-dialog-body">
            <p class="doc-dialog-body-text">${escHtml(body || '')}</p>
          </div>
          <footer class="doc-dialog-footer">
            <button type="button" class="doc-dialog-btn ghost" data-action="cancel">${escHtml(cancelLabel)}</button>
            <button type="button" class="doc-dialog-btn primary" data-action="save">${escHtml(saveLabel)}</button>
            <button type="button" class="doc-dialog-btn danger" data-action="discard" data-autofocus>${escHtml(confirmLabel)}</button>
          </footer>
        </div>
      </dialog>
    `;
    open(html);
    const settle = (kind) => {
      state.docEditor.confirmDialog = { open: false, message: '', resolve: null };
      close();
      resolve(kind);
    };
    for (const btn of dialogEl.querySelectorAll('[data-action]')) {
      btn.addEventListener('click', () => settle(btn.getAttribute('data-action')));
    }
    dialogEl.addEventListener('cancel', (e) => { e.preventDefault(); settle('cancel'); });
  });
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escAttr(s) {
  return escHtml(s).replace(/"/g, '&quot;');
}
