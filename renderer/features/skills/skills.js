// Skills modal + badge. Skills are disabled client-side only; the next request
// reads the store and filters them out before dispatch.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { DISABLED_SKILLS_KEY } from '../../state/constants.js';
import { escapeHtml } from '../../lib/format.js';
import { loadJson, saveJson } from '../../lib/storage.js';

export function getDisabledSkills() {
  return new Set(loadJson(DISABLED_SKILLS_KEY, []));
}

export function setDisabledSkills(set) {
  saveJson(DISABLED_SKILLS_KEY, [...set]);
}

export function renderSkillsModal() {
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

export function renderSkillsBadge() {
  if (!dom.skillsOffCount) return;
  const offCount = getDisabledSkills().size;
  dom.skillsOffCount.textContent = String(offCount);
  dom.skillsOffCount.classList.toggle('hidden', offCount === 0);
  if (dom.skillsBtn) dom.skillsBtn.classList.toggle('has-off', offCount > 0);
}

export function toggleSkill(slug) {
  const disabled = getDisabledSkills();
  if (disabled.has(slug)) disabled.delete(slug);
  else disabled.add(slug);
  setDisabledSkills(disabled);
  renderSkillsModal();
  renderSkillsBadge();
}

export function openSkillsModal() {
  if (!dom.skillsModal) return;
  renderSkillsModal();
  dom.skillsModal.classList.remove('hidden');
}

export function closeSkillsModal() {
  if (!dom.skillsModal) return;
  dom.skillsModal.classList.add('hidden');
}
