const dom = {
  liveToolBar: document.getElementById('liveToolBar'),
  suggestionsRow: document.getElementById('suggestionsRow'),
  newChatBtn: document.getElementById('newChatBtn'),
  newProjectBtn: document.getElementById('newProjectBtn'),
  chatSearchInput: document.getElementById('chatSearchInput'),
  projectList: document.getElementById('projectList'),
  recentHeading: document.getElementById('recentHeading'),
  recentChatList: document.getElementById('recentChatList'),
  sessionWorkspacePill: document.getElementById('sessionWorkspacePill'),
  sessionTitle: document.getElementById('sessionTitle'),
  sessionStatus: document.getElementById('sessionStatus'),
  modelSelect: document.getElementById('modelSelect'),
  thinkingField: document.getElementById('thinkingField'),
  thinkingSelect: document.getElementById('thinkingSelect'),
  welcomeView: document.getElementById('welcomeView'),
  welcomeContext: document.getElementById('welcomeContext'),
  welcomeNewChatBtn: document.getElementById('welcomeNewChatBtn'),
  messagesContainer: document.getElementById('messagesContainer'),
  pendingApprovalPanel: document.getElementById('pendingApprovalPanel'),
  pendingUserInputPanel: document.getElementById('pendingUserInputPanel'),
  composerQueue: document.getElementById('composerQueue'),
  composerForm: document.getElementById('composerForm'),
  composerInput: document.getElementById('composerInput'),
  composerTargetLabel: document.getElementById('composerTargetLabel'),
  slashCommandHint: document.getElementById('slashCommandHint'),
  sendBtn: document.getElementById('sendBtn'),
  statTokens: document.getElementById('statTokens'),
  statCost: document.getElementById('statCost'),
  statTurns: document.getElementById('statTurns'),
  statsChip: document.getElementById('statsChip'),
  statsChipFill: document.getElementById('statsChipFill'),
  statsChipPct: document.getElementById('statsChipPct'),
  statsChipTokens: document.getElementById('statsChipTokens'),
  statsPopover: document.getElementById('statsPopover'),
  statsPopoverFill: document.getElementById('statsPopoverFill'),
  statsCtxTokens: document.getElementById('statsCtxTokens'),
  statsCtxWindow: document.getElementById('statsCtxWindow'),
  sidebarToggleBtn: document.getElementById('sidebarToggleBtn'),
  toolsBtn: document.getElementById('toolsBtn'),
  toolsOffCount: document.getElementById('toolsOffCount'),
  toolsModal: document.getElementById('toolsModal'),
  toolsModalClose: document.getElementById('toolsModalClose'),
  toolsModalList: document.getElementById('toolsModalList'),
  toolsEnableAllBtn: document.getElementById('toolsEnableAllBtn'),
  toolsDisableAllBtn: document.getElementById('toolsDisableAllBtn'),
  skillsBtn: document.getElementById('skillsBtn'),
  skillsOffCount: document.getElementById('skillsOffCount'),
  skillsModal: document.getElementById('skillsModal'),
  skillsModalClose: document.getElementById('skillsModalClose'),
  skillsModalList: document.getElementById('skillsModalList'),
  skillsEnableAllBtn: document.getElementById('skillsEnableAllBtn'),
  skillsDisableAllBtn: document.getElementById('skillsDisableAllBtn'),
  projectModal: document.getElementById('projectModal'),
  projectModalClose: document.getElementById('projectModalClose'),
  projectCancelBtn: document.getElementById('projectCancelBtn'),
  projectForm: document.getElementById('projectForm'),
  projectTitleInput: document.getElementById('projectTitleInput'),
  projectPathInput: document.getElementById('projectPathInput'),
  settingsBtn: document.getElementById('settingsBtn'),
  settingsOverlay: document.getElementById('settingsOverlay'),
  settingsCloseBtn: document.getElementById('settingsCloseBtn'),
  themeGrid: document.getElementById('themeGrid'),
  settingAutoTitle: document.getElementById('settingAutoTitle'),
  settingAutoSuggestions: document.getElementById('settingAutoSuggestions'),
  currentServerUrl: document.getElementById('currentServerUrl'),
  newStandaloneChatBtn: document.getElementById('newStandaloneChatBtn'),
  toastRegion: document.getElementById('toastRegion'),
  subagentsPanelMount: document.getElementById('subagentsPanelMount'),
  attachBtn: document.getElementById('attachBtn'),
  attachmentInput: document.getElementById('attachmentInput'),
  attachmentStrip: document.getElementById('attachmentStrip'),
  contextWarning: document.getElementById('contextWarning'),
  contextWarningText: document.getElementById('contextWarningText'),
  contextCompactBtn: document.getElementById('contextCompactBtn'),
  conversationSearchBar: document.getElementById('conversationSearchBar'),
  conversationSearchInput: document.getElementById('conversationSearchInput'),
  conversationSearchCount: document.getElementById('conversationSearchCount'),
  conversationSearchPrev: document.getElementById('conversationSearchPrev'),
  conversationSearchNext: document.getElementById('conversationSearchNext'),
  conversationSearchClose: document.getElementById('conversationSearchClose'),
  pinnedZone: document.getElementById('pinnedZone')
};

// ─── subagents panel ──────────────────────────────────────────────────────────
let subagentsPanel = null;
if (window.CoworkSubagentsPanel && dom.subagentsPanelMount) {
  subagentsPanel = new window.CoworkSubagentsPanel.SubagentsPanel({
    container: dom.subagentsPanelMount,
    onAbort:      (id) => window.pi.abortSubagent(id).catch(err => console.warn('[renderer] abortSubagent failed:', err && err.message ? err.message : err)),
    onPause:      (id) => window.pi.pauseSubagent(id).catch(err => console.warn('[renderer] pauseSubagent failed:', err && err.message ? err.message : err)),
    onResume:     (id) => window.pi.resumeSubagent(id).catch(err => console.warn('[renderer] resumeSubagent failed:', err && err.message ? err.message : err)),
    onPrioritize: (id) => window.pi.prioritizeSubagent(id).catch(err => console.warn('[renderer] prioritizeSubagent failed:', err && err.message ? err.message : err))
  });
}

const STORAGE_KEYS = {
  remotes: 'cowork.savedRemotes',
  activeRemote: 'cowork.activeRemote',
  preferredModel: 'cowork.preferredModel',
  theme: 'cowork.theme',
  collapsedPanels: 'cowork.collapsedPanels',
  sidebarCollapsed: 'cowork.sidebarCollapsed'
};

const CONTEXT_WINDOWS = [
  { match: /opus-4-7.*1m|\b1m\b/i, size: 1_000_000 },
  { match: /opus-4-[567]|sonnet-4-[567]|haiku-4-[567]|claude-(opus|sonnet|haiku)-4/i, size: 200_000 },
  { match: /gpt-4\.1|gpt-4o|gpt-5/i, size: 128_000 },
  { match: /gemini-.*pro/i, size: 1_000_000 },
  { match: /llama-3\.1|llama-3\.2/i, size: 128_000 }
];
const DEFAULT_CONTEXT_WINDOW = 200_000;

const THEMES = [
  { id: 'runner', name: 'Runner', tagline: 'Editorial paper', accent: '#bf7743', bg: '#fbfbf9', surface: '#f6f4ef', ink: '#252116' },
  { id: 'terminal', name: 'Terminal', tagline: 'Phosphor CRT', accent: '#50ffaa', bg: '#05110c', surface: '#0a1a13', ink: '#c8ffe0' },
  { id: 'noir', name: 'Noir', tagline: 'Cinematic serif', accent: '#e8dcc4', bg: '#050505', surface: '#0b0b0b', ink: '#fafaf7' },
  { id: 'tokyo', name: 'Tokyo', tagline: 'Neon synthwave', accent: '#bb9af7', bg: '#1a1b26', surface: '#24253a', ink: '#c0caf5' },
  { id: 'carbon', name: 'Carbon', tagline: 'Brutalist grid', accent: '#facc15', bg: '#0f0f10', surface: '#16161a', ink: '#f1f1ec' }
];

const SEARCH_DELAY_MS = 180;
const SESSION_REFRESH_DELAY_MS = 140;

const state = {
  defaultServerUrl: window.pi.getDefaultServerUrl(),
  activeServerUrl: window.pi.getServerUrl(),
  health: null,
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
  preferredModelKey: localStorage.getItem(STORAGE_KEYS.preferredModel) || '',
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
  settings: { autoTitleEnabled: true, autoSuggestionsEnabled: true },
  attachments: [],
  sessionTrustedTools: new Set(),
  conversationSearch: { active: false, query: '', matches: [], currentIndex: 0 },
  pinnedMessages: []
};

const productivity = {
  palette: null,
  shortcutsPanel: null,
  shortcuts: null,
  artifactsPanel: null,
  minimap: null,
  lastRenderedSuggestions: [],
  artifacts: [],
  artifactsByMessage: new Map(),
  editingIndex: null
};

const _nbTimers = new Map(); // requestId → intervalId

init();

async function init() {
  bindEventListeners();
  restoreRemotePreference();
  initializeTheme();
  initCollapsiblePanels();
  initSidebarToggle();
  initProductivityLayer();
  autoResizeComposer();
  updateSendState();
  renderSlashCommandHint();

  try {
    await initializeEnvironment(true);
  } catch (error) {
    showToast(error.message || 'Unable to load the environment.', 'error');
  }
}

