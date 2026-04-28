// Editor lifecycle + dispatcher.
//
// Public surface (kept stable for main.js):
//   openPptEditor({ mode, relativePath? })
//   closePptEditor({ guarded? })
//   renderPptEditor()
//   handleDeckSseEvent(ev)
//   openPptComposerMenu / closePptComposerMenu / openPptPicker
//   refreshPresentationsChip()
//
// Architecture:
//   - The editor occupies the full conversation stage. The chrome (host
//     header + sidebar) stays visible; the editor's own topbar carries the
//     deck title + global actions.
//   - Layout: left thumb rail | center canvas plate | optional right
//     inspector. Below: the AI command bar (full-width).
//   - All deck mutations go through `runOperation()` which calls
//     applyOperation server-side. The renderer NEVER mutates the deck
//     snapshot directly — every change comes back via deck:patch SSE.

import { dom } from '../../ui/dom.js';
import { state, render } from '../../state/store.js';
import { activeWorkspace } from '../../state/helpers.js';
import { ensureSessionForMessage } from '../session/session.js';
import {
  createDeck,
  openDeck as openDeckApi,
  closeDeck as closeDeckApi,
  applyOperation,
  getSnapshot,
  listDecks
} from './services.js';
import { findElement, deriveSlideTitle, pxToEmu } from './deck-view-model.js';
import { renderSlideToSvg } from './canvas.js';
import { bindCanvasPointer } from './direct-manipulation.js';
import { openPicker, closePicker } from './picker.js';
import { renderThumbRail, bindThumbRail } from './thumb-rail.js';
import { renderInspector, bindInspector } from './inspector.js';
import { pushToolCall } from './command-bar.js';
import { renderChatPane, bindChatPane, pushUserCard, pushErrorCard } from './chat-pane.js';
import { renderContextToolbar, bindContextToolbar, computeContextToolbarPosition } from './context-toolbar.js';
import { humanise as humaniseToolName } from './tool-card.js';
import { openSaveDialog, confirmDiscard } from './dialogs.js';
import { undo as historyUndo, redo as historyRedo, canUndo, canRedo, syncDepths } from './history.js';
import { beginInlineEdit, endInlineEdit, isInlineEditing } from './inline-edit.js';
import { bindShortcuts } from './shortcuts.js';
import { icons } from './icons.js';
import { applyStageTransition } from '../automations/automations-helpers.js';

let panel = null;
let mount = null;
let unbindShortcuts = null;
let unbindCanvas = null;
let unbindThumbs = null;
let unbindInspector = null;
let unbindChatPane = null;
let unbindContextToolbar = null;
let savedTickerTimer = null;

function ensurePanel() {
  if (panel) return panel;
  panel = dom.pptEditorPanel;
  mount = dom.pptEditorMount;
  return panel || null;
}

// Toggle the surrounding chat-stage UI when the editor takes over the
// conversation pane.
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
  document.body.classList.toggle('ppt-editor-active', active);
}

// ─── public API ─────────────────────────────────────────────────────────

export async function openPptEditor({ mode = 'create', relativePath = null } = {}) {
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
        mode === 'create' ? 'New presentation' : `Edit ${relativePath || 'presentation'}`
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
  state.pptEditor.open = true;
  state.pptEditor.mode = mode;
  state.pptEditor.busy = true;
  state.pptEditor.error = null;
  state.pptEditor.deckId = null;
  state.pptEditor.deck = null;
  state.pptEditor.activeSlideIndex = 0;
  state.pptEditor.selectedElementId = null;
  state.pptEditor.editingElementId = null;
  state.pptEditor.dirty = mode === 'create';
  state.pptEditor.boundSessionId = sid;
  state.pptEditor.toolCalls = [];
  state.pptEditor.undoDepth = 0;
  state.pptEditor.redoDepth = 0;
  state.pptEditor.lastSavedAt = null;
  panel.classList.remove('hidden');
  setStageEditorMode(true);
  unbindShortcuts = bindShortcuts(buildShortcutHandlers());
  startSavedTicker();
  render();
  try {
    if (mode === 'create') {
      const deck = await createDeck(ws.id, sid, 'Untitled deck');
      bindDeckSnapshot(deck);
    } else if (relativePath) {
      const deck = await openDeckApi(ws.id, sid, relativePath);
      bindDeckSnapshot(deck);
      state.pptEditor.dirty = false;
      state.pptEditor.lastSavedAt = Date.now();
    } else {
      closePptEditor({ guarded: false });
      openPicker({ onPick: ({ relativePath: rp }) => openPptEditor({ mode: 'edit', relativePath: rp }) });
      return;
    }
  } catch (err) {
    state.pptEditor.error = err.message || 'Failed to open the editor.';
  } finally {
    state.pptEditor.busy = false;
    render();
  }
}

