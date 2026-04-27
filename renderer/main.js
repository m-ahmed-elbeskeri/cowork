// Composition root. The only module that imports everything and wires it up.
// Tiny on purpose — if something gets complex here, it belongs in a feature.

import './styles/index.css';

import { state, setRenderer } from './state/store.js';
import { SEARCH_DELAY_MS, STORAGE_KEYS, CONSUMER_MODE } from './state/constants.js';
import { setConsumerMode } from './lib/consumer-mode.js';

// Push the build-time consumer-mode flag into the runtime resolver before
// any other module reads it. Imports in ES modules are hoisted but
// top-level code runs after all imports — calling setConsumerMode here
// guarantees that by the time `init()` triggers the first render(), every
// `isConsumerMode()` call sees the right value.
setConsumerMode(CONSUMER_MODE);

import { pi } from './services/ipc.js';
import { initDom, dom } from './ui/dom.js';
import { showToast } from './ui/toast.js';
import { activeWorkspace } from './state/helpers.js';
import {
  bodyFeatureClasses,
  accentForWorkspace,
  activeProjectTypeId
} from './lib/project-types.js';

// Services
import {
  initializeEnvironment,
  restoreRemotePreference,
  refreshModels,
  runSearch,
  bindSessionLifecycle
} from './services/environment.js';
import { splitModelKey } from './services/models.js';

// Features — session must be imported before others that call into it.
import {
  startDraft,
  openSession,
  archiveSession,
  refreshActiveSession,
  clearSubscription,
  clearLocalQueue,
  bindSubagentsPanel
} from './features/session/session.js';

import {
  handleComposerSubmit,
  cancelQueuedMessage,
  pauseAndSendQueuedMessage,
  renderComposerQueue,
  updateSendState,
  renderSlashCommandHint,
  autoResizeComposer,
  handleProjectSubmit
} from './features/composer/composer.js';
import { initTypeahead, invalidateTypeaheadFileCache } from './features/composer/typeahead.js';

import {
  renderConversation,
  renderMessages
} from './features/conversation/conversation.js';

import {
  renderApprovalPanel,
  renderUserInputPanel,
  validateFreeformAnswer,
  saveAnswerHistory,
  stopNonBlockingCountdown,
  applyQuestionStep,
  focusFirstInStep,
  getAnswerHistory
} from './features/approval/approval.js';

import {
  renderSidebar,
  setSidebarMode,
  toggleProjectCollapsed,
  sidebarNewChatWorkspaceId
} from './features/sidebar/sidebar.js';
import {
  openContextMenu,
  closeContextMenu,
  bindContextMenuEvents,
  renderContextMenu
} from './features/sidebar/context-menu.js';
import {
  beginRenameSession,
  beginRenameProject,
  cancelRename,
  commitRenameSession,
  commitRenameProject,
  buildThreadMenuItems,
  buildProjectMenuItems,
  dispatchThreadMenu,
  dispatchProjectMenu
} from './features/sidebar/thread-actions.js';

import {
  renderHeader,
  renderInspector,
  beginEditSessionTitle,
  cancelEditSessionTitle,
  commitEditSessionTitle,
  toggleStatsPopover,
  closeStatsPopover,
  compactActiveSession,
  handleBreadcrumbClick
} from './features/header/header.js';
import { initStickyHeader } from './features/header/sticky.js';
import { initTitleBar } from './features/title-bar/title-bar.js';

import {
  handleGitToolbarClick,
  openCommitModal,
  closeCommitModal,
  handleCommitSubmit,
  openCreateBranchModal,
  closeCreateBranchModal,
  handleCreateBranchSubmit,
  openPushModal,
  closePushModal,
  handlePushSubmit,
  closeAllGitModals,
  refreshGitState
} from './features/header/git-actions.js';

import {
  renderSettingsState,
  initializeTheme,
  renderThemeGrid,
  applyTheme,
  toggleAssistanceSetting,
  initCollapsiblePanels,
  initSidebarToggle,
  togglePanel,
  openSettings,
  closeSettings,
  switchSettingsTab,
  openProjectModal,
  closeProjectModal,
  pickProjectFolder,
  syncProjectSubmitState,
  bindProjectModalControls
} from './features/settings/settings.js';

import {
  openProfilesOverlay,
  closeProfilesOverlay,
  renderProfilesOverlay,
  handleProfilesGridClick,
  handleProfileFormSubmit,
  handleProfileDelete,
  cancelEditProfile
} from './features/profiles/profiles.js';

import {
  openAutomationsOverlay,
  closeAutomationsOverlay,
  renderAutomationsOverlay
} from './features/automations/automations.js';

import {
  openToolsModal,
  closeToolsModal,
  toggleTool,
  renderToolsModal,
  renderToolsBadge,
  setDisabledTools,
  setToolTrust,
  getToolTrustStore,
  setArtifactsMode
} from './features/tools/tools.js';

import {
  openSkillsModal,
  closeSkillsModal,
  toggleSkill,
  renderSkillsModal,
  renderSkillsBadge,
  setDisabledSkills
} from './features/skills/skills.js';

import { renderPinnedZone, onUnpin } from './features/pinned/pinned.js';
import { handleAttachmentFiles, renderAttachmentStrip } from './features/attachments/attachments.js';

import {
  openConversationSearch,
  closeConversationSearch,
  performConversationSearch,
  highlightCurrentMatch
} from './features/search/conversation-search.js';

import {
  initProductivityLayer,
  renderSuggestions
} from './features/productivity/productivity.js';

import { SubagentsPanel } from './features/subagents/panel.js';
import {
  initWorkspaceReviewPanel,
  openWorkspaceReview,
  refreshWorkspaceReview,
  renderWorkspaceReview
} from './features/workspace-review/workspace-review.js';

import {
  openPptEditor,
  closePptEditor,
  renderPptEditor,
  openPptPicker,
  openPptComposerMenu,
  closePptComposerMenu,
  refreshPresentationsChip,
  handleDeckSseEvent
} from './features/ppt-editor/index.js';
// Expose the SSE handler so session.js can dispatch deck events without
// circular imports.
window.__pptEditorEvents = { handleDeckSseEvent };

import {
  openDocEditor,
  closeDocEditor,
  renderDocEditor,
  openDocPicker,
  openDocComposerMenu,
  closeDocComposerMenu,
  refreshDocumentsChip,
  handleDocSseEvent
} from './features/doc-editor/index.js';
window.__docEditorEvents = { handleDocSseEvent };

