// Composer typeahead: floating popup above the textarea that fires when the
// user types `@` (files) or `/` at the start of a line (commands).
//
// Lifecycle:
//   initTypeahead()  — bind listeners once from main.js
//   teardownTypeahead() — for tests only
//
// The pure state machine lives in renderer/lib/typeahead.js; this module is
// the DOM glue. When the user accepts a suggestion we splice it into the
// composer value and nudge the caret past it.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { currentWorkspace } from '../../state/helpers.js';
import { detectTrigger, applySelection } from '../../lib/typeahead.js';
import { rankItems, highlightHtml } from '../../lib/fuzzy.js';
import { isConsumerMode, CONSUMER_HIDDEN_COMMANDS } from '../../lib/consumer-mode.js';
import { autoResizeComposer, updateSendState, renderSlashCommandHint } from './composer.js';

let popup = null;
let state_ = {
  open: false,
  kind: null,       // 'file' | 'command'
  from: 0,
  to: 0,
  query: '',
  items: [],
  selected: 0
};

// File-tree cache keyed by workspaceId. Refreshed when the active workspace
// changes or when the cache is older than 15 s.
const fileCache = new Map();
const FILE_CACHE_TTL_MS = 15_000;
const MAX_SUGGESTIONS = 8;

// Built-in slash commands. Kept here so they render even when the server has
// no custom skills configured. Skills are appended at runtime from `state.skills`.
const BUILTIN_COMMANDS = [
  { cmd: '/compact',        description: 'Compact conversation history to free tokens' },
  { cmd: '/review',         description: 'Review this branch / pending PR' },
  { cmd: '/security-review',description: 'Security review of pending changes' },
  { cmd: '/init',           description: 'Generate a CLAUDE.md for this project' },
  { cmd: '/local',          description: 'Switch to the local backend' },
  { cmd: '/remote',         description: 'Switch to a remote backend (`/remote http://host:3001`)' }
];

export function initTypeahead() {
  if (popup) return popup;
  popup = document.createElement('div');
  popup.className = 'typeahead-popup hidden';
  popup.setAttribute('role', 'listbox');
  popup.setAttribute('aria-label', 'Typeahead suggestions');
  document.body.appendChild(popup);

  popup.addEventListener('mousedown', (event) => {
    // Keep focus in the textarea while clicking a suggestion.
    const item = event.target.closest('[data-ta-index]');
    if (!item) return;
    event.preventDefault();
    state_.selected = Number(item.dataset.taIndex);
    commitSelection();
  });

  if (!dom.composerInput) return popup;

  dom.composerInput.addEventListener('input', onComposerInput);
  dom.composerInput.addEventListener('keydown', onComposerKeydown, true);
  dom.composerInput.addEventListener('blur', () => {
    // Delay close so mousedown on a suggestion still commits.
    setTimeout(closePopup, 120);
  });
  dom.composerInput.addEventListener('click', onComposerInput);
  window.addEventListener('resize', positionPopup);
  return popup;
}

export function teardownTypeahead() {
  if (!popup) return;
  popup.remove();
  popup = null;
  state_ = { open: false, kind: null, from: 0, to: 0, query: '', items: [], selected: 0 };
}

function onComposerInput() {
  void updateSuggestions();
}

function onComposerKeydown(event) {
  if (!state_.open || !state_.items.length) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    closePopup();
    return;
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    state_.selected = (state_.selected + 1) % state_.items.length;
    renderPopup();
    return;
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault();
    state_.selected = (state_.selected - 1 + state_.items.length) % state_.items.length;
    renderPopup();
    return;
  }
  if (event.key === 'Enter' || event.key === 'Tab') {
    event.preventDefault();
    event.stopPropagation();
    commitSelection();
  }
}

async function updateSuggestions() {
  const value = dom.composerInput.value;
  const caret = dom.composerInput.selectionStart ?? value.length;

  const hit = detectTrigger(value, caret);
  if (!hit) {
    closePopup();
    return;
  }

  state_.kind = hit.kind;
  state_.from = hit.from;
  state_.to   = hit.to;
  state_.query = hit.query;

  if (hit.kind === 'file') {
    const files = await getWorkspaceFiles();
    state_.items = rankFiles(hit.query, files).slice(0, MAX_SUGGESTIONS);
  } else {
    const commands = buildCommandList();
    state_.items = rankCommands(hit.query, commands).slice(0, MAX_SUGGESTIONS);
  }

  if (!state_.items.length) {
    closePopup();
    return;
  }

  if (!state_.open) state_.open = true;
  if (state_.selected >= state_.items.length) state_.selected = 0;
  renderPopup();
}

