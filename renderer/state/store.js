// Single source of truth for renderer state. Features import `state`, mutate it,
// and call `render()` when the UI needs to reflect the change. `setRenderer()`
// is called once by main.js after all feature modules have registered their
// render hooks — keeping the store agnostic of any particular renderer.

import { loadJson, loadString } from '../lib/storage.js';
import { STORAGE_KEYS, DEFAULT_ARTIFACTS_MODE } from './constants.js';

export const state = {
  defaultServerUrl: null,        // populated by main.js once window.pi is available
  activeServerUrl: null,
  health: null,
  // Live link state to the Express backend. The renderer transitions to
  // 'reconnecting' on a transient network failure (server restart, port
  // bounce, EADDRINUSE recovery) and back to 'connected' once any GET
  // succeeds again. Drives the header reconnect pill — see
  // features/connection/connection.js. We deliberately don't add a
  // 'disconnected' terminal state: the SSE EventSource auto-reconnects, so
  // the only meaningful UI is "we're reaching for it" vs "it's there".
  backendStatus: 'connected',
  // Last reason that flipped backendStatus to 'reconnecting' — surfaced as
  // a tooltip so a user staring at the pill can tell network-down apart
  // from a slow boot.
  backendStatusReason: null,
  models: [],
  groupedModels: {},
  workspaces: [],
  sessions: [],
  activeSessionId: null,
  activeSession: null,
  draftWorkspaceId: null,
  standaloneWorkspaceId: null,
  transcript: [],
  transcriptStats: null,
  commands: { tools: [], activeTools: [] },
  skills: [],
  queuedMessages: [],
  searchQuery: '',
  searchResults: [],
  remotes: loadJson(STORAGE_KEYS.remotes, []),
  preferredModelKey: loadString(STORAGE_KEYS.preferredModel, ''),
  sidebarMode: loadString(STORAGE_KEYS.sidebarMode, '') === 'projects' ? 'projects' : 'chat',
  collapsedProjectIds: loadJson(STORAGE_KEYS.collapsedProjects, []),
  pinnedSessionIds: loadJson(STORAGE_KEYS.pinnedSessions, []),
  // Inline-rename UI state. Only one row can be renamed at a time, so we hold a
  // single key here. `renamingTitle` is the in-progress edit value; we keep it
  // separate from the persisted title so Esc can cancel without an extra fetch.
  renamingSessionId: null,
  renamingProjectId: null,
  renamingTitle: '',
  contextMenu: { open: false, x: 0, y: 0, items: [], target: null },
  subscription: null,
  searchTimer: null,
  sessionRefreshTimer: null,
  streamingMessage: null,
  liveToolExecution: null,
  isStreaming: false,
  isSending: false,
  isFlushingQueuedMessage: false,
  isPausingForQueue: false,
  isBooting: false,
  lastRenderedMessageCount: 0,
  lastRenderedSessionId: null,
  settings: {
    autoTitleEnabled: true,
    autoSuggestionsEnabled: true,
    artifactsMode: DEFAULT_ARTIFACTS_MODE
  },
  agentProfiles: [],
  selectedAgentProfileId: loadString(STORAGE_KEYS.selectedAgentProfile, 'default'),
  // Profiles overlay UI state. `editingId` is null when the form is in
  // "create new" mode, or the id of the profile being edited otherwise.
  // `busy` blocks duplicate save/delete clicks while a request is in flight.
  profilesOverlay: { open: false, editingId: null, busy: false },
  review: {
    open: false,
    tab: 'kanban',
    kanbanScope: 'all',
    fullscreen: false,
    issueModalOpen: false,
    issueModalStatus: 'backlog',
    loading: false,
    workspaceId: null,
    snapshot: null,
    error: null
  },
  attachments: [],
  sessionTrustedTools: new Set(),
  conversationSearch: { active: false, query: '', matches: [], currentIndex: 0 },
  pinnedMessages: [],
  // Git state for the header toolbar. Refreshed when the active workspace
  // changes or when an action that mutates the repo (commit, checkout, …)
  // completes. `available: false` keeps the toolbar in "Init repo" mode.
  git: {
    workspaceId: null,
    available: false,
    branches: [],
    current: null,
    status: '',
    stat: '',
    error: null,
    loading: false,
    menuOpen: false,
    moreMenuOpen: false,
    initializing: false
  },
  commitModal: { open: false, busy: false },
  branchModal: { open: false, busy: false, base: '' },
  pushModal: { open: false, busy: false, requireUpstream: false },
  // Header chat-menu (rename / regenerate title / archive). Single popover
  // that pairs with the kebab on the title row.
  chatMenu: { open: false },
  pptComposerMenu: { open: false },
  docComposerMenu: { open: false },
  // Live snapshot of Office add-in connections (Word/PowerPoint task panes
  // that have registered with the backend's WS bridge). Polled every ~4s
  // by features/office-handoff/handoff.js — drives the header pill +
  // popover. Empty array = no live sessions; the pill stays hidden.
  officeConnections: [],
  officePopover: { open: false },
  // Mirrors `pptEditor` exactly — see comments below for field semantics.
  // Drives features/doc-editor.
  docEditor: {
    open: false,
    mode: null,                    // 'create' | 'edit'
    boundSessionId: null,
    docId: null,
    doc: null,                     // last-known DocSnapshot
    selectedParagraphId: null,
    busy: false,
    dirty: false,
    error: null,
    pendingTool: null,
    picker: { open: false, files: [], loading: false, error: null },
    undoDepth: 0,
    redoDepth: 0,
    lastSavedAt: null,
    saveDialog: { open: false, relativePath: '', busy: false, error: null },
    confirmDialog: { open: false, message: '', resolve: null },
    toolCalls: [],

    // Right-edge AI chat sidebar collapse state. Mirrors pptEditor.
    chatPaneCollapsed: false,
    // Tracks textarea focus so the form chrome can light up.
    commandBarFocused: false
  },
  pptEditor: {
    open: false,
    mode: null,                    // 'create' | 'edit'
    boundSessionId: null,          // chat session this editor is pinned to
    deckId: null,
    deck: null,                    // last-known DeckSnapshot (slides[].view)
    activeSlideIndex: 0,
    selectedElementId: null,
    busy: false,
    dirty: false,
    error: null,
    pendingTool: null,             // { name, status } when an AI tool is mid-flight
    picker: { open: false, files: [], loading: false, error: null },

    // Server-mirrored history depth — drives the enabled state of the topbar
    // Undo / Redo affordances and the keyboard shortcuts.
    undoDepth: 0,
    redoDepth: 0,

    // Last successful save → drives the "Saved · 12s ago" indicator. When the
    // user re-edits, the indicator switches back to "Unsaved".
    lastSavedAt: null,

    // Inline-rename of the deck title in the topbar. Toggled by clicking
    // the title and committed on blur / Enter.
    titleEditing: false,

    // Floating inspector. Hidden until the user selects something. Pinning
    // is sticky — pinned inspector stays visible even after deselect.
    inspectorPinned: false,

    // The bottom command bar's open/closed state. Closed = compact strip;
    // open = full prompt area with onboarding chips.
    commandBarFocused: false,

    // Inline text editing of a text element on the canvas. `editingElementId`
    // holds the id of the element under the textarea overlay; the overlay
    // commits on blur / Enter via setText.
    editingElementId: null,

    // Save dialog state. `relativePath` is the suggested target on first
    // save; `error` is set when the entered path is invalid.
    saveDialog: { open: false, relativePath: '', busy: false, error: null },

    // Discard-changes confirmation sheet shown when the user closes the
    // editor with unsaved changes. Resolves the pending close on confirm.
    confirmDialog: { open: false, message: '', resolve: null },

    // Live drag state for direct-manipulation. `kind` is 'move' or one of
    // the eight resize anchors (n/s/e/w/nw/ne/sw/se). `elementId` is the
    // element being manipulated; `startBox` records the pre-drag transform.
    dragState: null,

    // Slide-thumb reorder. `fromIndex` is the source; `toIndex` is the
    // current insertion target. Cleared on drop or cancel.
    reorderState: null,

    // Tool-call timeline shown in the chat sidebar — every presentation_*
    // tool the agent runs lands here as a card so the user can see what
    // changed without scrolling the message stream.
    toolCalls: [],

    // Right-edge AI chat sidebar collapse state. When `true`, the pane
    // collapses to a thin rail with a single sparkle button.
    chatPaneCollapsed: false,

    // Right-edge inspector (format pane). When `false` (default), the
    // floating contextual toolbar above the selection covers the most-used
    // controls; the user can pop the full inspector open from the topbar.
    inspectorOpen: false
  },
  // Compact-mode flag toggled by features/header/sticky.js when the
  // messages container is scrolled past a small threshold. Renderers can
  // read this to adjust dependent UI (e.g. condensing the live status line).
  headerStuck: false
};

let rendererFn = () => {};

export function setRenderer(fn) {
  if (typeof fn !== 'function') throw new Error('setRenderer: fn must be a function');
  rendererFn = fn;
}

export function render() {
  try {
    rendererFn();
  } catch (err) {
    console.error('[store] render failed', err);
  }
}