function bindEventListeners() {

  window.addEventListener('focus', () => {
    if (!state.isBooting) refreshModels();
  });

  dom.newChatBtn.addEventListener('click', () => {
    startDraft(state.standaloneWorkspaceId);
  });

  dom.welcomeNewChatBtn.addEventListener('click', () => {
    startDraft(state.standaloneWorkspaceId);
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
    // Place cursor at end
    const len = dom.composerInput.value.length;
    dom.composerInput.setSelectionRange(len, len);
  });

  dom.newProjectBtn.addEventListener('click', openProjectModal);

  if (dom.newStandaloneChatBtn) {
    dom.newStandaloneChatBtn.addEventListener('click', () => {
      startDraft(state.standaloneWorkspaceId);
      dom.composerInput.focus();
    });
  }

  dom.projectModalClose.addEventListener('click', closeProjectModal);
  dom.projectCancelBtn.addEventListener('click', closeProjectModal);
  dom.projectModal.addEventListener('click', (event) => {
    if (event.target === dom.projectModal) {
      closeProjectModal();
    }
  });

  dom.settingsBtn.addEventListener('click', () => openSettings());
  dom.settingsCloseBtn.addEventListener('click', closeSettings);
  dom.settingsOverlay.addEventListener('click', (event) => {
    if (event.target === dom.settingsOverlay) {
      closeSettings();
    }
  });

  dom.settingsOverlay.addEventListener('click', (event) => {
    const tab = event.target.closest('.settings-tab');
    if (tab) switchSettingsTab(tab.dataset.tab);
  });

  dom.themeGrid.addEventListener('click', (event) => {
    const button = event.target.closest('[data-theme-id]');
    if (!button) {
      return;
    }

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

  if (dom.toolsBtn) {
    dom.toolsBtn.addEventListener('click', openToolsModal);
  }
  if (dom.toolsModalClose) {
    dom.toolsModalClose.addEventListener('click', closeToolsModal);
  }
  if (dom.toolsModal) {
    dom.toolsModal.addEventListener('click', (event) => {
      if (event.target === dom.toolsModal) closeToolsModal();
    });
  }
  if (dom.toolsModalList) {
    dom.toolsModalList.addEventListener('click', (event) => {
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

  if (dom.skillsBtn) {
    dom.skillsBtn.addEventListener('click', openSkillsModal);
  }
  if (dom.skillsModalClose) {
    dom.skillsModalClose.addEventListener('click', closeSkillsModal);
  }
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

  if (dom.sessionTitle) {
    dom.sessionTitle.addEventListener('click', beginEditSessionTitle);
    dom.sessionTitle.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { event.preventDefault(); dom.sessionTitle.blur(); }
      if (event.key === 'Escape') { cancelEditSessionTitle(); }
    });
    dom.sessionTitle.addEventListener('blur', commitEditSessionTitle);
  }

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
    state.searchTimer = setTimeout(() => {
      void runSearch();
    }, SEARCH_DELAY_MS);
    renderSidebar();
  });

  dom.projectList.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]');
    if (!action) {
      return;
    }

    const { action: type, workspaceId, sessionId } = action.dataset;
    if (type === 'target-project' && workspaceId) {
      startDraft(workspaceId);
    }
    if (type === 'draft-project' && workspaceId) {
      startDraft(workspaceId);
      dom.composerInput.focus();
    }
    if (type === 'open-session' && sessionId) {
      void openSession(sessionId);
    }
    if (type === 'archive-session' && sessionId) {
      void archiveSession(sessionId);
    }
  });

  dom.recentChatList.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]');
    if (!action) {
      return;
    }
    if (action.dataset.action === 'open-session' && action.dataset.sessionId) {
      void openSession(action.dataset.sessionId);
    }
    if (action.dataset.action === 'archive-session' && action.dataset.sessionId) {
      void archiveSession(action.dataset.sessionId);
    }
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
    if (!modelKey) {
      return;
    }

    state.preferredModelKey = modelKey;
    localStorage.setItem(STORAGE_KEYS.preferredModel, modelKey);

    if (!state.activeSessionId) {
      renderHeader();
      showToast('Default model updated for new chats.');
      return;
    }

    const modelRef = splitModelKey(modelKey);
    if (!modelRef) {
      return;
    }

    try {
      await window.pi.setSessionModel(state.activeSessionId, modelRef);
      await refreshActiveSession();
      showToast('Session model updated.');
    } catch (error) {
      showToast(error.message || 'Unable to change model.', 'error');
    }
  });

  dom.thinkingSelect.addEventListener('change', async () => {
    if (!state.activeSessionId) {
      return;
    }

    try {
      await window.pi.setThinkingLevel(state.activeSessionId, dom.thinkingSelect.value);
      await refreshActiveSession();
      showToast('Thinking level updated.');
    } catch (error) {
      showToast(error.message || 'Unable to change thinking level.', 'error');
    }
  });

  dom.pendingApprovalPanel.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-approval-id]');
    if (!button || !state.activeSessionId) {
      // Handle trust revoke button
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
        await window.pi.respondToApproval(state.activeSessionId, button.dataset.approvalId, 'accept');
      } else if (decision === 'accept-always') {
        setToolTrust(toolName, 'always');
        await window.pi.respondToApproval(state.activeSessionId, button.dataset.approvalId, 'accept');
      } else {
        await window.pi.respondToApproval(state.activeSessionId, button.dataset.approvalId, decision);
      }
      await refreshActiveSession();
    } catch (error) {
      showToast(error.message || 'Unable to respond to approval.', 'error');
    }
  });

  // ── answer collection ────────────────────────────────────────────────────────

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

    // Save answer history for each answered question
    for (const q of request.questions || []) {
      const val = answers[q.id];
      if (val == null) continue;
      const label = Array.isArray(val) ? val.join(', ') : String(val);
      saveAnswerHistory(q.id, label, val);
    }

    stopNonBlockingCountdown(request.id);
    try {
      await window.pi.respondToUserInput(state.activeSessionId, request.id, answers);
      await refreshActiveSession();
    } catch (error) {
      showToast(error.message || 'Unable to submit your answer.', 'error');
    }
  }

  // ── skip popover ─────────────────────────────────────────────────────────────

  function closeAllSkipPopovers() {
    dom.pendingUserInputPanel.querySelectorAll('.skip-popover').forEach((p) => p.classList.add('hidden'));
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.skip-wrapper')) closeAllSkipPopovers();
  });

  // ── ranked drag-and-drop ──────────────────────────────────────────────────────

  let _dragSrc = null;
  dom.pendingUserInputPanel.addEventListener('dragstart', (e) => {
    _dragSrc = e.target.closest('.ranked-item');
    if (_dragSrc) { _dragSrc.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; }
  });
  dom.pendingUserInputPanel.addEventListener('dragover', (e) => {
    const target = e.target.closest('.ranked-item');
    if (!target || target === _dragSrc) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    const list = target.closest('.ranked-list');
    const items = [...list.querySelectorAll('.ranked-item')];
    const srcIdx = items.indexOf(_dragSrc), tgtIdx = items.indexOf(target);
    if (srcIdx < tgtIdx) list.insertBefore(_dragSrc, target.nextSibling);
    else list.insertBefore(_dragSrc, target);
  });
  dom.pendingUserInputPanel.addEventListener('dragend', () => {
    if (!_dragSrc) return;
    _dragSrc.classList.remove('dragging');
    const list = _dragSrc.closest('.ranked-list');
    if (list) {
      const items = [...list.querySelectorAll('.ranked-item')];
      items.forEach((item, i) => { item.querySelector('.ranked-rank').textContent = i + 1; });
      const hidden = list.closest('.question-group')?.querySelector('input[type="hidden"]');
      if (hidden) hidden.value = JSON.stringify(items.map((it) => it.dataset.value));
    }
    _dragSrc = null;
  });

  // ── main click handler ────────────────────────────────────────────────────────

  dom.pendingUserInputPanel.addEventListener('click', async (event) => {
    // Skip popover toggle
    const openSkip = event.target.closest('[data-open-skip]');
    if (openSkip) {
      const popover = dom.pendingUserInputPanel.querySelector(`[data-skip-popover="${openSkip.dataset.openSkip}"]`);
      const wasHidden = popover?.classList.contains('hidden');
      closeAllSkipPopovers();
      if (wasHidden) popover?.classList.remove('hidden');
      return;
    }

    // Skip option selected
    const skipOption = event.target.closest('[data-skip-type]');
    if (skipOption && state.activeSessionId) {
      const requestId = skipOption.dataset.skipRequestId;
      const skipType = skipOption.dataset.skipType;
      closeAllSkipPopovers();
      stopNonBlockingCountdown(requestId);
      try {
        await window.pi.respondToUserInput(state.activeSessionId, requestId, { skipped: skipType });
        await refreshActiveSession();
      } catch (err) { showToast(err.message || 'Unable to skip.', 'error'); }
      return;
    }

    // Confirm yes/no
    const confirmBtn = event.target.closest('.confirm-btn');
    if (confirmBtn) {
      const qid = confirmBtn.dataset.questionId;
      const val = confirmBtn.dataset.confirmValue;
      const form = confirmBtn.closest('form[data-request-id]');
      form?.querySelectorAll(`.confirm-btn`).forEach((b) => b.classList.remove('confirm-active'));
      confirmBtn.classList.add('confirm-active');
      const hidden = form?.querySelector(`input[name="${CSS.escape(qid)}"]`);
      if (hidden) hidden.value = val;
      return;
    }

    // Breadcrumb navigation
    const dot = event.target.closest('[data-breadcrumb-step]');
    if (dot) {
      const form = dot.closest('form[data-request-id]');
      if (form) { form.dataset.currentStep = dot.dataset.breadcrumbStep; applyQuestionStep(form); focusFirstInStep(form); }
      return;
    }

    // Answer history chip
    const historyChip = event.target.closest('[data-history-qid]');
    if (historyChip) {
      const qid = historyChip.dataset.historyQid;
      const h = getAnswerHistory(qid);
      if (!h) return;
      const form = historyChip.closest('form[data-request-id]');
      if (!form) return;
      // Restore for freeform
      const ta = form.querySelector(`textarea[name="${CSS.escape(qid)}"]`);
      if (ta) { ta.value = typeof h.value === 'string' ? h.value : String(h.value); return; }
      // Restore for single/multi
      if (typeof h.value === 'string') {
        const inp = form.querySelector(`input[value="${CSS.escape(h.value)}"][name="${CSS.escape(qid)}"]`);
        if (inp) { inp.checked = true; inp.dispatchEvent(new Event('change', { bubbles: true })); }
      }
      return;
    }

    // Explain option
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
        const q = req?.questions?.find((q) => q.id === qid);
        const result = await window.pi.explainOption(state.activeSessionId, form.dataset.requestId, {
          questionText: q?.question || qid,
          optionLabel: label,
          optionDescription: explainBtn.dataset.explainDesc,
          optionConsequence: explainBtn.dataset.explainConsequence,
        });
        panel.innerHTML = `<p class="explain-text">${escapeHtml(result.explanation)}</p>`;
      } catch { panel.innerHTML = '<span class="explain-error">Unable to generate explanation.</span>'; }
      return;
    }

    // Nav (back / next / send)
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

  // ── keydown ───────────────────────────────────────────────────────────────────

  dom.pendingUserInputPanel.addEventListener('keydown', (event) => {
    const option = event.target.closest('.question-option');
    const inFreeform = event.target.closest('.question-freeform, .question-custom-input, .question-slider');

    if ((event.key === ' ' || event.key === 'Enter') && option) {
      event.preventDefault();
      const input = option.querySelector('input[type="radio"],input[type="checkbox"]');
      if (!input) return;
      if (input.type === 'checkbox') { input.checked = !input.checked; }
      else { input.checked = true; }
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

  // ── change / input ────────────────────────────────────────────────────────────

  dom.pendingUserInputPanel.addEventListener('change', (event) => {
    const input = event.target;
    // Radio/checkbox → update is-checked classes
    if ((input.type === 'radio' || input.type === 'checkbox') && input.closest('.question-options')) {
      const container = input.closest('.question-options');
      if (input.type === 'radio') {
        container.querySelectorAll('.question-option').forEach((opt) => {
          opt.classList.toggle('is-checked', opt.querySelector('input')?.checked || false);
        });
        // select-with-custom: toggle custom textarea
        const customTa = container.closest('.question-group')?.querySelector('.question-custom-input');
        if (customTa) customTa.classList.toggle('hidden', input.value !== '__other__');
      } else {
        input.closest('.question-option')?.classList.toggle('is-checked', input.checked);
      }
    }
  });

  dom.pendingUserInputPanel.addEventListener('input', (event) => {
    // Slider: update displayed value
    if (event.target.classList.contains('question-slider')) {
      const display = dom.pendingUserInputPanel.querySelector(`[data-slider-display="${event.target.dataset.sliderId}"]`);
      if (display) display.textContent = event.target.value;
    }
    // Freeform: clear validation error on input
    const ta = event.target.closest('textarea.question-freeform');
    if (ta) {
      const errEl = ta.closest('.question-group')?.querySelector('[data-freeform-error]');
      if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
    }
  });

  dom.composerQueue.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-queue-action]');
    if (!button) {
      return;
    }

    const queueId = button.dataset.queueId;
    if (!queueId) {
      return;
    }

    if (button.dataset.queueAction === 'cancel') {
      cancelQueuedMessage(queueId);
      return;
    }

    if (button.dataset.queueAction === 'send-now') {
      await pauseAndSendQueuedMessage(queueId);
    }
  });

  // ── attachment wiring ─────────────────────────────────────────────────────────
  if (dom.attachBtn) {
    dom.attachBtn.addEventListener('click', () => dom.attachmentInput.click());
  }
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
        const images = Array.from(files).filter(f => f.type.startsWith('image/'));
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
      state.attachments = state.attachments.filter(a => a.id !== id);
      renderAttachmentStrip();
    });
  }

  // ── context compact btn ───────────────────────────────────────────────────────
  if (dom.contextCompactBtn) {
    dom.contextCompactBtn.addEventListener('click', () => compactActiveSession());
  }

  // ── in-conversation search ────────────────────────────────────────────────────
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'f' && !e.target.closest('.palette-overlay')) {
      e.preventDefault();
      openConversationSearch();
    }
  });
  if (dom.conversationSearchInput) {
    let _searchDebounce = null;
    dom.conversationSearchInput.addEventListener('input', () => {
      clearTimeout(_searchDebounce);
      _searchDebounce = setTimeout(() => performConversationSearch(dom.conversationSearchInput.value), 150);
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

async function refreshModels() {
  try {
    const modelsResponse = await window.pi.getModels();
    state.models = modelsResponse.models || [];
    state.groupedModels = modelsResponse.grouped || groupModelsByProvider(state.models);
    renderAll();
  } catch {
    // server unreachable — leave stale data
  }
}

async function initializeEnvironment(allowFallback) {
  state.isBooting = true;
  renderAll();

  try {
    const [healthResponse, modelsResponse, workspacesResponse, sessionsResponse, settingsResponse, skillsResponse] = await Promise.all([
      window.pi.getHealth(),
      window.pi.getModels(),
      window.pi.listWorkspaces(),
      window.pi.listSessions(),
      window.pi.getSettings().catch(() => ({ settings: state.settings })),
      window.pi.listSkills().catch(() => ({ skills: [] }))
    ]);

    state.activeServerUrl = window.pi.getServerUrl();
    state.health = healthResponse;
    state.models = modelsResponse.models || [];
    state.groupedModels = modelsResponse.grouped || groupModelsByProvider(state.models);
    state.workspaces = workspacesResponse.workspaces || [];
    state.sessions = sortSessions(sessionsResponse.sessions || []);
    if (settingsResponse?.settings) {
      state.settings = { ...state.settings, ...settingsResponse.settings };
    }
    state.skills = skillsResponse?.skills || [];
    renderSkillsBadge();

    await ensureStandaloneWorkspace();

    if (state.searchQuery) {
      await runSearch();
    }

    if (state.activeSessionId && !state.sessions.some((session) => session.sessionId === state.activeSessionId)) {
      clearSubscription();
      clearLocalQueue();
      state.activeSessionId = null;
      state.activeSession = null;
      state.transcript = [];
      state.transcriptStats = null;
      state.commands = { tools: [], activeTools: [] };
    }

    if (!state.draftWorkspaceId || !findWorkspace(state.draftWorkspaceId)) {
      state.draftWorkspaceId = state.standaloneWorkspaceId || firstVisibleWorkspaceId();
    }

    if (state.activeSessionId) {
      await refreshActiveSession();
    } else {
      renderAll();
    }
  } catch (error) {
    if (allowFallback && window.pi.getServerUrl() !== state.defaultServerUrl) {
      window.pi.resetServerUrl();
      state.activeServerUrl = state.defaultServerUrl;
      localStorage.removeItem(STORAGE_KEYS.activeRemote);
      showToast('Saved remote was unavailable, so the app returned to local.', 'error');
      await initializeEnvironment(false);
      return;
    }

    throw error;
  } finally {
    state.isBooting = false;
    renderAll();
  }
}

function initializeTheme() {
  const savedTheme = localStorage.getItem(STORAGE_KEYS.theme) || 'runner';
  applyTheme(savedTheme, { persist: false });
  renderThemeGrid();
}

async function ensureStandaloneWorkspace() {
  const storageKey = standaloneWorkspaceStorageKey();
  const storedId = localStorage.getItem(storageKey);
  const hasSessionsInWorkspace = (workspaceId) =>
    state.sessions.some((session) => session.workspaceId === workspaceId);

  let standaloneWorkspace =
    state.workspaces.find((workspace) => workspace.id === storedId) ||
    state.workspaces.find((workspace) => !workspace.linked && /^(standalone|default|new project)$/i.test(workspace.title));

  if (!standaloneWorkspace) {
    standaloneWorkspace = await window.pi.addWorkspace(undefined, 'Standalone');
    const refreshed = await window.pi.listWorkspaces();
    state.workspaces = refreshed.workspaces || [];
  }

  state.standaloneWorkspaceId = standaloneWorkspace.id;
  localStorage.setItem(storageKey, standaloneWorkspace.id);
}

async function runSearch() {
  const query = state.searchQuery;
  if (!query) {
    state.searchResults = [];
    renderSidebar();
    return;
  }

  try {
    const response = await window.pi.searchSessions(query);
    if (state.searchQuery !== query) {
      return;
    }
    state.searchResults = response.results || [];
    renderSidebar();
  } catch (error) {
    showToast(error.message || 'Search failed.', 'error');
  }
}

function restoreRemotePreference() {
  const saved = loadJson(STORAGE_KEYS.activeRemote, null);
  if (!saved?.url) {
    state.activeServerUrl = window.pi.getServerUrl();
    return;
  }

  try {
    window.pi.setServerUrl(saved.url);
    state.activeServerUrl = window.pi.getServerUrl();
  } catch {
    window.pi.resetServerUrl();
    state.activeServerUrl = state.defaultServerUrl;
    localStorage.removeItem(STORAGE_KEYS.activeRemote);
  }
}

function startDraft(workspaceId = state.standaloneWorkspaceId) {
  clearSubscription();
  clearLocalQueue();
  state.activeSessionId = null;
  state.activeSession = null;
  state.transcript = [];
  state.transcriptStats = null;
  state.commands = { tools: [], activeTools: [] };
  state.draftWorkspaceId = workspaceId || state.standaloneWorkspaceId || firstVisibleWorkspaceId();
  clearSessionTrust();
  state.pinnedMessages = [];
  state.attachments = [];
  renderAll();
}

async function openSession(sessionId) {
  if (!sessionId) {
    return;
  }

  if (state.activeSessionId !== sessionId) {
    clearSubscription();
    clearLocalQueue();
    state.activeSessionId = sessionId;
    state.activeSession = state.sessions.find((session) => session.sessionId === sessionId) || null;
    state.draftWorkspaceId = state.activeSession?.workspaceId || state.draftWorkspaceId;
    loadPinnedMessages();
    subscribeToSession(sessionId);
  }

  try {
    await refreshActiveSession();
  } catch (error) {
    showToast(error.message || 'Unable to open that chat.', 'error');
  }
}

function subscribeToSession(sessionId) {
  clearSubscription();
  state.subscription = window.pi.subscribe(sessionId, {
    onEvent: (payload) => {
      if (payload?.sessionId !== state.activeSessionId) return;
      if (payload?.type === 'connected') return;

      const event = payload.event;
      if (!event) return;

      // Assistant message begins — show empty streaming bubble immediately
      if (event.type === 'message_start' && event.message?.role === 'assistant') {
        state.streamingMessage = event.message;
        state.isStreaming = true;
        if (state.activeSession) state.activeSession = { ...state.activeSession, isStreaming: true, status: 'running' };
        renderMessages();
        updateSendState();
        renderComposerQueue();
        return;
      }

      // Streaming chunk — update the bubble in-place and track in-progress tool calls
      if (event.type === 'message_update' && event.message?.role === 'assistant') {
        state.streamingMessage = event.message;
        state.isStreaming = true;

        // If a real tool_execution_start has claimed the bar, leave it alone
        if (!state.liveToolExecution?.executing) {
          const content = Array.isArray(event.message.content) ? event.message.content : [];
          const activeToolBlock = content.find(b =>
            b.type === 'toolCall' || b.type === 'tool_call' ||
            (b.name && b.id) // partial block with at least name+id
          );
          if (activeToolBlock) {
            state.liveToolExecution = {
              toolName: activeToolBlock.name || null,
              args: activeToolBlock.arguments || activeToolBlock.input || null,
              streaming: true
            };
            renderLiveToolBar();
          } else if (state.liveToolExecution?.streaming) {
            // Tool block disappeared from partial message — clear streaming bar
            state.liveToolExecution = null;
            renderLiveToolBar();
          }
        }

        applyStreamingChunk();
        return;
      }

      // Message complete — clear any streaming tool bar state, do a full refresh
      if (event.type === 'message_end') {
        state.streamingMessage = null;
        state.isStreaming = false;
        if (state.activeSession) state.activeSession = { ...state.activeSession, isStreaming: false };
        // Keep bar alive if tool_execution_start is about to fire; clear only streaming-phase bars
        if (state.liveToolExecution?.streaming) {
          state.liveToolExecution = null;
          renderLiveToolBar();
        }
        void refreshActiveSession();
        return;
      }

      // Agent started (fires before the first message_start)
      if (event.type === 'agent_start') {
        state.isStreaming = true;
        if (state.activeSession) state.activeSession = { ...state.activeSession, isStreaming: true, status: 'running' };
        updateSendState();
        renderComposerQueue();
        return;
      }

      // Agent ended (fires after abort or after all turns complete)
      if (event.type === 'agent_end') {
        state.streamingMessage = null;
        state.liveToolExecution = null;
        state.isStreaming = false;
        if (state.activeSession) state.activeSession = { ...state.activeSession, isStreaming: false, status: 'idle' };
        renderLiveToolBar();
        void refreshActiveSession();
        return;
      }

      // Tool about to execute — promote bar from streaming → executing phase
      if (event.type === 'tool_execution_start') {
        state.liveToolExecution = { toolName: event.toolName, args: event.args, executing: true, startedAt: Date.now() };
        renderLiveToolBar();
        return;
      }

      // Tool finished executing
      if (event.type === 'tool_execution_end') {
        state.liveToolExecution = null;
        renderLiveToolBar();
        return;
      }

      // Subagent lifecycle events — feed to the live panel
      if (event.type.startsWith('subagent_')) {
        subagentsPanel?.handleEvent(event);
        return;
      }

      // All other events (turn_*, compaction_*, session_renamed…)
      clearTimeout(state.sessionRefreshTimer);
      state.sessionRefreshTimer = setTimeout(() => {
        void refreshActiveSession();
      }, SESSION_REFRESH_DELAY_MS);
    },
    onError: () => {
      clearTimeout(state.sessionRefreshTimer);
      state.sessionRefreshTimer = setTimeout(() => {
        void refreshActiveSession();
      }, SESSION_REFRESH_DELAY_MS);
    }
  });
}

function clearSubscription() {
  clearTimeout(state.sessionRefreshTimer);
  subagentsPanel?.clear();
  if (state.subscription) {
    state.subscription.close();
    state.subscription = null;
  }
  state.streamingMessage = null;
  state.isStreaming = false;
  clearSessionTrust();
  state.pinnedMessages = [];
}

async function refreshActiveSession() {
  if (!state.activeSessionId) {
    renderAll();
    return;
  }

  const sessionId = state.activeSessionId;
  const [sessionResult, transcriptResult, commandsResult] = await Promise.allSettled([
    window.pi.getSession(sessionId),
    window.pi.getTranscript(sessionId),
    window.pi.getCommands(sessionId)
  ]);

  if (state.activeSessionId !== sessionId) {
    return;
  }

  if (sessionResult.status !== 'fulfilled') {
    if ((sessionResult.reason?.message || '').includes('Unknown session')) {
      clearSubscription();
      clearLocalQueue();
      state.activeSessionId = null;
      state.activeSession = null;
      state.transcript = [];
      state.transcriptStats = null;
      state.commands = { tools: [], activeTools: [] };
      state.sessions = state.sessions.filter((session) => session.sessionId !== sessionId);
      renderAll();
      return;
    }

    throw sessionResult.reason;
  }

  state.activeSession = sessionResult.value;
  upsertSession(sessionResult.value);

  if (transcriptResult.status === 'fulfilled') {
    state.transcript = transcriptResult.value.messages || [];
    state.transcriptStats = transcriptResult.value.stats || null;
  }

  if (commandsResult.status === 'fulfilled') {
    state.commands = commandsResult.value || { tools: [], activeTools: [] };
  }

  renderAll();
  void maybeFlushQueuedMessages();
}

async function handleComposerSubmit() {
  const rawText = dom.composerInput.value;
  const text = rawText.trim();
  if (!text) {
    return;
  }

  if (text.startsWith('/')) {
    const handled = await handleSlashCommand(text);
    if (handled) {
      dom.composerInput.value = '';
      autoResizeComposer();
      updateSendState();
      renderSlashCommandHint();
      return;
    }
  }

  // Queue if agent is busy — also treat isSending as busy so a second message sent
  // during the initial network call gets queued rather than dropped.
  const agentBusy = state.activeSessionId && (state.isStreaming || state.activeSession?.isStreaming || state.isSending);
  if (agentBusy) {
    queueComposerMessage(text, 'followUp');
    dom.composerInput.value = '';
    autoResizeComposer();
    updateSendState();
    renderSlashCommandHint();
    renderAll();
    showToast('Follow-up queued.');
    return;
  }

  if (state.isSending) {
    return;
  }

  state.isSending = true;
  updateSendState();

  try {
    const session = await ensureSessionForMessage(text);
    dom.composerInput.value = '';
    autoResizeComposer();
    renderSlashCommandHint();

    const disallowedTools = [...getDisabledTools()];

    // Build message payload with attachments
    let messagePayload;
    if (state.attachments.length > 0) {
      const contentBlocks = [];
      // Text files: prepend as text blocks; images: attach as image_url
      for (const att of state.attachments) {
        if (att.type.startsWith('image/')) {
          contentBlocks.push({ type: 'image_url', image_url: { url: att.dataUrl } });
        } else {
          contentBlocks.push({ type: 'text', text: `[File: ${att.name}]\n${att.textContent || att.dataUrl}` });
        }
      }
      contentBlocks.push({ type: 'text', text });
      messagePayload = {
        content: contentBlocks,
        deliverAs: session.isStreaming ? 'followUp' : undefined,
        ...(disallowedTools.length ? { disallowedTools } : {})
      };
    } else {
      messagePayload = {
        text,
        deliverAs: session.isStreaming ? 'followUp' : undefined,
        ...(disallowedTools.length ? { disallowedTools } : {})
      };
    }

    await window.pi.sendMessage(session.sessionId, messagePayload);
    state.attachments = [];
    renderAttachmentStrip();

    await refreshActiveSession();
  } catch (error) {
    showToast(error.message || 'Message failed to send.', 'error');
  } finally {
    state.isSending = false;
    updateSendState();
  }
}

function queueComposerMessage(text, mode) {
  state.queuedMessages.push({
    id: `queue_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    text,
    mode,
    createdAt: new Date().toISOString()
  });
}

function clearLocalQueue() {
  state.queuedMessages = [];
  state.isFlushingQueuedMessage = false;
  state.isPausingForQueue = false;
}

function cancelQueuedMessage(queueId) {
  state.queuedMessages = state.queuedMessages.filter((item) => item.id !== queueId);
  renderAll();
}

async function pauseAndSendQueuedMessage(queueId) {
  const item = removeQueuedMessage(queueId);
  if (!item || !state.activeSessionId) {
    return;
  }

  try {
    if (state.isStreaming || state.activeSession?.isStreaming) {
      state.isPausingForQueue = true;
      renderAll();
      await window.pi.abortSession(state.activeSessionId);
      await waitForSessionToSettle();
    }

    await dispatchQueuedMessage(item);
  } catch (error) {
    state.queuedMessages.unshift(item);
    showToast(error.message || 'Unable to pause and send the queued message.', 'error');
  } finally {
    state.isPausingForQueue = false;
    renderAll();
  }
}

async function archiveSession(sessionId) {
  if (!sessionId) {
    return;
  }

  const wasActive = sessionId === state.activeSessionId;
  await window.pi.closeSession(sessionId);
  state.sessions = state.sessions.filter((session) => session.sessionId !== sessionId);

  if (wasActive) {
    clearSubscription();
    clearLocalQueue();
    state.activeSessionId = null;
    state.activeSession = null;
    state.transcript = [];
    state.transcriptStats = null;
    state.commands = { tools: [], activeTools: [] };
    startDraft(state.draftWorkspaceId || state.standaloneWorkspaceId);
  }

  if (state.searchQuery) {
    await runSearch();
  } else {
    renderAll();
  }

  showToast('Chat archived.');
}

function removeQueuedMessage(queueId) {
  const index = state.queuedMessages.findIndex((item) => item.id === queueId);
  if (index === -1) {
    return null;
  }

  const [item] = state.queuedMessages.splice(index, 1);
  return item;
}

async function waitForSessionToSettle() {
  for (let attempt = 0; attempt < 18; attempt += 1) {
    await refreshActiveSession();
    if (!state.activeSession?.isStreaming) {
      return;
    }
    await delay(180);
  }
}

async function maybeFlushQueuedMessages() {
  if (!state.activeSessionId || !state.queuedMessages.length) {
    return;
  }

  if (state.isStreaming || state.activeSession?.isStreaming || state.isFlushingQueuedMessage || state.isPausingForQueue) {
    return;
  }

  // Drain the entire queue at once: send message 1 normally, messages 2+ as followUp
  // so the agent receives all of them without waiting for each response in between.
  const items = state.queuedMessages.splice(0);
  if (!items.length) return;

  try {
    state.isFlushingQueuedMessage = true;
    renderAll();
    for (let i = 0; i < items.length; i++) {
      await window.pi.sendMessage(state.activeSessionId, {
        text: items[i].text,
        ...(i > 0 ? { deliverAs: 'followUp' } : {})
      });
    }
    await refreshActiveSession();
  } catch (error) {
    state.queuedMessages.unshift(...items);
    showToast(error.message || 'Unable to send queued messages.', 'error');
  } finally {
    state.isFlushingQueuedMessage = false;
    renderAll();
  }
}

async function dispatchQueuedMessage(item) {
  if (!state.activeSessionId) {
    throw new Error('No active chat is available for the queued message.');
  }

  await window.pi.sendMessage(state.activeSessionId, { text: item.text });
  await refreshActiveSession();
}

async function ensureSessionForMessage(initialPrompt) {
  if (state.activeSessionId && state.activeSession) {
    return state.activeSession;
  }

  const workspaceId = state.draftWorkspaceId || state.standaloneWorkspaceId || firstVisibleWorkspaceId();
  if (!workspaceId) {
    throw new Error('No workspace available. Please reload.');
  }

  const model = splitModelKey(state.preferredModelKey || firstAvailableModelKey());
  const snapshot = await window.pi.createSession({
    workspaceId,
    title: titleFromPrompt(initialPrompt),
    ...(model ? { model } : {})
  });

  state.activeSessionId = snapshot.sessionId;
  state.activeSession = snapshot;
  state.draftWorkspaceId = workspaceId;
  upsertSession(snapshot);
  subscribeToSession(snapshot.sessionId);
  renderAll();

  return snapshot;
}

async function handleProjectSubmit(event) {
  event.preventDefault();
  const title = dom.projectTitleInput.value.trim();
  const path = dom.projectPathInput.value.trim();

  if (!title) {
    showToast('Give the project a name first.', 'error');
    return;
  }

  try {
    const workspace = await window.pi.addWorkspace(path || undefined, title);
    const refreshed = await window.pi.listWorkspaces();
    state.workspaces = refreshed.workspaces || [];
    closeProjectModal();
    startDraft(workspace.id);
    renderAll();
    showToast('Project created.');
  } catch (error) {
    showToast(error.message || 'Unable to create the project.', 'error');
  }
}

async function handleSlashCommand(text) {
  if (text === '/local') {
    await switchToLocalEnvironment();
    return true;
  }

  if (!text.startsWith('/remote')) {
    showToast('Unknown slash command. Try /remote or /local.', 'error');
    return true;
  }

  const args = text.slice('/remote'.length).trim();
  if (!args) {
    showToast('Usage: /remote http://host:3001 or /remote staging http://host:3001');
    return true;
  }

  if (args === 'local' || args === 'reset') {
    await switchToLocalEnvironment();
    return true;
  }

  if (args === 'list') {
    const labels = buildRemoteOptions()
      .map((remote) => remote.label)
      .join(', ');
    showToast(labels ? `Saved environments: ${labels}` : 'No saved remotes yet.');
    return true;
  }

  const parsed = parseRemoteArgs(args);
  if (!parsed) {
    showToast('Usage: /remote http://host:3001 or /remote staging http://host:3001', 'error');
    return true;
  }

  await connectToRemote(parsed.url, parsed.label);
  return true;
}

async function connectToRemote(url, label) {
  const previousUrl = window.pi.getServerUrl();

  try {
    const normalizedUrl = window.pi.setServerUrl(url);
    const health = await window.pi.getHealth();

    state.health = health;
    state.activeServerUrl = normalizedUrl;
    rememberRemote({
      url: normalizedUrl,
      label: label || health.environment?.label || deriveRemoteLabel(normalizedUrl),
      lastUsedAt: new Date().toISOString()
    });
    localStorage.setItem(
      STORAGE_KEYS.activeRemote,
      JSON.stringify({
        url: normalizedUrl,
        label: label || health.environment?.label || deriveRemoteLabel(normalizedUrl)
      }),
    );

    clearSubscription();
    clearLocalQueue();
    state.activeSessionId = null;
    state.activeSession = null;
    state.transcript = [];
    state.transcriptStats = null;
    state.commands = { tools: [], activeTools: [] };

    await initializeEnvironment(false);
    startDraft(state.standaloneWorkspaceId);
    showToast(`Connected to ${label || health.environment?.label || normalizedUrl}.`);
  } catch (error) {
    try {
      if (previousUrl === state.defaultServerUrl) {
        window.pi.resetServerUrl();
      } else {
        window.pi.setServerUrl(previousUrl);
      }
    } catch {}

    state.activeServerUrl = window.pi.getServerUrl();
    throw error;
  }
}

async function switchToLocalEnvironment() {
  try {
    window.pi.resetServerUrl();
    state.activeServerUrl = state.defaultServerUrl;
    localStorage.removeItem(STORAGE_KEYS.activeRemote);
    clearSubscription();
    clearLocalQueue();
    state.activeSessionId = null;
    state.activeSession = null;
    state.transcript = [];
    state.transcriptStats = null;
    state.commands = { tools: [], activeTools: [] };
    await initializeEnvironment(false);
    startDraft(state.standaloneWorkspaceId);
    showToast('Switched back to the local environment.');
  } catch (error) {
    showToast(error.message || 'Unable to switch back to local.', 'error');
  }
}

function rememberRemote(remote) {
  const next = [
    remote,
    ...state.remotes.filter((item) => item.url !== remote.url)
  ]
    .slice(0, 8)
    .sort((left, right) => new Date(right.lastUsedAt) - new Date(left.lastUsedAt));

  state.remotes = next;
  localStorage.setItem(STORAGE_KEYS.remotes, JSON.stringify(next));
}

function renderAll() {
  renderSidebar();
  renderHeader();
  renderConversation();
  renderApprovalPanel();
  renderUserInputPanel();
  renderComposerQueue();
  renderInspector();
  renderThemeGrid();
  renderSettingsState();
  renderSuggestions();
  updateSendState();
  renderSlashCommandHint();
  renderPinnedZone();
}

function renderSettingsState() {
  dom.currentServerUrl.textContent = state.activeServerUrl || state.defaultServerUrl;
  renderAssistanceToggles();
}

function renderAssistanceToggles() {
  const wire = (el, value) => {
    if (!el) return;
    const on = Boolean(value);
    el.classList.toggle('on', on);
    el.setAttribute('aria-checked', String(on));
    const row = el.closest('.settings-toggle-row');
    if (row) row.classList.toggle('off', !on);
  };
  wire(dom.settingAutoTitle, state.settings.autoTitleEnabled);
  wire(dom.settingAutoSuggestions, state.settings.autoSuggestionsEnabled);
}

async function toggleAssistanceSetting(key) {
  const next = !state.settings[key];
  const previous = state.settings[key];
  state.settings = { ...state.settings, [key]: next };
  renderAssistanceToggles();
  try {
    const result = await window.pi.updateSettings({ [key]: next });
    if (result?.settings) {
      state.settings = { ...state.settings, ...result.settings };
      renderAssistanceToggles();
    }
    showToast(`${humanSettingLabel(key)} ${next ? 'enabled' : 'disabled'}.`);
  } catch (err) {
    state.settings = { ...state.settings, [key]: previous };
    renderAssistanceToggles();
    showToast(err.message || 'Could not update setting.', 'error');
  }
}

function humanSettingLabel(key) {
  if (key === 'autoTitleEnabled') return 'Auto-titles';
  if (key === 'autoSuggestionsEnabled') return 'Suggested follow-ups';
  return key;
}

function renderThemeGrid() {
  const activeTheme = document.body.dataset.theme || 'runner';
  dom.themeGrid.innerHTML = THEMES
    .map((theme) => `
      <button class="theme-card theme-card-${theme.id}${theme.id === activeTheme ? ' selected' : ''}" type="button" data-theme-id="${theme.id}">
        <span class="theme-preview theme-preview-${theme.id}" style="--preview-bg:${theme.bg}; --preview-surface:${theme.surface}; --preview-accent:${theme.accent}; --preview-ink:${theme.ink};">
          <span class="preview-sidebar"></span>
          <span class="preview-panel">
            <span class="preview-pill"></span>
            <span class="preview-line"></span>
            <span class="preview-line short"></span>
          </span>
        </span>
        <span class="theme-meta">
          <span class="theme-name">${escapeHtml(theme.name)}</span>
          <span class="theme-tagline">${escapeHtml(theme.tagline || '')}</span>
        </span>
      </button>
    `)
    .join('');
}

function applyTheme(themeId, { persist = true } = {}) {
  const selectedTheme = THEMES.some((theme) => theme.id === themeId) ? themeId : 'runner';
  document.body.dataset.theme = selectedTheme;
  if (persist) {
    localStorage.setItem(STORAGE_KEYS.theme, selectedTheme);
  }
  renderThemeGrid();
}

function initCollapsiblePanels() {
  const collapsed = loadJson(STORAGE_KEYS.collapsedPanels, []);
  for (const panelId of collapsed) {
    const panel = document.querySelector(`[data-panel-id="${panelId}"]`);
    if (panel) panel.classList.add('collapsed');
  }
}

function initSidebarToggle() {
  const stored = localStorage.getItem(STORAGE_KEYS.sidebarCollapsed);
  if (stored === '1') document.body.dataset.sidebar = 'collapsed';
  if (dom.sidebarToggleBtn) {
    dom.sidebarToggleBtn.addEventListener('click', toggleSidebar);
  }
  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      toggleSidebar();
    }
  });
}

function toggleSidebar() {
  const isCollapsed = document.body.dataset.sidebar === 'collapsed';
  if (isCollapsed) {
    delete document.body.dataset.sidebar;
    localStorage.removeItem(STORAGE_KEYS.sidebarCollapsed);
  } else {
    document.body.dataset.sidebar = 'collapsed';
    localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, '1');
  }
}

function togglePanel(panelId) {
  const panel = document.querySelector(`[data-panel-id="${panelId}"]`);
  if (!panel) return;
  panel.classList.toggle('collapsed');
  const collapsed = Array.from(document.querySelectorAll('[data-panel-id].collapsed')).map((el) => el.dataset.panelId);
  localStorage.setItem(STORAGE_KEYS.collapsedPanels, JSON.stringify(collapsed));
}

function beginEditSessionTitle() {
  if (!dom.sessionTitle) return;
  if (dom.sessionTitle.isContentEditable) return;
  dom.sessionTitle.dataset.originalTitle = dom.sessionTitle.textContent || '';
  dom.sessionTitle.contentEditable = 'true';
  dom.sessionTitle.focus();
  const range = document.createRange();
  range.selectNodeContents(dom.sessionTitle);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function cancelEditSessionTitle() {
  if (!dom.sessionTitle) return;
  dom.sessionTitle.textContent = dom.sessionTitle.dataset.originalTitle || 'New chat';
  dom.sessionTitle.contentEditable = 'false';
  delete dom.sessionTitle.dataset.originalTitle;
  dom.sessionTitle.blur();
}

async function commitEditSessionTitle() {
  if (!dom.sessionTitle) return;
  dom.sessionTitle.contentEditable = 'false';
  const next = (dom.sessionTitle.textContent || '').trim();
  const prev = dom.sessionTitle.dataset.originalTitle || '';
  delete dom.sessionTitle.dataset.originalTitle;

  if (!next) {
    dom.sessionTitle.textContent = prev || 'New chat';
    return;
  }
  if (next === prev) return;

  if (!state.activeSessionId) {
    dom.sessionTitle.textContent = next;
    if (state.activeSession) state.activeSession.title = next;
    return;
  }

  try {
    if (window.pi.renameSession) {
      await window.pi.renameSession(state.activeSessionId, next);
    }
    if (state.activeSession) state.activeSession.title = next;
    const session = state.sessions.find((s) => s.sessionId === state.activeSessionId);
    if (session) session.title = next;
    renderSidebar();
  } catch (error) {
    dom.sessionTitle.textContent = prev || 'New chat';
    showToast(error.message || 'Could not rename chat.', 'error');
  }
}

function toggleStatsPopover() {
  if (!dom.statsPopover) return;
  const nowOpen = dom.statsPopover.classList.toggle('hidden') === false;
  dom.statsChip.setAttribute('aria-expanded', String(nowOpen));
}

function closeStatsPopover() {
  if (!dom.statsPopover) return;
  dom.statsPopover.classList.add('hidden');
  if (dom.statsChip) dom.statsChip.setAttribute('aria-expanded', 'false');
}

function openSettings(tab) {
  dom.settingsOverlay.classList.remove('hidden');
  if (tab) switchSettingsTab(tab);
}

function closeSettings() {
  dom.settingsOverlay.classList.add('hidden');
}

function switchSettingsTab(tabId) {
  const tabs = dom.settingsOverlay.querySelectorAll('.settings-tab');
  const panels = dom.settingsOverlay.querySelectorAll('.settings-tab-panel');
  tabs.forEach(btn => {
    const active = btn.dataset.tab === tabId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  panels.forEach(panel => {
    const active = panel.id === `stab-${tabId}`;
    panel.classList.toggle('hidden', !active);
  });
}

function renderSidebar() {
  renderProjects();
  renderRecentChats();
}

function renderProjects() {
  const projects = visibleProjects();
  if (!projects.length) {
    dom.projectList.innerHTML = `
      <div class="empty-block">
        <p>No projects yet.</p>
        <p>Create one to group related chats.</p>
      </div>
    `;
    return;
  }

  dom.projectList.innerHTML = projects
    .map((workspace) => {
      const workspaceSessions = sessionsForWorkspace(workspace.id);
      const targetClass = !state.activeSessionId && state.draftWorkspaceId === workspace.id ? ' targeted' : '';
      const activeClass = state.activeSession?.workspaceId === workspace.id ? ' active' : '';

      return `
        <article class="project-card${targetClass}${activeClass}">
          <div class="project-card-top">
            <button class="project-main" data-action="target-project" data-workspace-id="${workspace.id}">
              <span class="project-name">${escapeHtml(workspace.title)}</span>
              ${workspace.linked ? `<span class="project-meta">${escapeHtml(shortPath(workspace.path))}</span>` : ''}
            </button>
            <button class="project-add-btn" data-action="draft-project" data-workspace-id="${workspace.id}" title="New chat in project">
              +
            </button>
          </div>
          <div class="project-session-stack">
            ${
              workspaceSessions.length
                ? workspaceSessions.map((session) => renderSidebarSession(session, true)).join('')
                : '<div class="project-empty">No chats in this project yet.</div>'
            }
          </div>
        </article>
      `;
    })
    .join('');
}

function renderRecentChats() {
  const showingSearch = Boolean(state.searchQuery);
  dom.recentHeading.textContent = showingSearch ? 'Search results' : 'Chats';

  const items = showingSearch
    ? state.searchResults.map((result) => ({
        sessionId: result.sessionId,
        title: result.title,
        workspaceId: result.workspaceId,
        workspaceTitle: result.workspaceTitle,
        updatedAt: result.updatedAt,
        status: findSession(result.sessionId)?.status || 'idle',
        snippet: result.snippet || ''
      }))
    : sortSessions(state.sessions.filter((s) => s.workspaceId === state.standaloneWorkspaceId));

  if (!items.length) {
    dom.recentChatList.innerHTML = `
      <div class="empty-block">
        <p>${showingSearch ? 'No chats matched your search.' : 'No chats yet.'}</p>
        ${showingSearch ? '<p>Try a keyword from a chat title or message.</p>' : ''}
      </div>
    `;
    return;
  }

  dom.recentChatList.innerHTML = items
    .map((item) => renderSidebarSession(item, false, showingSearch))
    .join('');
}

function renderSidebarSession(sessionLike, nested, showingSearch = false) {
  const workspaceTitle = sessionLike.workspaceTitle || workspaceName(sessionLike.workspaceId);
  const isStandalone = sessionLike.workspaceId === state.standaloneWorkspaceId || workspaceTitle === 'Standalone';
  const isActive = sessionLike.sessionId === state.activeSessionId;
  const snippet = showingSearch && sessionLike.snippet
    ? `<span class="session-snippet">${escapeHtml(sessionLike.snippet)}</span>`
    : '';

  return `
    <div class="session-row-shell">
      <button class="session-row${nested ? ' nested' : ''}${isActive ? ' active' : ''}" data-action="open-session" data-session-id="${sessionLike.sessionId}">
        <span class="session-row-top">
          <span class="session-title-text">${escapeHtml(sessionLike.title || 'Untitled chat')}</span>
          <span class="status-dot status-${escapeHtml(String(sessionLike.status || 'idle').toLowerCase())}"></span>
        </span>
        <span class="session-row-bottom">
          ${isStandalone ? '' : `<span class="workspace-chip">${escapeHtml(workspaceTitle || 'Project')}</span>`}
          <span class="session-time">${formatRelativeTime(sessionLike.updatedAt)}</span>
        </span>
        ${snippet}
      </button>
      <button class="archive-chat-btn" type="button" data-action="archive-session" data-session-id="${sessionLike.sessionId}" title="Archive chat">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <polyline points="21 8 21 21 3 21 3 8"/>
          <rect x="1" y="3" width="22" height="5"/>
          <line x1="10" y1="12" x2="14" y2="12"/>
        </svg>
      </button>
    </div>
  `;
}

function renderHeader() {
  const workspace = currentWorkspace();
  const isStandaloneWorkspace = !workspace || workspace.id === state.standaloneWorkspaceId;

  if (dom.sessionWorkspacePill) {
    if (isStandaloneWorkspace) {
      dom.sessionWorkspacePill.textContent = '';
      dom.sessionWorkspacePill.classList.add('hidden');
    } else {
      dom.sessionWorkspacePill.textContent = workspace.title;
      dom.sessionWorkspacePill.classList.remove('hidden');
    }
  }

  if (dom.sessionTitle && !dom.sessionTitle.isContentEditable) {
    const title = state.activeSession?.title || 'New chat';
    if (dom.sessionTitle.textContent !== title) {
      dom.sessionTitle.textContent = title;
    }
  }

  if (dom.sessionStatus) {
    const statusClass = formatStatusClass(state.activeSession);
    dom.sessionStatus.textContent = formatStatus(state.activeSession);
    dom.sessionStatus.className = `status-pill status-${statusClass}`;
    dom.sessionStatus.classList.toggle('hidden', statusClass === 'draft');
  }

  renderModelSelect();
  renderThinkingSelect();

  if (dom.composerTargetLabel) {
    if (isStandaloneWorkspace) {
      dom.composerTargetLabel.textContent = '';
      dom.composerTargetLabel.classList.add('hidden');
    } else {
      dom.composerTargetLabel.textContent = workspace.title;
      dom.composerTargetLabel.classList.remove('hidden');
    }
  }
}

function renderModelSelect() {
  const selectedKey = activeModelKey() || state.preferredModelKey || firstAvailableModelKey();
  const options = buildModelOptions(selectedKey);

  dom.modelSelect.innerHTML = options;
  if (selectedKey) {
    dom.modelSelect.value = selectedKey;
  }

  dom.modelSelect.disabled = !state.models.length;
}

function renderThinkingSelect() {
  const levels = state.activeSession?.availableThinkingLevels || [];
  const showThinking = Boolean(
    state.activeSessionId &&
    state.activeSession?.supportsThinking &&
    levels.length > 0,
  );

  dom.thinkingField.classList.toggle('hidden', !showThinking);
  if (!showThinking) {
    dom.thinkingSelect.innerHTML = '';
    return;
  }

  dom.thinkingSelect.innerHTML = levels
    .map((level) => `<option value="${escapeHtml(level)}">${escapeHtml(humanizeToken(level))}</option>`)
    .join('');
  dom.thinkingSelect.value = state.activeSession.thinkingLevel || levels[0];
}

function renderConversation() {
  const showMessages = Boolean(state.activeSessionId && state.transcript.length);
  dom.messagesContainer.classList.toggle('hidden', !showMessages);
  dom.welcomeView.classList.toggle('hidden', showMessages);

  if (showMessages) {
    renderMessages();
  } else {
    const activeWorkspace = currentWorkspace();
    const inProject = activeWorkspace && activeWorkspace.id !== state.standaloneWorkspaceId;
    dom.welcomeContext.textContent = inProject
      ? `Your next message will open a new chat inside ${activeWorkspace.title}.`
      : 'Type a message below to begin.';
  }
}

function buildToolResultMap(transcript) {
  const map = new Map();
  for (const msg of transcript) {
    if (msg.role === 'toolResult' && msg.toolCallId) {
      const content = msg.content;
      let text = '';
      if (Array.isArray(content)) {
        text = content.map(b => typeof b.text === 'string' ? b.text : '').join('\n').trim();
      } else if (typeof content === 'string') {
        text = content.trim();
      }
      map.set(msg.toolCallId, { text, isError: msg.isError || false, toolName: msg.toolName || '' });
    }
  }
  return map;
}

function renderMessages() {
  const transcript = state.transcript || [];
  refreshArtifacts();
  const toolResultMap = buildToolResultMap(transcript);
  const displayMessages = transcript.filter(msg => msg.role !== 'toolResult');
  dom.messagesContainer.innerHTML = displayMessages.map((message, index) => {
    const role = inferMessageRole(message);
    const prevRole = index > 0 ? inferMessageRole(displayMessages[index - 1]) : null;
    return renderMessage(message, index, { toolResultMap, showHeader: role !== prevRole });
  }).join('');

  if (state.streamingMessage) {
    dom.messagesContainer.insertAdjacentHTML('beforeend', buildStreamingMessageHtml(state.streamingMessage));
  }

  refreshMinimap();

  if (
    transcript.length !== state.lastRenderedMessageCount ||
    state.lastRenderedSessionId !== state.activeSessionId ||
    state.streamingMessage
  ) {
    dom.messagesContainer.scrollTop = dom.messagesContainer.scrollHeight;
    state.lastRenderedMessageCount = transcript.length;
    state.lastRenderedSessionId = state.activeSessionId;
  }

  if (state.conversationSearch.active && state.conversationSearch.query) {
    performConversationSearch(state.conversationSearch.query);
  }
}

function applyStreamingChunk() {
  let el = document.getElementById('streaming-bubble');
  if (!el) {
    el = document.createElement('article');
    el.id = 'streaming-bubble';
    el.className = 'message message-assistant streaming-live';
    dom.messagesContainer.appendChild(el);
  }
  el.innerHTML = buildStreamingMessageInner(state.streamingMessage);
  dom.messagesContainer.scrollTop = dom.messagesContainer.scrollHeight;
}

function buildStreamingMessageHtml(message) {
  return `<article id="streaming-bubble" class="message message-assistant streaming-live">${buildStreamingMessageInner(message)}</article>`;
}

function buildStreamingMessageInner(message) {
  const blocks = normalizeMessageBlocks(message);
  const nonEmpty = blocks.filter(b => b.value || b.name || b.src);
  return `
    <div class="message-avatar message-avatar-assistant message-avatar-streaming" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="7" width="18" height="13" rx="3"/><path d="M8 7V5a4 4 0 0 1 8 0v2"/><circle cx="9" cy="14" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="14" r="1" fill="currentColor" stroke="none"/></svg></div>
    <div class="message-content">
      <div class="message-meta">
        <span class="message-author">Assistant</span>
        <span class="streaming-cursor" aria-hidden="true"></span>
      </div>
      <div class="message-body">
        ${nonEmpty.length
          ? nonEmpty.map(b => renderMessageBlock(b, 'assistant', { streaming: true })).join('')
          : '<div class="message-rich-text"><p class="streaming-pending">&#8230;</p></div>'
        }
      </div>
    </div>
  `;
}

function renderMessageAvatar(role) {
  if (role === 'assistant') {
    return `<div class="message-avatar message-avatar-assistant" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="7" width="18" height="13" rx="3"/><path d="M8 7V5a4 4 0 0 1 8 0v2"/><circle cx="9" cy="14" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="14" r="1" fill="currentColor" stroke="none"/></svg></div>`;
  }
  if (role === 'user') {
    return `<div class="message-avatar message-avatar-user" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4 3.6-7 8-7s8 3 8 7"/></svg></div>`;
  }
  return `<div class="message-avatar message-avatar-system" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M12 1v4M12 19v4M4.2 4.2l2.8 2.8M17 17l2.8 2.8M1 12h4M19 12h4"/></svg></div>`;
}

function renderMessage(message, index = 0, { toolResultMap = null, showHeader = true } = {}) {
  const role = inferMessageRole(message);
  const blocks = normalizeMessageBlocks(message);
  const actions = renderMessageActions(role, index);

  return `
    <article class="message message-${role}${showHeader ? '' : ' message-continued'}" data-message-index="${index}">
      ${showHeader ? renderMessageAvatar(role) : '<div class="message-avatar message-avatar-spacer" aria-hidden="true"></div>'}
      <div class="message-content">
        ${showHeader ? `<div class="message-meta"><span class="message-author">${escapeHtml(humanizeToken(role))}</span></div>` : ''}
        <div class="message-body">
          ${blocks.map((block) => renderMessageBlock(block, role, { toolResultMap })).join('')}
        </div>
        ${actions}
      </div>
    </article>
  `;
}

function renderMessageActions(role, index) {
  if (!state.activeSessionId) return '';
  if (role !== 'assistant' && role !== 'user') return '';

  const canEdit = role === 'user';
  const canFork = role === 'assistant' || role === 'user';
  const canCopy = role === 'assistant' || role === 'user';
  const artifactsHere = (productivity.artifactsByMessage?.get(index) || []).length;

  const pinned = isMessagePinned(index);
  return `
    <div class="message-actions" role="group" aria-label="Message actions">
      ${canCopy ? `<button type="button" class="message-action" data-message-action="copy" data-message-index="${index}" title="Copy text">Copy</button>` : ''}
      ${canEdit ? `<button type="button" class="message-action" data-message-action="edit" data-message-index="${index}" title="Edit this message and regenerate">Edit</button>` : ''}
      ${canFork ? `<button type="button" class="message-action" data-message-action="fork" data-message-index="${index}" title="Fork conversation from here">Fork here</button>` : ''}
      ${artifactsHere ? `<button type="button" class="message-action artifact" data-message-action="artifact" data-message-index="${index}" title="Open artifact preview">Artifacts · ${artifactsHere}</button>` : ''}
      <button type="button" class="message-action pin-action${pinned ? ' pinned' : ''}" data-message-action="pin" data-message-index="${index}" title="${pinned ? 'Unpin message' : 'Pin message to top'}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="13" height="13" aria-hidden="true"><path d="M12 2l2 7h7l-5.5 4 2 7L12 16l-5.5 4 2-7L3 9h7z"/></svg>
      </button>
    </div>
  `;
}

function toolIconSvg(name) {
  const n = String(name || '').toLowerCase();
  if (n === 'bash' || n === 'shell' || n === 'computer') {
    return `<svg class="tool-block-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><polyline points="7 10 9 12 7 14"/><line x1="11" y1="14" x2="15" y2="14"/></svg>`;
  }
  if (n === 'read' || n === 'glob' || n === 'ls' || n === 'str_replace_based_edit_tool') {
    return `<svg class="tool-block-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/></svg>`;
  }
  if (n === 'write' || n === 'edit' || n === 'multiedit') {
    return `<svg class="tool-block-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>`;
  }
  if (n === 'grep' || n === 'websearch' || n === 'search') {
    return `<svg class="tool-block-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`;
  }
  if (n === 'webfetch' || n === 'browser') {
    return `<svg class="tool-block-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`;
  }
  return `<svg class="tool-block-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.8 2.8-2-2 2.8-2.8z"/></svg>`;
}

function formatToolSummary(name, args) {
  if (!args || typeof args !== 'object') return null;
  const n = String(name || '').toLowerCase();
  if ((n === 'bash' || n === 'shell') && args.command) return truncate(String(args.command), 72);
  if ((n === 'read' || n === 'write' || n === 'edit' || n === 'multiedit') && (args.file_path || args.path)) return args.file_path || args.path;
  if (n === 'glob' && args.pattern) return `${args.pattern}${args.path ? ` in ${args.path}` : ''}`;
  if (n === 'grep' && args.pattern) return `${args.pattern}${args.path ? ` in ${args.path}` : ''}`;
  if (n === 'websearch' && args.query) return truncate(String(args.query), 72);
  if (n === 'webfetch' && args.url) return truncate(String(args.url), 72);
  for (const v of Object.values(args)) {
    if (typeof v === 'string' && v.length > 0 && v.length < 80) return v;
  }
  return null;
}

function formatArgRows(name, args) {
  if (!args || typeof args !== 'object') return '';
  const n = String(name || '').toLowerCase();
  const entries = Object.entries(args);
  if (!entries.length) return '';

  if ((n === 'bash' || n === 'shell') && args.command) {
    return `<div class="tool-args-cmd"><span class="tool-args-prompt">$</span><code>${escapeHtml(String(args.command))}</code></div>`;
  }

  const rows = entries.map(([k, v]) => {
    let display;
    const str = typeof v === 'string' ? v : JSON.stringify(v);
    if (str.length > 160) {
      display = `<span class="tool-arg-long">${escapeHtml(str.slice(0, 160))}<span class="tool-arg-ellipsis">… ${str.length} chars</span></span>`;
    } else {
      display = `<code class="tool-arg-code">${escapeHtml(str)}</code>`;
    }
    return `<div class="tool-arg-row"><span class="tool-arg-key">${escapeHtml(k)}</span><span class="tool-arg-val">${display}</span></div>`;
  });
  return `<div class="tool-args-grid">${rows.join('')}</div>`;
}

function renderMessageBlock(block, role, { streaming = false, toolResultMap = null } = {}) {
  if (block.kind === 'markdown') {
    return `<div class="message-rich-text">${markdownToHtml(block.value, role === 'user')}</div>`;
  }

  if (block.kind === 'thinking') {
    const raw = String(block.value || '');
    const words = raw.split(/\s+/).filter(Boolean).length;
    const approxSeconds = Math.max(1, Math.round(words / 50));
    const inner = markdownToHtml(raw, false);
    return `
      <details class="thinking-block">
        <summary>
          <svg class="thinking-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M9 18v-1a4 4 0 0 1-1.5-7.7A5 5 0 1 1 16.5 9.3 4 4 0 0 1 15 17v1"/>
            <line x1="9" y1="21" x2="15" y2="21"/>
          </svg>
          <span class="thinking-label">Reasoning</span>
          <span class="thinking-meta">${words ? `${words} words · ~${approxSeconds}s` : 'collapsed'}</span>
        </summary>
        <div class="thinking-body">${inner}</div>
      </details>
    `;
  }

  if (block.kind === 'tool') {
    const toolResult = (block.id && toolResultMap) ? toolResultMap.get(block.id) : null;
    const summary = formatToolSummary(block.name, block.args);
    const hasArgs = block.args && Object.keys(block.args).length > 0;
    const hasResult = toolResult && toolResult.text;
    const isError = toolResult?.isError;
    const dotClass = streaming ? 'tool-status-dot tool-status-running' : (isError ? 'tool-status-dot tool-status-error' : 'tool-status-dot tool-status-done');

    return `
      <div class="tool-block${streaming ? ' tool-block-running' : ''}${isError ? ' tool-block-error' : ''}">
        <div class="tool-block-header">
          <span class="${dotClass}"></span>
          ${toolIconSvg(block.name)}
          <span class="tool-block-name">${escapeHtml(block.name)}</span>
          ${summary ? `<span class="tool-block-hint">${escapeHtml(summary)}</span>` : ''}
        </div>
        ${(hasArgs || hasResult) ? `
          <details class="tool-block-details">
            <summary class="tool-block-toggle">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
              ${hasArgs ? 'Input' : ''}${hasArgs && hasResult ? ' · ' : ''}${hasResult ? 'Output' : ''}
            </summary>
            ${hasArgs ? `<div class="tool-detail-section tool-detail-input"><span class="tool-detail-label">Input</span>${formatArgRows(block.name, block.args)}</div>` : ''}
            ${hasResult ? `<div class="tool-detail-section tool-detail-output${isError ? ' tool-detail-error' : ''}"><span class="tool-detail-label">${isError ? 'Error' : 'Output'}</span><pre class="tool-result-pre">${escapeHtml(toolResult.text)}</pre></div>` : ''}
          </details>
        ` : ''}
      </div>
    `;
  }

  if (block.kind === 'image') {
    return `<img class="message-image" src="${escapeHtml(block.src)}" alt="${escapeHtml(block.alt || 'Attachment')}">`;
  }

  return `<pre class="json-block">${escapeHtml(block.value)}</pre>`;
}

function renderLiveToolBar() {
  const el = document.getElementById('liveToolBar');
  if (!el) return;
  const live = state.liveToolExecution;
  if (!live) { el.classList.add('hidden'); el.innerHTML = ''; return; }

  const phase = live.executing ? 'executing' : 'streaming';
  const label = live.executing ? 'Running' : 'Building…';
  const name = live.toolName || '…';
  const summary = live.args ? formatToolSummary(name, live.args) : null;

  el.classList.remove('hidden');
  el.dataset.phase = phase;
  el.innerHTML = `
    <span class="live-tool-dot"></span>
    ${toolIconSvg(live.toolName)}
    <span class="live-tool-name">${escapeHtml(name)}</span>
    ${summary ? `<span class="live-tool-hint">${escapeHtml(summary)}</span>` : (live.args ? `<span class="live-tool-hint live-tool-hint-building">filling in…</span>` : '')}
    <span class="live-tool-label">${escapeHtml(label)}</span>
  `;
}

function renderApprovalPanel() {
  const approvals = state.activeSession?.pendingApprovals || [];

  // Auto-handle trusted/never tools
  const autoApprovals = [];
  const manualApprovals = [];
  for (const approval of approvals) {
    const level = getToolTrustLevel(approval.toolName);
    if (level === 'always' || level === 'session') {
      autoApprovals.push({ approval, decision: 'accept' });
    } else if (level === 'never') {
      autoApprovals.push({ approval, decision: 'decline' });
    } else {
      manualApprovals.push(approval);
    }
  }

  // Fire auto-approvals asynchronously
  for (const { approval, decision } of autoApprovals) {
    if (state.activeSessionId) {
      window.pi.respondToApproval(state.activeSessionId, approval.id, decision).catch(err => console.warn('[renderer] respondToApproval failed:', err && err.message ? err.message : err));
    }
  }

  dom.pendingApprovalPanel.classList.toggle('hidden', manualApprovals.length === 0);
  if (!manualApprovals.length) {
    dom.pendingApprovalPanel.innerHTML = '';
    return;
  }

  dom.pendingApprovalPanel.innerHTML = manualApprovals
    .map((approval) => {
      const risk = approval.risk || 'medium';
      const preview = approval.preview || '';
      const previewTrunc = preview.length > 200 ? preview.slice(0, 200) + '…' : preview;
      return `
      <section class="pending-card">
        <div class="pending-title-row">
          <span class="pending-label">Approval needed</span>
          <span class="risk-pill risk-${escapeHtml(risk)}">${escapeHtml(risk)}</span>
        </div>
        <h3>${escapeHtml(approval.toolName || 'Tool approval')}</h3>
        ${previewTrunc ? `<div class="approval-preview">${escapeHtml(previewTrunc)}</div>` : ''}
        <div class="pending-actions trust-actions">
          <button class="trust-btn trust-btn-decline" data-approval-id="${escapeHtml(approval.id)}" data-tool-name="${escapeHtml(approval.toolName || '')}" data-decision="decline">Decline</button>
          <button class="trust-btn trust-btn-once" data-approval-id="${escapeHtml(approval.id)}" data-tool-name="${escapeHtml(approval.toolName || '')}" data-decision="accept">Allow once</button>
          <button class="trust-btn trust-btn-session" data-approval-id="${escapeHtml(approval.id)}" data-tool-name="${escapeHtml(approval.toolName || '')}" data-decision="accept-session">Allow session</button>
          <button class="trust-btn trust-btn-always" data-approval-id="${escapeHtml(approval.id)}" data-tool-name="${escapeHtml(approval.toolName || '')}" data-decision="accept-always">Always allow</button>
        </div>
      </section>
    `;
    })
    .join('');
}

// ─── client-side freeform validation ─────────────────────────────────────────

function validateFreeformAnswer(value, question) {
  const s = String(value ?? '').trim();
  if ((question.minLength ?? 0) > 0 && s.length < question.minLength)
    return `Must be at least ${question.minLength} characters.`;
  if ((question.maxLength ?? 0) > 0 && s.length > question.maxLength)
    return `Must be at most ${question.maxLength} characters.`;
  if (!s) return null;
  switch (question.validationType) {
    case 'url':    try { new URL(s); } catch { return question.validationError || 'Must be a valid URL.'; } break;
    case 'number': if (isNaN(Number(s))) return question.validationError || 'Must be a number.'; break;
    case 'email':  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return question.validationError || 'Must be a valid email address.'; break;
    case 'regex':
      if (question.validationPattern) {
        try { if (!new RegExp(question.validationPattern).test(s)) return question.validationError || 'Value does not match the required format.'; }
        catch {}
      }
      break;
  }
  return null;
}

// ─── answer history (localStorage) ───────────────────────────────────────────

function getAnswerHistory(questionId) {
  try { return JSON.parse(localStorage.getItem(`qi:${questionId}`) || 'null'); } catch { return null; }
}
function saveAnswerHistory(questionId, label, value) {
  try { localStorage.setItem(`qi:${questionId}`, JSON.stringify({ label: String(label).slice(0, 80), value, at: Date.now() })); } catch {}
}

// ─── non-blocking countdown timers ───────────────────────────────────────────

function startNonBlockingCountdown(requestId, timeoutMs, createdAt) {
  if (_nbTimers.has(requestId)) return;
  const bar = dom.pendingUserInputPanel.querySelector(`[data-nb-bar="${requestId}"]`);
  if (!bar) return;
  const deadline = new Date(createdAt).getTime() + timeoutMs;
  const tick = () => {
    const remaining = Math.max(0, deadline - Date.now());
    const pct = (remaining / timeoutMs) * 100;
    bar.style.setProperty('--nb-pct', `${pct}%`);
    if (remaining === 0) stopNonBlockingCountdown(requestId);
  };
  tick();
  _nbTimers.set(requestId, setInterval(tick, 250));
}
function stopNonBlockingCountdown(requestId) {
  const id = _nbTimers.get(requestId);
  if (id != null) { clearInterval(id); _nbTimers.delete(requestId); }
}

// ─── step management ──────────────────────────────────────────────────────────

function applyQuestionStep(form) {
  const step = parseInt(form.dataset.currentStep || '0', 10);
  const total = parseInt(form.dataset.totalSteps || '1', 10);

  form.querySelectorAll('.question-step').forEach((el, i) => { el.hidden = i !== step; });

  // Breadcrumb dots
  form.querySelectorAll('.qbc-dot').forEach((dot, i) => {
    dot.classList.toggle('active', i === step);
    dot.setAttribute('aria-current', i === step ? 'step' : 'false');
  });

  const backBtn = form.querySelector('[data-nav="back"]');
  if (backBtn) backBtn.disabled = step === 0;
  const nextBtn = form.querySelector('[data-nav="next"]');
  if (nextBtn) nextBtn.hidden = step === total - 1;
  const sendBtn = form.querySelector('[data-nav="send"]');
  if (sendBtn) sendBtn.hidden = total > 1 && step !== total - 1;
}

function focusFirstInStep(form) {
  if (!form) return;
  const step = form.querySelector('.question-step:not([hidden])');
  const first = step?.querySelector('.question-option, .question-freeform, .question-slider, .confirm-btn');
  first?.focus();
}

// ─── renderUserInputPanel ─────────────────────────────────────────────────────

function renderUserInputPanel() {
  const requests = state.activeSession?.pendingUserInputs || [];
  const wasHidden = dom.pendingUserInputPanel.classList.contains('hidden');

  // Persist step positions across re-renders
  const savedSteps = {};
  dom.pendingUserInputPanel.querySelectorAll('form[data-request-id]').forEach((form) => {
    savedSteps[form.dataset.requestId] = parseInt(form.dataset.currentStep || '0', 10);
  });
  // Stop timers for requests that are gone
  for (const id of _nbTimers.keys()) {
    if (!requests.find((r) => r.id === id)) stopNonBlockingCountdown(id);
  }

  dom.pendingUserInputPanel.classList.toggle('hidden', requests.length === 0);
  if (!requests.length) { dom.pendingUserInputPanel.innerHTML = ''; return; }

  dom.pendingUserInputPanel.innerHTML = requests.map((request) => {
    const questions = request.questions || [];
    const total = questions.length;
    const currentStep = Math.min(savedSteps[request.id] ?? 0, Math.max(total - 1, 0));
    const priorityClass = questions[currentStep]?.priority === 'critical' ? ' question-card-critical' : '';

    const breadcrumbs = total > 1
      ? `<div class="question-breadcrumbs" role="tablist">
          ${questions.map((q, i) => `
            <button type="button" class="qbc-dot${i === currentStep ? ' active' : ''}"
              data-breadcrumb-step="${i}" role="tab"
              aria-current="${i === currentStep ? 'step' : 'false'}"
              title="${escapeHtml(q.header || q.question || `Step ${i + 1}`)}"></button>`).join('')}
        </div>`
      : '';

    const nonBlockingBanner = request.nonBlocking
      ? `<div class="nb-banner">
          <div class="nb-bar" data-nb-bar="${request.id}" style="--nb-pct:100%"></div>
          <span class="nb-label">Claude will proceed with default in ~30s</span>
        </div>`
      : '';

    return `
      <form class="pending-card question-card${priorityClass}" data-request-id="${request.id}"
            data-current-step="${currentStep}" data-total-steps="${total}">
        <div class="pending-title-row">
          <span class="pending-label${questions[currentStep]?.priority === 'critical' ? ' pending-label-critical' : ''}">
            ${questions[currentStep]?.priority === 'critical' ? '⚠ ' : ''}Input requested
          </span>
          ${breadcrumbs}
          <div class="skip-wrapper">
            <button type="button" class="link-btn" data-open-skip="${request.id}">Skip ▾</button>
            <div class="skip-popover hidden" data-skip-popover="${request.id}">
              <button type="button" class="skip-option" data-skip-type="you_decide" data-skip-request-id="${request.id}">
                <strong>You decide</strong><span>Claude uses its best judgment</span>
              </button>
              <button type="button" class="skip-option" data-skip-type="not_relevant" data-skip-request-id="${request.id}">
                <strong>Not relevant</strong><span>Drop this concern entirely</span>
              </button>
              <button type="button" class="skip-option" data-skip-type="come_back" data-skip-request-id="${request.id}">
                <strong>Come back to this</strong><span>Claude proceeds, you follow up</span>
              </button>
            </div>
          </div>
        </div>
        ${nonBlockingBanner}
        ${questions.map((q, i) => `<div class="question-step" data-step="${i}"${i !== currentStep ? ' hidden' : ''}>${renderQuestion(q)}</div>`).join('')}
        <div class="pending-actions question-nav-actions">
          ${total > 1 ? `<button type="button" class="secondary-btn compact" data-nav="back">Back</button>` : ''}
          ${total > 1 ? `<button type="button" class="primary-btn compact" data-nav="next">Next</button>` : ''}
          <button type="button" class="primary-btn compact" data-nav="send">Send answer</button>
        </div>
      </form>`;
  }).join('');

  dom.pendingUserInputPanel.querySelectorAll('form[data-request-id]').forEach(applyQuestionStep);

  // Start non-blocking countdown timers
  for (const req of requests) {
    if (req.nonBlocking && req.timeoutMs > 0) {
      startNonBlockingCountdown(req.id, req.timeoutMs, req.createdAt);
    }
  }

  if (wasHidden) {
    requestAnimationFrame(() => focusFirstInStep(dom.pendingUserInputPanel.querySelector('form[data-request-id]')));
  }
}

function renderComposerQueue() {
  const pendingItems = state.queuedMessages || [];
  const serverQueue = state.activeSession?.queue || { steering: [], followUp: [] };
  const steeringItems = (serverQueue.steering || []).map((item, i) => ({
    kind: 'server-steer', id: `srv-steer-${i}`, mode: 'steer', text: extractQueueText(item), cancellable: false
  }));
  const followUpItems = (serverQueue.followUp || []).map((item, i) => ({
    kind: 'server-followup', id: `srv-followup-${i}`, mode: 'followUp', text: extractQueueText(item), cancellable: false
  }));
  const pending = pendingItems.map((item) => ({
    kind: 'pending', id: item.id, mode: item.mode, text: item.text, cancellable: true
  }));

  const all = [...pending, ...steeringItems, ...followUpItems];
  dom.composerQueue.classList.toggle('hidden', all.length === 0);

  if (!all.length) {
    dom.composerQueue.innerHTML = '';
    return;
  }

  const waitingOnAgent = Boolean(state.activeSessionId && (state.isStreaming || state.activeSession?.isStreaming));
  dom.composerQueue.innerHTML = all
    .map((item) => {
      const modeLabel = item.kind === 'pending'
        ? humanizeQueueMode(item.mode)
        : item.mode === 'steer' ? 'Steer · queued' : 'Follow-up · queued';
      const stateLabel = item.kind !== 'pending'
        ? 'In queue on server'
        : state.isPausingForQueue && item.id === pendingItems[0]?.id
          ? 'Interrupting agent…'
          : waitingOnAgent
            ? (item.mode === 'steer' ? 'Will interrupt agent' : 'Will send after current task')
            : 'Ready to send';
      return `
      <div class="queue-card queue-card-${item.kind}">
        <div class="queue-copy">
          <div class="queue-head">
            <span class="queue-mode queue-mode-${escapeHtml(item.mode)}">${escapeHtml(modeLabel)}</span>
            <span class="queue-state">${escapeHtml(stateLabel)}</span>
          </div>
          <p class="queue-text">${escapeHtml(item.text)}</p>
        </div>
        <div class="queue-actions">
          ${item.cancellable && waitingOnAgent
            ? `<button type="button" class="queue-mini-btn queue-steer-btn" data-queue-action="send-now" data-queue-id="${item.id}" title="Interrupt the agent and send now">Steer</button>`
            : ''}
          ${item.cancellable
            ? `<button type="button" class="queue-mini-btn queue-cancel-btn" data-queue-action="cancel" data-queue-id="${item.id}" title="Remove from queue">×</button>`
            : ''}
        </div>
      </div>
    `;
    })
    .join('');
}

// ─── question sub-renderers ───────────────────────────────────────────────────

function renderQuestionContext(q) {
  if (!q.context) return '';
  const isCode = q.contextType === 'code' || q.contextType === 'diff';
  const lang = q.contextType === 'diff' ? 'diff' : (q.contextLanguage || '');
  const body = isCode
    ? `<pre class="question-context-pre"><code class="${lang ? `language-${escapeHtml(lang)}` : ''}">${escapeHtml(q.context)}</code></pre>`
    : `<div class="question-context-md">${markdownToHtml(q.context)}</div>`;
  return `<details class="question-context"><summary class="question-context-toggle">Show context</summary>${body}</details>`;
}

function renderConfidenceBadge(q) {
  if (!q.agentConfidence) return '';
  const label = { low: 'Low confidence', medium: 'Medium confidence', high: 'High confidence' }[q.agentConfidence] ?? '';
  return `<span class="confidence-badge confidence-${escapeHtml(q.agentConfidence)}">${label}</span>`;
}

function renderAnswerHistoryChip(q) {
  const h = getAnswerHistory(q.id);
  if (!h) return '';
  return `<button type="button" class="history-chip" data-history-qid="${escapeHtml(q.id)}" title="Click to restore">Last: ${escapeHtml(h.label)}</button>`;
}

function renderOptionMeta(opt) {
  const chips = [];
  if (opt.consequence) chips.push(`<span class="option-chip option-chip-consequence">${escapeHtml(opt.consequence)}</span>`);
  if (opt.risk) chips.push(`<span class="option-chip option-chip-risk option-chip-risk-${escapeHtml(opt.risk)}">${escapeHtml(opt.risk)}</span>`);
  return chips.length ? `<span class="option-chips">${chips.join('')}</span>` : '';
}

function renderOption(opt, index, inputType, qid, preChecked) {
  const isRec = opt.recommendedByAgent;
  return `
    <label class="question-option${preChecked ? ' is-checked' : ''}${isRec ? ' is-recommended' : ''}"
           tabindex="0" data-option-idx="${index}">
      <input type="${inputType}" name="${escapeHtml(qid)}" value="${escapeHtml(opt.label)}"
             ${preChecked ? 'checked' : ''} tabindex="-1">
      <kbd class="option-key">${index + 1}</kbd>
      <span class="option-copy">
        <span class="option-label-row">
          <strong>${escapeHtml(opt.label)}</strong>
          ${isRec ? `<span class="rec-badge">Suggested</span>` : ''}
        </span>
        ${opt.description ? `<span class="option-desc">${escapeHtml(opt.description)}</span>` : ''}
        ${opt.recommendationReason ? `<span class="option-rec-reason">${escapeHtml(opt.recommendationReason)}</span>` : ''}
        ${renderOptionMeta(opt)}
      </span>
      <button type="button" class="explain-btn" aria-label="Explain this option"
              data-explain-qid="${escapeHtml(qid)}"
              data-explain-label="${escapeHtml(opt.label)}"
              data-explain-desc="${escapeHtml(opt.description || '')}"
              data-explain-consequence="${escapeHtml(opt.consequence || '')}">?</button>
    </label>
    <div class="explain-panel hidden" data-explain-panel="${escapeHtml(qid)}-${index}"></div>`;
}

function renderSingleOrMultiQuestion(q) {
  const inputType = q.type === 'multi' ? 'checkbox' : 'radio';
  const rec = q.options.findIndex((o) => o.recommendedByAgent);
  return `<div class="question-options">
    ${q.options.map((opt, i) => {
      const preChecked = inputType === 'radio' && (rec >= 0 ? i === rec : i === 0);
      return renderOption(opt, i, inputType, q.id, preChecked);
    }).join('')}
  </div>`;
}

function renderConfirmQuestion(q) {
  return `
    <div class="confirm-buttons">
      <button type="button" class="confirm-btn confirm-no" data-confirm-value="no" data-question-id="${escapeHtml(q.id)}">No</button>
      <button type="button" class="confirm-btn confirm-yes" data-confirm-value="yes" data-question-id="${escapeHtml(q.id)}">Yes</button>
    </div>
    <input type="hidden" name="${escapeHtml(q.id)}" value="">`;
}

function renderFreeformQuestion(q) {
  const constraints = [];
  if (q.minLength > 0) constraints.push(`min ${q.minLength} chars`);
  if (q.maxLength > 0) constraints.push(`max ${q.maxLength} chars`);
  if (q.validationType) constraints.push(q.validationType);
  return `
    <textarea class="question-freeform" name="${escapeHtml(q.id)}" rows="3"
      placeholder="${escapeHtml(q.placeholder || 'Type your answer…')}"
      ${q.minLength > 0 ? `minlength="${q.minLength}"` : ''}
      ${q.maxLength > 0 ? `maxlength="${q.maxLength}"` : ''}
      data-validation-type="${escapeHtml(q.validationType || '')}"
      data-validation-pattern="${escapeHtml(q.validationPattern || '')}"
      data-validation-error="${escapeHtml(q.validationError || '')}"></textarea>
    ${constraints.length ? `<span class="freeform-constraints">${constraints.join(' · ')}</span>` : ''}
    <div class="freeform-error hidden" data-freeform-error="${escapeHtml(q.id)}"></div>`;
}

function renderSliderQuestion(q) {
  const min = q.sliderMin ?? 0, max = q.sliderMax ?? 10;
  const step = q.sliderStep ?? 1, def = q.sliderDefault ?? Math.round((min + max) / 2);
  const unit = q.sliderUnit || '';
  return `
    <div class="slider-wrapper">
      <div class="slider-value-display">
        <span class="slider-current" data-slider-display="${escapeHtml(q.id)}">${def}</span>${unit ? `<span class="slider-unit">${escapeHtml(unit)}</span>` : ''}
      </div>
      <input type="range" class="question-slider" name="${escapeHtml(q.id)}"
             min="${min}" max="${max}" step="${step}" value="${def}"
             data-slider-id="${escapeHtml(q.id)}">
      <div class="slider-track-labels">
        <span>${min}${unit}</span><span>${max}${unit}</span>
      </div>
    </div>`;
}

function renderRankedQuestion(q) {
  const initialOrder = JSON.stringify(q.options.map((o) => o.label));
  return `
    <div class="ranked-list" data-question-id="${escapeHtml(q.id)}" data-ranked-id="${escapeHtml(q.id)}">
      ${q.options.map((opt, i) => `
        <div class="ranked-item" draggable="true" data-value="${escapeHtml(opt.label)}">
          <span class="ranked-handle" aria-hidden="true">⠿</span>
          <span class="ranked-rank">${i + 1}</span>
          <span class="ranked-content">
            <strong>${escapeHtml(opt.label)}</strong>
            ${opt.description ? `<span>${escapeHtml(opt.description)}</span>` : ''}
          </span>
        </div>`).join('')}
    </div>
    <input type="hidden" name="${escapeHtml(q.id)}" value="${escapeHtml(initialOrder)}">`;
}

function renderSelectWithCustomQuestion(q) {
  const rec = q.options.findIndex((o) => o.recommendedByAgent);
  return `
    <div class="question-options">
      ${q.options.map((opt, i) => {
        const preChecked = rec >= 0 ? i === rec : i === 0;
        return renderOption(opt, i, 'radio', q.id, preChecked);
      }).join('')}
      <label class="question-option question-option-other" tabindex="0">
        <input type="radio" name="${escapeHtml(q.id)}" value="__other__" tabindex="-1">
        <kbd class="option-key">O</kbd>
        <span class="option-copy"><span class="option-label-row"><strong>Other…</strong></span></span>
      </label>
    </div>
    <textarea class="question-freeform question-custom-input hidden"
              name="${escapeHtml(q.id)}__custom" rows="2"
              placeholder="${escapeHtml(q.placeholder || 'Describe your answer…')}"></textarea>`;
}

// ─── main dispatcher ──────────────────────────────────────────────────────────

function renderQuestion(q) {
  const legend = escapeHtml(q.header || humanizeToken(q.id || 'Question'));
  const prompt = escapeHtml(q.question || 'Choose an option.');
  const type = q.type || (q.freeform ? 'freeform' : q.multiSelect ? 'multi' : 'single');

  let body;
  switch (type) {
    case 'confirm':           body = renderConfirmQuestion(q); break;
    case 'freeform':          body = renderFreeformQuestion(q); break;
    case 'slider':            body = renderSliderQuestion(q); break;
    case 'ranked':            body = renderRankedQuestion(q); break;
    case 'select-with-custom': body = renderSelectWithCustomQuestion(q); break;
    case 'multi':
    case 'single':
    default:                  body = renderSingleOrMultiQuestion(q); break;
  }

  return `
    <fieldset class="question-group">
      <div class="question-group-header">
        <legend>${legend}</legend>
        ${renderConfidenceBadge(q)}
        ${renderAnswerHistoryChip(q)}
      </div>
      ${renderQuestionContext(q)}
      <p class="question-prompt">${prompt}</p>
      ${body}
    </fieldset>`;
}

function renderInspector() {
  renderStats();
  renderComposerQueue();
  renderToolsModal();
  renderToolsBadge();
  renderSkillsBadge();
}

function renderStats() {
  const stats = state.transcriptStats || {};
  const turns = state.transcript.filter((message) => inferMessageRole(message) === 'user').length;
  const derivedTokens = (stats.inputTokens ?? stats.promptTokens ?? 0) + (stats.outputTokens ?? stats.completionTokens ?? 0);
  const tokens = stats.totalTokens ?? stats.tokens ?? (derivedTokens || null);
  const cost = stats.cost ?? stats.costUsd ?? stats.totalCost ?? stats.totalCostUsd ?? null;

  if (dom.statTokens) dom.statTokens.textContent = tokens != null ? formatNumber(tokens) : '--';
  if (dom.statCost) dom.statCost.textContent = cost != null ? formatCurrency(cost) : '--';
  if (dom.statTurns) dom.statTurns.textContent = turns ? formatNumber(turns) : '0';

  const ctxWindow = resolveContextWindow(state.preferredModelKey || activeModelKey());
  const pct = tokens != null && ctxWindow ? Math.min(100, Math.max(0, (tokens / ctxWindow) * 100)) : 0;
  const pctLabel = tokens != null ? `${pct < 1 && pct > 0 ? pct.toFixed(1) : Math.round(pct)}%` : '0%';

  if (dom.statsChipPct) dom.statsChipPct.textContent = pctLabel;
  if (dom.statsChipTokens) dom.statsChipTokens.textContent = tokens != null ? `${formatNumber(tokens)} tok` : '-- tok';
  if (dom.statsChipFill) dom.statsChipFill.style.width = `${pct}%`;
  if (dom.statsPopoverFill) dom.statsPopoverFill.style.width = `${pct}%`;
  if (dom.statsCtxTokens) dom.statsCtxTokens.textContent = tokens != null ? formatNumber(tokens) : '--';
  if (dom.statsCtxWindow) dom.statsCtxWindow.textContent = ctxWindow ? `of ${formatContextSize(ctxWindow)}` : 'of --';

  if (dom.statsChip) {
    dom.statsChip.classList.toggle('warn', pct >= 75 && pct < 90);
    dom.statsChip.classList.toggle('hot', pct >= 90);
  }

  renderContextWarning(pct, tokens, ctxWindow);
}

function resolveContextWindow(modelKey) {
  if (!modelKey) return DEFAULT_CONTEXT_WINDOW;
  for (const entry of CONTEXT_WINDOWS) {
    if (entry.match.test(modelKey)) return entry.size;
  }
  return DEFAULT_CONTEXT_WINDOW;
}

function formatContextSize(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

function getDisabledToolsKey() {
  return `cowork.disabledTools.${state.activeSessionId || 'draft'}`;
}

function getDisabledTools() {
  return new Set(loadJson(getDisabledToolsKey(), []));
}

function setDisabledTools(set) {
  localStorage.setItem(getDisabledToolsKey(), JSON.stringify([...set]));
}

function renderToolsModal() {
  if (!dom.toolsModalList) return;
  const tools = state.commands.tools || [];
  const activeTools = new Set(state.commands.activeTools || []);
  const disabled = getDisabledTools();

  const toolsHtml = tools.length
    ? tools
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((tool) => {
          const isDisabled = disabled.has(tool.name);
          const isActive = activeTools.has(tool.name);
          return `
            <label class="tool-toggle-row${isDisabled ? ' off' : ''}">
              <div class="tool-toggle-body">
                <div class="tool-toggle-head">
                  <strong>${escapeHtml(tool.name)}</strong>
                  ${isActive ? '<span class="tool-toggle-dot" title="Used in this chat"></span>' : ''}
                </div>
                ${tool.description ? `<span class="tool-toggle-desc">${escapeHtml(tool.description)}</span>` : ''}
              </div>
              <button type="button" class="toggle-switch${isDisabled ? '' : ' on'}" data-tool-name="${escapeHtml(tool.name)}" aria-pressed="${!isDisabled}">
                <span class="toggle-thumb"></span>
              </button>
            </label>
          `;
        })
        .join('')
    : '<div class="empty-block compact"><p>No tool metadata yet.</p></div>';

  const trustStore = getToolTrustStore();
  const trustEntries = Object.entries(trustStore);
  const trustHtml = trustEntries.length
    ? `<div class="tool-trust-section">
        <h4 style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;margin:12px 0 6px;color:var(--ink-faint);">Manage trust</h4>
        ${trustEntries.map(([toolName, level]) => `
          <div class="tool-toggle-row" style="padding:8px 0;">
            <div class="tool-toggle-body">
              <strong>${escapeHtml(toolName)}</strong>
              <span class="tool-toggle-desc">Trust level: ${escapeHtml(level)}</span>
            </div>
            <button type="button" class="secondary-btn compact" data-revoke-tool="${escapeHtml(toolName)}">Revoke</button>
          </div>
        `).join('')}
      </div>`
    : '';

  dom.toolsModalList.innerHTML = toolsHtml + trustHtml;
}

function renderToolsBadge() {
  if (!dom.toolsOffCount) return;
  const tools = state.commands.tools || [];
  const disabled = getDisabledTools();
  const enabledCount = tools.length - disabled.size;
  dom.toolsOffCount.textContent = String(enabledCount);
  dom.toolsOffCount.classList.toggle('hidden', enabledCount === 0);
  if (dom.toolsBtn) {
    dom.toolsBtn.classList.toggle('has-off', enabledCount > 0);
  }
}

function toggleTool(name) {
  const disabled = getDisabledTools();
  if (disabled.has(name)) disabled.delete(name);
  else disabled.add(name);
  setDisabledTools(disabled);
  renderToolsModal();
  renderToolsBadge();
}

function openToolsModal() {
  if (!dom.toolsModal) return;
  renderToolsModal();
  dom.toolsModal.classList.remove('hidden');
}

function closeToolsModal() {
  if (!dom.toolsModal) return;
  dom.toolsModal.classList.add('hidden');
}

// ─── skills modal ─────────────────────────────────────────────────────────────

const DISABLED_SKILLS_KEY = 'cowork.disabledSkills';

function getDisabledSkills() {
  return new Set(loadJson(DISABLED_SKILLS_KEY, []));
}

function setDisabledSkills(set) {
  localStorage.setItem(DISABLED_SKILLS_KEY, JSON.stringify([...set]));
}

function renderSkillsModal() {
  if (!dom.skillsModalList) return;
  const disabled = getDisabledSkills();
  const html = state.skills.length
    ? state.skills
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((skill) => {
          const isOff = disabled.has(skill.slug);
          return `
            <label class="tool-toggle-row${isOff ? ' off' : ''}">
              <div class="tool-toggle-body">
                <div class="tool-toggle-head">
                  <strong>${escapeHtml(skill.name)}</strong>
                </div>
                ${skill.description ? `<span class="tool-toggle-desc">${escapeHtml(skill.description)}</span>` : ''}
              </div>
              <button type="button" class="toggle-switch${isOff ? '' : ' on'}" data-skill-slug="${escapeHtml(skill.slug)}" aria-pressed="${!isOff}">
                <span class="toggle-thumb"></span>
              </button>
            </label>`;
        })
        .join('')
    : '<p style="color:var(--ink-soft);font-size:13px;padding:8px 0;">No skills found in <code>.claude/skills/</code>.</p>';
  dom.skillsModalList.innerHTML = html;
}

function renderSkillsBadge() {
  if (!dom.skillsOffCount) return;
  const offCount = getDisabledSkills().size;
  dom.skillsOffCount.textContent = String(offCount);
  dom.skillsOffCount.classList.toggle('hidden', offCount === 0);
  if (dom.skillsBtn) {
    dom.skillsBtn.classList.toggle('has-off', offCount > 0);
  }
}

function toggleSkill(slug) {
  const disabled = getDisabledSkills();
  if (disabled.has(slug)) disabled.delete(slug);
  else disabled.add(slug);
  setDisabledSkills(disabled);
  renderSkillsModal();
  renderSkillsBadge();
}

function openSkillsModal() {
  if (!dom.skillsModal) return;
  renderSkillsModal();
  dom.skillsModal.classList.remove('hidden');
}

function closeSkillsModal() {
  if (!dom.skillsModal) return;
  dom.skillsModal.classList.add('hidden');
}

function renderSlashCommandHint() {
  const text = dom.composerInput.value.trim();
  if (!text.startsWith('/')) {
    dom.slashCommandHint.classList.add('hidden');
    dom.slashCommandHint.innerHTML = '';
    return;
  }

  if (text.startsWith('/remote') || text === '/local') {
    const remotes = state.remotes.slice(0, 3);
    dom.slashCommandHint.classList.remove('hidden');
    dom.slashCommandHint.innerHTML = `
      <div class="slash-title">Remote switcher</div>
      <p>Use <code>/remote http://host:3001</code> to switch environments, or <code>/local</code> to return home.</p>
      ${
        remotes.length
          ? `<div class="slash-examples">${remotes.map((remote) => `<span>${escapeHtml(remote.label)}: ${escapeHtml(stripProtocol(remote.url))}</span>`).join('')}</div>`
          : '<div class="slash-examples"><span>No saved remotes yet.</span></div>'
      }
    `;
    return;
  }

  dom.slashCommandHint.classList.remove('hidden');
  dom.slashCommandHint.innerHTML = `
    <div class="slash-title">Available commands</div>
    <p><code>/remote</code> switches environments. <code>/local</code> returns to the default local backend.</p>
  `;
}

function updateSendState() {
  const hasText = dom.composerInput.value.trim().length > 0;
  const isStreaming = state.isStreaming || state.activeSession?.isStreaming;
  // Allow queueing while isSending if we already have an active session to queue into.
  const canQueue = isStreaming || (state.isSending && Boolean(state.activeSessionId));

  dom.sendBtn.disabled = !hasText || state.isPausingForQueue || (state.isSending && !canQueue);

  if (state.isPausingForQueue) {
    dom.sendBtn.textContent = 'Pausing...';
  } else if (canQueue) {
    dom.sendBtn.textContent = 'Queue';
  } else if (state.isSending) {
    dom.sendBtn.textContent = 'Sending...';
  } else {
    dom.sendBtn.textContent = 'Send';
  }
}

function openProjectModal() {
  dom.projectModal.classList.remove('hidden');
  dom.projectTitleInput.focus();
}

function closeProjectModal() {
  dom.projectModal.classList.add('hidden');
  dom.projectForm.reset();
}

function autoResizeComposer() {
  dom.composerInput.style.height = '0px';
  const height = Math.min(dom.composerInput.scrollHeight, 240);
  dom.composerInput.style.height = `${height}px`;
}

function buildModelOptions(selectedKey) {
  if (!state.models.length) {
    return '<option value="">No models available</option>';
  }

  const groups = state.groupedModels || groupModelsByProvider(state.models);
  const keys = new Set();
  const html = Object.entries(groups)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([provider, models]) => {
      const options = models
        .map((model) => {
          const key = joinModelKey(model.provider, model.id);
          keys.add(key);
          return `
            <option value="${escapeHtml(key)}"${model.available ? '' : ' disabled'}>
              ${escapeHtml(model.label || model.id)}${model.available ? '' : ' (unavailable)'}
            </option>
          `;
        })
        .join('');
      return `<optgroup label="${escapeHtml(humanizeToken(provider))}">${options}</optgroup>`;
    })
    .join('');

  if (selectedKey && !keys.has(selectedKey)) {
    return `<option value="${escapeHtml(selectedKey)}">${escapeHtml(selectedKey)}</option>${html}`;
  }

  return html;
}

function buildRemoteOptions() {
  const localLabel = state.health?.environment?.label || 'Local';
  return [
    { url: state.defaultServerUrl, label: localLabel },
    ...state.remotes.filter((remote) => remote.url !== state.defaultServerUrl)
  ];
}

function visibleProjects() {
  return state.workspaces.filter((workspace) => workspace.id !== state.standaloneWorkspaceId);
}

function sessionsForWorkspace(workspaceId) {
  return sortSessions(state.sessions.filter((session) => session.workspaceId === workspaceId));
}

function currentWorkspace() {
  if (state.activeSession?.workspaceId) {
    return findWorkspace(state.activeSession.workspaceId) || findWorkspace(state.draftWorkspaceId);
  }
  return findWorkspace(state.draftWorkspaceId) || findWorkspace(state.standaloneWorkspaceId);
}

function findWorkspace(workspaceId) {
  return state.workspaces.find((workspace) => workspace.id === workspaceId) || null;
}

function findSession(sessionId) {
  return state.sessions.find((session) => session.sessionId === sessionId) || null;
}

function workspaceName(workspaceId) {
  return findWorkspace(workspaceId)?.title || 'Standalone';
}

function upsertSession(snapshot) {
  const next = state.sessions.filter((session) => session.sessionId !== snapshot.sessionId);
  next.push(snapshot);
  state.sessions = sortSessions(next);
}

function sortSessions(sessions) {
  return [...sessions].sort((left, right) => {
    return new Date(right.updatedAt || 0) - new Date(left.updatedAt || 0);
  });
}

function firstVisibleWorkspaceId() {
  return state.standaloneWorkspaceId || state.workspaces[0]?.id || null;
}

function activeModelKey() {
  if (!state.activeSession?.model) {
    return '';
  }
  return joinModelKey(state.activeSession.model.provider, state.activeSession.model.id);
}


function firstAvailableModelKey() {
  const first = state.models.find((model) => model.available) || state.models[0];
  return first ? joinModelKey(first.provider, first.id) : '';
}

function joinModelKey(provider, id) {
  if (!provider || !id) {
    return '';
  }
  return `${provider}/${id}`;
}

function splitModelKey(key) {
  const [provider, ...rest] = String(key || '').split('/');
  const id = rest.join('/');
  if (!provider || !id) {
    return null;
  }
  return { provider, id };
}

function parseRemoteArgs(args) {
  const tokens = args.split(/\s+/).filter(Boolean);
  if (!tokens.length) {
    return null;
  }

  if (tokens.length === 1) {
    return {
      label: deriveRemoteLabel(tokens[0]),
      url: tokens[0]
    };
  }

  return {
    label: tokens.slice(0, -1).join(' '),
    url: tokens[tokens.length - 1]
  };
}

function titleFromPrompt(prompt) {
  const title = prompt
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 56);
  return title || 'New chat';
}

function inferMessageRole(message) {
  const value = String(message?.role || message?.author || message?.type || '').toLowerCase();
  if (value.includes('user')) {
    return 'user';
  }
  if (value.includes('system')) {
    return 'system';
  }
  return 'assistant';
}

function normalizeMessageBlocks(message) {
  const content = message?.content;
  if (typeof content === 'string') {
    return [{ kind: 'markdown', value: content }];
  }

  if (!Array.isArray(content)) {
    return [{ kind: 'markdown', value: String(content ?? '') }];
  }

  return content.flatMap((block) => normalizeBlock(block));
}

function normalizeBlock(block) {
  if (!block) {
    return [];
  }

  if (typeof block === 'string') {
    return [{ kind: 'markdown', value: block }];
  }

  if (typeof block.text === 'string' && (block.type === 'text' || !block.type)) {
    return [{ kind: 'markdown', value: block.text }];
  }

  if (typeof block.thinking === 'string') {
    return [{ kind: 'thinking', value: block.thinking }];
  }

  if (block.type === 'thinking' && typeof block.text === 'string') {
    return [{ kind: 'thinking', value: block.text }];
  }

  if (block.type === 'toolCall' || block.type === 'tool_call' || block.name || block.toolName) {
    const args = block.arguments || block.input || null;
    return [{
      kind: 'tool',
      id: block.id || null,
      name: block.name || block.toolName || 'Tool call',
      args,
      preview: args ? truncate(stringifyForDisplay(args), 480) : null
    }];
  }

  if (block.type === 'image' && typeof block.url === 'string') {
    return [{ kind: 'image', src: block.url, alt: block.alt || 'Image attachment' }];
  }

  return [{
    kind: 'json',
    value: stringifyForDisplay(block)
  }];
}

function extractQueueText(value) {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value?.text === 'string') {
    return value.text;
  }
  return stringifyForDisplay(value);
}

// SECURITY: DOMPurify sanitization options — forbid executable tags/attrs.
const DOMPURIFY_CONFIG = {
  FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input'],
  FORBID_ATTR: ['onerror', 'onload', 'onmouseover', 'onclick', 'onfocus', 'onblur',
                'onchange', 'onsubmit', 'onkeydown', 'onkeyup', 'onkeypress',
                'onmouseenter', 'onmouseleave', 'onmousedown', 'onmouseup',
                'onpointerdown', 'onpointerup'],
  ALLOW_DATA_ATTR: false
};

function markdownToHtml(text, plain) {
  if (plain) {
    return `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`;
  }

  if (window.marked?.parse) {
    const raw = window.marked.parse(text, { breaks: true, gfm: true });
    // Sanitize to prevent XSS from LLM-generated HTML in markdown output.
    if (window.DOMPurify?.sanitize) {
      return window.DOMPurify.sanitize(raw, DOMPURIFY_CONFIG);
    }
    return raw;
  }

  return `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`;
}

function formatStatus(session) {
  if (!session) {
    return 'Draft';
  }
  if (session.isStreaming || session.status === 'running') {
    return 'Running';
  }
  if (session.status === 'compacting') {
    return 'Compacting';
  }
  return humanizeToken(session.status || 'idle');
}

function formatStatusClass(session) {
  if (!session) {
    return 'draft';
  }
  if (session.isStreaming || session.status === 'running') {
    return 'running';
  }
  return String(session.status || 'idle').toLowerCase();
}

function formatRelativeTime(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    return 'just now';
  }

  const deltaMs = Date.now() - date.getTime();
  const seconds = Math.max(1, Math.round(deltaMs / 1000));
  const minutes = Math.round(seconds / 60);
  const hours = Math.round(minutes / 60);
  const days = Math.round(hours / 24);

  if (seconds < 60) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;

  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
}

function formatCurrency(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) {
    return '--';
  }

  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: amount < 0.01 ? 4 : 2,
    maximumFractionDigits: amount < 0.01 ? 4 : 2
  }).format(amount);
}

