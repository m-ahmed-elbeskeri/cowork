// Settings overlay, themes, collapsible panels, sidebar toggle, project modal.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { STORAGE_KEYS, THEMES, DEFAULT_PROJECT_TYPES } from '../../state/constants.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { escapeHtml } from '../../lib/format.js';
import { loadJson, saveJson, remove as lsRemove } from '../../lib/storage.js';
import { findWorkspace } from '../../state/helpers.js';
import {
  buildProjectTypeChips,
  buildFeatureOverrideControls
} from '../../lib/project-modal-controls.js';
import { isConsumerMode, consumerDefaultProjectTypes } from '../../lib/consumer-mode.js';
import {
  renderBrowserSettings,
  refreshDetectedBrowser
} from './browser-settings.js';

// New-project default chip selection. Consumer mode picks `research` so a
// non-dev opening "Create project" doesn't see the (now hidden) Code chip
// implied as the active state. Edit-mode of an existing `code` workspace
// is also remapped — the chip row would otherwise look empty.
function defaultModalProjectTypes() {
  if (isConsumerMode()) return consumerDefaultProjectTypes();
  return [...DEFAULT_PROJECT_TYPES];
}

// When loading an existing workspace into the modal in consumer mode,
// strip the hidden `code` id (its chip is filtered out) and fall back to
// the consumer default if nothing visible is left. Saving the modal
// applies this remap, so legacy `code` workspaces transparently migrate
// to `research` the first time they're edited.
function modalProjectTypesForWorkspace(workspace) {
  const raw = (Array.isArray(workspace?.projectTypes) && workspace.projectTypes.length)
    ? [...workspace.projectTypes]
    : [...DEFAULT_PROJECT_TYPES];
  if (!isConsumerMode()) return raw;
  const filtered = raw.filter((id) => id !== 'code');
  return filtered.length ? filtered : consumerDefaultProjectTypes();
}

// ─── assistance toggles ──────────────────────────────────────────────────────

export function renderSettingsState() {
  dom.currentServerUrl.textContent = state.activeServerUrl || state.defaultServerUrl;
  renderAssistanceToggles();
}

