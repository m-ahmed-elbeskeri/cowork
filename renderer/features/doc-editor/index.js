// Document editor lifecycle + dispatcher.
//
// Public surface (kept stable for main.js):
//   openDocEditor({ mode, relativePath? })
//   closeDocEditor({ guarded? })
//   renderDocEditor()
//   handleDocSseEvent(envelope)
//   openDocComposerMenu / closeDocComposerMenu / openDocPicker
//   refreshDocumentsChip()
//
// Architecture mirrors features/ppt-editor/index.js:
//   - Editor occupies the conversation stage; chrome stays visible.
//   - All mutations go through services.applyOperation; the renderer never
//     mutates the snapshot directly. Server emits doc:patch SSE on every
//     change; renderer rebinds and re-renders.
//   - The text surface is contentEditable (see editor.js); on blur or after
//     a debounce, edits flush back to the server as setParagraphText /
//     insertParagraph / deleteParagraph ops.

import { dom } from '../../ui/dom.js';
import { state, render } from '../../state/store.js';
import { activeWorkspace } from '../../state/helpers.js';
import { ensureSessionForMessage } from '../session/session.js';
import {
  createDoc,
  openDoc as openDocApi,
  closeDoc as closeDocApi,
  applyOperation,
  getSnapshot,
  listDocs
} from './services.js';
import { deriveDocTitle } from './doc-view-model.js';
import { bindEditor, renderEditor, toolbarHtml, surfaceHtml, invalidateEditor } from './editor.js';
import { pushToolCall } from './command-bar.js';
import { renderDocChatPane, bindDocChatPane } from './chat-pane.js';
import { openPicker, closePicker } from './picker.js';
import { openSaveDialog, confirmDiscard } from './dialogs.js';
import { undo as historyUndo, redo as historyRedo, canUndo, canRedo, syncDepths } from './history.js';
import { bindShortcuts } from './shortcuts.js';
import { icons } from './icons.js';
import { applyStageTransition } from '../automations/automations-helpers.js';

let panel = null;
let mount = null;
let unbindShortcuts = null;
let unbindEditor = null;
let unbindChatPane = null;
let savedTickerTimer = null;

function ensurePanel() {
  if (panel) return panel;
  panel = dom.docEditorPanel;
  mount = dom.docEditorMount;
  return panel || null;
}

const SUPPRESSED_WHEN_OPEN = [
  'messagesContainer',
  'welcomeView',
  'pinnedZone',
  'pendingApprovalPanel',
  'pendingUserInputPanel',
  'contextWarning',
  'liveToolBar',
  'suggestionsRow',
  'composerQueue',
  'slashCommandHint',
  'composerForm'
];
const previouslyHidden = new Map();
function setStageEditorMode(active) {
  // applyStageTransition encapsulates the open-twice / close-once
  // bookkeeping so the editor doesn't fall into the same re-entrant
  // overwrite trap that the Schedules panel hit (see automations-helpers
  // for the invariants).
  applyStageTransition({
    active,
    tracker: previouslyHidden,
    ids: SUPPRESSED_WHEN_OPEN,
    resolve: (id) => dom[id] || document.getElementById(id)
  });
  document.body.classList.toggle('doc-editor-active', active);
}

// ─── public API ─────────────────────────────────────────────────────────