function rankFiles(query, files) {
  if (!query) {
    // No query yet — show the first N most-recent-ish entries, prioritising
    // shallow paths so the user sees top-level files first.
    return [...files]
      .sort((a, b) => {
        const depthA = (a.path.match(/\//g) || []).length;
        const depthB = (b.path.match(/\//g) || []).length;
        if (depthA !== depthB) return depthA - depthB;
        return a.path.localeCompare(b.path);
      })
      .slice(0, MAX_SUGGESTIONS)
      .map((item) => ({ item, score: 0, indices: [] }));
  }
  return rankItems(query, files, (file) => file.path);
}

function rankCommands(query, commands) {
  if (!query) return commands.map((item) => ({ item, score: 0, indices: [] }));
  return rankItems(query, commands, (cmd) => `${cmd.cmd} ${cmd.description || ''}`);
}

function buildCommandList() {
  // Consumer mode hides the developer-only `/init`, `/review`, and
  // `/security-review` commands. Skills remain — they're the user-facing
  // extensibility surface and aren't tied to a coding workflow.
  const builtins = isConsumerMode()
    ? BUILTIN_COMMANDS.filter((entry) => !CONSUMER_HIDDEN_COMMANDS.has(entry.cmd))
    : BUILTIN_COMMANDS;
  const skillCmds = (state.skills || []).map((skill) => ({
    cmd: `/${skill.slug}`,
    description: skill.description || `Skill: ${skill.name || skill.slug}`,
    isSkill: true
  }));
  return [...builtins, ...skillCmds];
}

async function getWorkspaceFiles() {
  const ws = currentWorkspace();
  if (!ws) return [];
  const cached = fileCache.get(ws.id);
  if (cached && Date.now() - cached.at < FILE_CACHE_TTL_MS) return cached.files;
  try {
    const response = await pi.listWorkspaceTree(ws.id);
    const files = Array.isArray(response?.files) ? response.files : [];
    fileCache.set(ws.id, { at: Date.now(), files });
    return files;
  } catch {
    return cached?.files || [];
  }
}

export function invalidateTypeaheadFileCache(workspaceId) {
  if (workspaceId) fileCache.delete(workspaceId);
  else fileCache.clear();
}

function commitSelection() {
  const choice = state_.items[state_.selected];
  if (!choice) return;
  const value = dom.composerInput.value;
  let insertion = '';
  if (state_.kind === 'file') {
    insertion = `@${choice.item.path}`;
  } else {
    insertion = choice.item.cmd;
  }
  const { value: nextValue, caret } = applySelection(value, state_.from, state_.to, insertion);
  dom.composerInput.value = nextValue;
  dom.composerInput.setSelectionRange(caret, caret);
  dom.composerInput.dispatchEvent(new Event('input'));
  closePopup();
  autoResizeComposer();
  updateSendState();
  renderSlashCommandHint();
  dom.composerInput.focus();
}

function closePopup() {
  if (!popup) return;
  state_.open = false;
  state_.items = [];
  popup.classList.add('hidden');
}

function renderPopup() {
  if (!popup) return;
  popup.classList.remove('hidden');
  popup.innerHTML = state_.items
    .map((entry, index) => {
      const active = index === state_.selected ? ' active' : '';
      if (state_.kind === 'file') {
        const path = entry.item.path;
        const highlighted = highlightHtml(path, entry.indices || []);
        return `<div class="typeahead-item${active}" role="option" data-ta-index="${index}">
          <span class="typeahead-icon">📄</span>
          <span class="typeahead-label">${highlighted}</span>
        </div>`;
      }
      const text = `${entry.item.cmd}`;
      const highlighted = highlightHtml(text, entry.indices || []);
      return `<div class="typeahead-item${active}" role="option" data-ta-index="${index}">
          <span class="typeahead-icon">${entry.item.isSkill ? '✨' : '›'}</span>
          <span class="typeahead-label">${highlighted}</span>
          <span class="typeahead-desc">${escapeHtml(entry.item.description || '')}</span>
        </div>`;
    })
    .join('');
  positionPopup();
}

function positionPopup() {
  if (!popup || popup.classList.contains('hidden')) return;
  const rect = dom.composerInput.getBoundingClientRect();
  popup.style.left = `${rect.left}px`;
  popup.style.width = `${Math.max(260, rect.width)}px`;
  popup.style.bottom = `${window.innerHeight - rect.top + 6}px`;
  popup.style.top = 'auto';
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