function formatNumber(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? new Intl.NumberFormat().format(amount)
    : '--';
}

function showToast(message, tone = 'neutral') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${tone}`;
  toast.textContent = message;
  dom.toastRegion.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('fade-out');
    setTimeout(() => toast.remove(), 240);
  }, 2800);
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function groupModelsByProvider(models) {
  return models.reduce((accumulator, model) => {
    const key = model.provider || 'other';
    (accumulator[key] ||= []).push(model);
    return accumulator;
  }, {});
}

function standaloneWorkspaceStorageKey() {
  return `cowork.standaloneWorkspace.${encodeURIComponent(window.pi.getServerUrl())}`;
}

function deriveRemoteLabel(url) {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'localhost' ? 'Localhost' : parsed.hostname;
  } catch {
    return stripProtocol(url);
  }
}

function stripProtocol(url) {
  return String(url || '').replace(/^https?:\/\//i, '');
}

function shortPath(path) {
  const parts = String(path || '').split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/');
}

function humanizeToken(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function humanizeQueueMode(value) {
  return value === 'followUp' ? 'Follow-up' : 'Steer';
}

function truncate(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

function stringifyForDisplay(value) {
  if (typeof value === 'string') {
    return value;
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function delay(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

// ─────────────────────────────────────────────────────────────────
// Productivity layer: ⌘K palette, hotkeys panel, suggestions,
// fork / copy / markdown export. Kept at the bottom so the original
// chat surface stays easy to scan.
// ─────────────────────────────────────────────────────────────────

function initProductivityLayer() {
  const fuzzyReady = Boolean(window.CoworkFuzzy && window.CoworkPalette);
  const shortcutsReady = Boolean(window.CoworkShortcuts && window.CoworkShortcutsPanel);
  if (!fuzzyReady || !shortcutsReady) {
    console.warn('[productivity] core helpers missing; skipping palette wiring.');
    return;
  }

  const shortcuts = window.CoworkShortcuts.createRegistry();
  productivity.shortcuts = shortcuts;

  const palette = window.CoworkPalette.createPalette({
    providers: [buildPaletteCommands]
  });
  productivity.palette = palette;

  const shortcutsPanel = window.CoworkShortcutsPanel.createShortcutsPanel({ registry: shortcuts });
  productivity.shortcutsPanel = shortcutsPanel;

  if (window.CoworkArtifactsPanel) {
    productivity.artifactsPanel = window.CoworkArtifactsPanel.createArtifactsPanel();
  }

  if (window.CoworkMinimap && dom.messagesContainer) {
    productivity.minimap = window.CoworkMinimap.createMinimap({
      container: dom.messagesContainer,
      getTranscript: () => state.transcript,
      onJump: (index) => scrollToMessage(index)
    });
  }

  registerShortcuts(shortcuts);

  document.addEventListener('keydown', (event) => {
    if (shouldIgnoreShortcut(event)) return;
    shortcuts.handleKeydown(event);
  }, true);

  // Delegated handlers for per-message actions and suggestion chips.
  dom.messagesContainer.addEventListener('click', (event) => {
    const actionEl = event.target.closest('[data-message-action]');
    if (!actionEl) return;
    event.preventDefault();
    const action = actionEl.dataset.messageAction;
    const index = Number(actionEl.dataset.messageIndex);
    if (!Number.isInteger(index)) return;
    if (action === 'copy') {
      void copyMessage(index);
    } else if (action === 'fork') {
      void forkFromMessage(index);
    } else if (action === 'edit') {
      beginEditMessage(index);
    } else if (action === 'artifact') {
      openArtifactsForMessage(index);
    } else if (action === 'pin') {
      if (isMessagePinned(index)) {
        unpinMessage(index);
      } else {
        pinMessage(index);
      }
      renderMessages();
    }
  });

  dom.suggestionsRow.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-suggestion]');
    if (!chip) return;
    const text = chip.dataset.suggestion || '';
    insertComposerText(text);
  });
}

function shouldIgnoreShortcut(event) {
  const target = event.target;
  if (!target) return false;
  if (target.isContentEditable) return false; // we want palette still to fire inside title editing — handled by when().
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    // Allow palette-opening shortcuts from anywhere: they're handled by a `when` guard on each entry.
    return false;
  }
  return false;
}

function registerShortcuts(shortcuts) {
  shortcuts.register('open-palette', {
    label: 'Open command palette',
    binding: 'mod+k',
    group: 'Navigation',
    handler: () => productivity.palette?.open()
  });

  shortcuts.register('open-shortcuts', {
    label: 'Show keyboard shortcuts',
    binding: 'mod+/',
    group: 'Navigation',
    when: (event) => !event.target.closest('.palette-overlay, .shortcuts-overlay'),
    handler: () => productivity.shortcutsPanel?.toggle()
  });

  shortcuts.register('new-chat', {
    label: 'New chat',
    binding: 'mod+shift+o',
    group: 'Chats',
    when: (event) => !event.target.closest('textarea, input'),
    handler: () => startDraft(state.standaloneWorkspaceId)
  });

  shortcuts.register('toggle-sidebar', {
    label: 'Toggle sidebar',
    binding: 'mod+b',
    group: 'Layout',
    hidden: true, // already handled natively; listed in palette only
    handler: () => toggleSidebar()
  });

  shortcuts.register('export-markdown', {
    label: 'Export conversation as Markdown',
    binding: 'mod+shift+e',
    group: 'Chats',
    when: () => Boolean(state.activeSessionId && state.transcript?.length),
    handler: () => exportCurrentTranscript()
  });

  shortcuts.register('fork-last-assistant', {
    label: 'Fork from last assistant reply',
    binding: 'mod+shift+f',
    group: 'Chats',
    when: () => Boolean(state.activeSessionId && lastAssistantIndex() != null),
    handler: () => {
      const idx = lastAssistantIndex();
      if (idx != null) void forkFromMessage(idx);
    }
  });

  shortcuts.register('toggle-artifacts', {
    label: 'Toggle artifacts pane',
    binding: 'mod+shift+a',
    group: 'Chats',
    when: () => Boolean(productivity.artifactsPanel),
    handler: () => {
      if (!productivity.artifacts.length) {
        showToast('No artifacts in this chat yet.', 'error');
        return;
      }
      productivity.artifactsPanel.toggle();
    }
  });

  shortcuts.register('rename-session', {
    label: 'Rename chat',
    binding: 'mod+shift+r',
    group: 'Chats',
    when: () => Boolean(state.activeSessionId),
    handler: () => beginEditSessionTitle()
  });

  shortcuts.register('regenerate-title', {
    label: 'Regenerate chat title',
    binding: 'mod+shift+t',
    group: 'Chats',
    when: () => Boolean(state.activeSessionId),
    handler: () => void regenerateTitle({ force: true })
  });

  shortcuts.register('focus-composer', {
    label: 'Focus message composer',
    binding: 'mod+l',
    group: 'Navigation',
    handler: () => dom.composerInput.focus()
  });

  shortcuts.register('search-chats', {
    label: 'Search chats',
    binding: 'mod+shift+k',
    group: 'Navigation',
    handler: () => dom.chatSearchInput.focus()
  });

  shortcuts.register('close-overlay', {
    label: 'Close overlay',
    binding: 'escape',
    group: 'Navigation',
    hidden: true,
    when: () => productivity.palette?.isVisible() || productivity.shortcutsPanel?.isVisible(),
    handler: () => {
      productivity.palette?.close();
      productivity.shortcutsPanel?.close();
    }
  });
}

function buildPaletteCommands() {
  const hasSession = Boolean(state.activeSessionId);
  const hasTranscript = hasSession && (state.transcript?.length || 0) > 0;
  const lastIdx = lastAssistantIndex();

  const commands = [
    {
      id: 'new-chat',
      label: 'New chat',
      hint: 'Start a fresh conversation',
      group: 'Chats',
      shortcut: bindingFor('new-chat'),
      run: () => startDraft(state.standaloneWorkspaceId)
    },
    {
      id: 'new-project-chat',
      label: state.draftWorkspaceId && state.draftWorkspaceId !== state.standaloneWorkspaceId
        ? `New chat in ${workspaceName(state.draftWorkspaceId)}`
        : 'New chat in current project',
      hint: 'Start a fresh chat in the active project',
      group: 'Chats',
      disabled: !state.draftWorkspaceId || state.draftWorkspaceId === state.standaloneWorkspaceId,
      run: () => startDraft(state.draftWorkspaceId)
    },
    {
      id: 'rename-session',
      label: 'Rename chat',
      hint: 'Edit the title inline',
      group: 'Chats',
      shortcut: bindingFor('rename-session'),
      disabled: !hasSession,
      run: () => beginEditSessionTitle()
    },
    {
      id: 'regenerate-title',
      label: 'Regenerate chat title',
      hint: 'Ask the model for a fresh title',
      group: 'Chats',
      shortcut: bindingFor('regenerate-title'),
      disabled: !hasTranscript,
      run: () => void regenerateTitle({ force: true })
    },
    {
      id: 'fork-chat',
      label: 'Fork from last assistant reply',
      hint: 'New chat with the same history up to the last answer',
      group: 'Chats',
      shortcut: bindingFor('fork-last-assistant'),
      disabled: lastIdx == null,
      run: () => { if (lastIdx != null) void forkFromMessage(lastIdx); }
    },
    {
      id: 'open-artifact',
      label: 'Open latest artifact',
      hint: 'HTML / SVG / Mermaid preview pane',
      group: 'Chats',
      shortcut: bindingFor('toggle-artifacts'),
      disabled: !productivity.artifacts.length,
      run: () => openLatestArtifact()
    },
    {
      id: 'toggle-artifacts',
      label: productivity.artifactsPanel?.isVisible() ? 'Close artifacts pane' : 'Toggle artifacts pane',
      hint: 'Show or hide the side-by-side preview',
      group: 'Chats',
      disabled: !productivity.artifacts.length,
      run: () => productivity.artifactsPanel?.toggle()
    },
    {
      id: 'export-markdown',
      label: 'Export as Markdown',
      hint: 'Save the transcript to a .md file',
      group: 'Chats',
      shortcut: bindingFor('export-markdown'),
      disabled: !hasTranscript,
      run: () => exportCurrentTranscript()
    },
    {
      id: 'copy-markdown',
      label: 'Copy transcript as Markdown',
      hint: 'Puts the formatted conversation on the clipboard',
      group: 'Chats',
      disabled: !hasTranscript,
      run: () => void copyCurrentTranscript()
    },
    {
      id: 'refresh-suggestions',
      label: 'Refresh suggested follow-ups',
      hint: 'Re-ask the model for three next-step prompts',
      group: 'Chats',
      disabled: !hasTranscript,
      run: () => void refreshSuggestions()
    },
    {
      id: 'clear-suggestions',
      label: 'Clear suggested follow-ups',
      hint: 'Hide the suggestion chips for this chat',
      group: 'Chats',
      disabled: !productivity.lastRenderedSuggestions.length,
      run: () => void clearSuggestionsForActive()
    },
    {
      id: 'compact-session',
      label: 'Compact current chat',
      hint: 'Summarise the transcript to free up context',
      group: 'Chats',
      disabled: !hasTranscript,
      run: () => void compactActiveSession()
    },
    {
      id: 'archive-session',
      label: 'Archive current chat',
      hint: 'Remove from the sidebar list',
      group: 'Chats',
      disabled: !hasSession,
      run: () => {
        if (state.activeSessionId) void archiveSession(state.activeSessionId);
      }
    },
    {
      id: 'toggle-sidebar',
      label: 'Toggle sidebar',
      hint: 'Collapse or expand the chat rail',
      group: 'Layout',
      shortcut: bindingFor('toggle-sidebar'),
      run: () => toggleSidebar()
    },
    {
      id: 'open-settings',
      label: 'Open settings',
      hint: 'Appearance, environment, and more',
      group: 'Layout',
      run: () => openSettings()
    },
    {
      id: 'toggle-auto-title',
      label: `${state.settings.autoTitleEnabled ? 'Disable' : 'Enable'} auto-titles`,
      hint: 'Haiku-tier model names new chats automatically',
      group: 'Assistance',
      run: () => void toggleAssistanceSetting('autoTitleEnabled')
    },
    {
      id: 'toggle-auto-suggestions',
      label: `${state.settings.autoSuggestionsEnabled ? 'Disable' : 'Enable'} suggested follow-ups`,
      hint: 'Click-to-insert chips after each assistant reply',
      group: 'Assistance',
      run: () => void toggleAssistanceSetting('autoSuggestionsEnabled')
    },
    {
      id: 'open-tools',
      label: 'Open tool controls',
      hint: 'Enable or disable tools this chat can call',
      group: 'Tools',
      disabled: !hasSession,
      run: () => openToolsModal()
    },
    {
      id: 'open-skills',
      label: 'Open skill controls',
      hint: 'Enable or disable skills Claude can use',
      group: 'Tools',
      run: () => openSkillsModal()
    },
    {
      id: 'focus-composer',
      label: 'Focus message composer',
      shortcut: bindingFor('focus-composer'),
      group: 'Navigation',
      run: () => dom.composerInput.focus()
    },
    {
      id: 'focus-search',
      label: 'Search chats',
      shortcut: bindingFor('search-chats'),
      group: 'Navigation',
      run: () => dom.chatSearchInput.focus()
    },
    {
      id: 'show-shortcuts',
      label: 'Show keyboard shortcuts',
      shortcut: bindingFor('open-shortcuts'),
      group: 'Navigation',
      run: () => productivity.shortcutsPanel?.open()
    }
  ];

  // Theme switchers — dynamic based on registered themes.
  for (const theme of THEMES) {
    commands.push({
      id: `theme-${theme.id}`,
      label: `Theme: ${theme.name}`,
      hint: theme.tagline,
      group: 'Theme',
      run: () => applyTheme(theme.id)
    });
  }

  // Recent sessions — top 8 for quick switching.
  const recentSessions = sortSessions(state.sessions).slice(0, 8);
  for (const session of recentSessions) {
    commands.push({
      id: `open-${session.sessionId}`,
      label: `Open: ${session.title || 'Untitled chat'}`,
      hint: workspaceName(session.workspaceId),
      group: 'Switch chat',
      disabled: session.sessionId === state.activeSessionId,
      keywords: session.title,
      run: () => void openSession(session.sessionId)
    });
  }

  return commands;
}

function bindingFor(id) {
  if (!productivity.shortcuts) return '';
  const entry = productivity.shortcuts.get(id);
  if (!entry?.binding) return '';
  return productivity.shortcuts.display(entry.binding);
}

function renderSuggestions() {
  const row = dom.suggestionsRow;
  if (!row) return;

  const suggestions = state.activeSession?.suggestions || [];
  productivity.lastRenderedSuggestions = suggestions;

  if (!state.activeSessionId || !suggestions.length || state.activeSession?.isStreaming) {
    row.classList.add('hidden');
    row.innerHTML = '';
    return;
  }

  row.classList.remove('hidden');
  row.innerHTML = suggestions
    .map((suggestion) => `
      <button class="suggestion-chip" type="button" role="listitem" data-suggestion="${escapeHtml(suggestion)}">
        <span class="suggestion-text">${escapeHtml(suggestion)}</span>
      </button>
    `)
    .join('') + `
      <button class="suggestion-chip suggestion-chip-dismiss" type="button" title="Hide suggestions" aria-label="Hide suggestions" data-suggestion-dismiss>✕</button>
    `;

  const dismiss = row.querySelector('[data-suggestion-dismiss]');
  if (dismiss) {
    dismiss.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void clearSuggestionsForActive();
    }, { once: true });
  }
}

function insertComposerText(text) {
  if (!text) return;
  const existing = dom.composerInput.value.trim();
  dom.composerInput.value = existing ? `${existing}\n\n${text}` : text;
  dom.composerInput.dispatchEvent(new Event('input'));
  dom.composerInput.focus();
}

function lastAssistantIndex() {
  const transcript = state.transcript || [];
  for (let i = transcript.length - 1; i >= 0; i -= 1) {
    if (inferMessageRole(transcript[i]) === 'assistant') return i;
  }
  return null;
}

async function copyMessage(index) {
  const message = state.transcript?.[index];
  if (!message) return;
  const md = window.CoworkMarkdown;
  const text = md ? md.extractText(message) : '';
  const payload = text || stringifyForDisplay(message.content);
  try {
    await navigator.clipboard.writeText(payload);
    showToast('Message copied to clipboard.');
  } catch (err) {
    showToast(err.message || 'Unable to copy.', 'error');
  }
}

async function forkFromMessage(index) {
  if (!state.activeSessionId) return;
  const transcript = state.transcript || [];
  if (index < 0 || index >= transcript.length) return;

  try {
    const entries = await window.pi.listSessionEntries(state.activeSessionId);
    const messageEntries = entries?.entries || [];
    const target = messageEntries[index];
    if (!target) {
      showToast('Could not match the selected message to an entry.', 'error');
      return;
    }
    const baseTitle = state.activeSession?.title || 'chat';
    const snapshot = await window.pi.forkSession(state.activeSessionId, {
      messageIndex: target.index,
      title: `Fork of ${baseTitle}`
    });
    upsertSession(snapshot);
    await openSession(snapshot.sessionId);
    showToast('Forked conversation.');
  } catch (err) {
    showToast(err.message || 'Unable to fork this chat.', 'error');
  }
}

function currentTranscriptMarkdown({ includeThinking = false, includeTools = true } = {}) {
  const md = window.CoworkMarkdown;
  if (!md) throw new Error('Markdown helper not loaded.');
  const workspace = currentWorkspace();
  return md.transcriptToMarkdown(state.transcript || [], {
    title: state.activeSession?.title || 'Conversation',
    workspaceTitle: workspace?.title,
    model: state.activeSession?.model ? `${state.activeSession.model.provider}/${state.activeSession.model.id}` : undefined,
    generatedAt: new Date().toISOString(),
    includeThinking,
    includeTools
  });
}

function exportCurrentTranscript() {
  if (!state.activeSessionId || !(state.transcript?.length)) {
    showToast('There is nothing to export yet.', 'error');
    return;
  }
  try {
    const md = window.CoworkMarkdown;
    const body = currentTranscriptMarkdown();
    const slug = md.slugForFilename(state.activeSession?.title || 'conversation');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `${slug}-${stamp}.md`;

    const blob = new Blob([body], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);

    showToast(`Exported ${filename}.`);
  } catch (err) {
    showToast(err.message || 'Unable to export.', 'error');
  }
}

async function copyCurrentTranscript() {
  if (!state.activeSessionId || !(state.transcript?.length)) {
    showToast('There is nothing to copy yet.', 'error');
    return;
  }
  try {
    const body = currentTranscriptMarkdown();
    await navigator.clipboard.writeText(body);
    showToast('Transcript copied as Markdown.');
  } catch (err) {
    showToast(err.message || 'Unable to copy.', 'error');
  }
}

async function regenerateTitle({ force = true } = {}) {
  if (!state.activeSessionId) return;
  try {
    const result = await window.pi.autoTitleSession(state.activeSessionId, force);
    if (result?.title && state.activeSession) {
      state.activeSession.title = result.title;
      upsertSession(state.activeSession);
      renderHeader();
      renderSidebar();
    }
    if (result?.changed === false) {
      showToast('Title already set.');
    } else {
      showToast('Title regenerated.');
    }
  } catch (err) {
    showToast(err.message || 'Could not regenerate the title.', 'error');
  }
}

async function refreshSuggestions() {
  if (!state.activeSessionId) return;
  try {
    const result = await window.pi.generateSuggestions(state.activeSessionId);
    if (state.activeSession) {
      state.activeSession.suggestions = result?.suggestions || [];
      renderSuggestions();
    }
    showToast(result?.suggestions?.length ? 'Suggestions refreshed.' : 'No suggestions available yet.');
  } catch (err) {
    showToast(err.message || 'Could not refresh suggestions.', 'error');
  }
}

async function clearSuggestionsForActive() {
  if (!state.activeSessionId) return;
  try {
    await window.pi.clearSuggestions(state.activeSessionId);
    if (state.activeSession) state.activeSession.suggestions = [];
    renderSuggestions();
  } catch (err) {
    showToast(err.message || 'Could not hide suggestions.', 'error');
  }
}

async function compactActiveSession() {
  if (!state.activeSessionId) return;
  try {
    await window.pi.compactSession(state.activeSessionId);
    await refreshActiveSession();
    showToast('Session compacted.');
  } catch (err) {
    showToast(err.message || 'Could not compact.', 'error');
  }
}

function scrollToMessage(index) {
  const target = dom.messagesContainer.querySelector(`[data-message-index="${index}"]`);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.add('message-flash');
  setTimeout(() => target.classList.remove('message-flash'), 900);
}

function refreshArtifacts() {
  const detector = window.CoworkArtifacts;
  if (!detector) return;
  const list = detector.collectFromTranscript(state.transcript || []);
  productivity.artifacts = list;
  const byMessage = new Map();
  for (const artifact of list) {
    const arr = byMessage.get(artifact.messageIndex) || [];
    arr.push(artifact);
    byMessage.set(artifact.messageIndex, arr);
  }
  productivity.artifactsByMessage = byMessage;
  productivity.artifactsPanel?.setArtifacts(list);
}

function refreshMinimap() {
  productivity.minimap?.render();
}

function openArtifactsForMessage(index) {
  const list = productivity.artifactsByMessage.get(index) || [];
  if (!list.length) {
    showToast('No artifact detected in that message.', 'error');
    return;
  }
  productivity.artifactsPanel?.openTo(list[0].id);
}

function openLatestArtifact() {
  if (!productivity.artifacts.length) {
    showToast('No artifacts in this chat yet.', 'error');
    return;
  }
  const latest = productivity.artifacts[productivity.artifacts.length - 1];
  productivity.artifactsPanel?.openTo(latest.id);
}

function beginEditMessage(index) {
  if (!state.activeSessionId) return;
  if (productivity.editingIndex != null) return;
  const article = dom.messagesContainer.querySelector(`[data-message-index="${index}"]`);
  if (!article) return;
  const message = state.transcript?.[index];
  if (!message) return;
  const role = inferMessageRole(message);
  if (role !== 'user') return;

  const planner = window.CoworkEditRegenerate;
  if (!planner) return;

  productivity.editingIndex = index;

  const body = article.querySelector('.message-body');
  const originalHtml = body ? body.innerHTML : '';
  const originalText = planner.extractText(message);

  body.innerHTML = `
    <form class="message-edit-form" data-role="edit-form">
      <textarea class="message-edit-input" data-role="edit-input" rows="3" spellcheck="false"></textarea>
      <div class="message-edit-actions">
        <span class="message-edit-hint">This forks the chat into a new thread with the edited message.</span>
        <button type="button" class="secondary-btn compact" data-role="edit-cancel">Cancel</button>
        <button type="submit" class="primary-btn compact">Save &amp; regenerate</button>
      </div>
    </form>
  `;

  const form = body.querySelector('[data-role="edit-form"]');
  const textarea = body.querySelector('[data-role="edit-input"]');
  const cancelBtn = body.querySelector('[data-role="edit-cancel"]');
  textarea.value = originalText;
  textarea.focus();
  textarea.selectionStart = textarea.selectionEnd = textarea.value.length;

  const finish = (restore) => {
    if (restore && body) body.innerHTML = originalHtml;
    productivity.editingIndex = null;
  };

  cancelBtn.addEventListener('click', (event) => {
    event.preventDefault();
    finish(true);
  });

  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      finish(true);
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const plan = planner.planEditRegenerate(state.transcript, index, textarea.value);
    if (!plan) {
      showToast('Nothing to regenerate from.', 'error');
      finish(true);
      return;
    }
    try {
      await executeEditRegenerate(plan);
      finish(false);
    } catch (err) {
      showToast(err.message || 'Could not regenerate.', 'error');
      finish(true);
    }
  });
}

// ─── attachment helpers ────────────────────────────────────────────────────────

function handleAttachmentFiles(files) {
  if (!files || !files.length) return;
  Array.from(files).forEach((file) => {
    const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const isText = !file.type.startsWith('image/');
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target.result;
      state.attachments.push({
        id,
        name: file.name,
        type: file.type,
        dataUrl,
        size: file.size,
        textContent: isText ? dataUrl.split(',')[1] ? atob(dataUrl.split(',')[1]) : null : null
      });
      renderAttachmentStrip();
    };
    if (isText) {
      reader.readAsDataURL(file);
    } else {
      reader.readAsDataURL(file);
    }
  });
}

function renderAttachmentStrip() {
  if (!dom.attachmentStrip) return;
  if (!state.attachments.length) {
    dom.attachmentStrip.classList.add('hidden');
    dom.attachmentStrip.innerHTML = '';
    return;
  }
  dom.attachmentStrip.classList.remove('hidden');
  dom.attachmentStrip.innerHTML = state.attachments.map((att) => {
    const nameDisplay = att.name.length > 18 ? att.name.slice(0, 15) + '…' : att.name;
    const thumb = att.type.startsWith('image/')
      ? `<img src="${escapeHtml(att.dataUrl)}" alt="">`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" width="16" height="16"><path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>`;
    return `<div class="attachment-chip" data-att-id="${escapeHtml(att.id)}">${thumb}<span class="attachment-chip-name">${escapeHtml(nameDisplay)}</span><button class="att-remove" data-att-id="${escapeHtml(att.id)}" type="button">×</button></div>`;
  }).join('');
}