// Live-Office handoff: launches PowerPoint/Word with a workspace file so
// the user edits it in the real Office app while the Cowork add-in's task
// pane (sideloaded separately) hosts the chat. Renders a connection pill
// in the header showing live add-in sessions.
import {
  openPptInOffice,
  openDocInOffice,
  openPptPickerForOffice,
  openDocPickerForOffice,
  startOfficeConnectionPolling,
  renderOfficeConnectionPill
} from './features/office-handoff/handoff.js';

// ─── state seeding ───────────────────────────────────────────────────────────
state.defaultServerUrl = pi.getDefaultServerUrl();
state.activeServerUrl = pi.getServerUrl();

// ─── main render dispatcher ──────────────────────────────────────────────────
function renderAll() {
  reconcileProjectTypeBodyState();
  renderSidebar();
  renderHeader();
  renderConversation();
  renderApprovalPanel();
  renderUserInputPanel();
  renderComposerQueue();
  renderInspector();
  renderToolsModal();
  renderToolsBadge();
  renderSkillsBadge();
  renderThemeGrid();
  renderSettingsState();
  renderSuggestions();
  updateSendState();
  renderSlashCommandHint();
  renderPinnedZone();
  renderWorkspaceReview();
  renderContextMenu();
  renderPptEditor();
  renderDocEditor();
  renderOfficeConnectionPill();
  renderProfilesOverlay();
  renderAutomationsOverlay();
  focusActiveRenameInput();
}

// Project-type body classes drive the CSS feature-gating layer
// (renderer/styles/components/project-types.css). Each gateable feature
// gets a feat-on-X / feat-off-X class on <body>; the active type also
// sets the --accent CSS custom property so the rest of the token system
// re-tints automatically. We reconcile the classes (don't blow away the
// whole classList) so unrelated body classes (`data-sidebar`, theme
// dataset, transient flags) survive.
function reconcileProjectTypeBodyState() {
  const ws = activeWorkspace();
  const want = new Set(bodyFeatureClasses(ws));
  for (const cls of Array.from(document.body.classList)) {
    if (cls.startsWith('feat-') && !want.has(cls)) {
      document.body.classList.remove(cls);
    }
  }
  for (const cls of want) document.body.classList.add(cls);
  const activeId = activeProjectTypeId(ws);
  document.body.dataset.activeProjectType = activeId;
  // Inline `style.--accent` beats themes.css's `body[data-theme=…]` rules
  // due to CSS specificity. To stay friendly with the existing theme
  // system, only override the accent when the project type ISN'T the
  // default. Code projects keep theme accents intact (current behaviour);
  // research / writing / presentation impose their own accent because the
  // project-type colour is the load-bearing visual signal of the mode.
  if (activeId === 'code') {
    document.body.style.removeProperty('--accent');
  } else {
    document.body.style.setProperty('--accent', accentForWorkspace(ws));
  }
}

// After every render, if the sidebar is in inline-rename mode, focus + select
// the input so the user can start typing immediately. Mirrors how T3 focuses
// the rename field via a callback ref. We mark inputs we've already seen so a
// re-render mid-edit (e.g. an SSE event) doesn't yank the caret to the end.
const seenRenameInputs = new WeakSet();
function focusActiveRenameInput() {
  const input = document.querySelector('[data-rename-input]');
  if (!input) {
    return;
  }
  if (seenRenameInputs.has(input)) return;
  seenRenameInputs.add(input);
  input.focus();
  input.select();
}

// ─── bootstrap ───────────────────────────────────────────────────────────────

async function init() {
  initDom();
  setRenderer(renderAll);

  // Lifecycle hooks injected so environment service can reset session state
  // without creating a circular import with session.js.
  bindSessionLifecycle({
    clearSubscription,
    clearLocalQueue,
    refreshActiveSession,
    startDraft
  });

  // Subagents panel is constructed once DOM refs exist.
  if (dom.subagentsPanelMount) {
    const panel = new SubagentsPanel({
      container: dom.subagentsPanelMount,
      onAbort:      (id) => pi.abortSubagent(id).catch((err) => console.warn('[main] abortSubagent failed:', err?.message || err)),
      onPause:      (id) => pi.pauseSubagent(id).catch((err) => console.warn('[main] pauseSubagent failed:', err?.message || err)),
      onResume:     (id) => pi.resumeSubagent(id).catch((err) => console.warn('[main] resumeSubagent failed:', err?.message || err)),
      onPrioritize: (id) => pi.prioritizeSubagent(id).catch((err) => console.warn('[main] prioritizeSubagent failed:', err?.message || err))
    });
    bindSubagentsPanel(panel);
  }

  // Custom in-app title bar: wires min/max/close + the narrow-viewport
  // sidebar drawer toggle. Must run before bindEventListeners() because
  // the sidebar collapse button shares the data-sidebar attribute with
  // the drawer logic.
  initTitleBar();

  bindEventListeners();
  bindContextMenuEvents();
  bindSidebarQolListeners();
  // Header sticky-collapse: a scroll listener on the messages container that
  // toggles `.is-stuck` on the chat-header when the user scrolls past 8px.
  initStickyHeader({
    headerEl: dom.chatHeader,
    messagesContainer: dom.messagesContainer
  });
  restoreRemotePreference();
  initializeTheme();
  initCollapsiblePanels();
  initSidebarToggle();
  initProductivityLayer();
  initWorkspaceReviewPanel();
  bindProjectModalControls();
  initTypeahead();
  autoResizeComposer();
  updateSendState();
  renderSlashCommandHint();

  try {
    await initializeEnvironment(true);
  } catch (error) {
    showToast(error.message || 'Unable to load the environment.', 'error');
  }

  // Begin polling /api/office/connections so the live-Office pill in the
  // header reflects which Word/PowerPoint windows have the Cowork sidebar
  // attached. The polling self-throttles when there's nothing to show.
  startOfficeConnectionPolling();
}

// ─── all static event listeners ──────────────────────────────────────────────

