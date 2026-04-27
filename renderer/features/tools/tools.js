// Tools modal + tool trust levels. Tool trust decides whether the approval
// panel auto-approves or auto-declines a pending approval.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { escapeHtml } from '../../lib/format.js';
import { loadJson, saveJson } from '../../lib/storage.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { ARTIFACTS_MODES, DEFAULT_ARTIFACTS_MODE } from '../../state/constants.js';

function getDisabledToolsKey() {
  return `cowork.disabledTools.${state.activeSessionId || 'draft'}`;
}

function currentArtifactsMode() {
  const raw = state.settings?.artifactsMode;
  return ARTIFACTS_MODES.includes(raw) ? raw : DEFAULT_ARTIFACTS_MODE;
}

function artifactsModeSectionHtml() {
  const mode = currentArtifactsMode();
  const options = [
    { id: 'off',     label: 'Off',     hint: 'Regular code fences only. The model is not prompted to emit <artifact> tags and no artifact context is injected.' },
    { id: 'markers', label: 'Markers', hint: 'Prompt the model to wrap substantial outputs in <artifact> tags. Current artifact state is injected into every turn so edits in the panel carry over.' }
  ];
  return `
    <section class="tools-artifacts-mode" aria-labelledby="artifactsModeHeading">
      <div class="tools-section-head">
        <h4 id="artifactsModeHeading">Artifacts mode</h4>
        <p class="tools-section-hint">Controls how the assistant produces reusable artifacts and how the panel stays in sync.</p>
      </div>
      <div class="tools-artifacts-mode-options" role="radiogroup" aria-label="Artifacts mode">
        ${options.map((opt) => `
          <button type="button"
            class="tools-artifacts-mode-option${opt.id === mode ? ' active' : ''}"
            role="radio"
            aria-checked="${opt.id === mode ? 'true' : 'false'}"
            data-artifacts-mode="${opt.id}">
            <span class="tools-artifacts-mode-label">${escapeHtml(opt.label)}</span>
            <span class="tools-artifacts-mode-hint">${escapeHtml(opt.hint)}</span>
          </button>
        `).join('')}
      </div>
    </section>
  `;
}

export async function setArtifactsMode(nextMode) {
  const normalized = ARTIFACTS_MODES.includes(nextMode) ? nextMode : DEFAULT_ARTIFACTS_MODE;
  if (normalized === currentArtifactsMode()) return;
  const previous = currentArtifactsMode();
  state.settings = { ...state.settings, artifactsMode: normalized };
  renderToolsModal();
  try {
    const result = await pi.updateSettings({ artifactsMode: normalized });
    if (result?.settings) state.settings = { ...state.settings, ...result.settings };
    renderToolsModal();
    showToast(normalized === 'markers' ? 'Artifacts: Markers enabled' : 'Artifacts: Off', 'neutral');
  } catch (err) {
    state.settings = { ...state.settings, artifactsMode: previous };
    renderToolsModal();
    showToast(err?.message || 'Could not update Artifacts mode.', 'error');
  }
}

export function getDisabledTools() {
  return new Set(loadJson(getDisabledToolsKey(), []));
}

export function setDisabledTools(set) {
  saveJson(getDisabledToolsKey(), [...set]);
}

export function renderToolsModal() {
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

  dom.toolsModalList.innerHTML = artifactsModeSectionHtml() + toolsHtml + trustHtml;
}

export function renderToolsBadge() {
  if (!dom.toolsOffCount) return;
  const tools = state.commands.tools || [];
  const disabled = getDisabledTools();
  const enabledCount = tools.length - disabled.size;
  dom.toolsOffCount.textContent = String(enabledCount);
  dom.toolsOffCount.classList.toggle('hidden', enabledCount === 0);
  if (dom.toolsBtn) dom.toolsBtn.classList.toggle('has-off', enabledCount > 0);
}

export function toggleTool(name) {
  const disabled = getDisabledTools();
  if (disabled.has(name)) disabled.delete(name);
  else disabled.add(name);
  setDisabledTools(disabled);
  renderToolsModal();
  renderToolsBadge();
}

export function openToolsModal() {
  if (!dom.toolsModal) return;
  renderToolsModal();
  dom.toolsModal.classList.remove('hidden');
}

export function closeToolsModal() {
  if (!dom.toolsModal) return;
  dom.toolsModal.classList.add('hidden');
}

// ─── Tool trust (persistence + session state) ────────────────────────────────

export function getToolTrustStore() {
  return loadJson('cowork.toolTrust', {});
}

export function setToolTrust(toolName, level) {
  if (level === 'session') {
    state.sessionTrustedTools = state.sessionTrustedTools || new Set();
    state.sessionTrustedTools.add(toolName);
  } else {
    const store = getToolTrustStore();
    store[toolName] = level;
    saveJson('cowork.toolTrust', store);
  }
}

export function getToolTrustLevel(toolName) {
  if ((state.sessionTrustedTools || new Set()).has(toolName)) return 'session';
  return getToolTrustStore()[toolName] || null;
}

export function clearSessionTrust() {
  state.sessionTrustedTools = new Set();
}