// ─── tool trust helpers ────────────────────────────────────────────────────────

function getToolTrustStore() {
  return loadJson('cowork.toolTrust', {});
}

function setToolTrust(toolName, level) {
  if (level === 'session') {
    state.sessionTrustedTools = state.sessionTrustedTools || new Set();
    state.sessionTrustedTools.add(toolName);
  } else {
    const store = getToolTrustStore();
    store[toolName] = level;
    localStorage.setItem('cowork.toolTrust', JSON.stringify(store));
  }
}

function getToolTrustLevel(toolName) {
  if ((state.sessionTrustedTools || new Set()).has(toolName)) return 'session';
  return getToolTrustStore()[toolName] || null;
}

function clearSessionTrust() {
  state.sessionTrustedTools = new Set();
}

// ─── context warning ───────────────────────────────────────────────────────────

function renderContextWarning(pct, tokens, ctxWindow) {
  if (!dom.contextWarning) return;
  if (!state.activeSessionId || pct < 70) {
    dom.contextWarning.classList.add('hidden');
    dom.contextWarning.classList.remove('context-warning-hot');
    return;
  }
  dom.contextWarning.classList.remove('hidden');
  if (pct >= 90) {
    dom.contextWarning.classList.add('context-warning-hot');
    if (dom.contextWarningText) dom.contextWarningText.textContent = 'Context nearly full — compact now to continue';
  } else {
    dom.contextWarning.classList.remove('context-warning-hot');
    if (dom.contextWarningText) dom.contextWarningText.textContent = `Context is ${Math.round(pct)}% full`;
  }
}