export async function openDocEditor({ mode = 'create', relativePath = null } = {}) {
  let ws = activeWorkspace();
  if (!ws) {
    flash('Pick a project in the sidebar first, or start a chat in any workspace.');
    return;
  }
  if (!ensurePanel()) return;

  let sid = state.activeSessionId || (state.activeSession && state.activeSession.sessionId);
  if (!sid) {
    try {
      const snapshot = await ensureSessionForMessage(
        mode === 'create' ? 'New document' : `Edit ${relativePath || 'document'}`
      );
      sid = snapshot && snapshot.sessionId;
      ws = activeWorkspace() || ws;
    } catch (err) {
      flash(`Couldn't start a chat for the editor: ${err.message || err}`);
      return;
    }
  }
  if (!sid || !ws) {
    flash('Could not start the editor — see the console for details.');
    return;
  }

  state.docEditor.open = true;
  state.docEditor.mode = mode;
  state.docEditor.busy = true;
  state.docEditor.error = null;
  state.docEditor.docId = null;
  state.docEditor.doc = null;
  state.docEditor.selectedParagraphId = null;
  state.docEditor.dirty = mode === 'create';
  state.docEditor.boundSessionId = sid;
  state.docEditor.toolCalls = [];
  state.docEditor.undoDepth = 0;
  state.docEditor.redoDepth = 0;
  state.docEditor.lastSavedAt = null;
  panel.classList.remove('hidden');
  setStageEditorMode(true);
  unbindShortcuts = bindShortcuts(buildShortcutHandlers());
  startSavedTicker();
  render();

  try {
    if (mode === 'create') {
      const doc = await createDoc(ws.id, sid, 'Untitled document');
      bindDocSnapshot(doc);
    } else if (relativePath) {
      const doc = await openDocApi(ws.id, sid, relativePath);
      bindDocSnapshot(doc);
      state.docEditor.dirty = false;
      state.docEditor.lastSavedAt = Date.now();
    } else {
      closeDocEditor({ guarded: false });
      openPicker({ onPick: ({ relativePath: rp }) => openDocEditor({ mode: 'edit', relativePath: rp }) });
      return;
    }
  } catch (err) {
    state.docEditor.error = err.message || 'Failed to open the editor.';
  } finally {
    state.docEditor.busy = false;
    render();
  }
}

export async function closeDocEditor({ guarded = true } = {}) {
  if (guarded && state.docEditor.dirty) {
    const choice = await confirmDiscard({
      title: 'Discard unsaved changes?',
      body: 'You have unsaved edits in this document. Closing the editor will lose them unless you save first.',
      cancelLabel: 'Keep editing',
      saveLabel: 'Save & close',
      confirmLabel: 'Discard'
    });
    if (choice === 'cancel') return;
    if (choice === 'save') {
      await openSaveDialog();
      if (state.docEditor.dirty) return;
    }
  }
  if (state.docEditor.docId) {
    closeDocApi(state.docEditor.docId).catch(() => {});
  }
  if (unbindShortcuts) { unbindShortcuts(); unbindShortcuts = null; }
  if (unbindEditor) { unbindEditor(); unbindEditor = null; }
  if (unbindChatPane) { unbindChatPane(); unbindChatPane = null; }
  stopSavedTicker();
  invalidateEditor();
  state.docEditor.open = false;
  state.docEditor.mode = null;
  state.docEditor.docId = null;
  state.docEditor.doc = null;
  state.docEditor.busy = false;
  state.docEditor.dirty = false;
  state.docEditor.error = null;
  state.docEditor.boundSessionId = null;
  state.docEditor.selectedParagraphId = null;
  state.docEditor.toolCalls = [];
  if (panel) panel.classList.add('hidden');
  setStageEditorMode(false);
  render();
}

export function openDocPicker() {
  openPicker({
    onPick: ({ relativePath }) => openDocEditor({ mode: 'edit', relativePath })
  });
}

export function openDocComposerMenu() {
  state.docComposerMenu.open = true;
  render();
}
export function closeDocComposerMenu() {
  state.docComposerMenu.open = false;
  render();
}

