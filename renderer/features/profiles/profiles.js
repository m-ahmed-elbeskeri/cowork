// Agent profiles overlay: list, select, create, edit, delete.
//
// Profiles bias new threads with extra system-prompt instructions and an
// optional thinking level. Selection is local (persisted in localStorage),
// while the catalogue itself lives on the server. The four built-in profiles
// (default, planner, reviewer, fast-fix) are read-only — the renderer hides
// the delete button on them and the server rejects DELETE requests for those
// ids on its own, so the UI guard is purely cosmetic.

import { state, render } from '../../state/store.js';
import { STORAGE_KEYS } from '../../state/constants.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { escapeHtml } from '../../lib/format.js';

const BUILTIN_PROFILE_IDS = new Set(['default', 'planner', 'reviewer', 'fast-fix']);

export function isBuiltinProfile(profileId) {
  return BUILTIN_PROFILE_IDS.has(String(profileId || ''));
}

// ─── overlay open/close ─────────────────────────────────────────────────────

export function openProfilesOverlay() {
  if (!dom.profilesOverlay) return;
  state.profilesOverlay.open = true;
  state.profilesOverlay.editingId = null;
  resetProfileForm();
  dom.profilesOverlay.classList.remove('hidden');
  renderProfilesOverlay();
  if (dom.profileNameInput) {
    dom.profileNameInput.focus();
  }
}

export function closeProfilesOverlay() {
  if (!dom.profilesOverlay) return;
  state.profilesOverlay.open = false;
  state.profilesOverlay.editingId = null;
  state.profilesOverlay.busy = false;
  dom.profilesOverlay.classList.add('hidden');
  resetProfileForm();
}

// ─── render ─────────────────────────────────────────────────────────────────

export function renderProfilesOverlay() {
  if (!dom.profilesOverlay) return;
  if (!state.profilesOverlay.open) return;
  renderProfilesGrid();
  renderProfileFormHeader();
}

function renderProfilesGrid() {
  if (!dom.profilesGrid) return;
  const profiles = state.agentProfiles || [];
  const selectedId = state.selectedAgentProfileId || 'default';
  const editingId = state.profilesOverlay.editingId;

  if (!profiles.length) {
    dom.profilesGrid.innerHTML = '<p class="profiles-empty">No profiles yet — create one below.</p>';
    return;
  }

  dom.profilesGrid.innerHTML = profiles
    .map((profile) => {
      const isActive = profile.id === selectedId;
      const isEditing = profile.id === editingId;
      const isBuiltin = isBuiltinProfile(profile.id);
      const description = profile.description
        ? escapeHtml(profile.description)
        : '<span class="profile-card-empty">No description</span>';
      const thinking = profile.thinkingLevel
        ? `<span class="profile-card-tag">${escapeHtml(profile.thinkingLevel)} thinking</span>`
        : '';
      const builtinBadge = isBuiltin
        ? '<span class="profile-card-tag profile-card-tag-muted">Built-in</span>'
        : '';
      const editBtn = `<button type="button" class="profile-card-btn" data-profile-action="edit" data-profile-id="${escapeHtml(profile.id)}" title="Edit profile">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <path d="M12 19l7-7 3 3-7 7-3-3z"/>
          <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18z"/>
        </svg>
        <span>Edit</span>
      </button>`;
      const deleteBtn = isBuiltin
        ? ''
        : `<button type="button" class="profile-card-btn profile-card-btn-danger" data-profile-action="delete" data-profile-id="${escapeHtml(profile.id)}" title="Delete profile">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <polyline points="3 6 5 6 21 6"/>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
              <path d="M10 11v6"/>
              <path d="M14 11v6"/>
              <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/>
            </svg>
            <span>Delete</span>
          </button>`;
      return `<article class="profile-card-row${isActive ? ' active' : ''}${isEditing ? ' editing' : ''}" data-profile-id="${escapeHtml(profile.id)}">
        <button type="button" class="profile-card-select" data-profile-action="select" data-profile-id="${escapeHtml(profile.id)}">
          <span class="profile-card-head">
            <strong>${escapeHtml(profile.name)}</strong>
            <span class="profile-card-tags">
              ${isActive ? '<span class="profile-card-tag profile-card-tag-active">Active</span>' : ''}
              ${thinking}
              ${builtinBadge}
            </span>
          </span>
          <span class="profile-card-desc">${description}</span>
        </button>
        <div class="profile-card-actions">
          ${editBtn}
          ${deleteBtn}
        </div>
      </article>`;
    })
    .join('');
}