// ─── in-conversation search ────────────────────────────────────────────────────

function openConversationSearch() {
  if (!dom.conversationSearchBar) return;
  dom.conversationSearchBar.classList.remove('hidden');
  state.conversationSearch.active = true;
  dom.conversationSearchInput?.focus();
}

function closeConversationSearch() {
  if (!dom.conversationSearchBar) return;
  dom.conversationSearchBar.classList.add('hidden');
  state.conversationSearch.active = false;
  state.conversationSearch.query = '';
  state.conversationSearch.matches = [];
  state.conversationSearch.currentIndex = 0;
  // Remove all highlights
  dom.messagesContainer?.querySelectorAll('mark.search-hl').forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    }
  });
  if (dom.conversationSearchCount) dom.conversationSearchCount.textContent = '';
  if (dom.conversationSearchInput) dom.conversationSearchInput.value = '';
}

function performConversationSearch(query) {
  state.conversationSearch.query = query;
  // Remove existing highlights
  dom.messagesContainer?.querySelectorAll('mark.search-hl').forEach((mark) => {
    const parent = mark.parentNode;
    if (parent) {
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    }
  });
  state.conversationSearch.matches = [];

  if (!query || !dom.messagesContainer) {
    if (dom.conversationSearchCount) dom.conversationSearchCount.textContent = '';
    return;
  }

  const lowerQuery = query.toLowerCase();
  const richTexts = dom.messagesContainer.querySelectorAll('.message-rich-text');
  const allMarks = [];

  richTexts.forEach((container) => {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    const textNodes = [];
    let node;
    while ((node = walker.nextNode())) textNodes.push(node);

    textNodes.forEach((textNode) => {
      const text = textNode.textContent;
      const lower = text.toLowerCase();
      let pos = 0;
      const fragments = [];
      let found = false;
      while (pos < text.length) {
        const idx = lower.indexOf(lowerQuery, pos);
        if (idx === -1) { fragments.push(document.createTextNode(text.slice(pos))); break; }
        found = true;
        if (idx > pos) fragments.push(document.createTextNode(text.slice(pos, idx)));
        const mark = document.createElement('mark');
        mark.className = 'search-hl';
        mark.textContent = text.slice(idx, idx + query.length);
        fragments.push(mark);
        allMarks.push(mark);
        pos = idx + query.length;
      }
      if (found && textNode.parentNode) {
        const frag = document.createDocumentFragment();
        fragments.forEach(f => frag.appendChild(f));
        textNode.parentNode.replaceChild(frag, textNode);
      }
    });
  });

  state.conversationSearch.matches = allMarks;
  state.conversationSearch.currentIndex = 0;

  if (allMarks.length) {
    highlightCurrentMatch();
    if (dom.conversationSearchCount) dom.conversationSearchCount.textContent = `1 of ${allMarks.length}`;
  } else {
    if (dom.conversationSearchCount) dom.conversationSearchCount.textContent = 'No results';
  }
}

