// Right-side sidebar that previews detected artifacts. Keeps the chat-shove
// behaviour (body.artifacts-open adds padding-right on .chat-stage) and adds:
//   · two-row header (title block + compact actions / tabs + preview controls)
//   · serif title with inline rename
//   · full kind palette with coloured chip dots
//   · depressed segmented tab control, ARIA-correct with arrow-key nav
//   · code editor with line numbers, syntax highlighting, indent, pair-close
//   · named/restorable version history with +N/−M diff stats
//   · rendered-image exports for Mermaid/SVG (PNG via canvas)
//   · loading overlay, inline error banner
//   · resize handle (persisted to localStorage)
//   · keyboard shortcuts: ⌘E edit, ⌘S save, ⌘⇧C copy, ⌘D download, ⌘⇧F fullscreen
//   · dirty-state auto-draft (switch/close preserves unsaved work in history)
//   · prefers-reduced-motion respected via CSS
//
// Caller contract is preserved: createArtifactsPanel({ onReveal? }) returns
// { setArtifacts, openTo, close, toggle, isVisible, activeArtifactId, element,
//   _lcsCharDiff, _versionHistory }.

import { buildPreviewHtml } from './artifacts.js';
import { lcsCharDiff, renderDiffHtml, diffStats } from './diff.js';
import { createEditor } from './editor.js';
import { downloadArtifact, getDownloadOptions, defaultDownloadFormat } from './exports.js';
import {
  CLOSE, DOWNLOAD, COPY, FULLSCREEN, CHEVRON_DOWN, REVEAL, RESTORE, DIFF, EYE, TRASH, CARET
} from '../../ui/icons.js';
import { escapeHtml } from '../../lib/format.js';
import { showToast } from '../../ui/toast.js';

// Public re-export so callers that used the previous _lcsCharDiff can keep
// importing the helper directly.
export { lcsCharDiff };

const STORAGE_WIDTH_KEY = 'artifacts:panel:width';
const STORAGE_COLLAPSED_KEY = 'artifacts:panel:collapsed';
const DEFAULT_WIDTH = 560;
const MIN_WIDTH = 380;
const ZOOMABLE_KINDS = new Set(['svg', 'mermaid']);
const DEVICE_FRAMES_KINDS = new Set(['html', 'react']);
const LOADING_GRACE_MS = 150;
const TABS = ['preview', 'source', 'history'];

const LANG_FOR_EDITOR = {
  html: 'html',
  svg: 'svg',
  mermaid: 'mermaid',
  react: 'react',
  javascript: 'javascript',
  python: 'python',
  csv: 'csv'
};

