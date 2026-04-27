// "Edit a document" picker. Two ways to open a .docx:
//   1) Pick from the workspace's existing .docx files
//   2) Upload a .docx from disk → write to <workspace>/documents/<name>.docx → open
//
// Mirrors features/ppt-editor/picker.js exactly. Hands off to the editor via
// callbacks supplied by index.js.

import { dom } from '../../ui/dom.js';
import { state } from '../../state/store.js';
import { activeWorkspace } from '../../state/helpers.js';
import {
  listDocs,
  listWorkspaceDocxFiles,
  fileToBase64,
  writeBinary,
  slugifyName
} from './services.js';
import { icons } from './icons.js';

let dialog = null;
let listEl = null;
let fileInput = null;
let onPickHandler = null;

function ensureDialog() {
  if (dialog) return dialog;
  dialog = dom.docPickerDialog;
  listEl = dom.docPickerList;
  if (!dialog || !listEl) return null;

  if (typeof dialog.showModal !== 'function') {
    dialog.style.cssText = 'display:none;position:fixed;inset:0;z-index:9999;';
    dialog.showModal = () => { dialog.style.display = 'flex'; dialog.open = true; };
    dialog.close = () => { dialog.style.display = 'none'; dialog.open = false; dialog.dispatchEvent(new Event('close')); };
  }

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closePicker();
  });
  if (dom.docPickerClose) dom.docPickerClose.addEventListener('click', closePicker);
  return dialog;
}

export function openPicker({ onPick }) {
  if (!ensureDialog()) return;
  onPickHandler = onPick;
  state.docEditor.picker.open = true;
  state.docEditor.picker.error = null;
  state.docEditor.picker.loading = true;
  renderPicker();
  try { dialog.showModal(); } catch { dialog.style.display = 'flex'; }
  loadList();
}

export function closePicker() {
  state.docEditor.picker.open = false;
  if (dialog) {
    try { dialog.close(); } catch { dialog.style.display = 'none'; }
  }
}

async function loadList() {
  const ws = activeWorkspace();
  if (!ws) {
    state.docEditor.picker.loading = false;
    state.docEditor.picker.error = 'Open a chat with a workspace first.';
    renderPicker();
    return;
  }
  try {
    const [registered, allDocx] = await Promise.all([
      listDocs(ws.id).catch(() => []),
      listWorkspaceDocxFiles(ws.id).catch(() => [])
    ]);
    const known = new Map();
    for (const r of registered) {
      known.set(r.relativePath, {
        relativePath: r.relativePath,
        title: r.title || r.relativePath,
        registered: true,
        paragraphCount: r.paragraphCount,
        lastModifiedAt: r.lastModifiedAt
      });
    }
    for (const path of allDocx) {
      if (known.has(path)) continue;
      known.set(path, { relativePath: path, title: path, registered: false });
    }
    state.docEditor.picker.files = Array.from(known.values()).sort((a, b) => {
      if (a.registered !== b.registered) return a.registered ? -1 : 1;
      return (b.lastModifiedAt || '').localeCompare(a.lastModifiedAt || '');
    });
    state.docEditor.picker.loading = false;
    state.docEditor.picker.error = null;
  } catch (err) {
    state.docEditor.picker.loading = false;
    state.docEditor.picker.error = err.message || 'Failed to load documents.';
    state.docEditor.picker.files = [];
  }
  renderPicker();
}

function renderPicker() {
  if (!listEl) return;
  const { files, loading, error } = state.docEditor.picker;
  const parts = [];
  parts.push(uploadCard());
  if (loading) {
    parts.push('<div class="doc-picker-empty">Loading…</div>');
  } else if (error) {
    parts.push(`<div class="doc-picker-error">${escHtml(error)}</div>`);
  } else if (!files.length) {
    parts.push('<div class="doc-picker-empty">No .docx files in this workspace yet. Use "New document" or upload a file above.</div>');
  } else {
    parts.push('<div class="doc-picker-section-title">In this workspace</div>');
    for (const f of files) parts.push(fileRow(f));
  }
  listEl.innerHTML = parts.join('');

  fileInput = listEl.querySelector('[data-role="upload-input"]');
  const uploadBtn = listEl.querySelector('[data-role="upload-btn"]');
  if (uploadBtn && fileInput) {
    uploadBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', onFileChosen);
  }
  for (const row of listEl.querySelectorAll('[data-role="file-row"]')) {
    row.addEventListener('click', () => {
      const path = row.getAttribute('data-rel-path');
      if (path && onPickHandler) {
        onPickHandler({ kind: 'open', relativePath: path });
        closePicker();
      }
    });
  }
}

function uploadCard() {
  return [
    '<div class="doc-picker-upload">',
    `  <span class="doc-picker-upload-glyph" aria-hidden="true">${icons.upload({ size: 20 })}</span>`,
    '  <div class="doc-picker-upload-copy">',
    '    <div class="doc-picker-upload-title">Upload a .docx</div>',
    '    <div class="doc-picker-upload-hint">Pick a file from your computer. It is copied into <code>documents/</code> and opened for editing.</div>',
    '  </div>',
    '  <button type="button" class="doc-picker-upload-btn" data-role="upload-btn">Choose file…</button>',
    '  <input type="file" accept=".docx" data-role="upload-input" hidden>',
    '</div>'
  ].join('');
}

function fileRow(f) {
  const paragraphs = (typeof f.paragraphCount === 'number' && f.paragraphCount > 0) ? `${f.paragraphCount} paragraph${f.paragraphCount === 1 ? '' : 's'}` : '';
  const reg = f.registered ? '<span class="doc-picker-tag">Saved here</span>' : '';
  return [
    `<button type="button" class="doc-picker-row" data-role="file-row" data-rel-path="${escAttr(f.relativePath)}">`,
    `  <span class="doc-picker-row-icon" aria-hidden="true">${icons.document({ size: 18 })}</span>`,
    `  <span class="doc-picker-row-copy">`,
    `    <span class="doc-picker-row-title">${escHtml(f.title || f.relativePath)}</span>`,
    `    <span class="doc-picker-row-meta">${escHtml(f.relativePath)}${paragraphs ? ` · ${escHtml(paragraphs)}` : ''}</span>`,
    `  </span>`,
    `  ${reg}`,
    `</button>`
  ].join('');
}

async function onFileChosen(e) {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const ws = activeWorkspace();
  if (!ws) {
    state.docEditor.picker.error = 'Open a chat with a workspace first.';
    renderPicker();
    return;
  }
  if (!/\.docx$/i.test(file.name)) {
    state.docEditor.picker.error = 'Only .docx files are supported.';
    renderPicker();
    return;
  }
  state.docEditor.picker.loading = true;
  state.docEditor.picker.error = null;
  renderPicker();
  try {
    const base64 = await fileToBase64(file);
    const safeName = slugifyName(file.name.replace(/\.docx$/i, '')) + '.docx';
    const relativePath = `documents/${safeName}`;
    await writeBinary(ws.id, relativePath, base64);
    if (onPickHandler) onPickHandler({ kind: 'open', relativePath });
    closePicker();
  } catch (err) {
    state.docEditor.picker.loading = false;
    state.docEditor.picker.error = err.message || 'Upload failed.';
    renderPicker();
  } finally {
    if (fileInput) fileInput.value = '';
  }
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escAttr(s) {
  return escHtml(s).replace(/"/g, '&quot;');
}