function highlightCurrentMatch() {
  const { matches, currentIndex } = state.conversationSearch;
  matches.forEach(m => m.classList.remove('search-hl-active'));
  if (!matches.length) return;
  const current = matches[currentIndex];
  current.classList.add('search-hl-active');
  current.scrollIntoView({ block: 'center', behavior: 'smooth' });
  if (dom.conversationSearchCount) {
    dom.conversationSearchCount.textContent = `${currentIndex + 1} of ${matches.length}`;
  }
}

// ─── pinned messages helpers ───────────────────────────────────────────────────

function getPinnedKey() {
  return `cowork.pinned.${state.activeSessionId}`;
}

function loadPinnedMessages() {
  state.pinnedMessages = loadJson(getPinnedKey(), []);
}

function savePinnedMessages() {
  try { localStorage.setItem(getPinnedKey(), JSON.stringify(state.pinnedMessages)); } catch {}
}

function pinMessage(index) {
  if (!state.activeSessionId) return;
  const message = state.transcript?.[index];
  if (!message) return;
  const role = inferMessageRole(message);
  const md = window.CoworkMarkdown;
  const text = md ? md.extractText(message) : (typeof message.content === 'string' ? message.content : JSON.stringify(message.content));
  state.pinnedMessages.push({ sessionId: state.activeSessionId, index, text: String(text || ''), role });
  savePinnedMessages();
  renderPinnedZone();
}

