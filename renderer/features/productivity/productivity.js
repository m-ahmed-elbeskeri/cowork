// Command palette + keyboard shortcuts + suggestions + artifact/minimap wiring.
// Depends on the feature modules but doesn't own any of their state — it just
// registers shortcuts and assembles palette commands.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { escapeHtml } from '../../lib/format.js';
import { THEMES } from '../../state/constants.js';
import { sortSessions, workspaceName, activeWorkspace } from '../../state/helpers.js';
import { isFeatureEnabled } from '../../lib/project-types.js';

import { createPalette } from '../palette/palette.js';
import { createRegistry } from '../shortcuts/registry.js';
import { createShortcutsPanel } from '../shortcuts/panel.js';
import { createArtifactsPanel } from '../artifacts/panel.js';
import { collectFromTranscript } from '../artifacts/artifacts.js';
import { createMinimap } from '../minimap/minimap.js';

import { startDraft, openSession, archiveSession } from '../session/session.js';
import {
  toggleSidebar,
  openSettings,
  toggleAssistanceSetting,
  applyTheme
} from '../settings/settings.js';
import {
  beginEditSessionTitle,
  regenerateTitle,
  compactActiveSession
} from '../header/header.js';
import {
  exportCurrentTranscript,
  copyCurrentTranscript,
  insertComposerText,
  lastAssistantIndex,
  forkFromMessage,
  beginEditMessage,
  scrollToMessage,
  bindProductivityHooks,
  renderMessages,
  copyMessage
} from '../conversation/conversation.js';
import { openToolsModal } from '../tools/tools.js';
import { openSkillsModal } from '../skills/skills.js';
import { pinMessage, unpinMessage, isMessagePinned, onUnpin } from '../pinned/pinned.js';
import { buildWorkspaceActions } from '../actions/actions.js';
import { openWorkspaceReview } from '../workspace-review/workspace-review.js';

// Shared productivity state (not in store — UI-only).
const productivity = {
  shortcuts: null,
  palette: null,
  shortcutsPanel: null,
  artifactsPanel: null,
  minimap: null,
  artifacts: [],
  artifactsByMessage: new Map(),
  lastRenderedSuggestions: []
};