export async function closePptEditor({ guarded = true } = {}) {
  if (guarded && state.pptEditor.dirty) {
    const choice = await confirmDiscard({
      title: 'Discard unsaved changes?',
      body: 'You have unsaved edits in this deck. Closing the editor will lose them unless you save first.',
      cancelLabel: 'Keep editing',
      saveLabel: 'Save & close',
      confirmLabel: 'Discard'
    });
    if (choice === 'cancel') return;
    if (choice === 'save') {
      await openSaveDialog();
      // If save dialog left dirty true, the user cancelled — keep the editor open.
      if (state.pptEditor.dirty) return;
    }
    // 'discard' falls through.
  }
  if (state.pptEditor.deckId) {
    closeDeckApi(state.pptEditor.deckId).catch(() => {});
  }
  endInlineEdit();
  if (unbindShortcuts) { unbindShortcuts(); unbindShortcuts = null; }
  if (unbindCanvas) { unbindCanvas(); unbindCanvas = null; }
  if (unbindThumbs) { unbindThumbs(); unbindThumbs = null; }
  if (unbindInspector) { unbindInspector(); unbindInspector = null; }
  if (unbindChatPane) { unbindChatPane(); unbindChatPane = null; }
  if (unbindContextToolbar) { unbindContextToolbar(); unbindContextToolbar = null; }
  stopSavedTicker();
  state.pptEditor.open = false;
  state.pptEditor.mode = null;
  state.pptEditor.deckId = null;
  state.pptEditor.deck = null;
  state.pptEditor.busy = false;
  state.pptEditor.dirty = false;
  state.pptEditor.error = null;
  state.pptEditor.pendingTool = null;
  state.pptEditor.boundSessionId = null;
  state.pptEditor.editingElementId = null;
  state.pptEditor.selectedElementId = null;
  state.pptEditor.toolCalls = [];
  if (panel) panel.classList.add('hidden');
  setStageEditorMode(false);
  render();
}

export function openPptPicker() {
  openPicker({
    onPick: ({ relativePath }) => openPptEditor({ mode: 'edit', relativePath })
  });
}

export function openPptComposerMenu() {
  state.pptComposerMenu.open = true;
  render();
}
export function closePptComposerMenu() {
  state.pptComposerMenu.open = false;
  render();
}