function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatRelativeSize(n) {
  if (n >= 1000) return (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + 'k';
  return String(n);
}

function kindLabel(artifact) {
  const k = artifact.kind;
  if (k === 'mermaid') return 'Diagram · mermaid';
  if (k === 'svg') return 'Vector · svg';
  if (k === 'react') return 'React · ' + (artifact.lang || 'jsx');
  if (k === 'javascript') return 'JavaScript · ' + (artifact.lang || 'js');
  if (k === 'python') return 'Python · ' + (artifact.lang || 'py');
  if (k === 'csv') return 'CSV table';
  if (k === 'html') return 'Markup · html';
  return 'Artifact · ' + (artifact.lang || k);
}

function loadStoredWidth() {
  try {
    const raw = window.localStorage && window.localStorage.getItem(STORAGE_WIDTH_KEY);
    const n = Number(raw);
    if (Number.isFinite(n) && n >= MIN_WIDTH) return n;
  } catch { /* ignore */ }
  return DEFAULT_WIDTH;
}

function storeWidth(px) {
  try { window.localStorage && window.localStorage.setItem(STORAGE_WIDTH_KEY, String(Math.round(px))); }
  catch { /* ignore */ }
}

function loadStoredCollapsed() {
  try {
    return window.localStorage && window.localStorage.getItem(STORAGE_COLLAPSED_KEY) === '1';
  } catch { return false; }
}

function storeCollapsed(flag) {
  try {
    if (flag) window.localStorage.setItem(STORAGE_COLLAPSED_KEY, '1');
    else window.localStorage.removeItem(STORAGE_COLLAPSED_KEY);
  } catch { /* ignore */ }
}

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

// ──────────────────────────────────────────────────────────────────────────

export function createArtifactsPanel(options = {}) {
  const onReveal = typeof options.onReveal === 'function' ? options.onReveal : null;

  // ── State ────────────────────────────────────────────────────────────────
  const versionHistory = new Map(); // id → [{ code, timestamp, version, name }]
  let current = [];
  let activeId = null;
  let activeTab = 'preview';
  let visible = false;
  let collapsed = loadStoredCollapsed();
  let device = 'none';
  let zoom = 100;
  let editorDirty = false;
  let suppressDirtyGuard = false;
  let historyFocusIdx = -1;
  let previousFocus = null;
  let fsDialog = null;
  let fsFrame = null;

  // ── Width + resize ──────────────────────────────────────────────────────
  let currentWidth = loadStoredWidth();

  function applyWidth(px) {
    const maxW = Math.max(MIN_WIDTH, Math.min(900, window.innerWidth * 0.7));
    const w = clamp(Math.round(px), MIN_WIDTH, maxW);
    currentWidth = w;
    panel.style.setProperty('--artifacts-width', w + 'px');
    // Also expose to body so chat-stage picks it up via var() fallback.
    document.body.style.setProperty('--artifacts-width', w + 'px');
  }

  // ── DOM ──────────────────────────────────────────────────────────────────
  const panel = document.createElement('aside');
  panel.className = 'artifacts-panel hidden';
  panel.setAttribute('role', 'complementary');
  panel.setAttribute('aria-label', 'Artifact preview');
  panel.tabIndex = -1;

  panel.innerHTML = `
    <button type="button" class="artifacts-resize-handle"
      data-role="resize-handle"
      aria-label="Resize panel"
      aria-orientation="vertical"
      role="separator"></button>
    <aside class="artifacts-rail" data-role="rail" aria-label="Artifacts rail">
      <button type="button" class="artifacts-rail-expand" data-role="rail-expand" title="Expand artifacts panel" aria-label="Expand artifacts panel">${CARET}</button>
      <nav class="artifacts-rail-nav" data-role="rail-nav" aria-label="Artifact list"></nav>
      <div class="artifacts-rail-spacer"></div>
      <button type="button" class="artifacts-rail-close" data-role="rail-close" title="Close" aria-label="Close panel">${CLOSE}</button>
    </aside>
    <header class="artifacts-head">
      <div class="artifacts-head-row artifacts-head-row-main">
        <div class="artifacts-head-title">
          <span class="artifacts-eyebrow">
            <span class="artifacts-eyebrow-dot" data-role="kind-dot"></span>
            <span data-role="artifact-kind">Preview</span>
          </span>
          <h2 class="artifacts-title" data-role="artifact-title" title="Double-click to rename" tabindex="0">No artifact selected</h2>
        </div>
        <div class="artifacts-head-actions" data-role="head-actions">
          <button type="button" class="ghost-icon-btn" data-role="artifact-reveal" title="Reveal in conversation" aria-label="Reveal in conversation">${REVEAL}</button>
          <button type="button" class="ghost-icon-btn" data-role="artifact-copy" title="Copy source (Ctrl+Shift+C)" aria-label="Copy source code">${COPY}</button>
          <div class="artifacts-split-btn">
            <button type="button" class="ghost-icon-btn" data-role="artifact-download" title="Download (Ctrl+D)" aria-label="Download">${DOWNLOAD}</button>
            <button type="button" class="ghost-icon-btn artifacts-split-btn-caret" data-role="artifact-download-menu" title="Download options" aria-label="Download options" aria-haspopup="menu" aria-expanded="false">${CHEVRON_DOWN}</button>
            <div class="artifacts-menu hidden" data-role="download-menu" role="menu"></div>
          </div>
          <button type="button" class="ghost-icon-btn" data-role="artifact-fullscreen" title="Full screen (Ctrl+Shift+F)" aria-label="Full screen">${FULLSCREEN}</button>
          <button type="button" class="ghost-icon-btn artifacts-collapse-btn" data-role="artifact-collapse" title="Collapse to rail" aria-label="Collapse panel to rail">${CARET}</button>
          <button type="button" class="ghost-icon-btn" data-role="artifact-close" title="Close (Esc)" aria-label="Close panel">${CLOSE}</button>
        </div>
      </div>
      <div class="artifacts-head-row artifacts-head-row-tabs">
        <div class="artifacts-tabs" role="tablist" aria-label="Artifact view">
          <button type="button" class="artifacts-tab active" data-tab="preview" role="tab" aria-selected="true" aria-controls="artifacts-pane-preview" id="artifacts-tab-preview" tabindex="0">Preview</button>
          <button type="button" class="artifacts-tab" data-tab="source" role="tab" aria-selected="false" aria-controls="artifacts-pane-source" id="artifacts-tab-source" tabindex="-1">Source</button>
          <button type="button" class="artifacts-tab" data-tab="history" role="tab" aria-selected="false" aria-controls="artifacts-pane-history" id="artifacts-tab-history" tabindex="-1">History <span class="tab-badge" data-role="history-badge"></span></button>
        </div>
        <div class="artifacts-preview-controls hidden" data-role="preview-controls">
          <div class="artifacts-device-group hidden" data-role="device-group" role="toolbar" aria-label="Preview device frame">
            <button type="button" class="artifacts-device-btn active" data-device="none" aria-label="Fit to panel">Fit</button>
            <button type="button" class="artifacts-device-btn" data-device="mobile" aria-label="Mobile frame 390×844">Mobile</button>
            <button type="button" class="artifacts-device-btn" data-device="tablet" aria-label="Tablet frame 820×1180">Tablet</button>
            <button type="button" class="artifacts-device-btn" data-device="desktop" aria-label="Desktop frame 1440×900">Desktop</button>
          </div>
          <label class="artifacts-zoom hidden" data-role="zoom-wrap">
            <input type="range" min="25" max="500" step="5" value="100" data-role="zoom-slider" aria-label="Zoom preview">
            <span class="artifacts-zoom-value" data-role="zoom-value">100%</span>
            <button type="button" class="ghost-text-btn artifacts-zoom-reset" data-role="zoom-reset" title="Reset view (double-click diagram, or press 0)" aria-label="Reset diagram view">Reset</button>
          </label>
        </div>
      </div>
    </header>
    <nav class="artifacts-nav" data-role="artifact-nav" aria-label="Artifact list"></nav>
    <div class="artifacts-body">
      <section class="artifacts-pane artifacts-pane-preview" data-pane="preview" role="tabpanel" id="artifacts-pane-preview" aria-labelledby="artifacts-tab-preview" tabindex="0">
        <div class="artifacts-frame-wrap" data-role="frame-wrap" data-device="none">
          <iframe class="artifacts-preview" data-role="artifact-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Artifact preview"></iframe>
          <div class="artifacts-loading" data-role="artifact-loading" aria-hidden="true">
            <div class="spinner"></div>
            <span>Loading preview</span>
          </div>
          <div class="artifacts-error hidden" data-role="artifact-error" role="alert"></div>
        </div>
      </section>
      <section class="artifacts-pane artifacts-pane-source hidden" data-pane="source" role="tabpanel" id="artifacts-pane-source" aria-labelledby="artifacts-tab-source" tabindex="0">
        <div class="artifacts-source-toolbar">
          <div class="artifacts-source-meta">
            <span class="artifacts-lang-badge" data-role="source-lang">text</span>
            <span class="artifacts-source-dirty hidden" data-role="source-dirty">● Unsaved</span>
          </div>
          <div class="artifacts-source-actions">
            <button type="button" class="ghost-text-btn" data-role="source-edit-toggle" aria-pressed="false">Edit</button>
            <button type="button" class="ghost-text-btn primary" data-role="source-save" disabled>Save version</button>
            <button type="button" class="ghost-text-btn" data-role="source-revert" disabled>Revert</button>
          </div>
        </div>
      </section>
      <section class="artifacts-pane artifacts-pane-history hidden" data-pane="history" role="tabpanel" id="artifacts-pane-history" aria-labelledby="artifacts-tab-history" tabindex="0">
        <div class="artifacts-history-list" data-role="artifact-history-list" role="listbox" aria-label="Version history" tabindex="0"></div>
        <div class="artifacts-history-detail hidden" data-role="artifact-history-detail">
          <div class="artifacts-history-detail-head">
            <button type="button" class="ghost-text-btn" data-role="artifact-history-back" aria-label="Back to versions">← Back</button>
            <span class="artifacts-history-detail-label" data-role="history-detail-label"></span>
          </div>
          <pre class="artifacts-history-code" data-role="artifact-history-code"></pre>
        </div>
      </section>
    </div>
  `;

  // Node references -------------------------------------------------------
  const q = (sel) => panel.querySelector(sel);
  const qa = (sel) => panel.querySelectorAll(sel);

  const eyebrow        = q('[data-role="artifact-kind"]');
  const kindDot        = q('[data-role="kind-dot"]');
  const titleEl        = q('[data-role="artifact-title"]');
  const headActions    = q('[data-role="head-actions"]');
  const revealBtn      = q('[data-role="artifact-reveal"]');
  const copyBtn        = q('[data-role="artifact-copy"]');
  const downloadBtn    = q('[data-role="artifact-download"]');
  const downloadMenuBtn= q('[data-role="artifact-download-menu"]');
  const downloadMenu   = q('[data-role="download-menu"]');
  const fullscreenBtn  = q('[data-role="artifact-fullscreen"]');
  const closeBtn       = q('[data-role="artifact-close"]');

  const tabs           = qa('.artifacts-tab');
  const historyBadge   = q('[data-role="history-badge"]');
  const previewControls= q('[data-role="preview-controls"]');
  const deviceGroup    = q('[data-role="device-group"]');
  const deviceBtns     = qa('[data-device]');
  const zoomWrap       = q('[data-role="zoom-wrap"]');
  const zoomSlider     = q('[data-role="zoom-slider"]');
  const zoomValue      = q('[data-role="zoom-value"]');
  const zoomResetBtn   = q('[data-role="zoom-reset"]');

  const navEl          = q('[data-role="artifact-nav"]');

  const panePreview    = q('[data-pane="preview"]');
  const paneSource     = q('[data-pane="source"]');
  const paneHistory    = q('[data-pane="history"]');

  const frameWrap      = q('[data-role="frame-wrap"]');
  const frame          = q('[data-role="artifact-frame"]');
  const loadingEl      = q('[data-role="artifact-loading"]');
  const errorEl        = q('[data-role="artifact-error"]');

  const sourceToolbar  = paneSource.querySelector('.artifacts-source-toolbar');
  const sourceLangEl   = q('[data-role="source-lang"]');
  const sourceDirtyEl  = q('[data-role="source-dirty"]');
  const editToggleBtn  = q('[data-role="source-edit-toggle"]');
  const saveBtn        = q('[data-role="source-save"]');
  const revertBtn      = q('[data-role="source-revert"]');

  const histList       = q('[data-role="artifact-history-list"]');
  const histDetail     = q('[data-role="artifact-history-detail"]');
  const histDetailLabel= q('[data-role="history-detail-label"]');
  const histCode       = q('[data-role="artifact-history-code"]');
  const histBackBtn    = q('[data-role="artifact-history-back"]');

  const resizeHandle   = q('[data-role="resize-handle"]');

  const railEl         = q('[data-role="rail"]');
  const railNav        = q('[data-role="rail-nav"]');
  const railExpandBtn  = q('[data-role="rail-expand"]');
  const railCloseBtn   = q('[data-role="rail-close"]');
  const collapseBtn    = q('[data-role="artifact-collapse"]');

  // Editor instance --------------------------------------------------------
  const editor = createEditor({
    initialValue: '',
    initialLang: 'text',
    readOnly: true,
    onDirtyChange: (dirty) => {
      editorDirty = dirty;
      sourceDirtyEl.classList.toggle('hidden', !dirty);
      saveBtn.disabled = !dirty;
      revertBtn.disabled = !dirty;
    }
  });
  paneSource.appendChild(editor.element);

  applyWidth(currentWidth);
  applyCollapsedClass();

  // ── Version history ─────────────────────────────────────────────────────
  function recordVersion(id, code, opts) {
    if (!versionHistory.has(id)) versionHistory.set(id, []);
    const hist = versionHistory.get(id);
    const last = hist[hist.length - 1];
    if (last && last.code === code && (!opts || !opts.force)) return last;
    const entry = {
      code: String(code == null ? '' : code),
      timestamp: Date.now(),
      version: hist.length + 1,
      name: (opts && opts.name) || null
    };
    hist.push(entry);
    return entry;
  }

  function renameVersion(id, idx, name) {
    const hist = versionHistory.get(id);
    if (!hist || !hist[idx]) return;
    hist[idx].name = String(name || '').trim() || null;
  }

  function getArtifact(id) { return current.find((a) => a.id === id) || null; }

  // ── Reveal / Copy / Download ────────────────────────────────────────────
  function doCopy() {
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    const value = editor.isDirty() ? editor.getValue() : artifact.code;
    navigator.clipboard.writeText(value).then(() => {
      copyBtn.classList.add('copied');
      setTimeout(() => copyBtn.classList.remove('copied'), 700);
      showToast('Copied to clipboard', 'success');
    }).catch(() => showToast('Clipboard blocked by the browser', 'error'));
  }

  function doReveal() {
    const artifact = getArtifact(activeId);
    if (!artifact || !onReveal) return;
    onReveal(artifact.messageIndex);
  }

  async function doDownload(formatId) {
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    const fmt = formatId || defaultDownloadFormat(artifact.kind);
    try {
      await downloadArtifact(artifact, fmt, { frame });
      downloadBtn.classList.add('flashed');
      setTimeout(() => downloadBtn.classList.remove('flashed'), 700);
    } catch (err) {
      showToast(String((err && err.message) || 'Download failed'), 'error');
    }
  }

  function buildDownloadMenu() {
    const artifact = getArtifact(activeId);
    if (!artifact) { downloadMenu.innerHTML = ''; return; }
    const options = getDownloadOptions(artifact.kind);
    const defaultId = defaultDownloadFormat(artifact.kind);
    downloadMenu.innerHTML = options.map((opt) =>
      `<button type="button" class="artifacts-menu-item${opt.id === defaultId ? ' is-default' : ''}" data-format="${escapeHtml(opt.id)}" role="menuitem">${escapeHtml(opt.label)}</button>`
    ).join('');
  }

  function toggleDownloadMenu(force) {
    const want = force == null ? downloadMenu.classList.contains('hidden') : Boolean(force);
    if (want) {
      buildDownloadMenu();
      downloadMenu.classList.remove('hidden');
      downloadMenuBtn.setAttribute('aria-expanded', 'true');
      const first = downloadMenu.querySelector('.artifacts-menu-item');
      if (first) first.focus();
    } else {
      downloadMenu.classList.add('hidden');
      downloadMenuBtn.setAttribute('aria-expanded', 'false');
    }
  }

  // ── Preview controls (device frame + zoom) ──────────────────────────────
  function postToFrame(msg) {
    try { if (frame && frame.contentWindow) frame.contentWindow.postMessage(msg, '*'); }
    catch { /* iframe not ready or cross-origin */ }
  }

  function applyDeviceAndZoom() {
    frameWrap.setAttribute('data-device', device);
    const artifact = getArtifact(activeId);
    const diagram = artifact && ZOOMABLE_KINDS.has(artifact.kind);
    if (diagram) {
      // Diagram iframes handle zoom internally via CSS transform so pan/zoom stay
      // in sync. Leave `frame.style.zoom` unset (otherwise it compounds with the
      // transform) and push the slider value in via postMessage.
      try { frame.style.zoom = ''; } catch { /* */ }
      postToFrame({ type: 'artifact:set-zoom', zoom });
    } else {
      try { frame.style.zoom = String(zoom / 100); } catch { /* some browsers ignore */ }
    }
  }

  function resetDiagramView() {
    const artifact = getArtifact(activeId);
    if (!artifact || !ZOOMABLE_KINDS.has(artifact.kind)) return;
    postToFrame({ type: 'artifact:reset-view' });
  }

  // Pipe the iframe's zoom updates back into the slider so wheel/keyboard/HUD
  // zooming inside the diagram keeps the external control in sync.
  window.addEventListener('message', (ev) => {
    if (!ev || ev.source !== frame.contentWindow) return;
    const d = ev.data;
    if (!d || typeof d !== 'object' || d.type !== 'artifact:zoom-changed') return;
    const z = Number(d.zoom);
    if (!Number.isFinite(z)) return;
    zoom = z;
    const min = Number(zoomSlider.min) || 25;
    const max = Number(zoomSlider.max) || 500;
    zoomSlider.value = String(clamp(Math.round(z), min, max));
    zoomValue.textContent = Math.round(z) + '%';
  });

  function refreshPreviewControlsVisibility(kind) {
    const wantsDevice = DEVICE_FRAMES_KINDS.has(kind);
    const wantsZoom = ZOOMABLE_KINDS.has(kind);
    previewControls.classList.toggle('hidden', !(wantsDevice || wantsZoom));
    deviceGroup.classList.toggle('hidden', !wantsDevice);
    zoomWrap.classList.toggle('hidden', !wantsZoom);
    if (!wantsDevice) { device = 'none'; }
    if (!wantsZoom)   { zoom = 100; zoomSlider.value = '100'; zoomValue.textContent = '100%'; }
    deviceBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.device === device));
    applyDeviceAndZoom();
  }

  // ── Preview rendering ───────────────────────────────────────────────────
  let loadingTimer = null;
  function showLoading() {
    clearTimeout(loadingTimer);
    loadingTimer = setTimeout(() => {
      loadingEl.classList.add('visible');
      loadingEl.setAttribute('aria-hidden', 'false');
    }, LOADING_GRACE_MS);
  }
  function hideLoading() {
    clearTimeout(loadingTimer);
    loadingEl.classList.remove('visible');
    loadingEl.setAttribute('aria-hidden', 'true');
  }
  function showError(msg) {
    errorEl.textContent = String(msg || '');
    errorEl.classList.remove('hidden');
  }
  function clearError() { errorEl.classList.add('hidden'); errorEl.textContent = ''; }

  frame.addEventListener('load', hideLoading);

  function renderPreview(artifact) {
    clearError();
    showLoading();
    try {
      frame.srcdoc = buildPreviewHtml(artifact);
    } catch (err) {
      hideLoading();
      showError('Preview failed to build: ' + String((err && err.message) || err));
    }
    applyDeviceAndZoom();
  }

  // ── Source pane ─────────────────────────────────────────────────────────
  function syncEditorForArtifact(artifact) {
    const lang = LANG_FOR_EDITOR[artifact.kind] || 'text';
    sourceLangEl.textContent = (artifact.lang || lang).toLowerCase();
    editor.setValue(artifact.code, lang);
    setEditMode(false);
  }

  function setEditMode(enabled) {
    editor.setReadOnly(!enabled);
    editToggleBtn.setAttribute('aria-pressed', String(Boolean(enabled)));
    editToggleBtn.textContent = enabled ? 'Stop editing' : 'Edit';
    if (enabled) {
      // Tiny delay so the tab switch doesn't lose focus
      setTimeout(() => editor.focus(), 0);
    }
  }

  function saveEdits(opts = {}) {
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    const value = editor.getValue();
    artifact.code = value;
    const entry = recordVersion(artifact.id, value, { name: opts.name || null, force: Boolean(opts.force) });
    editor.commit(value);
    if (activeTab === 'preview' || opts.rebuildPreview) renderPreview(artifact);
    renderHistoryBadge();
    if (!opts.silent) {
      showToast(opts.name ? `Saved as "${opts.name}"` : `Saved version v${entry.version}`, 'success');
    }
    return entry;
  }

  function revertEdits() {
    editor.revert();
    showToast('Reverted to last saved version', 'neutral');
  }

  // ── History pane ────────────────────────────────────────────────────────
  function renderHistoryBadge() {
    const artifact = getArtifact(activeId);
    const n = (artifact && versionHistory.get(artifact.id)?.length) || 0;
    if (n > 1) {
      historyBadge.textContent = String(n);
      historyBadge.classList.add('visible');
    } else {
      historyBadge.classList.remove('visible');
      historyBadge.textContent = '';
    }
  }

  function renderHistory() {
    const artifact = getArtifact(activeId);
    histDetail.classList.add('hidden');
    histList.classList.remove('hidden');

    if (!artifact) {
      histList.innerHTML = '<div class="artifacts-history-empty">No artifact selected.</div>';
      return;
    }
    const hist = versionHistory.get(artifact.id) || [];
    if (!hist.length) {
      histList.innerHTML = '<div class="artifacts-history-empty">No saved versions yet.</div>';
      return;
    }

    const currentIdx = hist.length - 1;
    const currentCode = hist[currentIdx].code;

    histList.innerHTML = hist.map((entry, idx) => {
      const isCurrent = idx === currentIdx;
      const baseLabel = entry.name
        ? escapeHtml(entry.name)
        : `v${entry.version} · ${escapeHtml(formatTime(entry.timestamp))}`;

      let statsHtml = '';
      if (!isCurrent) {
        const stats = diffStats(entry.code, currentCode);
        statsHtml =
          '<span class="artifacts-history-stat-add">+' + formatRelativeSize(stats.added) + '</span>' +
          '<span class="artifacts-history-stat-remove">−' + formatRelativeSize(stats.removed) + '</span>';
      }

      const actions = isCurrent
        ? '<span class="artifacts-history-current-chip">Current</span>'
        : `<div class="artifacts-history-item-actions">
             <button type="button" class="ghost-icon-btn" data-hist-action="view" data-hist-idx="${idx}" aria-label="View this version" title="View">${EYE}</button>
             <button type="button" class="ghost-icon-btn" data-hist-action="diff" data-hist-idx="${idx}" aria-label="Diff against current" title="Diff vs current">${DIFF}</button>
             <button type="button" class="ghost-icon-btn" data-hist-action="restore" data-hist-idx="${idx}" aria-label="Restore this version" title="Restore">${RESTORE}</button>
             <button type="button" class="ghost-icon-btn" data-hist-action="delete" data-hist-idx="${idx}" aria-label="Delete this version" title="Delete">${TRASH}</button>
           </div>`;

      return `<div class="artifacts-history-item${isCurrent ? ' current' : ''}" data-hist-idx="${idx}" role="option" aria-selected="${isCurrent ? 'true' : 'false'}" tabindex="-1">
        <div class="artifacts-history-body">
          <span class="artifacts-history-label" data-hist-label="${idx}" title="Double-click to rename">${baseLabel}</span>
          <span class="artifacts-history-meta">${statsHtml}</span>
        </div>
        ${actions}
      </div>`;
    }).join('');

    // Focus state
    historyFocusIdx = currentIdx;
    setHistoryFocus(historyFocusIdx);
  }

  function setHistoryFocus(idx) {
    const items = histList.querySelectorAll('.artifacts-history-item');
    items.forEach((el, i) => {
      el.classList.toggle('focused', i === idx);
      el.tabIndex = i === idx ? 0 : -1;
    });
    historyFocusIdx = idx;
    if (items[idx]) items[idx].scrollIntoView({ block: 'nearest' });
  }

  function showHistoryDetail(entry, opts = {}) {
    histList.classList.add('hidden');
    histDetail.classList.remove('hidden');
    histDetailLabel.textContent = opts.label ||
      (entry.name ? entry.name : `v${entry.version} · ${formatTime(entry.timestamp)}`);
    if (opts.isDiff) histCode.innerHTML = opts.html;
    else histCode.textContent = entry.code;
  }

  function hideHistoryDetail() {
    histDetail.classList.add('hidden');
    histList.classList.remove('hidden');
    // Restore focus on focused row
    const items = histList.querySelectorAll('.artifacts-history-item');
    if (items[historyFocusIdx]) items[historyFocusIdx].focus();
  }

  function restoreVersion(idx) {
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    const hist = versionHistory.get(artifact.id) || [];
    const entry = hist[idx];
    if (!entry) return;
    artifact.code = entry.code;
    const newEntry = recordVersion(artifact.id, entry.code, {
      name: `Restored v${entry.version}`,
      force: true
    });
    editor.setValue(entry.code, LANG_FOR_EDITOR[artifact.kind] || 'text');
    renderPreview(artifact);
    renderHistory();
    renderHistoryBadge();
    showToast(`Restored v${entry.version} as v${newEntry.version}`, 'success');
  }

  function deleteVersion(idx) {
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    const hist = versionHistory.get(artifact.id) || [];
    if (!hist[idx]) return;
    if (idx === hist.length - 1) {
      showToast("Can't delete the current version", 'error');
      return;
    }
    hist.splice(idx, 1);
    // Renumber version labels so they stay sequential (preserves human label if explicit name was set).
    hist.forEach((e, i) => { e.version = i + 1; });
    renderHistory();
    renderHistoryBadge();
  }

  // ── Artifact list (chip nav) ────────────────────────────────────────────
  function renderChipNav() {
    if (current.length <= 1) { navEl.innerHTML = ''; return; }
    navEl.innerHTML = current.map((a, i) =>
      `<button type="button" class="artifact-chip${a.id === activeId ? ' active' : ''}"
         data-artifact-id="${escapeHtml(a.id)}"
         title="${escapeHtml(a.title)}"
         aria-current="${a.id === activeId ? 'true' : 'false'}">
        <span class="artifact-chip-dot artifact-chip-dot-${escapeHtml(a.kind)}"></span>
        <span class="artifact-chip-label">${i + 1}. ${escapeHtml(a.title)}</span>
      </button>`
    ).join('');
  }

  // ── Rail (collapsed) nav ────────────────────────────────────────────────
  function renderRailNav() {
    if (!railNav) return;
    if (!current.length) {
      railNav.innerHTML = '<div class="artifacts-rail-empty" aria-hidden="true">—</div>';
      return;
    }
    railNav.innerHTML = current.map((a, i) =>
      `<button type="button"
         class="artifacts-rail-chip${a.id === activeId ? ' active' : ''}"
         data-artifact-rail-id="${escapeHtml(a.id)}"
         title="${escapeHtml(a.title)}"
         aria-label="Open artifact ${escapeHtml(a.title)}">
        <span class="artifacts-rail-index" aria-hidden="true">${i + 1}</span>
        <span class="artifacts-rail-dot artifact-chip-dot artifact-chip-dot-${escapeHtml(a.kind)}" aria-hidden="true"></span>
      </button>`
    ).join('');
  }

  // ── Collapse / expand state ─────────────────────────────────────────────
  function syncBodyClasses() {
    document.body.classList.toggle('artifacts-open', visible);
    document.body.classList.toggle('artifacts-collapsed', visible && collapsed);
  }

  function applyCollapsedClass() {
    panel.classList.toggle('collapsed', collapsed);
    if (collapseBtn) {
      collapseBtn.setAttribute('aria-expanded', String(!collapsed));
      collapseBtn.title = collapsed ? 'Expand panel' : 'Collapse to rail';
    }
  }

  function setCollapsed(flag, { persist = true } = {}) {
    const next = Boolean(flag);
    if (next === collapsed) return;
    collapsed = next;
    if (persist) storeCollapsed(collapsed);
    applyCollapsedClass();
    syncBodyClasses();
    if (collapsed) renderRailNav();
    else {
      // Coming out of rail mode: make sure the full panel is in sync.
      applyWidth(currentWidth);
      render();
    }
  }

  function toggleCollapsed() { setCollapsed(!collapsed); }

  // ── Pane switching ──────────────────────────────────────────────────────
  function updatePaneVisibility() {
    panePreview.classList.toggle('hidden', activeTab !== 'preview');
    paneSource.classList.toggle('hidden', activeTab !== 'source');
    paneHistory.classList.toggle('hidden', activeTab !== 'history');

    tabs.forEach((tab) => {
      const active = tab.dataset.tab === activeTab;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    });

    // Only preview tab shows preview-controls.
    if (activeTab !== 'preview') previewControls.classList.add('hidden');
    else {
      const artifact = getArtifact(activeId);
      if (artifact) refreshPreviewControlsVisibility(artifact.kind);
    }

    if (activeTab === 'history') renderHistory();
  }

  // ── Top-level render ────────────────────────────────────────────────────
  function render() {
    const artifact = getArtifact(activeId) || current[0] || null;
    activeId = artifact ? artifact.id : null;

    if (!artifact) {
      eyebrow.textContent = 'Preview';
      kindDot.className = 'artifacts-eyebrow-dot artifact-chip-dot';
      titleEl.textContent = 'No artifact selected';
      titleEl.removeAttribute('data-has-artifact');
      headActions.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      frame.srcdoc = '<!doctype html><html><body style="margin:0;padding:24px;font-family:system-ui;color:#888">No artifact selected.</body></html>';
      hideLoading();
      clearError();
      editor.setValue('', 'text');
      setEditMode(false);
      sourceLangEl.textContent = 'text';
      navEl.innerHTML = '';
      renderRailNav();
      renderHistoryBadge();
      updatePaneVisibility();
      return;
    }

    // Reveal only if we have a callback AND this artifact came from a message.
    const canReveal = Boolean(onReveal) && Number.isInteger(artifact.messageIndex);
    revealBtn.hidden = !canReveal;

    headActions.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    if (!canReveal) revealBtn.disabled = true;

    eyebrow.textContent = kindLabel(artifact);
    kindDot.className = 'artifacts-eyebrow-dot artifact-chip-dot artifact-chip-dot-' + artifact.kind;
    titleEl.textContent = artifact.title;
    titleEl.dataset.hasArtifact = '1';

    renderChipNav();
    renderRailNav();
    syncEditorForArtifact(artifact);
    renderPreview(artifact);
    renderHistoryBadge();
    updatePaneVisibility();
  }

  // ── Artifact switching with dirty-guard ─────────────────────────────────
  function switchActive(nextId) {
    if (nextId === activeId) return;
    // Auto-draft pending edits so work isn't lost.
    if (editorDirty && !suppressDirtyGuard) {
      const artifact = getArtifact(activeId);
      if (artifact) {
        const name = 'Draft at ' + formatTime(Date.now());
        saveEdits({ name, silent: true });
        showToast('Unsaved edits saved to history as "' + name + '"', 'neutral');
      }
    }
    activeId = nextId;
    render();
  }

  // ── Public API ──────────────────────────────────────────────────────────
  function setArtifacts(list, opts = {}) {
    const prev = activeId;
    current = Array.isArray(list) ? list : [];
    current.forEach((a) => recordVersion(a.id, a.code));

    if (!current.length) activeId = null;
    else if (opts.openId && current.some((a) => a.id === opts.openId)) activeId = opts.openId;
    else if (!current.some((a) => a.id === prev)) activeId = current[0].id;
    // else keep prev

    render();
  }

  function openTo(id, opts = {}) {
    if (!document.body.contains(panel)) document.body.appendChild(panel);
    panel.classList.remove('hidden');
    previousFocus = document.activeElement;
    if (id) activeId = id;
    visible = true;
    // Opening to a specific artifact via card click / reveal = expand.
    // Opening from toggle respects stored collapsed preference.
    if (id && collapsed) {
      collapsed = false;
      storeCollapsed(false);
    }
    applyCollapsedClass();
    syncBodyClasses();
    activeTab = 'preview';
    applyWidth(currentWidth);
    render();
    if (collapsed) {
      if (railExpandBtn) setTimeout(() => railExpandBtn.focus({ preventScroll: true }), 30);
    } else {
      setTimeout(() => titleEl.focus({ preventScroll: true }), 30);
    }
    void opts;
  }

  function close() {
    if (!visible) return;
    // Save in-flight edits as draft before closing.
    if (editorDirty && !suppressDirtyGuard) {
      const artifact = getArtifact(activeId);
      if (artifact) {
        const name = 'Draft at ' + formatTime(Date.now());
        suppressDirtyGuard = true;
        saveEdits({ name, silent: true, rebuildPreview: false });
        suppressDirtyGuard = false;
        showToast('Unsaved edits saved to history as "' + name + '"', 'neutral');
      }
    }
    panel.classList.add('hidden');
    toggleDownloadMenu(false);
    if (fsDialog && fsDialog.open) { try { fsDialog.close(); } catch { /* */ } }
    visible = false;
    syncBodyClasses();
    // Return focus
    if (previousFocus && document.contains(previousFocus)) {
      try { previousFocus.focus({ preventScroll: true }); } catch { /* */ }
    }
  }

  function toggle() { if (visible) close(); else openTo(activeId); }

  // ── Fullscreen ──────────────────────────────────────────────────────────
  function ensureFsDialog() {
    if (fsDialog) return;
    fsDialog = document.createElement('dialog');
    fsDialog.className = 'artifacts-fullscreen-dialog';
    fsDialog.setAttribute('aria-label', 'Artifact full screen');
    fsDialog.innerHTML = `
      <div class="artifacts-fs-shell">
        <div class="artifacts-fs-head">
          <span class="artifacts-fs-title" data-role="fs-title"></span>
          <div class="artifacts-fs-actions">
            <button type="button" class="ghost-icon-btn" data-role="fs-close" title="Close (Esc)" aria-label="Close full screen">${CLOSE}</button>
          </div>
        </div>
        <iframe class="artifacts-fs-frame" data-role="fs-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Artifact full screen preview"></iframe>
      </div>
    `;
    document.body.appendChild(fsDialog);
    fsFrame = fsDialog.querySelector('[data-role="fs-frame"]');

    fsDialog.querySelector('[data-role="fs-close"]').addEventListener('click', () => {
      try { fsDialog.close(); } catch { fsDialog.style.display = 'none'; }
    });
    fsDialog.addEventListener('click', (e) => { if (e.target === fsDialog) fsDialog.close(); });
    fsDialog.addEventListener('close', () => { panel.focus({ preventScroll: true }); });

    if (typeof fsDialog.showModal !== 'function') {
      fsDialog.style.cssText = 'display:none;position:fixed;inset:0;z-index:9999;';
      fsDialog.showModal = function () { fsDialog.style.display = 'flex'; fsDialog.open = true; };
      fsDialog.close = function () { fsDialog.style.display = 'none'; fsDialog.open = false; fsDialog.dispatchEvent(new Event('close')); };
    }
  }

  function openFullscreen() {
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    ensureFsDialog();
    fsDialog.querySelector('[data-role="fs-title"]').textContent = artifact.title;
    fsFrame.srcdoc = buildPreviewHtml(artifact);
    try { fsDialog.showModal(); } catch { fsDialog.style.display = 'flex'; }
  }

  // ── Event delegation ────────────────────────────────────────────────────
  panel.addEventListener('click', async (event) => {
    const t = event.target;

    // Tab click
    const tabBtn = t.closest('.artifacts-tab');
    if (tabBtn && panel.contains(tabBtn)) {
      activeTab = tabBtn.dataset.tab;
      updatePaneVisibility();
      tabBtn.focus({ preventScroll: true });
      return;
    }

    // Device frame buttons
    const deviceBtn = t.closest('[data-device]');
    if (deviceBtn && panel.contains(deviceBtn) && deviceBtn.matches('.artifacts-device-btn')) {
      device = deviceBtn.dataset.device;
      deviceBtns.forEach((b) => b.classList.toggle('active', b === deviceBtn));
      applyDeviceAndZoom();
      return;
    }

    // Header actions
    if (t.closest('[data-role="artifact-close"]')) { close(); return; }
    if (t.closest('[data-role="artifact-fullscreen"]')) { openFullscreen(); return; }
    if (t.closest('[data-role="artifact-collapse"]')) { setCollapsed(true); return; }
    if (t.closest('[data-role="artifact-reveal"]')) { doReveal(); return; }
    if (t.closest('[data-role="artifact-copy"]')) { doCopy(); return; }
    if (t.closest('[data-role="artifact-download"]')) { doDownload(); return; }
    if (t.closest('[data-role="artifact-download-menu"]')) { toggleDownloadMenu(); return; }

    // Rail controls
    if (t.closest('[data-role="rail-expand"]')) { setCollapsed(false); return; }
    if (t.closest('[data-role="rail-close"]')) { close(); return; }
    const railChip = t.closest('[data-artifact-rail-id]');
    if (railChip) {
      const id = railChip.getAttribute('data-artifact-rail-id');
      if (id) {
        activeId = id;
        setCollapsed(false);
      }
      return;
    }

    // Download menu item
    const menuItem = t.closest('.artifacts-menu-item');
    if (menuItem && downloadMenu.contains(menuItem)) {
      const fmt = menuItem.dataset.format;
      toggleDownloadMenu(false);
      doDownload(fmt);
      return;
    }

    // Source actions
    if (t.closest('[data-role="source-edit-toggle"]')) {
      setEditMode(editor.isReadOnly());
      return;
    }
    if (t.closest('[data-role="source-save"]')) {
      if (editorDirty) saveEdits({ rebuildPreview: true });
      return;
    }
    if (t.closest('[data-role="source-revert"]')) {
      if (editorDirty) revertEdits();
      return;
    }

    // Chip
    const chip = t.closest('[data-artifact-id]');
    if (chip) { switchActive(chip.dataset.artifactId); return; }

    // History actions
    const histBtn = t.closest('[data-hist-action]');
    if (histBtn) {
      const artifact = getArtifact(activeId);
      if (!artifact) return;
      const hist = versionHistory.get(artifact.id) || [];
      const idx = parseInt(histBtn.dataset.histIdx, 10);
      const entry = hist[idx];
      if (!entry) return;
      const action = histBtn.dataset.histAction;
      if (action === 'view') {
        showHistoryDetail(entry);
      } else if (action === 'diff') {
        const currentCode = hist[hist.length - 1].code;
        const html = renderDiffHtml(entry.code, currentCode, escapeHtml);
        showHistoryDetail(entry, { isDiff: true, html, label: `Diff v${entry.version} → current` });
      } else if (action === 'restore') {
        restoreVersion(idx);
      } else if (action === 'delete') {
        deleteVersion(idx);
      }
      return;
    }

    // History item row (click body, not an action button)
    const histItem = t.closest('.artifacts-history-item');
    if (histItem && histList.contains(histItem)) {
      const idx = parseInt(histItem.dataset.histIdx, 10);
      setHistoryFocus(idx);
      return;
    }

    if (t.closest('[data-role="artifact-history-back"]')) { hideHistoryDetail(); return; }
  });

  // Chevron tab keyboard nav + tablist arrows
  const tablist = panel.querySelector('.artifacts-tabs');
  tablist.addEventListener('keydown', (e) => {
    const idx = TABS.indexOf(activeTab);
    if (idx < 0) return;
    let next = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = TABS[(idx + 1) % TABS.length];
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = TABS[(idx - 1 + TABS.length) % TABS.length];
    else if (e.key === 'Home') next = TABS[0];
    else if (e.key === 'End') next = TABS[TABS.length - 1];
    if (next) {
      e.preventDefault();
      activeTab = next;
      updatePaneVisibility();
      const btn = panel.querySelector('.artifacts-tab[data-tab="' + activeTab + '"]');
      if (btn) btn.focus({ preventScroll: true });
    }
  });

  // History list keyboard
  histList.addEventListener('keydown', (e) => {
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    const hist = versionHistory.get(artifact.id) || [];
    if (!hist.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setHistoryFocus(clamp(historyFocusIdx + 1, 0, hist.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHistoryFocus(clamp(historyFocusIdx - 1, 0, hist.length - 1)); }
    else if (e.key === 'Home') { e.preventDefault(); setHistoryFocus(0); }
    else if (e.key === 'End') { e.preventDefault(); setHistoryFocus(hist.length - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); const entry = hist[historyFocusIdx]; if (entry) showHistoryDetail(entry); }
    else if (e.key === 'r' || e.key === 'R') { if (historyFocusIdx !== hist.length - 1) restoreVersion(historyFocusIdx); }
    else if (e.key === 'd' || e.key === 'D') {
      if (historyFocusIdx !== hist.length - 1) {
        const entry = hist[historyFocusIdx];
        const currentCode = hist[hist.length - 1].code;
        const html = renderDiffHtml(entry.code, currentCode, escapeHtml);
        showHistoryDetail(entry, { isDiff: true, html, label: `Diff v${entry.version} → current` });
      }
    }
  });

  // Title inline rename
  titleEl.addEventListener('dblclick', () => {
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    titleEl.setAttribute('contenteditable', 'plaintext-only');
    titleEl.focus();
    const range = document.createRange();
    range.selectNodeContents(titleEl);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  });
  titleEl.addEventListener('blur', () => {
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    titleEl.removeAttribute('contenteditable');
    const next = (titleEl.textContent || '').trim();
    if (next && next !== artifact.title) {
      artifact.title = next;
      renderChipNav();
    } else {
      titleEl.textContent = artifact.title;
    }
  });
  titleEl.addEventListener('keydown', (e) => {
    if (titleEl.getAttribute('contenteditable') !== 'plaintext-only') return;
    if (e.key === 'Enter') { e.preventDefault(); titleEl.blur(); }
    else if (e.key === 'Escape') {
      e.preventDefault();
      const artifact = getArtifact(activeId);
      titleEl.textContent = artifact ? artifact.title : '';
      titleEl.blur();
    }
  });

  // History label inline rename (double-click)
  histList.addEventListener('dblclick', (event) => {
    const label = event.target.closest('[data-hist-label]');
    if (!label) return;
    const artifact = getArtifact(activeId);
    if (!artifact) return;
    label.setAttribute('contenteditable', 'plaintext-only');
    label.focus();
    const range = document.createRange();
    range.selectNodeContents(label);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const finish = (commit) => {
      label.removeEventListener('keydown', onKey);
      label.removeEventListener('blur', onBlur);
      const idx = parseInt(label.dataset.histLabel, 10);
      if (commit) {
        const name = (label.textContent || '').trim() || null;
        renameVersion(artifact.id, idx, name);
      }
      label.removeAttribute('contenteditable');
      renderHistory();
    };
    const onKey = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    const onBlur = () => finish(true);
    label.addEventListener('keydown', onKey);
    label.addEventListener('blur', onBlur);
  });

  // Zoom slider
  zoomSlider.addEventListener('input', () => {
    const min = Number(zoomSlider.min) || 25;
    const max = Number(zoomSlider.max) || 500;
    zoom = clamp(parseInt(zoomSlider.value, 10) || 100, min, max);
    zoomValue.textContent = zoom + '%';
    applyDeviceAndZoom();
  });

  if (zoomResetBtn) {
    zoomResetBtn.addEventListener('click', () => {
      resetDiagramView();
    });
  }

  // Close download menu on outside click / Esc
  document.addEventListener('click', (event) => {
    if (downloadMenu.classList.contains('hidden')) return;
    const inside = downloadMenu.contains(event.target) ||
                   downloadMenuBtn.contains(event.target);
    if (!inside) toggleDownloadMenu(false);
  });

  // Global keydown — scoped to panel visibility
  document.addEventListener('keydown', (e) => {
    if (!visible) return;

    // Esc — close fullscreen first, otherwise close panel
    if (e.key === 'Escape') {
      if (downloadMenu.classList.contains('hidden') === false) { toggleDownloadMenu(false); return; }
      if (fsDialog && fsDialog.open) { try { fsDialog.close(); } catch { /* */ } return; }
      // If focus is in an editor that's editing, let the editor handle it.
      if (!editor.isReadOnly() && document.activeElement && editor.element.contains(document.activeElement)) {
        setEditMode(false);
        return;
      }
      close();
      return;
    }

    // Shortcuts only fire when the panel has focus somewhere.
    const focused = document.activeElement;
    const focusedInPanel = focused && (panel.contains(focused) || (fsDialog && fsDialog.contains(focused)));
    if (!focusedInPanel) return;

    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;

    // ⌘S — save when dirty
    if (e.key.toLowerCase() === 's' && !e.shiftKey) {
      if (activeTab === 'source' && editorDirty) {
        e.preventDefault();
        saveEdits({ rebuildPreview: true });
      }
      return;
    }
    // ⌘E — toggle edit mode
    if (e.key.toLowerCase() === 'e' && !e.shiftKey) {
      e.preventDefault();
      if (activeTab !== 'source') { activeTab = 'source'; updatePaneVisibility(); }
      setEditMode(editor.isReadOnly());
      return;
    }
    // ⌘D — download
    if (e.key.toLowerCase() === 'd' && !e.shiftKey) {
      e.preventDefault();
      doDownload();
      return;
    }
    // ⌘⇧C — copy
    if (e.key.toLowerCase() === 'c' && e.shiftKey) {
      e.preventDefault();
      doCopy();
      return;
    }
    // ⌘⇧F — fullscreen
    if (e.key.toLowerCase() === 'f' && e.shiftKey) {
      e.preventDefault();
      openFullscreen();
      return;
    }
  });

  // Focus trap — cycle within panel on Tab
  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const focusables = Array.from(panel.querySelectorAll(
      'a[href], button:not([disabled]):not([hidden]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });

  // ── Resize pointer handling ─────────────────────────────────────────────
  let resizing = false;
  let resizeStartX = 0;
  let resizeStartW = 0;

  resizeHandle.addEventListener('pointerdown', (e) => {
    resizing = true;
    resizeStartX = e.clientX;
    resizeStartW = currentWidth;
    panel.classList.add('resizing');
    resizeHandle.setPointerCapture(e.pointerId);
  });
  resizeHandle.addEventListener('pointermove', (e) => {
    if (!resizing) return;
    const delta = resizeStartX - e.clientX;
    applyWidth(resizeStartW + delta);
  });
  resizeHandle.addEventListener('pointerup', (e) => {
    if (!resizing) return;
    resizing = false;
    panel.classList.remove('resizing');
    try { resizeHandle.releasePointerCapture(e.pointerId); } catch { /* */ }
    storeWidth(currentWidth);
  });
  resizeHandle.addEventListener('pointercancel', () => {
    resizing = false;
    panel.classList.remove('resizing');
  });
  resizeHandle.addEventListener('dblclick', () => {
    applyWidth(DEFAULT_WIDTH);
    storeWidth(DEFAULT_WIDTH);
  });
  resizeHandle.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 16;
    if (e.key === 'ArrowLeft')  { e.preventDefault(); applyWidth(currentWidth + step); storeWidth(currentWidth); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); applyWidth(currentWidth - step); storeWidth(currentWidth); }
  });

  // Re-clamp if the viewport shrinks
  window.addEventListener('resize', () => { applyWidth(currentWidth); });

  return {
    setArtifacts,
    openTo,
    close,
    toggle,
    isVisible: () => visible,
    activeArtifactId: () => activeId,
    element: panel,
    _lcsCharDiff: lcsCharDiff,
    _versionHistory: versionHistory
  };
}