export function initProductivityLayer() {
  productivity.shortcuts = createRegistry();

  productivity.palette = createPalette({
    providers: [buildPaletteCommands]
  });

  productivity.shortcutsPanel = createShortcutsPanel({ registry: productivity.shortcuts });

  productivity.artifactsPanel = createArtifactsPanel({
    onReveal: (messageIndex) => scrollToMessage(messageIndex)
  });

  if (dom.messagesContainer) {
    productivity.minimap = createMinimap({
      container: dom.messagesContainer,
      getTranscript: () => state.transcript,
      onJump: (index) => scrollToMessage(index)
    });
  }

  bindProductivityHooks({
    getArtifacts: () => productivity.artifacts,
    getArtifactsByMessage: () => productivity.artifactsByMessage,
    refreshArtifacts,
    refreshMinimap
  });

  onUnpin(() => renderMessages());

  registerShortcuts(productivity.shortcuts);

  document.addEventListener('keydown', (event) => {
    if (shouldIgnoreShortcut(event)) return;
    productivity.shortcuts.handleKeydown(event);
  }, true);

  // Delegated handlers for per-message actions and suggestion chips.
  dom.messagesContainer.addEventListener('click', (event) => {
    // Inline artifact card → open panel to that artifact id.
    const card = event.target.closest('.artifact-card[data-artifact-id]');
    if (card) {
      event.preventDefault();
      const id = card.getAttribute('data-artifact-id');
      if (id) productivity.artifactsPanel?.openTo(id);
      return;
    }

    const actionEl = event.target.closest('[data-message-action]');
    if (!actionEl) return;
    event.preventDefault();
    const action = actionEl.dataset.messageAction;
    const index = Number(actionEl.dataset.messageIndex);
    if (!Number.isInteger(index)) return;
    if (action === 'copy') void copyMessage(index);
    else if (action === 'fork') void forkFromMessage(index);
    else if (action === 'edit') beginEditMessage(index);
    else if (action === 'artifact') openArtifactsForMessage(index);
    else if (action === 'pin') {
      if (isMessagePinned(index)) unpinMessage(index);
      else pinMessage(index);
      renderMessages();
    }
  });

  // Keyboard support for the inline artifact card (role="button").
  dom.messagesContainer.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('.artifact-card[data-artifact-id]');
    if (!card) return;
    event.preventDefault();
    const id = card.getAttribute('data-artifact-id');
    if (id) productivity.artifactsPanel?.openTo(id);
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
  if (target.isContentEditable) return false;
  const tag = String(target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return false;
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
    hidden: true,
    handler: () => toggleSidebar()
  });

  shortcuts.register('open-workspace-review', {
    label: 'Open workspace board',
    binding: 'mod+shift+b',
    group: 'Workspace',
    handler: () => openWorkspaceReview('kanban')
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

function bindingFor(id) {
  if (!productivity.shortcuts) return '';
  const entry = productivity.shortcuts.get(id);
  if (!entry?.binding) return '';
  return productivity.shortcuts.display(entry.binding);
}

function buildPaletteCommands() {
  const hasSession = Boolean(state.activeSessionId);
  const hasTranscript = hasSession && (state.transcript?.length || 0) > 0;
  const lastIdx = lastAssistantIndex();
  // Project-type gating: filter dev-only entries before they reach the
  // palette UI. Calling these once per command-build avoids repeating
  // the resolver lookup in every entry's predicate.
  const ws = activeWorkspace();
  const artifactsOn = isFeatureEnabled(ws, 'artifacts');
  const minimapOn = isFeatureEnabled(ws, 'minimap');

  const commands = [
    { id: 'new-chat', label: 'New chat', hint: 'Start a fresh conversation', group: 'Chats', shortcut: bindingFor('new-chat'), run: () => startDraft(state.standaloneWorkspaceId) },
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
    { id: 'rename-session', label: 'Rename chat', hint: 'Edit the title inline', group: 'Chats', shortcut: bindingFor('rename-session'), disabled: !hasSession, run: () => beginEditSessionTitle() },
    { id: 'regenerate-title', label: 'Regenerate chat title', hint: 'Ask the model for a fresh title', group: 'Chats', shortcut: bindingFor('regenerate-title'), disabled: !hasTranscript, run: () => void regenerateTitle({ force: true }) },
    { id: 'fork-chat', label: 'Fork from last assistant reply', hint: 'New chat with the same history up to the last answer', group: 'Chats', shortcut: bindingFor('fork-last-assistant'), disabled: lastIdx == null, run: () => { if (lastIdx != null) void forkFromMessage(lastIdx); } },
    { id: 'open-artifact', label: 'Open latest artifact', hint: 'HTML / SVG / Mermaid preview pane', group: 'Chats', shortcut: bindingFor('toggle-artifacts'), disabled: !productivity.artifacts.length, run: () => openLatestArtifact() },
    { id: 'toggle-artifacts', label: productivity.artifactsPanel?.isVisible() ? 'Close artifacts pane' : 'Toggle artifacts pane', hint: 'Show or hide the side-by-side preview', group: 'Chats', disabled: !productivity.artifacts.length, run: () => productivity.artifactsPanel?.toggle() },
    { id: 'export-markdown', label: 'Export as Markdown', hint: 'Save the transcript to a .md file', group: 'Chats', shortcut: bindingFor('export-markdown'), disabled: !hasTranscript, run: () => exportCurrentTranscript() },
    { id: 'copy-markdown', label: 'Copy transcript as Markdown', hint: 'Puts the formatted conversation on the clipboard', group: 'Chats', disabled: !hasTranscript, run: () => void copyCurrentTranscript() },
    { id: 'refresh-suggestions', label: 'Refresh suggested follow-ups', hint: 'Re-ask the model for three next-step prompts', group: 'Chats', disabled: !hasTranscript, run: () => void refreshSuggestions() },
    { id: 'clear-suggestions', label: 'Clear suggested follow-ups', hint: 'Hide the suggestion chips for this chat', group: 'Chats', disabled: !productivity.lastRenderedSuggestions.length, run: () => void clearSuggestionsForActive() },
    { id: 'compact-session', label: 'Compact current chat', hint: 'Summarise the transcript to free up context', group: 'Chats', disabled: !hasTranscript, run: () => void compactActiveSession() },
    { id: 'archive-session', label: 'Archive current chat', hint: 'Remove from the sidebar list', group: 'Chats', disabled: !hasSession, run: () => { if (state.activeSessionId) void archiveSession(state.activeSessionId); } },
    { id: 'toggle-sidebar', label: 'Toggle sidebar', hint: 'Collapse or expand the chat rail', group: 'Layout', shortcut: bindingFor('toggle-sidebar'), run: () => toggleSidebar() },
    { id: 'open-settings', label: 'Open settings', hint: 'Appearance, environment, and more', group: 'Layout', run: () => openSettings() },
    { id: 'toggle-auto-title', label: `${state.settings.autoTitleEnabled ? 'Disable' : 'Enable'} auto-titles`, hint: 'Haiku-tier model names new chats automatically', group: 'Assistance', run: () => void toggleAssistanceSetting('autoTitleEnabled') },
    { id: 'toggle-auto-suggestions', label: `${state.settings.autoSuggestionsEnabled ? 'Disable' : 'Enable'} suggested follow-ups`, hint: 'Click-to-insert chips after each assistant reply', group: 'Assistance', run: () => void toggleAssistanceSetting('autoSuggestionsEnabled') },
    { id: 'open-tools', label: 'Open tool controls', hint: 'Enable or disable tools this chat can call', group: 'Tools', disabled: !hasSession, run: () => openToolsModal() },
    { id: 'open-skills', label: 'Open skill controls', hint: 'Enable or disable skills Claude can use', group: 'Tools', run: () => openSkillsModal() },
    ...buildWorkspaceActions(),
    { id: 'focus-composer', label: 'Focus message composer', shortcut: bindingFor('focus-composer'), group: 'Navigation', run: () => dom.composerInput.focus() },
    { id: 'focus-search', label: 'Search chats', shortcut: bindingFor('search-chats'), group: 'Navigation', run: () => dom.chatSearchInput.focus() },
    { id: 'show-shortcuts', label: 'Show keyboard shortcuts', shortcut: bindingFor('open-shortcuts'), group: 'Navigation', run: () => productivity.shortcutsPanel?.open() }
  ];

  for (const theme of THEMES) {
    commands.push({
      id: `theme-${theme.id}`,
      label: `Theme: ${theme.name}`,
      hint: theme.tagline,
      group: 'Theme',
      run: () => applyTheme(theme.id)
    });
  }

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

  // Project-type filter — drop entries that depend on features the active
  // project has turned off. Done at the end so the rest of buildPaletteCommands
  // stays simple and entries can be added without each one re-checking gates.
  return commands.filter((cmd) => {
    if (!artifactsOn && (cmd.id === 'open-artifact' || cmd.id === 'toggle-artifacts')) return false;
    if (!minimapOn && cmd.id === 'open-minimap') return false;
    return true;
  });
}

// ─── suggestions (session-owned, rendered into #suggestionsRow) ──────────────

export function renderSuggestions() {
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
    .map((s) => `
      <button class="suggestion-chip" type="button" role="listitem" data-suggestion="${escapeHtml(s)}">
        <span class="suggestion-text">${escapeHtml(s)}</span>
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

export async function refreshSuggestions() {
  if (!state.activeSessionId) return;
  try {
    const result = await pi.generateSuggestions(state.activeSessionId);
    if (state.activeSession) {
      state.activeSession.suggestions = result?.suggestions || [];
      renderSuggestions();
    }
    showToast(result?.suggestions?.length ? 'Suggestions refreshed.' : 'No suggestions available yet.');
  } catch (err) {
    showToast(err.message || 'Could not refresh suggestions.', 'error');
  }
}

export async function clearSuggestionsForActive() {
  if (!state.activeSessionId) return;
  try {
    await pi.clearSuggestions(state.activeSessionId);
    if (state.activeSession) state.activeSession.suggestions = [];
    renderSuggestions();
  } catch (err) {
    showToast(err.message || 'Could not hide suggestions.', 'error');
  }
}

// ─── artifact + minimap refresh (called from conversation render loop) ──────

export function refreshArtifacts() {
  const list = collectFromTranscript(state.transcript || []);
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

export function refreshMinimap() {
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

export { productivity };