export function renderAssistanceToggles() {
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

export async function toggleAssistanceSetting(key) {
  const next = !state.settings[key];
  const previous = state.settings[key];
  state.settings = { ...state.settings, [key]: next };
  renderAssistanceToggles();
  try {
    const result = await pi.updateSettings({ [key]: next });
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

export function humanSettingLabel(key) {
  if (key === 'autoTitleEnabled') return 'Auto-titles';
  if (key === 'autoSuggestionsEnabled') return 'Suggested follow-ups';
  return key;
}

// ─── themes ──────────────────────────────────────────────────────────────────

export function initializeTheme() {
  const savedTheme = localStorage.getItem(STORAGE_KEYS.theme) || 'runner';
  applyTheme(savedTheme, { persist: false });
  renderThemeGrid();
}

export function applyTheme(themeId, { persist = true } = {}) {
  const selectedTheme = THEMES.some((theme) => theme.id === themeId) ? themeId : 'runner';
  document.body.dataset.theme = selectedTheme;
  if (persist) localStorage.setItem(STORAGE_KEYS.theme, selectedTheme);
  renderThemeGrid();
}

export function renderThemeGrid() {
  const activeTheme = document.body.dataset.theme || 'runner';
  if (!dom.themeGrid) return;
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

// ─── layout (collapsible sidebar sections + sidebar rail toggle) ─────────────

export function initCollapsiblePanels() {
  const collapsed = loadJson(STORAGE_KEYS.collapsedPanels, []);
  for (const panelId of collapsed) {
    const panel = document.querySelector(`[data-panel-id="${panelId}"]`);
    if (panel) panel.classList.add('collapsed');
  }
}

export function initSidebarToggle() {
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

export function toggleSidebar() {
  const isCollapsed = document.body.dataset.sidebar === 'collapsed';
  if (isCollapsed) {
    delete document.body.dataset.sidebar;
    lsRemove(STORAGE_KEYS.sidebarCollapsed);
  } else {
    document.body.dataset.sidebar = 'collapsed';
    localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, '1');
  }
}

export function togglePanel(panelId) {
  const panel = document.querySelector(`[data-panel-id="${panelId}"]`);
  if (!panel) return;
  panel.classList.toggle('collapsed');
  const collapsed = Array.from(document.querySelectorAll('[data-panel-id].collapsed')).map((el) => el.dataset.panelId);
  saveJson(STORAGE_KEYS.collapsedPanels, collapsed);
}

// ─── settings overlay ────────────────────────────────────────────────────────

export function openSettings(tab) {
  dom.settingsOverlay.classList.remove('hidden');
  if (tab) switchSettingsTab(tab);
  // Browser tab pulls a fresh detection probe + restores the persisted
  // engine/mode every open. Cheap (one HTTP probe) and the alternative —
  // caching the install state — would lie when the user installs Chrome
  // mid-session.
  renderBrowserSettings();
}

export function closeSettings() {
  dom.settingsOverlay.classList.add('hidden');
}

export function switchSettingsTab(tabId) {
  const tabs = dom.settingsOverlay.querySelectorAll('.settings-tab');
  const panels = dom.settingsOverlay.querySelectorAll('.settings-tab-panel');
  tabs.forEach((btn) => {
    const active = btn.dataset.tab === tabId;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  panels.forEach((panel) => {
    const active = panel.id === `stab-${tabId}`;
    panel.classList.toggle('hidden', !active);
  });
  // Lazy probe: only hit /api/browser/installed when the user actually
  // looks at the Browser tab. Saves a fetch on every settings open for
  // users who never venture into browser config.
  if (tabId === 'browser') {
    void refreshDetectedBrowser();
  }
}

// ─── project modal ───────────────────────────────────────────────────────────

const FOLDER_PICK_PLACEHOLDER = 'Choose folder…';

// Modal state owned by this module. The submit handler in composer.js reads
// these via getProjectModalState() so it can route to addWorkspace (create)
// or updateWorkspace (edit) and forward the right { projectTypes, overrides
// } payload. Modal-mode also gates folder-picker visibility, the title text,
// and the submit-button copy.
let projectModalBusy = false;
let projectModalMode = 'create';   // 'create' | 'edit'
let editingWorkspaceId = null;
let pendingProjectTypes = defaultModalProjectTypes();
let pendingFeatureOverrides = {};
let originalFeatureOverrides = {};

// Snapshot for the composer submit handler. Returns a copy of the live
// in-modal state — callers must not mutate it.
export function getProjectModalState() {
  return {
    mode: projectModalMode,
    workspaceId: editingWorkspaceId,
    projectTypes: [...pendingProjectTypes],
    featureOverrides: { ...pendingFeatureOverrides },
    originalFeatureOverrides: { ...originalFeatureOverrides }
  };
}

// "Create project" entry point. The folder picker opens first; only after
// the user selects a folder do we show the modal (pre-filled) so they can
// confirm or rename the project. Cancelling the picker is a no-op — no
// half-open modal is left on screen.
export async function startCreateProjectFlow() {
  if (projectModalBusy) return;
  if (!window.pi?.pickFolder) {
    showToast('Folder picker is unavailable in this environment.', 'error');
    return;
  }

  projectModalBusy = true;
  try {
    const folder = await window.pi.pickFolder({ title: 'Select project folder' });
    if (!folder) return; // User cancelled — do nothing.
    openProjectModalWithFolder(folder);
  } catch (err) {
    showToast(err.message || 'Could not open the folder picker.', 'error');
  } finally {
    projectModalBusy = false;
  }
}

// Open the modal pre-filled with the picked folder, with the title input
// focused so the user lands directly on naming the project.
function openProjectModalWithFolder(folder) {
  resetProjectModalState();
  projectModalMode = 'create';
  editingWorkspaceId = null;
  pendingProjectTypes = defaultModalProjectTypes();
  pendingFeatureOverrides = {};
  originalFeatureOverrides = {};
  setProjectFolder(folder);
  // Suggest a name from the tail folder segment; the user can overwrite.
  const suggested = folder.split(/[\\/]/).filter(Boolean).pop() || '';
  if (dom.projectTitleInput) {
    dom.projectTitleInput.value = suggested;
  }
  applyProjectModalMode();
  renderProjectTypeChips();
  renderProjectFeatureOverrides();
  syncProjectSubmitState();
  dom.projectModal.classList.remove('hidden');
  // Select the suggested name so a single keystroke can replace it.
  if (dom.projectTitleInput) {
    dom.projectTitleInput.focus();
    dom.projectTitleInput.select();
  }
}

// Direct modal open — kept for the in-modal "Choose another folder" button
// and any caller that already has a folder in hand. Most code should use
// startCreateProjectFlow() so the picker fires first.
export function openProjectModal() {
  void startCreateProjectFlow();
}

// "Project settings" entry point — opens the modal in edit mode for an
// existing workspace. Folder picker hidden (path is fixed), name + types
// + overrides pre-populated from the workspace record. Reachable from the
// sidebar context menu's "Project settings…" entry.
export function openProjectEditModal(workspaceId) {
  const workspace = findWorkspace(workspaceId);
  if (!workspace) {
    showToast('Project not found.', 'error');
    return;
  }
  resetProjectModalState();
  projectModalMode = 'edit';
  editingWorkspaceId = workspaceId;
  pendingProjectTypes = modalProjectTypesForWorkspace(workspace);
  pendingFeatureOverrides = { ...(workspace.featureOverrides || {}) };
  originalFeatureOverrides = { ...(workspace.featureOverrides || {}) };

  // Edit mode: title and path are fixed inputs, not pickers.
  if (dom.projectTitleInput) dom.projectTitleInput.value = workspace.title || '';
  if (dom.projectPathInput) dom.projectPathInput.value = workspace.path || '';
  if (dom.projectFolderPickLabel) {
    dom.projectFolderPickLabel.textContent = workspace.path || FOLDER_PICK_PLACEHOLDER;
  }
  applyProjectModalMode();
  renderProjectTypeChips();
  renderProjectFeatureOverrides();
  syncProjectSubmitState();
  dom.projectModal.classList.remove('hidden');
  if (dom.projectTitleInput) {
    dom.projectTitleInput.focus();
    dom.projectTitleInput.select();
  }
}

export function closeProjectModal() {
  dom.projectModal.classList.add('hidden');
  resetProjectModalState();
}

// Restore the modal to its empty initial state. The hidden path input,
// the folder-picker label, and the submit button must all reflect "no
// folder selected" so we never leak a stale path into the next session.
export function resetProjectModalState() {
  if (dom.projectForm) dom.projectForm.reset();
  if (dom.projectPathInput) dom.projectPathInput.value = '';
  if (dom.projectFolderPickLabel) dom.projectFolderPickLabel.textContent = FOLDER_PICK_PLACEHOLDER;
  if (dom.projectFolderPickBtn) dom.projectFolderPickBtn.classList.remove('has-folder');
  projectModalMode = 'create';
  editingWorkspaceId = null;
  pendingProjectTypes = defaultModalProjectTypes();
  pendingFeatureOverrides = {};
  originalFeatureOverrides = {};
  applyProjectModalMode();
  renderProjectTypeChips();
  renderProjectFeatureOverrides();
  syncProjectSubmitState();
}

// Mode-dependent text and visibility tweaks. Called whenever the modal
// transitions between create and edit so labels stay in sync without
// each open-path duplicating the same imperative DOM writes.
function applyProjectModalMode() {
  const isEdit = projectModalMode === 'edit';
  const title = document.getElementById('projectModalTitle');
  if (title) title.textContent = isEdit ? 'Project settings' : 'Create project';
  if (dom.projectSubmitBtn) {
    dom.projectSubmitBtn.textContent = isEdit ? 'Save changes' : 'Create project';
  }
  // Folder picker is meaningless in edit mode — the path is bound to the
  // existing workspace record. Hide the field, leave the hidden input as
  // the existing path so the submit handler can still reference it.
  const folderField = document.getElementById('projectFolderField');
  if (folderField) folderField.classList.toggle('hidden', isEdit);

  const note = document.getElementById('projectModalNote');
  if (note) {
    if (isEdit) {
      note.textContent = 'Change the project name, type, or feature toggles. The folder is fixed.';
    } else if (isConsumerMode()) {
      // Consumer mode hides the git toolbar / worktree machinery, so the
      // worktree explainer would be misleading. Keep the create-modal
      // copy focused on what a non-dev actually picks: a folder where the
      // project's chats and files live.
      note.textContent = 'Each project is bound to a folder on disk where its chats and files are kept together.';
    } else {
      note.textContent = "Each project is bound to a folder on disk. If the folder is a git repo, we'll automatically run it on a fresh cowork/<slug> worktree branch so it stays isolated from your main checkout.";
    }
  }
}

function renderProjectTypeChips() {
  const host = document.getElementById('projectTypeChips');
  if (!host) return;
  host.innerHTML = buildProjectTypeChips({ selected: pendingProjectTypes });
}

function renderProjectFeatureOverrides() {
  const host = document.getElementById('projectFeaturesList');
  if (!host) return;
  host.innerHTML = buildFeatureOverrideControls({
    selectedTypes: pendingProjectTypes,
    overrides: pendingFeatureOverrides
  });
}

// Chip click toggles the type id in the pending list. We disallow clearing
// the last selected type — at least one is required for the modal to make
// sense (resolver would fall back to ['code'] silently, which is a worse
// UX than blocking the click and pulsing the chip).
function toggleProjectType(typeId) {
  const idx = pendingProjectTypes.indexOf(typeId);
  if (idx >= 0) {
    if (pendingProjectTypes.length === 1) {
      // Bounce: visual feedback only, do not deselect.
      const chip = document.querySelector(`[data-project-type="${typeId}"]`);
      if (chip) {
        chip.classList.remove('chip-bounce');
        // Force reflow so the animation re-fires on rapid clicks.
        // eslint-disable-next-line no-unused-expressions
        chip.offsetWidth;
        chip.classList.add('chip-bounce');
      }
      return;
    }
    pendingProjectTypes.splice(idx, 1);
  } else {
    pendingProjectTypes.push(typeId);
  }
  renderProjectTypeChips();
  renderProjectFeatureOverrides();
  syncProjectSubmitState();
}

// Tri-state segment click. 'auto' deletes the override, 'on'/'off' set it.
function setFeatureOverride(featureKey, state) {
  if (state === 'auto') {
    delete pendingFeatureOverrides[featureKey];
  } else if (state === 'on') {
    pendingFeatureOverrides[featureKey] = true;
  } else if (state === 'off') {
    pendingFeatureOverrides[featureKey] = false;
  } else {
    return;
  }
  renderProjectFeatureOverrides();
}

// Wire delegated click handlers for chips + override segments. Called once
// at boot from main.js so we never bind twice.
export function bindProjectModalControls() {
  if (!dom.projectModal) return;
  dom.projectModal.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-project-type]');
    if (chip) {
      event.preventDefault();
      const id = chip.getAttribute('data-project-type');
      if (id) toggleProjectType(id);
      return;
    }
    const segment = event.target.closest('[data-feature-override][data-feature-state]');
    if (segment) {
      event.preventDefault();
      const key = segment.getAttribute('data-feature-override');
      const state = segment.getAttribute('data-feature-state');
      if (key && state) setFeatureOverride(key, state);
    }
  });
}

// Re-pick handler used by the folder button inside the open modal — lets
// the user swap to a different folder without closing the modal. No-op in
// edit mode because the path is bound to the existing workspace.
export async function pickProjectFolder() {
  if (!dom.projectFolderPickBtn) return;
  if (projectModalMode === 'edit') return;
  if (!window.pi?.pickFolder) {
    showToast('Folder picker is unavailable in this environment.', 'error');
    return;
  }

  // Disable the button while the dialog is open to prevent double-clicks
  // from spawning multiple modal dialogs (Electron will queue them).
  dom.projectFolderPickBtn.disabled = true;
  try {
    const folder = await window.pi.pickFolder({ title: 'Select project folder' });
    if (!folder) return; // User cancelled — keep prior state.
    setProjectFolder(folder);
    if (!dom.projectTitleInput.value.trim()) {
      // Pre-fill the project name from the folder's tail segment as a hint.
      dom.projectTitleInput.value = folder.split(/[\\/]/).filter(Boolean).pop() || '';
    }
    dom.projectTitleInput.focus();
    syncProjectSubmitState();
  } catch (err) {
    showToast(err.message || 'Could not open the folder picker.', 'error');
  } finally {
    dom.projectFolderPickBtn.disabled = false;
  }
}

export function setProjectFolder(folder) {
  if (!dom.projectPathInput || !dom.projectFolderPickLabel || !dom.projectFolderPickBtn) return;
  dom.projectPathInput.value = folder || '';
  dom.projectFolderPickLabel.textContent = folder || FOLDER_PICK_PLACEHOLDER;
  dom.projectFolderPickBtn.classList.toggle('has-folder', Boolean(folder));
}

// Submit is enabled once the modal has the inputs it needs:
//   create mode: folder + name + ≥1 type
//   edit   mode: name + ≥1 type (path is fixed)
// At-least-one-type isn't strictly required (resolver tolerates empty), but
// shipping with zero chips selected would render an unmistakably broken
// UI — we block submit so the user is forced to pick.
export function syncProjectSubmitState() {
  if (!dom.projectSubmitBtn) return;
  const isEdit = projectModalMode === 'edit';
  const hasFolder = isEdit || !!(dom.projectPathInput?.value || '').trim();
  const hasName = !!(dom.projectTitleInput?.value || '').trim();
  const hasType = pendingProjectTypes.length > 0;
  dom.projectSubmitBtn.disabled = !(hasFolder && hasName && hasType);
}