function unpinMessage(index) {
  state.pinnedMessages = state.pinnedMessages.filter(p => p.index !== index);
  savePinnedMessages();
  renderPinnedZone();
}

function isMessagePinned(index) {
  return state.pinnedMessages.some(p => p.index === index);
}

function renderPinnedZone() {
  if (!dom.pinnedZone) return;
  if (!state.pinnedMessages.length) {
    dom.pinnedZone.classList.add('hidden');
    dom.pinnedZone.innerHTML = '';
    return;
  }
  dom.pinnedZone.classList.remove('hidden');
  dom.pinnedZone.innerHTML = state.pinnedMessages.map((pin) => {
    const textDisplay = pin.text.length > 100 ? pin.text.slice(0, 97) + '…' : pin.text;
    return `
      <div class="pinned-item" data-pinned-index="${pin.index}">
        <span class="pinned-item-label">${escapeHtml(pin.role)}</span>
        <span class="pinned-item-text">${escapeHtml(textDisplay)}</span>
        <button class="pinned-unpin" type="button" data-unpin-index="${pin.index}" title="Unpin">×</button>
      </div>
    `;
  }).join('');

  dom.pinnedZone.querySelectorAll('.pinned-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      const unpinBtn = e.target.closest('.pinned-unpin');
      if (unpinBtn) {
        const idx = Number(unpinBtn.dataset.unpinIndex);
        unpinMessage(idx);
        renderMessages();
        return;
      }
      const idx = Number(el.dataset.pinnedIndex);
      scrollToMessage(idx);
    });
  });
}