// SSE fan-out: every doc:patch from the server lands here.
export function handleDocSseEvent(envelope) {
  const ev = (envelope && envelope.event) || envelope;
  if (!ev || !state.docEditor.open) return;

  if (ev.type === 'doc:patch') {
    if (ev.docId !== state.docEditor.docId) return;
    if (ev.doc) {
      bindDocSnapshot(ev.doc);
      syncDepths(ev.doc);
    }
    if (ev.op && ev.op !== 'undo' && ev.op !== 'redo') {
      pushToolCall({
        kind: 'tool',
        toolName: ev.op,
        op: ev.op,
        status: 'done',
        ts: Date.now(),
        canUndo: true
      });
    }
    if (ev.history) {
      pushToolCall({
        kind: 'tool',
        toolName: ev.history.kind,
        op: ev.history.kind,
        status: 'done',
        ts: Date.now(),
        detail: ev.history.label
      });
    }
    state.docEditor.dirty = true;
    render();
    return;
  }

  if (ev.type === 'doc:saved' && ev.docId === state.docEditor.docId) {
    state.docEditor.dirty = false;
    state.docEditor.lastSavedAt = Date.now();
    refreshDocumentsChip().catch(() => {});
    render();
    return;
  }

  if (ev.type === 'tool_execution_start' && ev.toolName && ev.toolName.startsWith('document_')) {
    state.docEditor.pendingTool = { name: ev.toolName, status: 'running' };
    pushToolCall({
      kind: 'tool',
      toolName: ev.toolName,
      status: 'running',
      ts: Date.now()
    });
    render();
    return;
  }

  if (ev.type === 'tool_execution_end' && ev.toolName && ev.toolName.startsWith('document_')) {
    state.docEditor.pendingTool = null;
    const calls = state.docEditor.toolCalls || [];
    for (let i = calls.length - 1; i >= 0; i--) {
      if (calls[i].toolName === ev.toolName && calls[i].status === 'running') {
        calls[i].status = 'done';
        break;
      }
    }
    render();
    return;
  }

  if (ev.type === 'workspace:updated' && Array.isArray(ev.documents)) {
    const ws = state.workspaces.find((w) => w.id === ev.workspaceId);
    if (ws) {
      ws.documents = ev.documents;
      render();
    }
    return;
  }

  if (ev.type === 'agent_message' || ev.type === 'message_complete' || ev.type === 'agent_text') {
    const text = extractAssistantText(ev);
    if (text) {
      pushToolCall({ kind: 'ai', label: text, ts: Date.now() });
      render();
    }
  }
}

function extractAssistantText(ev) {
  if (typeof ev.text === 'string') return ev.text;
  if (ev.message && Array.isArray(ev.message.content)) {
    return ev.message.content
      .filter((b) => b && b.type === 'text')
      .map((b) => b.text || '')
      .join('');
  }
  return '';
}

// ─── render dispatcher ─────────────────────────────────────────────────

export function renderDocEditor() {
  if (!ensurePanel()) return;
  syncComposerMenu();
  syncDocumentsChip();

  const activeSid = state.activeSessionId;
  const boundSid = state.docEditor.boundSessionId;
  const isActiveChat = state.docEditor.open && (!boundSid || boundSid === activeSid);
  if (state.docEditor.open && !isActiveChat) {
    panel.classList.add('hidden');
    setStageEditorMode(false);
    return;
  }
  if (!state.docEditor.open) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');
  setStageEditorMode(true);

  if (state.docEditor.busy && !state.docEditor.doc) {
    mount.innerHTML = `<div class="doc-editor-loading" role="status" aria-live="polite">${icons.spinner()}<p>Opening editor…</p></div>`;
    return;
  }
  if (state.docEditor.error && !state.docEditor.doc) {
    mount.innerHTML = `<div class="doc-editor-error" role="alert">${escHtml(state.docEditor.error)}</div>`;
    return;
  }

  // Build the layout shell once; subsequent renders reuse the existing nodes
  // so the editor surface keeps cursor / selection state.
  if (!mount.querySelector('.doc-editor-layout')) {
    mount.innerHTML = layoutShellHtml();
    unbindEditor = bindEditor(mount.querySelector('.doc-editor-paper'));
    bindTopbarHandlers(mount);
    bindChatPane();
  }

  // Reflect collapse state on the layout container so CSS can adjust the
  // grid columns. Done on every render — cheap, idempotent.
  const layout = mount.querySelector('.doc-editor-layout');
  if (layout) {
    layout.classList.toggle('chat-collapsed', !!state.docEditor.chatPaneCollapsed);
  }

  // Update the topbar status string.
  updateTopbar();

  // Re-render the editor surface (idempotent under stable doc).
  if (state.docEditor.doc) renderEditor(state.docEditor.doc);

  // Re-render the chat side-pane (chips + timeline + composer) on every
  // tick — cheap. We rebind every time because the inner DOM is replaced.
  bindChatPane();
}