function renderProfileFormHeader() {
  if (!dom.profileFormTitle) return;
  const editingId = state.profilesOverlay.editingId;
  const editing = editingId
    ? (state.agentProfiles || []).find((profile) => profile.id === editingId)
    : null;

  if (editing) {
    dom.profileFormTitle.textContent = `Edit ${editing.name}`;
  } else {
    dom.profileFormTitle.textContent = 'New profile';
  }

  if (dom.profileFormResetBtn) {
    dom.profileFormResetBtn.hidden = !editing;
  }

  if (dom.profileSubmitBtn) {
    dom.profileSubmitBtn.textContent = editing ? 'Save changes' : 'Create profile';
    dom.profileSubmitBtn.disabled = state.profilesOverlay.busy;
  }

  if (dom.profileDeleteBtn) {
    const canDelete = Boolean(editing) && !isBuiltinProfile(editingId);
    dom.profileDeleteBtn.hidden = !canDelete;
    dom.profileDeleteBtn.disabled = state.profilesOverlay.busy;
  }

  if (dom.profileNameInput) {
    dom.profileNameInput.disabled = Boolean(editing) && isBuiltinProfile(editingId);
  }
}

// ─── form helpers ───────────────────────────────────────────────────────────

function resetProfileForm() {
  if (dom.profileForm) dom.profileForm.reset();
  if (dom.profileIdInput) dom.profileIdInput.value = '';
  if (dom.profileNameInput) {
    dom.profileNameInput.value = '';
    dom.profileNameInput.disabled = false;
  }
  if (dom.profileDescriptionInput) dom.profileDescriptionInput.value = '';
  if (dom.profileThinkingSelect) dom.profileThinkingSelect.value = '';
  if (dom.profileSystemPromptInput) dom.profileSystemPromptInput.value = '';
  if (dom.profileFormResetBtn) dom.profileFormResetBtn.hidden = true;
  if (dom.profileDeleteBtn) dom.profileDeleteBtn.hidden = true;
  if (dom.profileFormTitle) dom.profileFormTitle.textContent = 'New profile';
  if (dom.profileSubmitBtn) {
    dom.profileSubmitBtn.textContent = 'Create profile';
    dom.profileSubmitBtn.disabled = false;
  }
}

function loadProfileIntoForm(profile) {
  if (!profile) return;
  if (dom.profileIdInput) dom.profileIdInput.value = profile.id || '';
  if (dom.profileNameInput) dom.profileNameInput.value = profile.name || '';
  if (dom.profileDescriptionInput) dom.profileDescriptionInput.value = profile.description || '';
  if (dom.profileThinkingSelect) dom.profileThinkingSelect.value = profile.thinkingLevel || '';
  if (dom.profileSystemPromptInput) dom.profileSystemPromptInput.value = profile.systemPrompt || '';
}

export function beginEditProfile(profileId) {
  const profile = (state.agentProfiles || []).find((item) => item.id === profileId);
  if (!profile) return;
  state.profilesOverlay.editingId = profile.id;
  loadProfileIntoForm(profile);
  renderProfileFormHeader();
  renderProfilesGrid();
  if (dom.profileNameInput) {
    dom.profileNameInput.focus();
    dom.profileNameInput.select();
  }
}

export function cancelEditProfile() {
  state.profilesOverlay.editingId = null;
  resetProfileForm();
  renderProfilesGrid();
}

// ─── actions ────────────────────────────────────────────────────────────────