function bindEventListeners() {
  window.addEventListener('focus', () => {
    if (!state.isBooting) refreshModels();
  });

  dom.newChatBtn.addEventListener('click', () => startDraft(sidebarNewChatWorkspaceId()));
  dom.welcomeNewChatBtn.addEventListener('click', () => startDraft(state.standaloneWorkspaceId));
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      startDraft(sidebarNewChatWorkspaceId());
      dom.composerInput.focus();
    }
  });

  document.getElementById('starterPrompts')?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-starter]');
    if (!btn) return;
    const text = btn.dataset.starter;
    if (!text) return;
    startDraft(state.standaloneWorkspaceId);
    dom.composerInput.value = text;
    dom.composerInput.dispatchEvent(new Event('input'));
    dom.composerInput.focus();
    const len = dom.composerInput.value.length;
    dom.composerInput.setSelectionRange(len, len);
  });

  dom.newProjectBtn.addEventListener('click', openProjectModal);
  if (dom.workspaceReviewBtn) {
    dom.workspaceReviewBtn.addEventListener('click', () => openWorkspaceReview('kanban'));
  }

  if (dom.newStandaloneChatBtn) {
    dom.newStandaloneChatBtn.addEventListener('click', () => {
      startDraft(state.standaloneWorkspaceId);
      dom.composerInput.focus();
    });
  }

  if (dom.sidebarProjectsModeBtn) {
    dom.sidebarProjectsModeBtn.addEventListener('click', () => setSidebarMode('projects'));
  }

  if (dom.sidebarChatModeBtn) {
    dom.sidebarChatModeBtn.addEventListener('click', () => setSidebarMode('chat'));
  }

  dom.projectModalClose.addEventListener('click', closeProjectModal);
  dom.projectCancelBtn.addEventListener('click', closeProjectModal);
  dom.projectModal.addEventListener('click', (event) => {
    if (event.target === dom.projectModal) closeProjectModal();
  });
  // Folder picker invokes the native OS dialog via the Electron main process.
  if (dom.projectFolderPickBtn) {
    dom.projectFolderPickBtn.addEventListener('click', () => { void pickProjectFolder(); });
  }
  // Submit button stays disabled until both folder + name are present.
  if (dom.projectTitleInput) {
    dom.projectTitleInput.addEventListener('input', syncProjectSubmitState);
  }

  // Browser dock toggle — top-right of the chat header. Lazy-load the
  // panel module so the dock's BrowserClient + canvas drawing code only
  // ships once a user actually wants to use it. The button stays visible
  // even when collapsed so re-opening is one click.
  if (dom.browserDockToggleBtn) {
    dom.browserDockToggleBtn.addEventListener('click', async () => {
      try {
        const panel = await import('./features/browser/browser-panel.js');
        await panel.toggleBrowserDock();
        dom.browserDockToggleBtn.setAttribute(
          'aria-pressed',
          panel.isBrowserDockOpen() ? 'true' : 'false'
        );
      } catch (err) {
        console.error('[browser dock] toggle failed:', err);
      }
    });
  }

  dom.settingsBtn.addEventListener('click', () => openSettings());
  dom.settingsCloseBtn.addEventListener('click', closeSettings);
  dom.settingsOverlay.addEventListener('click', (event) => {
    if (event.target === dom.settingsOverlay) closeSettings();
  });
  dom.settingsOverlay.addEventListener('click', (event) => {
    const tab = event.target.closest('.settings-tab');
    if (tab) switchSettingsTab(tab.dataset.tab);
  });

  // Browser settings tab — card picker handlers + clear-data button.
  // Lazy-imported because the module isn't otherwise needed at boot;
  // dom-id presence guards against a future stripped-down build that
  // hides the panel entirely.
  if (dom.settingsBrowserCards) {
    void import('./features/settings/browser-settings.js')
      .then((mod) => mod.bindBrowserSettings())
      .catch((err) => console.warn('[browser-settings] bind failed:', err));
  }

  // Profiles overlay — own button + close + form. The grid is delegated so
  // dynamically-rendered cards stay clickable across re-renders.
  if (dom.profilesBtn) {
    dom.profilesBtn.addEventListener('click', () => openProfilesOverlay());
  }
  if (dom.profilesCloseBtn) {
    dom.profilesCloseBtn.addEventListener('click', closeProfilesOverlay);
  }
  if (dom.profilesOverlay) {
    dom.profilesOverlay.addEventListener('click', (event) => {
      if (event.target === dom.profilesOverlay) closeProfilesOverlay();
    });
  }
  if (dom.profilesGrid) {
    dom.profilesGrid.addEventListener('click', handleProfilesGridClick);
  }
  if (dom.profileForm) {
    dom.profileForm.addEventListener('submit', handleProfileFormSubmit);
  }
  if (dom.profileFormResetBtn) {
    dom.profileFormResetBtn.addEventListener('click', cancelEditProfile);
  }
  if (dom.profileDeleteBtn) {
    dom.profileDeleteBtn.addEventListener('click', () => { void handleProfileDelete(); });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.profilesOverlay?.open) {
      closeProfilesOverlay();
    }
  });

  if (dom.automationsBtn) {
    dom.automationsBtn.addEventListener('click', () => { void openAutomationsOverlay(); });
  }

  dom.themeGrid.addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme-id]');
    if (!button) return;
    applyTheme(button.dataset.themeId);
  });

  if (dom.settingAutoTitle) {
    dom.settingAutoTitle.addEventListener('click', (event) => {
      event.preventDefault();
      void toggleAssistanceSetting('autoTitleEnabled');
    });
  }
  if (dom.settingAutoSuggestions) {
    dom.settingAutoSuggestions.addEventListener('click', (event) => {
      event.preventDefault();
      void toggleAssistanceSetting('autoSuggestionsEnabled');
    });
  }

  if (dom.statsChip) {
    dom.statsChip.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleStatsPopover();
    });
  }

  document.addEventListener('click', (event) => {
    if (!dom.statsPopover || dom.statsPopover.classList.contains('hidden')) return;
    if (event.target.closest('#statsPopover') || event.target.closest('#statsChip')) return;
    closeStatsPopover();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && dom.statsPopover && !dom.statsPopover.classList.contains('hidden')) {
      closeStatsPopover();
    }
  });

  document.addEventListener('click', (event) => {
    const toggle = event.target.closest('[data-panel-toggle]');
    if (!toggle) return;
    togglePanel(toggle.dataset.panelToggle);
  });

  // Tools modal
  if (dom.toolsBtn) dom.toolsBtn.addEventListener('click', openToolsModal);
  if (dom.toolsModalClose) dom.toolsModalClose.addEventListener('click', closeToolsModal);
  if (dom.toolsModal) {
    dom.toolsModal.addEventListener('click', (event) => {
      if (event.target === dom.toolsModal) closeToolsModal();
    });
  }
  if (dom.toolsModalList) {
    dom.toolsModalList.addEventListener('click', (event) => {
      const modeBtn = event.target.closest('[data-artifacts-mode]');
      if (modeBtn) {
        event.preventDefault();
        setArtifactsMode(modeBtn.dataset.artifactsMode);
        return;
      }
      const btn = event.target.closest('[data-tool-name]');
      if (!btn) return;
      event.preventDefault();
      toggleTool(btn.dataset.toolName);
    });
  }
  if (dom.toolsEnableAllBtn) {
    dom.toolsEnableAllBtn.addEventListener('click', () => {
      setDisabledTools(new Set());
      renderToolsModal();
      renderToolsBadge();
    });
  }
  if (dom.toolsDisableAllBtn) {
    dom.toolsDisableAllBtn.addEventListener('click', () => {
      const all = new Set((state.commands.tools || []).map((t) => t.name));
      setDisabledTools(all);
      renderToolsModal();
      renderToolsBadge();
    });
  }

  // Skills modal
  if (dom.skillsBtn) dom.skillsBtn.addEventListener('click', openSkillsModal);
  if (dom.skillsModalClose) dom.skillsModalClose.addEventListener('click', closeSkillsModal);
  if (dom.skillsModal) {
    dom.skillsModal.addEventListener('click', (event) => {
      if (event.target === dom.skillsModal) closeSkillsModal();
    });
  }
  if (dom.skillsModalList) {
    dom.skillsModalList.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-skill-slug]');
      if (!btn) return;
      event.preventDefault();
      toggleSkill(btn.dataset.skillSlug);
    });
  }
  if (dom.skillsEnableAllBtn) {
    dom.skillsEnableAllBtn.addEventListener('click', () => {
      setDisabledSkills(new Set());
      renderSkillsModal();
      renderSkillsBadge();
    });
  }
  if (dom.skillsDisableAllBtn) {
    dom.skillsDisableAllBtn.addEventListener('click', () => {
      setDisabledSkills(new Set(state.skills.map((s) => s.slug)));
      renderSkillsModal();
      renderSkillsBadge();
    });
  }

  // Presentation composer button + popover menu + picker
  if (dom.pptEditorBtn) {
    dom.pptEditorBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (state.pptComposerMenu.open) closePptComposerMenu();
      else openPptComposerMenu();
    });
  }
  if (dom.pptComposerMenuNew) {
    dom.pptComposerMenuNew.addEventListener('click', () => {
      closePptComposerMenu();
      void openPptEditor({ mode: 'create' });
    });
  }
  if (dom.pptComposerMenuOpen) {
    dom.pptComposerMenuOpen.addEventListener('click', () => {
      closePptComposerMenu();
      openPptPicker();
    });
  }
  if (dom.pptComposerMenuOffice) {
    dom.pptComposerMenuOffice.addEventListener('click', () => {
      closePptComposerMenu();
      openPptPickerForOffice();
    });
  }
  document.addEventListener('click', (event) => {
    if (!state.pptComposerMenu.open) return;
    if (event.target.closest('.ppt-composer-wrap')) return;
    closePptComposerMenu();
  });
  if (dom.presentationsChip) {
    dom.presentationsChip.addEventListener('click', () => {
      const ws = activeWorkspace();
      const decks = (ws && Array.isArray(ws.presentations)) ? ws.presentations : [];
      if (decks.length === 1) {
        void openPptEditor({ mode: 'edit', relativePath: decks[0].relativePath });
      } else {
        openPptPicker();
      }
    });
  }

  // Document composer button + popover menu + picker — same shape as the
  // presentation bindings above.
  if (dom.docEditorBtn) {
    dom.docEditorBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (state.docComposerMenu.open) closeDocComposerMenu();
      else openDocComposerMenu();
    });
  }
  if (dom.docComposerMenuNew) {
    dom.docComposerMenuNew.addEventListener('click', () => {
      closeDocComposerMenu();
      void openDocEditor({ mode: 'create' });
    });
  }
  if (dom.docComposerMenuOpen) {
    dom.docComposerMenuOpen.addEventListener('click', () => {
      closeDocComposerMenu();
      openDocPicker();
    });
  }
  if (dom.docComposerMenuOffice) {
    dom.docComposerMenuOffice.addEventListener('click', () => {
      closeDocComposerMenu();
      openDocPickerForOffice();
    });
  }
  document.addEventListener('click', (event) => {
    if (!state.docComposerMenu.open) return;
    if (event.target.closest('.doc-composer-wrap')) return;
    closeDocComposerMenu();
  });
  if (dom.documentsChip) {
    dom.documentsChip.addEventListener('click', () => {
      const ws = activeWorkspace();
      const docs = (ws && Array.isArray(ws.documents)) ? ws.documents : [];
      if (docs.length === 1) {
        void openDocEditor({ mode: 'edit', relativePath: docs[0].relativePath });
      } else {
        openDocPicker();
      }
    });
  }
  // Esc handling for the editor lives in features/ppt-editor/shortcuts.js —
  // it knows to deselect first, then close. We deliberately don't bind Esc
  // here so the shortcut layer can own the cancellation order.

  // Session title inline editing
  if (dom.sessionTitle) {
    dom.sessionTitle.addEventListener('click', beginEditSessionTitle);
    dom.sessionTitle.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); dom.sessionTitle.blur(); }
      if (event.key === 'Escape') cancelEditSessionTitle();
    });
    dom.sessionTitle.addEventListener('blur', commitEditSessionTitle);
  }
  // Header context strip — folder/branch/changes pills route to the right
  // popover or panel via a delegated click handler.
  if (dom.headerBreadcrumb) {
    dom.headerBreadcrumb.addEventListener('click', (event) => {
      void handleBreadcrumbClick(event);
    });
  }

  // Stats popover hover behavior
  if (dom.statsChip) {
    let hoverTimer;
    dom.statsChip.addEventListener('mouseenter', () => {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        if (dom.statsPopover && dom.statsPopover.classList.contains('hidden')) {
          dom.statsPopover.classList.remove('hidden');
          dom.statsChip.setAttribute('aria-expanded', 'true');
        }
      }, 140);
    });
    dom.statsPopover?.addEventListener('mouseenter', () => clearTimeout(hoverTimer));
    const scheduleClose = () => {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => closeStatsPopover(), 180);
    };
    dom.statsChip.addEventListener('mouseleave', scheduleClose);
    dom.statsPopover?.addEventListener('mouseleave', scheduleClose);
  }

  dom.projectForm.addEventListener('submit', handleProjectSubmit);

  dom.chatSearchInput.addEventListener('input', () => {
    state.searchQuery = dom.chatSearchInput.value.trim();
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => { void runSearch(); }, SEARCH_DELAY_MS);
    renderSidebar();
  });

  dom.projectList.addEventListener('click', (event) => {
    // While renaming, swallow clicks on the row so the project doesn't toggle.
    if (event.target.closest('[data-rename-input]')) return;
    const action = event.target.closest('[data-action]');
    if (!action) return;
    const { action: type, workspaceId, sessionId } = action.dataset;
    if (type === 'toggle-project' && workspaceId) toggleProjectCollapsed(workspaceId);
    if (type === 'target-project' && workspaceId) startDraft(workspaceId);
    if (type === 'draft-project' && workspaceId) { startDraft(workspaceId); dom.composerInput.focus(); }
    if (type === 'open-session' && sessionId) void openSession(sessionId);
    if (type === 'archive-session' && sessionId) void archiveSession(sessionId);
  });

  dom.recentChatList.addEventListener('click', (event) => {
    if (event.target.closest('[data-rename-input]')) return;
    const action = event.target.closest('[data-action]');
    if (!action) return;
    if (action.dataset.action === 'open-session' && action.dataset.sessionId) void openSession(action.dataset.sessionId);
    if (action.dataset.action === 'archive-session' && action.dataset.sessionId) void archiveSession(action.dataset.sessionId);
  });

  dom.composerInput.addEventListener('input', () => {
    autoResizeComposer();
    updateSendState();
    renderSlashCommandHint();
  });

  dom.composerInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      dom.composerForm.requestSubmit();
    }
  });

  dom.composerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    await handleComposerSubmit();
  });

  dom.modelSelect.addEventListener('change', async () => {
    const modelKey = dom.modelSelect.value;
    if (!modelKey) return;

    state.preferredModelKey = modelKey;
    localStorage.setItem(STORAGE_KEYS.preferredModel, modelKey);

    if (!state.activeSessionId) {
      renderHeader();
      showToast('Default model updated for new chats.');
      return;
    }

    const modelRef = splitModelKey(modelKey);
    if (!modelRef) return;

    try {
      await pi.setSessionModel(state.activeSessionId, modelRef);
      await refreshActiveSession();
      showToast('Session model updated.');
    } catch (error) {
      showToast(error.message || 'Unable to change model.', 'error');
    }
  });

  if (dom.agentProfileSelect) {
    dom.agentProfileSelect.addEventListener('change', () => {
      state.selectedAgentProfileId = dom.agentProfileSelect.value || 'default';
      localStorage.setItem(STORAGE_KEYS.selectedAgentProfile, state.selectedAgentProfileId);
      renderHeader();
      if (state.review?.open) void refreshWorkspaceReview();
      showToast('Agent profile updated for new chats.');
    });
  }

  dom.thinkingSelect.addEventListener('change', async () => {
    if (!state.activeSessionId) return;
    try {
      await pi.setThinkingLevel(state.activeSessionId, dom.thinkingSelect.value);
      await refreshActiveSession();
      showToast('Thinking level updated.');
    } catch (error) {
      showToast(error.message || 'Unable to change thinking level.', 'error');
    }
  });

  // Approval panel — delegated click handler
  dom.pendingApprovalPanel.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-approval-id]');
    if (!button || !state.activeSessionId) {
      const revokeBtn = event.target.closest('[data-revoke-tool]');
      if (revokeBtn) {
        const toolName = revokeBtn.dataset.revokeTool;
        const store = getToolTrustStore();
        delete store[toolName];
        localStorage.setItem('cowork.toolTrust', JSON.stringify(store));
        renderToolsModal();
        showToast(`Trust revoked for ${toolName}.`);
      }
      return;
    }

    const decision = button.dataset.decision;
    const toolName = button.dataset.toolName;

    try {
      if (decision === 'accept-session') {
        setToolTrust(toolName, 'session');
        await pi.respondToApproval(state.activeSessionId, button.dataset.approvalId, 'accept');
      } else if (decision === 'accept-always') {
        setToolTrust(toolName, 'always');
        await pi.respondToApproval(state.activeSessionId, button.dataset.approvalId, 'accept');
      } else {
        await pi.respondToApproval(state.activeSessionId, button.dataset.approvalId, decision);
      }
      await refreshActiveSession();
    } catch (error) {
      showToast(error.message || 'Unable to respond to approval.', 'error');
    }
  });

  // User input panel — forms / dnd / explain / confirm / etc.
  bindUserInputListeners();

  // Composer queue
  dom.composerQueue.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-queue-action]');
    if (!button) return;
    const queueId = button.dataset.queueId;
    if (!queueId) return;

    if (button.dataset.queueAction === 'cancel') cancelQueuedMessage(queueId);
    else if (button.dataset.queueAction === 'send-now') await pauseAndSendQueuedMessage(queueId);
  });

  // Attachments
  if (dom.attachBtn) dom.attachBtn.addEventListener('click', () => dom.attachmentInput.click());
  if (dom.attachmentInput) {
    dom.attachmentInput.addEventListener('change', () => {
      handleAttachmentFiles(dom.attachmentInput.files);
      dom.attachmentInput.value = '';
    });
  }
  if (dom.composerForm) {
    dom.composerForm.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    dom.composerForm.addEventListener('drop', (e) => {
      e.preventDefault();
      handleAttachmentFiles(e.dataTransfer.files);
    });
  }
  if (dom.composerInput) {
    dom.composerInput.addEventListener('paste', (e) => {
      const files = e.clipboardData?.files;
      if (files && files.length > 0) {
        const images = Array.from(files).filter((f) => f.type.startsWith('image/'));
        if (images.length > 0) {
          e.preventDefault();
          handleAttachmentFiles(images);
        }
      }
    });
  }
  if (dom.attachmentStrip) {
    dom.attachmentStrip.addEventListener('click', (e) => {
      const btn = e.target.closest('.att-remove[data-att-id]');
      if (!btn) return;
      const id = btn.dataset.attId;
      state.attachments = state.attachments.filter((a) => a.id !== id);
      renderAttachmentStrip();
    });
  }

  if (dom.contextCompactBtn) {
    dom.contextCompactBtn.addEventListener('click', () => compactActiveSession());
  }

  // Git toolbar — single delegated click handler for the entire strip and
  // its dropdown. Buttons are rendered dynamically by git-actions, so per-id
  // listeners would race the renderer.
  if (dom.gitToolbar) {
    dom.gitToolbar.addEventListener('click', (event) => {
      void handleGitToolbarClick(event);
    });
  }

  // Commit modal
  if (dom.commitModalClose) dom.commitModalClose.addEventListener('click', closeCommitModal);
  if (dom.commitCancelBtn) dom.commitCancelBtn.addEventListener('click', closeCommitModal);
  if (dom.commitModal) {
    dom.commitModal.addEventListener('click', (event) => {
      if (event.target === dom.commitModal) closeCommitModal();
    });
  }
  if (dom.commitForm) {
    dom.commitForm.addEventListener('submit', (event) => { void handleCommitSubmit(event); });
  }

  // Create-branch modal
  if (dom.branchModalClose) dom.branchModalClose.addEventListener('click', closeCreateBranchModal);
  if (dom.branchCancelBtn) dom.branchCancelBtn.addEventListener('click', closeCreateBranchModal);
  if (dom.branchModal) {
    dom.branchModal.addEventListener('click', (event) => {
      if (event.target === dom.branchModal) closeCreateBranchModal();
    });
  }
  if (dom.branchForm) {
    dom.branchForm.addEventListener('submit', (event) => { void handleCreateBranchSubmit(event); });
  }

  // Push modal
  if (dom.pushModalClose) dom.pushModalClose.addEventListener('click', closePushModal);
  if (dom.pushCancelBtn) dom.pushCancelBtn.addEventListener('click', closePushModal);
  if (dom.pushModal) {
    dom.pushModal.addEventListener('click', (event) => {
      if (event.target === dom.pushModal) closePushModal();
    });
  }
  if (dom.pushForm) {
    dom.pushForm.addEventListener('submit', (event) => { void handlePushSubmit(event); });
  }

  // Escape closes any open git modal/menu without reaching the conversation
  // search keybind below.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAllGitModals();
  });

  // In-conversation search
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'f' && !e.target.closest('.palette-overlay')) {
      e.preventDefault();
      openConversationSearch();
    }
  });
  if (dom.conversationSearchInput) {
    let debounce = null;
    dom.conversationSearchInput.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => performConversationSearch(dom.conversationSearchInput.value), 150);
    });
    dom.conversationSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeConversationSearch();
    });
  }
  if (dom.conversationSearchPrev) {
    dom.conversationSearchPrev.addEventListener('click', () => {
      const s = state.conversationSearch;
      if (!s.matches.length) return;
      s.currentIndex = (s.currentIndex - 1 + s.matches.length) % s.matches.length;
      highlightCurrentMatch();
    });
  }
  if (dom.conversationSearchNext) {
    dom.conversationSearchNext.addEventListener('click', () => {
      const s = state.conversationSearch;
      if (!s.matches.length) return;
      s.currentIndex = (s.currentIndex + 1) % s.matches.length;
      highlightCurrentMatch();
    });
  }
  if (dom.conversationSearchClose) {
    dom.conversationSearchClose.addEventListener('click', () => closeConversationSearch());
  }
}