async function executeEditRegenerate(plan) {
  if (!state.activeSessionId) throw new Error('No active chat.');
  const sourceSessionId = state.activeSessionId;
  const baseTitle = state.activeSession?.title || 'chat';

  let targetSessionId;
  if (plan.forkAtIndex >= 0) {
    const entries = await window.pi.listSessionEntries(sourceSessionId);
    const messageEntries = entries?.entries || [];
    const target = messageEntries[plan.forkAtIndex];
    if (!target) throw new Error('Could not resolve fork point.');
    const snapshot = await window.pi.forkSession(sourceSessionId, {
      messageIndex: target.index,
      title: `Edit of ${baseTitle}`
    });
    upsertSession(snapshot);
    await openSession(snapshot.sessionId);
    targetSessionId = snapshot.sessionId;
  } else {
    const workspaceId = state.activeSession?.workspaceId || state.standaloneWorkspaceId;
    const modelRef = state.activeSession?.model
      ? { provider: state.activeSession.model.provider, id: state.activeSession.model.id }
      : splitModelKey(state.preferredModelKey || firstAvailableModelKey());
    const snapshot = await window.pi.createSession({
      workspaceId,
      title: `Edit of ${baseTitle}`,
      ...(modelRef ? { model: modelRef } : {})
    });
    upsertSession(snapshot);
    await openSession(snapshot.sessionId);
    targetSessionId = snapshot.sessionId;
  }

  const disallowedTools = [...getDisabledTools()];
  await window.pi.sendMessage(targetSessionId, {
    text: plan.newUserText,
    ...(disallowedTools.length ? { disallowedTools } : {})
  });
  await refreshActiveSession();
  showToast('Regenerating on a new branch…');
}