// Render or re-render the right-edge chat pane in place. The function is
// idempotent: it tears down any prior bindings before re-mounting so the
// listeners don't accumulate.
//
// Re-render preserves the prompt textarea's value, selection, and focus so a
// render triggered while the user is mid-sentence (SSE event, tool-call card,
// etc.) doesn't blank the input or steal focus from the textarea.
function bindChatPane() {
  if (!mount) return;
  const wrap = mount.querySelector('[data-role="doc-chat-mount"]');
  if (!wrap) return;

  const oldInput = wrap.querySelector('[data-role="doc-chat-input"]');
  const wasFocused = !!(oldInput && document.activeElement === oldInput);
  const preserved = oldInput
    ? {
        value: oldInput.value,
        start: oldInput.selectionStart,
        end:   oldInput.selectionEnd
      }
    : null;

  if (unbindChatPane) { unbindChatPane(); unbindChatPane = null; }
  wrap.innerHTML = renderDocChatPane();
  // The chat pane is the immediate child <aside>.
  const chatRoot = wrap.querySelector('.doc-chat');
  if (chatRoot) unbindChatPane = bindDocChatPane(chatRoot);

  if (preserved) {
    const newInput = wrap.querySelector('[data-role="doc-chat-input"]');
    if (newInput) {
      newInput.value = preserved.value;
      if (wasFocused) {
        newInput.focus();
        try { newInput.setSelectionRange(preserved.start, preserved.end); } catch { /* selection may be out of range after value change */ }
      }
      // Re-trigger autosize so the height matches the restored value.
      try {
        newInput.style.height = 'auto';
        newInput.style.height = Math.min(newInput.scrollHeight, 200) + 'px';
      } catch { /* non-fatal */ }
    }
  }
}

function layoutShellHtml() {
  return `
    <div class="doc-editor-layout">
      <div class="doc-editor-topbar" data-role="doc-topbar">
        <div class="doc-editor-topbar-left">
          <span class="doc-editor-topbar-icon">${icons.document({ size: 18 })}</span>
          <span class="doc-editor-topbar-title" data-role="doc-title"></span>
        </div>
        <div class="doc-editor-topbar-status" data-role="doc-status"></div>
        <div class="doc-editor-topbar-actions">
          <button type="button" class="doc-topbar-btn" data-action="undo" title="Undo (Ctrl+Z)">${icons.undo({ size: 16 })}</button>
          <button type="button" class="doc-topbar-btn" data-action="redo" title="Redo (Ctrl+Shift+Z)">${icons.redo({ size: 16 })}</button>
          <button type="button" class="doc-topbar-btn" data-action="save" title="Save (Ctrl+S)">${icons.save({ size: 16 })} <span>Save</span></button>
          <button type="button" class="doc-topbar-btn" data-action="close" title="Close editor (Esc)">${icons.close({ size: 16 })}</button>
        </div>
      </div>
      <div class="doc-editor-body">
        <div class="doc-editor-paper">
          ${toolbarHtml()}
          ${surfaceHtml()}
        </div>
        <div class="doc-editor-chat-mount" data-role="doc-chat-mount"></div>
      </div>
    </div>
  `;
}

function bindTopbarHandlers(root) {
  const topbar = root.querySelector('[data-role="doc-topbar"]');
  if (!topbar) return;
  topbar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');
    if (action === 'undo') void historyUndo();
    else if (action === 'redo') void historyRedo();
    else if (action === 'save') void openSaveDialog();
    else if (action === 'close') void closeDocEditor({ guarded: true });
  });
}

function updateTopbar() {
  if (!mount) return;
  const titleEl = mount.querySelector('[data-role="doc-title"]');
  const statusEl = mount.querySelector('[data-role="doc-status"]');
  if (titleEl) titleEl.textContent = deriveDocTitle(state.docEditor.doc) || 'Untitled document';
  if (statusEl) statusEl.textContent = statusLabel();

  // Disable undo/redo if depth is zero.
  const undoBtn = mount.querySelector('[data-action="undo"]');
  const redoBtn = mount.querySelector('[data-action="redo"]');
  if (undoBtn) undoBtn.toggleAttribute('disabled', !canUndo());
  if (redoBtn) redoBtn.toggleAttribute('disabled', !canRedo());
}