// SSE fan-out: every deck:patch from the server lands here. We rebind the
// snapshot, sync history depths, push tool-call cards, and trigger a render.
export function handleDeckSseEvent(envelope) {
  const ev = (envelope && envelope.event) || envelope;
  if (!ev || !state.pptEditor.open) return;

  if (ev.type === 'deck:patch') {
    if (ev.deckId !== state.pptEditor.deckId) return;
    if (ev.deck) {
      bindDeckSnapshot(ev.deck);
      syncDepths(ev.deck);
    }
    // Tool-call card for each AI-driven op (skip undo/redo themselves —
    // those have their own surface).
    if (ev.op && ev.op !== 'undo' && ev.op !== 'redo') {
      pushToolCall({
        kind: 'tool',
        toolName: ev.op,
        op: ev.op,
        status: 'done',
        slideIndex: state.pptEditor.activeSlideIndex,
        ts: Date.now(),
        canUndo: true
      });
    }
    if (ev.history) {
      // History event came from undo/redo — push a card so the timeline
      // shows it without an op of its own.
      pushToolCall({
        kind: 'tool',
        toolName: ev.history.kind,
        op: ev.history.kind,
        status: 'done',
        ts: Date.now(),
        detail: ev.history.label
      });
    }
    state.pptEditor.dirty = true;
    render();
    return;
  }

  if (ev.type === 'deck:saved' && ev.deckId === state.pptEditor.deckId) {
    state.pptEditor.dirty = false;
    state.pptEditor.lastSavedAt = Date.now();
    refreshPresentationsChip().catch(() => {});
    render();
    return;
  }

  if (ev.type === 'tool_execution_start' && ev.toolName && ev.toolName.startsWith('presentation_')) {
    state.pptEditor.pendingTool = { name: ev.toolName, status: 'running' };
    pushToolCall({
      kind: 'tool',
      toolName: ev.toolName,
      status: 'running',
      ts: Date.now()
    });
    render();
    return;
  }

  if (ev.type === 'tool_execution_end' && ev.toolName && ev.toolName.startsWith('presentation_')) {
    state.pptEditor.pendingTool = null;
    // Mark the most recent matching running card as done.
    const calls = state.pptEditor.toolCalls || [];
    for (let i = calls.length - 1; i >= 0; i--) {
      if (calls[i].toolName === ev.toolName && calls[i].status === 'running') {
        calls[i].status = 'done';
        break;
      }
    }
    render();
    return;
  }

  if (ev.type === 'workspace:updated' && Array.isArray(ev.presentations)) {
    const ws = state.workspaces.find((w) => w.id === ev.workspaceId);
    if (ws) {
      ws.presentations = ev.presentations;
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

export function renderPptEditor() {
  if (!ensurePanel()) return;
  syncComposerMenu();
  syncPresentationsChip();

  const activeSid = state.activeSessionId;
  const boundSid = state.pptEditor.boundSessionId;
  const isActiveChat = state.pptEditor.open && (!boundSid || boundSid === activeSid);
  if (state.pptEditor.open && !isActiveChat) {
    panel.classList.add('hidden');
    setStageEditorMode(false);
    return;
  }
  if (!state.pptEditor.open) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');
  setStageEditorMode(true);
  if (state.pptEditor.busy && !state.pptEditor.deck) {
    mount.innerHTML = `<div class="ppt-editor-loading" role="status" aria-live="polite">${icons.spinner()}<p>Opening editor…</p></div>`;
    return;
  }
  if (state.pptEditor.error && !state.pptEditor.deck) {
    mount.innerHTML = `
      <div class="ppt-editor-error" role="alert">
        <h2>Couldn't open the editor</h2>
        <p>${esc(state.pptEditor.error)}</p>
        <button type="button" class="ppt-editor-btn" data-action="close">Close</button>
      </div>`;
    const btn = mount.querySelector('[data-action="close"]');
    if (btn) btn.addEventListener('click', () => closePptEditor({ guarded: false }));
    return;
  }
  // Preserve the chat-input value/selection/focus across the full mount
  // rebuild so a render mid-typing (SSE event, tool-call card, etc.) doesn't
  // wipe what the user is typing or steal focus. The same fix lives in
  // doc-editor/index.js bindChatPane.
  const oldChatInput = mount.querySelector('[data-role="chat-input"]');
  const wasFocused = !!(oldChatInput && document.activeElement === oldChatInput);
  const preserved = oldChatInput
    ? {
        value: oldChatInput.value,
        start: oldChatInput.selectionStart,
        end:   oldChatInput.selectionEnd
      }
    : null;

  mount.innerHTML = renderShellHTML();
  bindShell();

  if (preserved) {
    const newChatInput = mount.querySelector('[data-role="chat-input"]');
    if (newChatInput) {
      newChatInput.value = preserved.value;
      if (wasFocused) {
        newChatInput.focus();
        try { newChatInput.setSelectionRange(preserved.start, preserved.end); } catch { /* selection may be out of range after value change */ }
      }
      try {
        newChatInput.style.height = 'auto';
        newChatInput.style.height = Math.min(newChatInput.scrollHeight, 200) + 'px';
      } catch { /* non-fatal */ }
    }
  }
}

function syncComposerMenu() {
  if (!dom.pptComposerMenu || !dom.pptEditorBtn) return;
  const open = !!state.pptComposerMenu.open;
  dom.pptComposerMenu.classList.toggle('hidden', !open);
  dom.pptComposerMenu.setAttribute('aria-hidden', open ? 'false' : 'true');
  dom.pptEditorBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  const wrap = dom.pptEditorBtn.closest('.ppt-composer-wrap');
  const eligible = isEmptyChat();
  if (wrap) wrap.classList.toggle('hidden', !eligible);
  dom.pptEditorBtn.disabled = !eligible;
  dom.pptEditorBtn.title = eligible
    ? 'Presentation — turn this empty chat into a deck'
    : 'Presentation editor is only available on a new, empty chat';
  if (!eligible && open) {
    state.pptComposerMenu.open = false;
    dom.pptComposerMenu.classList.add('hidden');
  }
}

function isEmptyChat() {
  if (!activeWorkspace()) return false;
  if (state.activeSessionId) {
    if (Array.isArray(state.transcript) && state.transcript.length > 0) return false;
    if (state.streamingMessage) return false;
    if (Array.isArray(state.queuedMessages) && state.queuedMessages.length > 0) return false;
  }
  return true;
}

function syncPresentationsChip() {
  if (!dom.presentationsChip) return;
  const ws = activeWorkspace();
  const decks = (ws && Array.isArray(ws.presentations)) ? ws.presentations : [];
  if (!decks.length) {
    dom.presentationsChip.classList.add('hidden');
    return;
  }
  dom.presentationsChip.classList.remove('hidden');
  const label = decks.length === 1
    ? esc(decks[0].title || decks[0].relativePath)
    : `(${decks.length}) presentations`;
  dom.presentationsChip.innerHTML =
    `<span class="ppt-icon" aria-hidden="true">${icons.deck({ size: 14 })}</span>` +
    `<span class="presentations-chip-label">${label}</span>`;
}

// ─── shell HTML ─────────────────────────────────────────────────────────

function renderShellHTML() {
  const deck = state.pptEditor.deck;
  const slideIndex = clampIndex(state.pptEditor.activeSlideIndex, (deck && deck.slides) || []);
  const slide = deck && deck.slides && deck.slides[slideIndex];
  const slideView = slide && slide.view;
  // Modern Office-on-the-web layout: rail | (canvas + floating context bar) |
  // [optional inspector] | chat sidebar. The bottom command bar is gone —
  // the chat lives full-height on the right and is always visible (or
  // collapsed to a thin rail).
  const inspectorOpen = !!state.pptEditor.inspectorOpen || !!state.pptEditor.inspectorPinned;
  const inspectorHTML = inspectorOpen ? renderInspector(deck) : '';
  const chatCollapsed = !!state.pptEditor.chatPaneCollapsed;
  const bodyClasses = [
    'ppt-body',
    inspectorOpen ? 'has-inspector' : '',
    chatCollapsed ? 'chat-collapsed' : ''
  ].filter(Boolean).join(' ');
  return [
    '<div class="ppt-shell">',
    renderTopbar(deck),
    `  <div class="${bodyClasses}">`,
    `    <aside class="ppt-rail" aria-label="Slides">${renderThumbRail(deck, slideIndex)}</aside>`,
    `    <section class="ppt-canvas-pane">`,
    renderCanvasArea(deck, slide, slideView),
    renderContextToolbar(),
    `    </section>`,
    inspectorHTML,
    renderChatPane(),
    '  </div>',
    '</div>'
  ].join('');
}

function renderTopbar(deck) {
  const title = (deck && deck.title) || 'Untitled deck';
  const editing = state.pptEditor.titleEditing;
  const dirty = state.pptEditor.dirty;
  const savedLabel = savedAtLabel();
  return [
    '<header class="ppt-topbar" role="toolbar" aria-label="Editor">',
    `  <span class="ppt-topbar-icon">${icons.deck({ size: 16 })}</span>`,
    editing
      ? `  <input class="ppt-topbar-title-input" data-role="title-input" value="${escAttr(title)}" autofocus>`
      : `  <button type="button" class="ppt-topbar-title" data-action="edit-title" title="Click to rename">${esc(truncate(title, 80))}</button>`,
    `  <span class="ppt-topbar-status" aria-live="polite">`,
    dirty
      ? `<span class="ppt-status-dot ppt-status-dot-dirty">${icons.dot({ size: 8 })}</span><span>Unsaved</span>`
      : (savedLabel
          ? `<span class="ppt-status-dot ppt-status-dot-saved">${icons.dot({ size: 8 })}</span><span>${escAttr(savedLabel)}</span>`
          : `<span class="ppt-status-dot ppt-status-dot-fresh">${icons.dot({ size: 8 })}</span><span>Ready</span>`),
    `  </span>`,
    '  <span class="ppt-topbar-spacer"></span>',
    `  <button type="button" class="ppt-icon-btn" data-action="undo" ${canUndo() ? '' : 'disabled'} title="Undo (⌘Z)" aria-label="Undo">${icons.undo({ size: 16 })}</button>`,
    `  <button type="button" class="ppt-icon-btn" data-action="redo" ${canRedo() ? '' : 'disabled'} title="Redo (⌘⇧Z)" aria-label="Redo">${icons.redo({ size: 16 })}</button>`,
    '  <span class="ppt-topbar-divider"></span>',
    `  <button type="button" class="ppt-btn ppt-btn-quiet" data-action="add-slide" title="Add slide">${icons.plus({ size: 14 })}<span>Slide</span></button>`,
    `  <button type="button" class="ppt-btn ppt-btn-quiet${state.pptEditor.inspectorOpen ? ' is-active' : ''}" data-action="toggle-inspector" title="Format pane" aria-pressed="${state.pptEditor.inspectorOpen ? 'true' : 'false'}">${icons.shape({ size: 14 })}<span>Format</span></button>`,
    `  <button type="button" class="ppt-btn ppt-btn-primary" data-action="save" title="Save (⌘S)">${icons.save({ size: 14 })}<span>${dirty ? 'Save' : 'Saved'}</span></button>`,
    `  <button type="button" class="ppt-icon-btn" data-action="close" title="Close (Esc)" aria-label="Close editor">${icons.close({ size: 16 })}</button>`,
    '</header>'
  ].join('');
}

function renderCanvasArea(deck, slide, slideView) {
  if (!slide) {
    return '<div class="ppt-canvas-empty">No slides yet — click <strong>+ Slide</strong> in the topbar to add one.</div>';
  }
  return [
    '<div class="ppt-canvas-stage">',
    // Left-edge insertion palette: floating, vertical, always visible.
    // Mirrors PowerPoint Insert ribbon's primary actions.
    '<aside class="ppt-canvas-palette" aria-label="Insert">',
    `<button type="button" class="ppt-palette-btn" data-tool="text" title="Text box">${icons.text({ size: 16 })}</button>`,
    `<button type="button" class="ppt-palette-btn" data-tool="shape" title="Shape">${icons.shape({ size: 16 })}</button>`,
    `<button type="button" class="ppt-palette-btn" data-tool="duplicate" title="Duplicate slide">${icons.duplicate({ size: 16 })}</button>`,
    `<button type="button" class="ppt-palette-btn ppt-palette-btn-danger" data-tool="delete" title="Delete slide">${icons.trash({ size: 16 })}</button>`,
    '</aside>',
    '<div class="ppt-canvas-svg-wrap" data-role="canvas">',
    renderSlideToSvg(slideView, deck, {
      selectedElementId: state.pptEditor.selectedElementId,
      editingElementId: state.pptEditor.editingElementId
    }),
    '</div>',
    '</div>'
  ].join('');
}

function savedAtLabel() {
  const ts = state.pptEditor.lastSavedAt;
  if (!ts) return '';
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 5_000) return 'Saved · just now';
  if (diff < 60_000) return `Saved · ${Math.floor(diff / 1_000)}s ago`;
  if (diff < 3_600_000) return `Saved · ${Math.floor(diff / 60_000)}m ago`;
  return `Saved · ${new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function startSavedTicker() {
  stopSavedTicker();
  // Re-render the topbar every 15 s so "Saved · 12s ago" stays fresh.
  savedTickerTimer = setInterval(() => {
    if (!state.pptEditor.open) return;
    if (!state.pptEditor.lastSavedAt) return;
    render();
  }, 15_000);
}
function stopSavedTicker() {
  if (savedTickerTimer) clearInterval(savedTickerTimer);
  savedTickerTimer = null;
}

// ─── shell binding ─────────────────────────────────────────────────────

function bindShell() {
  if (!mount) return;
  // Tear down previous bindings before re-binding (every render replaces
  // the DOM, so listeners on the old nodes don't matter — but our cleanup
  // hooks still need to be released to avoid orphaned closures).
  if (unbindCanvas) { unbindCanvas(); unbindCanvas = null; }
  if (unbindThumbs) { unbindThumbs(); unbindThumbs = null; }
  if (unbindInspector) { unbindInspector(); unbindInspector = null; }
  if (unbindChatPane) { unbindChatPane(); unbindChatPane = null; }
  if (unbindContextToolbar) { unbindContextToolbar(); unbindContextToolbar = null; }

  // Topbar actions
  mount.querySelectorAll('.ppt-topbar [data-action]').forEach((btn) => {
    btn.addEventListener('click', (e) => handleAction(btn.getAttribute('data-action'), e));
  });
  // Canvas-stage tool palette (left-edge insert column)
  mount.querySelectorAll('.ppt-canvas-palette [data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => handleTool(btn.getAttribute('data-tool')));
  });
  // Inline title rename
  const titleInput = mount.querySelector('[data-role="title-input"]');
  if (titleInput) {
    titleInput.addEventListener('blur', () => commitTitle(titleInput.value));
    titleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commitTitle(titleInput.value); }
      if (e.key === 'Escape') {
        e.preventDefault();
        state.pptEditor.titleEditing = false;
        render();
      }
    });
  }

  // Canvas pointer (move/resize) + click-to-select + double-click-to-edit
  const canvasMount = mount.querySelector('.ppt-canvas-pane');
  const svg = canvasMount && canvasMount.querySelector('.ppt-canvas-svg-wrap svg');
  if (svg) {
    unbindCanvas = bindCanvasPointer(svg, {
      runOperation,
      getSlide: () => state.pptEditor.deck && state.pptEditor.deck.slides[state.pptEditor.activeSlideIndex],
      getDeckLayout: () => (state.pptEditor.deck && state.pptEditor.deck.layout) || '16x9'
    });
    // Single-click on an already-selected text element enters inline edit
    // (PowerPoint convention: first click selects, second click types).
    let lastSelectClickAt = 0;
    let lastSelectClickId = null;
    svg.addEventListener('click', (e) => {
      const elNode = e.target.closest('[data-element-id]');
      if (!elNode) return;
      const id = elNode.getAttribute('data-element-id');
      const type = elNode.getAttribute('data-element-type');
      if (id === '__bg__') return;
      if (type !== 'text') return;
      const wasSelected = String(state.pptEditor.selectedElementId) === String(id);
      const now = Date.now();
      // Only enter edit if this is a re-click on the already-selected text
      // element (gives the user time to drag/resize before committing to
      // an edit). 250ms cooldown prevents the initial select-then-immediate
      // race that fires both events on a single click.
      if (wasSelected && lastSelectClickId === id && (now - lastSelectClickAt) > 200 && (now - lastSelectClickAt) < 1500) {
        beginInlineEdit(id, { canvasMount, runOperation });
      }
      lastSelectClickAt = now;
      lastSelectClickId = id;
    });
    svg.addEventListener('dblclick', (e) => {
      const elNode = e.target.closest('[data-element-id]');
      if (!elNode) return;
      const id = elNode.getAttribute('data-element-id');
      if (id === '__bg__') return;
      const type = elNode.getAttribute('data-element-type');
      if (type !== 'text') return;
      beginInlineEdit(id, { canvasMount, runOperation });
    });
  }

  // Thumb rail (with drag-reorder)
  const rail = mount.querySelector('.ppt-rail');
  if (rail) {
    unbindThumbs = bindThumbRail(rail, {
      runOperation,
      onSelect: (idx) => {
        state.pptEditor.activeSlideIndex = idx;
        state.pptEditor.selectedElementId = null;
        endInlineEdit();
        render();
      }
    });
  }

  // Inspector (right rail, only when toggled open)
  const inspector = mount.querySelector('.ppt-inspector');
  if (inspector) {
    unbindInspector = bindInspector(inspector, { runOperation });
  }

  // Floating contextual toolbar above the selection
  const ctxToolbar = mount.querySelector('[data-role="ctx-toolbar"]');
  if (ctxToolbar) {
    // Defer one frame so the SVG's screen-CTM is finalised before we read
    // it; on first render the SVG can still be laying out.
    const reposition = () => {
      const pos = computeContextToolbarPosition(canvasMount);
      if (pos) {
        ctxToolbar.style.left = pos.left + 'px';
        ctxToolbar.style.top = Math.max(8, pos.top - 48) + 'px';
        ctxToolbar.style.display = '';
      } else {
        ctxToolbar.style.display = 'none';
      }
    };
    reposition();
    requestAnimationFrame(reposition);
    unbindContextToolbar = bindContextToolbar(ctxToolbar, {
      runOperation,
      beginInlineEdit: (id) => beginInlineEdit(id, { canvasMount, runOperation })
    });
  }

  // Right-edge AI chat sidebar
  const chat = mount.querySelector('.ppt-chat');
  if (chat) {
    unbindChatPane = bindChatPane(chat, { runOperation });
  }
}

async function handleAction(action) {
  if (action === 'close') return closePptEditor({ guarded: true });
  if (action === 'save') return openSaveDialog();
  if (action === 'add-slide') return runOperation({ op: 'addSlide', title: 'New slide', body: [''] });
  if (action === 'undo') return historyUndo();
  if (action === 'redo') return historyRedo();
  if (action === 'toggle-inspector') {
    state.pptEditor.inspectorOpen = !state.pptEditor.inspectorOpen;
    render();
    return;
  }
  if (action === 'edit-title') {
    state.pptEditor.titleEditing = true;
    render();
    return;
  }
}

async function commitTitle(value) {
  state.pptEditor.titleEditing = false;
  const trimmed = String(value || '').trim();
  if (!trimmed || trimmed === (state.pptEditor.deck && state.pptEditor.deck.title)) {
    render();
    return;
  }
  await runOperation({ op: 'setTitle', title: trimmed });
}

async function handleTool(tool) {
  const deck = state.pptEditor.deck;
  if (!deck) return;
  const slide = deck.slides[state.pptEditor.activeSlideIndex];
  if (!slide) return;
  if (tool === 'text') {
    return runOperation({ op: 'addTextBox', slideId: slide.slideId, text: 'New text' });
  }
  if (tool === 'shape') {
    return runOperation({ op: 'addShape', slideId: slide.slideId, kind: 'rect' });
  }
  if (tool === 'duplicate') {
    return runOperation({ op: 'duplicateSlide', slideId: slide.slideId });
  }
  if (tool === 'delete') {
    if (deck.slides.length <= 1) {
      flash('A deck needs at least one slide.');
      return;
    }
    return runOperation({ op: 'deleteSlide', slideId: slide.slideId });
  }
}

async function runOperation(op) {
  const id = state.pptEditor.deckId;
  if (!id) return;
  state.pptEditor.busy = true;
  state.pptEditor.error = null;
  render();
  try {
    await applyOperation(id, op);
    state.pptEditor.dirty = true;
    const fresh = await getSnapshot(id).catch(() => null);
    if (fresh) {
      bindDeckSnapshot(fresh);
      syncDepths(fresh);
    }
  } catch (err) {
    state.pptEditor.error = err.message || 'Operation failed.';
  } finally {
    state.pptEditor.busy = false;
    render();
  }
}

function buildShortcutHandlers() {
  return {
    onSave: () => openSaveDialog(),
    onClose: () => closePptEditor({ guarded: true }),
    onDuplicateSlide: () => {
      const deck = state.pptEditor.deck;
      const slide = deck && deck.slides[state.pptEditor.activeSlideIndex];
      if (!slide) return;
      void runOperation({ op: 'duplicateSlide', slideId: slide.slideId });
    },
    onAddSlide: () => runOperation({ op: 'addSlide', title: 'New slide', body: [''] }),
    onRemoveElement: () => {
      const deck = state.pptEditor.deck;
      const slide = deck && deck.slides[state.pptEditor.activeSlideIndex];
      if (!slide || !state.pptEditor.selectedElementId) return;
      void runOperation({
        op: 'removeElement',
        slideId: slide.slideId,
        elementId: state.pptEditor.selectedElementId
      }).then(() => {
        state.pptEditor.selectedElementId = null;
        render();
      });
    },
    onNudge: ({ dx, dy }) => {
      const deck = state.pptEditor.deck;
      const slide = deck && deck.slides[state.pptEditor.activeSlideIndex];
      if (!slide) return;
      const el = findElement(slide.view, state.pptEditor.selectedElementId);
      if (!el) return;
      void runOperation({
        op: 'moveElement',
        slideId: slide.slideId,
        elementId: el.id,
        x: (el.x || 0) + dx,
        y: (el.y || 0) + dy,
        w: el.w,
        h: el.h
      });
    },
    onCycleElement: (dir) => {
      const deck = state.pptEditor.deck;
      const slide = deck && deck.slides[state.pptEditor.activeSlideIndex];
      if (!slide || !slide.view || !slide.view.elements || !slide.view.elements.length) return;
      const ids = slide.view.elements.map((e) => String(e.id));
      const cur = ids.indexOf(String(state.pptEditor.selectedElementId));
      const next = ids[(cur + dir + ids.length) % ids.length] || ids[0];
      state.pptEditor.selectedElementId = next;
      render();
    },
    onBeginInlineEdit: () => {
      const id = state.pptEditor.selectedElementId;
      if (!id) return;
      const canvasMount = mount && mount.querySelector('.ppt-canvas-pane');
      beginInlineEdit(id, { canvasMount, runOperation });
    }
  };
}

// ─── presentations chip ─────────────────────────────────────────────────

export async function refreshPresentationsChip() {
  const ws = activeWorkspace();
  if (!ws) return;
  try {
    const decks = await listDecks(ws.id);
    ws.presentations = decks;
    render();
  } catch {
    /* non-fatal */
  }
}

// ─── helpers ────────────────────────────────────────────────────────────

function bindDeckSnapshot(deck) {
  state.pptEditor.deckId = deck.deckId;
  state.pptEditor.deck = deck;
  if (state.pptEditor.activeSlideIndex >= deck.slides.length) {
    state.pptEditor.activeSlideIndex = Math.max(0, deck.slides.length - 1);
  }
  if (typeof deck.undoDepth === 'number') state.pptEditor.undoDepth = deck.undoDepth;
  if (typeof deck.redoDepth === 'number') state.pptEditor.redoDepth = deck.redoDepth;
}

function clampIndex(i, arr) {
  if (!Array.isArray(arr) || !arr.length) return 0;
  return Math.max(0, Math.min(i || 0, arr.length - 1));
}

function flash(msg) {
  if (window.flash) window.flash(msg);
  else {
    const region = document.getElementById('toastRegion');
    if (!region) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    region.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  }
}

function truncate(s, n) { return s && s.length > n ? s.slice(0, n - 1) + '…' : s; }
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escAttr(s) { return esc(s).replace(/"/g, '&quot;'); }

export { closePicker };