// ─── sidebar QoL: right-click menu, double-click rename, F2/Delete keys ─────

function bindSidebarQolListeners() {
  if (!dom.recentChatList || !dom.projectList) return;

  // ── right-click context menu ───────────────────────────────────────────────
  const onContextMenu = (event) => {
    const sessionRow = event.target.closest('[data-session-row]');
    const projectRow = event.target.closest('[data-project-row]');

    if (sessionRow) {
      event.preventDefault();
      const sessionId = sessionRow.dataset.sessionRow;
      openContextMenu({
        items: buildThreadMenuItems(sessionId),
        x: event.clientX,
        y: event.clientY,
        onPick: (id) => void dispatchThreadMenu(id, sessionId)
      });
      return;
    }
    if (projectRow) {
      event.preventDefault();
      const workspaceId = projectRow.dataset.workspaceId;
      openContextMenu({
        items: buildProjectMenuItems(workspaceId),
        x: event.clientX,
        y: event.clientY,
        onPick: (id) => void dispatchProjectMenu(id, workspaceId)
      });
    }
  };
  dom.recentChatList.addEventListener('contextmenu', onContextMenu);
  dom.projectList.addEventListener('contextmenu', onContextMenu);

  // ── double-click to rename ─────────────────────────────────────────────────
  const onDoubleClick = (event) => {
    const titleEl = event.target.closest('[data-session-title]');
    if (titleEl) {
      event.preventDefault();
      event.stopPropagation();
      beginRenameSession(titleEl.dataset.sessionTitle);
      return;
    }
    const projectNameEl = event.target.closest('[data-project-name]');
    if (projectNameEl) {
      event.preventDefault();
      event.stopPropagation();
      beginRenameProject(projectNameEl.dataset.projectName);
    }
  };
  dom.recentChatList.addEventListener('dblclick', onDoubleClick);
  dom.projectList.addEventListener('dblclick', onDoubleClick);

  // ── rename input: delegate input/keydown/blur/click on the lists since the
  // input is re-rendered on every state change. ──────────────────────────────
  const onRenameInputEvent = (event) => {
    const input = event.target.closest('[data-rename-input]');
    if (!input) return;

    if (event.type === 'input') {
      state.renamingTitle = input.value;
      return;
    }
    if (event.type === 'click') {
      event.stopPropagation();
      return;
    }
    if (event.type === 'keydown') {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        finalizeRename(input);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelRename();
      }
      return;
    }
    if (event.type === 'blur') {
      finalizeRename(input);
    }
  };

  for (const list of [dom.recentChatList, dom.projectList]) {
    list.addEventListener('input', onRenameInputEvent);
    list.addEventListener('keydown', onRenameInputEvent);
    list.addEventListener('blur', onRenameInputEvent, true);
    list.addEventListener('click', onRenameInputEvent);
  }

  // ── F2 / Delete on a focused row (when not renaming) ───────────────────────
  const onRowKeydown = (event) => {
    if (state.renamingSessionId || state.renamingProjectId) return;
    const row = event.target.closest('[data-session-row]');
    if (!row) return;

    if (event.key === 'F2') {
      event.preventDefault();
      beginRenameSession(row.dataset.sessionRow);
      return;
    }
    if (event.key === 'Delete') {
      event.preventDefault();
      void archiveSession(row.dataset.sessionRow);
    }
  };
  dom.recentChatList.addEventListener('keydown', onRowKeydown);
  dom.projectList.addEventListener('keydown', onRowKeydown);
}