function statusLabel() {
  if (state.docEditor.busy) return 'Working…';
  if (state.docEditor.dirty) return 'Unsaved changes';
  if (state.docEditor.lastSavedAt) {
    const secs = Math.floor((Date.now() - state.docEditor.lastSavedAt) / 1000);
    if (secs < 5) return 'Saved · just now';
    if (secs < 60) return `Saved · ${secs}s ago`;
    if (secs < 3600) return `Saved · ${Math.floor(secs / 60)}m ago`;
    return 'Saved';
  }
  return '';
}

// ─── snapshot binding ──────────────────────────────────────────────────

function bindDocSnapshot(doc) {
  if (!doc) return;
  state.docEditor.docId = doc.docId;
  state.docEditor.doc = doc;
  syncDepths(doc);
}

// ─── shortcuts ─────────────────────────────────────────────────────────

function buildShortcutHandlers() {
  return {
    'Mod+s': () => { void openSaveDialog(); },
    'Mod+z': () => { void historyUndo(); },
    'Mod+Shift+z': () => { void historyRedo(); },
    'Mod+y': () => { void historyRedo(); },
    'Escape': () => {
      if (state.docComposerMenu.open) { closeDocComposerMenu(); return; }
      void closeDocEditor({ guarded: true });
    }
  };
}

// ─── composer menu / chip ──────────────────────────────────────────────

function syncComposerMenu() {
  const wrap = document.querySelector('.doc-composer-wrap');
  const menu = dom.docComposerMenu;
  if (!wrap) return;
  // Eligibility: same as the ppt button — only show on an empty chat.
  const eligible = isEmptyChat();
  wrap.classList.toggle('hidden', !eligible);
  if (menu) {
    if (state.docComposerMenu.open && eligible) {
      menu.classList.remove('hidden');
      menu.setAttribute('aria-hidden', 'false');
    } else {
      menu.classList.add('hidden');
      menu.setAttribute('aria-hidden', 'true');
    }
  }
  if (dom.docEditorBtn) {
    dom.docEditorBtn.setAttribute('aria-expanded', state.docComposerMenu.open ? 'true' : 'false');
  }
}

function isEmptyChat() {
  const ws = activeWorkspace();
  if (!ws) return false;
  if (state.isStreaming || state.isSending) return false;
  if (state.queuedMessages && state.queuedMessages.length > 0) return false;
  const tx = state.transcript || [];
  if (tx.length === 0) return true;
  return false;
}

function syncDocumentsChip() {
  const chip = dom.documentsChip;
  if (!chip) return;
  const ws = activeWorkspace();
  const docs = (ws && Array.isArray(ws.documents)) ? ws.documents : [];
  if (docs.length === 0) {
    chip.classList.add('hidden');
    return;
  }
  chip.classList.remove('hidden');
  const label = chip.querySelector('[data-role="documents-chip-label"]');
  if (label) label.textContent = docs.length === 1 ? '1 document' : `${docs.length} documents`;
}

export async function refreshDocumentsChip() {
  const ws = activeWorkspace();
  if (!ws) return;
  try {
    const docs = await listDocs(ws.id);
    ws.documents = docs;
    render();
  } catch { /* non-fatal */ }
}

// ─── saved-ticker ──────────────────────────────────────────────────────

function startSavedTicker() {
  stopSavedTicker();
  savedTickerTimer = setInterval(() => {
    if (state.docEditor.lastSavedAt) updateTopbar();
  }, 15_000);
}
function stopSavedTicker() {
  if (savedTickerTimer) { clearInterval(savedTickerTimer); savedTickerTimer = null; }
}

// ─── helpers ───────────────────────────────────────────────────────────

function flash(msg) {
  if (window.flash) window.flash(msg);
  else {
    const region = document.getElementById('toastRegion');
    if (!region) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    region.appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
