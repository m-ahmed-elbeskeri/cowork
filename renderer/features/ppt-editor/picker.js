// "Edit a presentation" picker. Two ways to open a deck:
//   1) Pick from the workspace's existing .pptx files
//   2) Upload a .pptx from disk → write to <workspace>/presentations/<name>.pptx → open
//
// On open, hands off to the editor via callbacks supplied by index.js.

import { dom } from '../../ui/dom.js';
import { state } from '../../state/store.js';
import { activeWorkspace } from '../../state/helpers.js';
import {
  listDecks,
  listWorkspacePptxFiles,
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
  dialog = dom.pptPickerDialog;
  listEl = dom.pptPickerList;
  if (!dialog || !listEl) return null;

  // Native <dialog> polyfill — same shape as artifacts panel.
  if (typeof dialog.showModal !== 'function') {
    dialog.style.cssText = 'display:none;position:fixed;inset:0;z-index:9999;';
    dialog.showModal = () => { dialog.style.display = 'flex'; dialog.open = true; };
    dialog.close = () => { dialog.style.display = 'none'; dialog.open = false; dialog.dispatchEvent(new Event('close')); };
  }

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) closePicker();
  });
  if (dom.pptPickerClose) {
    dom.pptPickerClose.addEventListener('click', closePicker);
  }
  return dialog;
}

export function openPicker({ onPick }) {
  if (!ensureDialog()) return;
  onPickHandler = onPick;
  state.pptEditor.picker.open = true;
  state.pptEditor.picker.error = null;
  state.pptEditor.picker.loading = true;
  renderPicker();
  try { dialog.showModal(); } catch { dialog.style.display = 'flex'; }
  loadList();
}

export function closePicker() {
  state.pptEditor.picker.open = false;
  if (dialog) {
    try { dialog.close(); } catch { dialog.style.display = 'none'; }
  }
}

async function loadList() {
  const ws = activeWorkspace();
  if (!ws) {
    state.pptEditor.picker.loading = false;
    state.pptEditor.picker.error = 'Open a chat with a workspace first.';
    renderPicker();
    return;
  }
  try {
    const [registered, allPptx] = await Promise.all([
      listDecks(ws.id).catch(() => []),
      listWorkspacePptxFiles(ws.id).catch(() => [])
    ]);
    // Build a unified file list: prefer registered (has metadata) then any other
    // .pptx in the workspace.
    const known = new Map();
    for (const r of registered) {
      known.set(r.relativePath, {
        relativePath: r.relativePath,
        title: r.title || r.relativePath,
        registered: true,
        slideCount: r.slideCount,
        lastModifiedAt: r.lastModifiedAt
      });
    }
    for (const path of allPptx) {
      if (known.has(path)) continue;
      known.set(path, { relativePath: path, title: path, registered: false });
    }
    state.pptEditor.picker.files = Array.from(known.values()).sort((a, b) => {
      if (a.registered !== b.registered) return a.registered ? -1 : 1;
      return (b.lastModifiedAt || '').localeCompare(a.lastModifiedAt || '');
    });
    state.pptEditor.picker.loading = false;
    state.pptEditor.picker.error = null;
  } catch (err) {
    state.pptEditor.picker.loading = false;
    state.pptEditor.picker.error = err.message || 'Failed to load presentations.';
    state.pptEditor.picker.files = [];
  }
  renderPicker();
}

function renderPicker() {
  if (!listEl) return;
  const { files, loading, error } = state.pptEditor.picker;
  const parts = [];
  parts.push(uploadCard());
  if (loading) {
    parts.push('<div class="ppt-picker-empty">Loading…</div>');
  } else if (error) {
    parts.push(`<div class="ppt-picker-error">${escHtml(error)}</div>`);
  } else if (!files.length) {
    parts.push('<div class="ppt-picker-empty">No .pptx files in this workspace yet. Use “New presentation” or upload a file above.</div>');
  } else {
    parts.push('<div class="ppt-picker-section-title">In this workspace</div>');
    for (const f of files) {
      parts.push(fileRow(f));
    }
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
    '<div class="ppt-picker-upload">',
    `  <span class="ppt-picker-upload-glyph" aria-hidden="true">${icons.upload({ size: 20 })}</span>`,
    '  <div class="ppt-picker-upload-copy">',
    '    <div class="ppt-picker-upload-title">Upload a .pptx</div>',
    '    <div class="ppt-picker-upload-hint">Pick a file from your computer. It is copied into <code>presentations/</code> and opened for editing.</div>',
    '  </div>',
    '  <button type="button" class="ppt-picker-upload-btn" data-role="upload-btn">Choose file…</button>',
    '  <input type="file" accept=".pptx" data-role="upload-input" hidden>',
    '</div>'
  ].join('');
}

function fileRow(f) {
  const slides = (typeof f.slideCount === 'number' && f.slideCount > 0) ? `${f.slideCount} slide${f.slideCount === 1 ? '' : 's'}` : '';
  const reg = f.registered ? '<span class="ppt-picker-tag">Saved here</span>' : '';
  return [
    `<button type="button" class="ppt-picker-row" data-role="file-row" data-rel-path="${escAttr(f.relativePath)}">`,
    `  <span class="ppt-picker-row-icon" aria-hidden="true">${icons.deck({ size: 18 })}</span>`,
    `  <span class="ppt-picker-row-copy">`,
    `    <span class="ppt-picker-row-title">${escHtml(f.title || f.relativePath)}</span>`,
    `    <span class="ppt-picker-row-meta">${escHtml(f.relativePath)}${slides ? ` · ${escHtml(slides)}` : ''}</span>`,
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
    state.pptEditor.picker.error = 'Open a chat with a workspace first.';
    renderPicker();
    return;
  }
  if (!/\.pptx$/i.test(file.name)) {
    state.pptEditor.picker.error = 'Only .pptx files are supported.';
    renderPicker();
    return;
  }
  state.pptEditor.picker.loading = true;
  state.pptEditor.picker.error = null;
  renderPicker();
  try {
    const base64 = await fileToBase64(file);
    const safeName = slugifyName(file.name.replace(/\.pptx$/i, '')) + '.pptx';
    const relativePath = `presentations/${safeName}`;
    await writeBinary(ws.id, relativePath, base64);
    if (onPickHandler) {
      onPickHandler({ kind: 'open', relativePath });
    }
    closePicker();
  } catch (err) {
    state.pptEditor.picker.loading = false;
    state.pptEditor.picker.error = err.message || 'Upload failed.';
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