function finalizeRename(input) {
  const sessionId = input.dataset.renameSessionId;
  const projectId = input.dataset.renameProjectId;
  const value = input.value;
  if (sessionId) void commitRenameSession(sessionId, value);
  else if (projectId) void commitRenameProject(projectId, value);
  else cancelRename();
}

// ─── user-input panel wiring (long + noisy, kept isolated) ───────────────────

function bindUserInputListeners() {
  function collectAnswers(form, request) {
    const answers = {};
    for (const q of request.questions || []) {
      const type = q.type || (q.freeform ? 'freeform' : q.multiSelect ? 'multi' : 'single');
      switch (type) {
        case 'freeform': {
          const ta = form.querySelector(`textarea[name="${CSS.escape(q.id)}"]`);
          const v = ta?.value.trim() || '';
          if (v) answers[q.id] = v;
          break;
        }
        case 'confirm': {
          const h = form.querySelector(`input[name="${CSS.escape(q.id)}"]`);
          if (h?.value) answers[q.id] = h.value;
          break;
        }
        case 'slider': {
          const r = form.querySelector(`input[name="${CSS.escape(q.id)}"][type="range"]`);
          if (r) answers[q.id] = Number(r.value);
          break;
        }
        case 'ranked': {
          const h = form.querySelector(`input[name="${CSS.escape(q.id)}"][type="hidden"]`);
          try { if (h?.value) answers[q.id] = JSON.parse(h.value); } catch {}
          break;
        }
        case 'select-with-custom': {
          const checked = form.querySelector(`input[name="${CSS.escape(q.id)}"]:checked`);
          if (checked?.value === '__other__') {
            const ta = form.querySelector(`textarea[name="${CSS.escape(q.id)}__custom"]`);
            const v = ta?.value.trim();
            if (v) answers[q.id] = v;
          } else if (checked) {
            answers[q.id] = checked.value;
          }
          break;
        }
        case 'multi': {
          const checked = Array.from(form.querySelectorAll(`input[name="${CSS.escape(q.id)}"]:checked`));
          answers[q.id] = checked.map((i) => i.value);
          break;
        }
        case 'single':
        default: {
          const checked = form.querySelector(`input[name="${CSS.escape(q.id)}"]:checked`);
          if (checked) answers[q.id] = checked.value;
          break;
        }
      }
    }
    return answers;
  }

  function validateForm(form, request) {
    for (const q of request.questions || []) {
      const type = q.type || (q.freeform ? 'freeform' : 'single');
      if (type !== 'freeform' && type !== 'select-with-custom') continue;
      const name = type === 'select-with-custom' ? `${q.id}__custom` : q.id;
      const isOther = type === 'select-with-custom' &&
        form.querySelector(`input[name="${CSS.escape(q.id)}"]:checked`)?.value === '__other__';
      if (type === 'select-with-custom' && !isOther) continue;
      const ta = form.querySelector(`textarea[name="${CSS.escape(name)}"]`);
      if (!ta) continue;
      const err = validateFreeformAnswer(ta.value, q);
      const errEl = form.querySelector(`[data-freeform-error="${CSS.escape(q.id)}"]`);
      if (errEl) { errEl.textContent = err || ''; errEl.classList.toggle('hidden', !err); }
      if (err) { ta.focus(); return false; }
    }
    return true;
  }

  async function submitUserInputForm(form) {
    if (!state.activeSessionId) return;
    const request = state.activeSession?.pendingUserInputs?.find((r) => r.id === form.dataset.requestId);
    if (!request) return;
    if (!validateForm(form, request)) return;
    const answers = collectAnswers(form, request);

    for (const q of request.questions || []) {
      const val = answers[q.id];
      if (val == null) continue;
      const label = Array.isArray(val) ? val.join(', ') : String(val);
      saveAnswerHistory(q.id, label, val);
    }

    stopNonBlockingCountdown(request.id);
    try {
      await pi.respondToUserInput(state.activeSessionId, request.id, answers);
      await refreshActiveSession();
    } catch (error) {
      showToast(error.message || 'Unable to submit your answer.', 'error');
    }
  }

  function closeAllSkipPopovers() {
    dom.pendingUserInputPanel.querySelectorAll('.skip-popover').forEach((p) => p.classList.add('hidden'));
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.skip-wrapper')) closeAllSkipPopovers();
  });

  // Ranked drag-and-drop
  let dragSrc = null;
  dom.pendingUserInputPanel.addEventListener('dragstart', (e) => {
    dragSrc = e.target.closest('.ranked-item');
    if (dragSrc) { dragSrc.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; }
  });
  dom.pendingUserInputPanel.addEventListener('dragover', (e) => {
    const target = e.target.closest('.ranked-item');
    if (!target || target === dragSrc) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    const list = target.closest('.ranked-list');
    const items = [...list.querySelectorAll('.ranked-item')];
    const srcIdx = items.indexOf(dragSrc), tgtIdx = items.indexOf(target);
    if (srcIdx < tgtIdx) list.insertBefore(dragSrc, target.nextSibling);
    else list.insertBefore(dragSrc, target);
  });
  dom.pendingUserInputPanel.addEventListener('dragend', () => {
    if (!dragSrc) return;
    dragSrc.classList.remove('dragging');
    const list = dragSrc.closest('.ranked-list');
    if (list) {
      const items = [...list.querySelectorAll('.ranked-item')];
      items.forEach((item, i) => { item.querySelector('.ranked-rank').textContent = i + 1; });
      const hidden = list.closest('.question-group')?.querySelector('input[type="hidden"]');
      if (hidden) hidden.value = JSON.stringify(items.map((it) => it.dataset.value));
    }
    dragSrc = null;
  });

  dom.pendingUserInputPanel.addEventListener('click', async (event) => {
    const openSkip = event.target.closest('[data-open-skip]');
    if (openSkip) {
      const popover = dom.pendingUserInputPanel.querySelector(`[data-skip-popover="${openSkip.dataset.openSkip}"]`);
      const wasHidden = popover?.classList.contains('hidden');
      closeAllSkipPopovers();
      if (wasHidden) popover?.classList.remove('hidden');
      return;
    }

    const skipOption = event.target.closest('[data-skip-type]');
    if (skipOption && state.activeSessionId) {
      const requestId = skipOption.dataset.skipRequestId;
      const skipType = skipOption.dataset.skipType;
      closeAllSkipPopovers();
      stopNonBlockingCountdown(requestId);
      try {
        await pi.respondToUserInput(state.activeSessionId, requestId, { skipped: skipType });
        await refreshActiveSession();
      } catch (err) { showToast(err.message || 'Unable to skip.', 'error'); }
      return;
    }

    const confirmBtn = event.target.closest('.confirm-btn');
    if (confirmBtn) {
      const qid = confirmBtn.dataset.questionId;
      const val = confirmBtn.dataset.confirmValue;
      const form = confirmBtn.closest('form[data-request-id]');
      form?.querySelectorAll('.confirm-btn').forEach((b) => b.classList.remove('confirm-active'));
      confirmBtn.classList.add('confirm-active');
      const hidden = form?.querySelector(`input[name="${CSS.escape(qid)}"]`);
      if (hidden) hidden.value = val;
      return;
    }

    const dot = event.target.closest('[data-breadcrumb-step]');
    if (dot) {
      const form = dot.closest('form[data-request-id]');
      if (form) { form.dataset.currentStep = dot.dataset.breadcrumbStep; applyQuestionStep(form); focusFirstInStep(form); }
      return;
    }

    const historyChip = event.target.closest('[data-history-qid]');
    if (historyChip) {
      const qid = historyChip.dataset.historyQid;
      const h = getAnswerHistory(qid);
      if (!h) return;
      const form = historyChip.closest('form[data-request-id]');
      if (!form) return;
      const ta = form.querySelector(`textarea[name="${CSS.escape(qid)}"]`);
      if (ta) { ta.value = typeof h.value === 'string' ? h.value : String(h.value); return; }
      if (typeof h.value === 'string') {
        const inp = form.querySelector(`input[value="${CSS.escape(h.value)}"][name="${CSS.escape(qid)}"]`);
        if (inp) { inp.checked = true; inp.dispatchEvent(new Event('change', { bubbles: true })); }
      }
      return;
    }

    const explainBtn = event.target.closest('.explain-btn');
    if (explainBtn && state.activeSessionId) {
      const form = explainBtn.closest('form[data-request-id]');
      const qid = explainBtn.dataset.explainQid;
      const label = explainBtn.dataset.explainLabel;
      const idx = explainBtn.closest('.question-option')?.dataset.optionIdx;
      const panelId = `${qid}-${idx}`;
      const panel = dom.pendingUserInputPanel.querySelector(`[data-explain-panel="${panelId}"]`);
      if (!panel) return;
      if (!panel.classList.contains('hidden')) { panel.classList.add('hidden'); panel.innerHTML = ''; return; }
      panel.classList.remove('hidden');
      panel.innerHTML = '<span class="explain-loading">Thinking…</span>';
      try {
        const req = state.activeSession?.pendingUserInputs?.find((r) => r.id === form?.dataset.requestId);
        const q = req?.questions?.find((question) => question.id === qid);
        const result = await pi.explainOption(state.activeSessionId, form.dataset.requestId, {
          questionText: q?.question || qid,
          optionLabel: label,
          optionDescription: explainBtn.dataset.explainDesc,
          optionConsequence: explainBtn.dataset.explainConsequence
        });
        panel.innerHTML = `<p class="explain-text">${(result.explanation || '').replace(/</g, '&lt;')}</p>`;
      } catch { panel.innerHTML = '<span class="explain-error">Unable to generate explanation.</span>'; }
      return;
    }

    const navBtn = event.target.closest('[data-nav]');
    if (!navBtn) return;
    const form = navBtn.closest('form[data-request-id]');
    if (!form) return;
    const step = parseInt(form.dataset.currentStep || '0', 10);
    const total = parseInt(form.dataset.totalSteps || '1', 10);
    if (navBtn.dataset.nav === 'back' && step > 0) {
      form.dataset.currentStep = step - 1; applyQuestionStep(form); focusFirstInStep(form);
    } else if (navBtn.dataset.nav === 'next' && step < total - 1) {
      form.dataset.currentStep = step + 1; applyQuestionStep(form); focusFirstInStep(form);
    } else if (navBtn.dataset.nav === 'send') {
      await submitUserInputForm(form);
    }
  });

  dom.pendingUserInputPanel.addEventListener('keydown', (event) => {
    const option = event.target.closest('.question-option');
    const inFreeform = event.target.closest('.question-freeform, .question-custom-input, .question-slider');

    if ((event.key === ' ' || event.key === 'Enter') && option) {
      event.preventDefault();
      const input = option.querySelector('input[type="radio"],input[type="checkbox"]');
      if (!input) return;
      if (input.type === 'checkbox') input.checked = !input.checked;
      else input.checked = true;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (event.key === 'Escape') {
      closeAllSkipPopovers();
      event.target.closest('form[data-request-id]')?.querySelector('[data-open-skip]')?.focus();
      return;
    }
    if (inFreeform) return;

    const num = parseInt(event.key);
    if (num >= 1 && num <= 9 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const form = event.target.closest('form[data-request-id]');
      const activeStep = form?.querySelector('.question-step:not([hidden])');
      const group = option?.closest('.question-group') ?? activeStep?.querySelector('.question-group');
      const opts = group ? [...group.querySelectorAll('.question-option')] : [];
      const tgt = opts[num - 1];
      if (tgt) {
        tgt.focus();
        const inp = tgt.querySelector('input[type="radio"],input[type="checkbox"]');
        if (inp) {
          if (inp.type === 'radio') group.querySelectorAll(`input[name="${inp.name}"]`).forEach((i) => { i.checked = false; });
          inp.checked = inp.type === 'checkbox' ? !inp.checked : true;
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    }
  });

  dom.pendingUserInputPanel.addEventListener('change', (event) => {
    const input = event.target;
    if ((input.type === 'radio' || input.type === 'checkbox') && input.closest('.question-options')) {
      const container = input.closest('.question-options');
      if (input.type === 'radio') {
        container.querySelectorAll('.question-option').forEach((opt) => {
          opt.classList.toggle('is-checked', opt.querySelector('input')?.checked || false);
        });
        const customTa = container.closest('.question-group')?.querySelector('.question-custom-input');
        if (customTa) customTa.classList.toggle('hidden', input.value !== '__other__');
      } else {
        input.closest('.question-option')?.classList.toggle('is-checked', input.checked);
      }
    }
  });

  dom.pendingUserInputPanel.addEventListener('input', (event) => {
    if (event.target.classList.contains('question-slider')) {
      const display = dom.pendingUserInputPanel.querySelector(`[data-slider-display="${event.target.dataset.sliderId}"]`);
      if (display) display.textContent = event.target.value;
    }
    const ta = event.target.closest('textarea.question-freeform');
    if (ta) {
      const errEl = ta.closest('.question-group')?.querySelector('[data-freeform-error]');
      if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
    }
  });
}

// Any error thrown during import or init would otherwise vanish silently —
// buttons would appear in the DOM but no listeners would be attached. Make
// failures loud so devtools shows them.
window.addEventListener('error', (event) => {
  console.error('[renderer] uncaught error:', event.error || event.message);
});
window.addEventListener('unhandledrejection', (event) => {
  console.error('[renderer] unhandled promise rejection:', event.reason);
});

// Kick off the app. Vite's <script type="module"> defers execution until after
// the DOM is parsed, so `initDom()` is safe at top of init().
init().catch((err) => {
  console.error('[renderer] init() failed:', err);
  // Render a visible failure so the user doesn't just see a dead UI.
  const region = document.getElementById('toastRegion');
  if (region) {
    const toast = document.createElement('div');
    toast.className = 'toast toast-error';
    toast.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:99999;max-width:80vw;';
    toast.textContent = `Startup failed: ${err?.message || err}. Open DevTools (Ctrl+Shift+I) for details.`;
    region.appendChild(toast);
  }
});