export function selectProfile(profileId) {
  const id = String(profileId || '').trim() || 'default';
  if (!(state.agentProfiles || []).some((profile) => profile.id === id)) return;
  state.selectedAgentProfileId = id;
  localStorage.setItem(STORAGE_KEYS.selectedAgentProfile, id);
  renderProfilesGrid();
  render();
  showToast('Agent profile selected for new threads.');
}

export async function handleProfileFormSubmit(event) {
  event?.preventDefault?.();
  if (state.profilesOverlay.busy) return;

  const idValue = (dom.profileIdInput?.value || '').trim();
  const name = (dom.profileNameInput?.value || '').trim();
  const description = (dom.profileDescriptionInput?.value || '').trim();
  const thinkingLevel = dom.profileThinkingSelect?.value || '';
  const systemPrompt = dom.profileSystemPromptInput?.value || '';

  if (!name) {
    showToast('Give the profile a name first.', 'error');
    dom.profileNameInput?.focus();
    return;
  }

  state.profilesOverlay.busy = true;
  renderProfileFormHeader();

  try {
    const payload = {
      name,
      description,
      thinkingLevel,
      systemPrompt
    };
    if (idValue) payload.id = idValue;

    const saved = await pi.saveAgentProfile(payload);
    const refreshed = await pi.listAgentProfiles();
    state.agentProfiles = refreshed?.profiles || [];
    if (saved?.id) {
      state.selectedAgentProfileId = saved.id;
      localStorage.setItem(STORAGE_KEYS.selectedAgentProfile, saved.id);
    }
    state.profilesOverlay.editingId = null;
    resetProfileForm();
    renderProfilesOverlay();
    render();
    showToast(idValue ? 'Profile updated.' : 'Profile created.');
  } catch (err) {
    showToast(err.message || 'Could not save profile.', 'error');
  } finally {
    state.profilesOverlay.busy = false;
    renderProfileFormHeader();
  }
}

export async function handleProfileDelete() {
  const editingId = state.profilesOverlay.editingId;
  if (!editingId || isBuiltinProfile(editingId)) return;
  if (state.profilesOverlay.busy) return;

  const profile = (state.agentProfiles || []).find((item) => item.id === editingId);
  const profileLabel = profile?.name || 'this profile';
  if (!confirm(`Delete ${profileLabel}? This cannot be undone.`)) return;

  state.profilesOverlay.busy = true;
  renderProfileFormHeader();

  try {
    await pi.deleteAgentProfile(editingId);
    const refreshed = await pi.listAgentProfiles();
    state.agentProfiles = refreshed?.profiles || [];
    if (!state.agentProfiles.some((item) => item.id === state.selectedAgentProfileId)) {
      state.selectedAgentProfileId = state.agentProfiles[0]?.id || 'default';
      localStorage.setItem(STORAGE_KEYS.selectedAgentProfile, state.selectedAgentProfileId);
    }
    state.profilesOverlay.editingId = null;
    resetProfileForm();
    renderProfilesOverlay();
    render();
    showToast('Profile deleted.');
  } catch (err) {
    showToast(err.message || 'Could not delete profile.', 'error');
  } finally {
    state.profilesOverlay.busy = false;
    renderProfileFormHeader();
  }
}

// ─── delegated grid click handler ───────────────────────────────────────────

export function handleProfilesGridClick(event) {
  const button = event.target.closest('[data-profile-action]');
  if (!button) return;
  event.preventDefault();
  const action = button.dataset.profileAction;
  const profileId = button.dataset.profileId;
  if (!profileId) return;

  if (action === 'select') {
    selectProfile(profileId);
  } else if (action === 'edit') {
    beginEditProfile(profileId);
  } else if (action === 'delete') {
    if (isBuiltinProfile(profileId)) {
      showToast('Built-in profiles cannot be deleted.', 'error');
      return;
    }
    state.profilesOverlay.editingId = profileId;
    void handleProfileDelete();
  }
}
