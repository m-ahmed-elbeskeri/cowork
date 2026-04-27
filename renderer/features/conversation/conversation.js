// Message rendering, streaming, tool blocks, live tool bar, transcript ops
// (copy/fork/export/edit-regenerate).

import { state, render } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import {
  escapeHtml,
  humanizeToken,
  stringifyForDisplay,
  truncate
} from '../../lib/format.js';
import { markdownToHtml, extractText, slugForFilename, transcriptToMarkdown } from '../../lib/markdown.js';
import { planEditRegenerate } from '../../lib/edit-regenerate.js';
import { unwrapArtifactsPayload } from '../artifacts/context.js';
import {
  inferMessageRole,
  normalizeMessageBlocks,
  upsertSession,
  currentWorkspace,
  activeWorkspace
} from '../../state/helpers.js';
import {
  startersForWorkspace,
  welcomeCopyForWorkspace,
  isFeatureEnabled
} from '../../lib/project-types.js';
import { splitModelKey, firstAvailableModelKey } from '../../services/models.js';
import { isMessagePinned } from '../pinned/pinned.js';
import { performConversationSearch } from '../search/conversation-search.js';
import { getDisabledTools } from '../tools/tools.js';
import { openSession, refreshActiveSession } from '../session/session.js';

// The productivity layer registers these callbacks so we can call them without
// importing from productivity.js (which would be a cycle).
let productivityHooks = {
  getArtifacts: () => [],
  getArtifactsByMessage: () => new Map(),
  refreshArtifacts: () => {},
  refreshMinimap: () => {}
};

export function bindProductivityHooks(hooks) {
  productivityHooks = { ...productivityHooks, ...hooks };
}

// ─── top-level conversation render ───────────────────────────────────────────

export function renderConversation() {
  const showMessages = Boolean(state.activeSessionId && state.transcript.length);
  dom.messagesContainer.classList.toggle('hidden', !showMessages);
  dom.welcomeView.classList.toggle('hidden', showMessages);

  if (showMessages) renderMessages();
  else {
    const ws = activeWorkspace();
    const inProject = ws && ws.id !== state.standaloneWorkspaceId;
    const copy = welcomeCopyForWorkspace(ws);

    // Headline pulls from the active project type's welcome copy. The
    // sub-line stays project-aware: "next message opens a chat in <name>"
    // wins over the generic mode line so the user always sees where they
    // are about to land. For standalone chats, fall back to the type copy.
    const headlineEl = document.getElementById('welcomeHeadline');
    if (headlineEl) headlineEl.textContent = copy.headline;
    if (dom.welcomeContext) {
      dom.welcomeContext.textContent = inProject
        ? `Your next message will open a new chat inside ${ws.title}.`
        : copy.sub;
    }

    renderStarterPrompts(document.getElementById('starterPrompts'), ws);
  }
}

// Populate the starter-prompt grid from the active workspace's resolver
// output. Exported so the welcome-starters tests can drive it without
// going through renderConversation (which depends on dom + state). The
// container is left empty when starters are disabled — the row hides via
// the `feat-off-starters` body class CSS rule.
export function renderStarterPrompts(container, workspace) {
  if (!container) return;
  // Honour explicit override / type default — empty container ⇒ CSS hides
  // the row. We still scrub it on every render so a transition from
  // `starters: on` to `starters: off` clears the previous buttons.
  if (!isFeatureEnabled(workspace, 'starters')) {
    container.innerHTML = '';
    return;
  }
  const starters = startersForWorkspace(workspace);
  container.innerHTML = starters.map((starter) => `
    <button class="starter-prompt-btn" type="button" data-starter="${escapeHtml(starter.prompt)}">
      <svg class="starter-prompt-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">${starter.icon || ''}</svg>
      <span class="starter-prompt-copy">
        <span class="starter-prompt-label">${escapeHtml(starter.label)}</span>
        <span class="starter-prompt-hint">${escapeHtml(starter.hint || '')}</span>
      </span>
    </button>
  `).join('');
}

function buildToolResultMap(transcript) {
  const map = new Map();
  for (const msg of transcript) {
    if (msg.role === 'toolResult' && msg.toolCallId) {
      const content = msg.content;
      let text = '';
      if (Array.isArray(content)) {
        text = content.map((b) => typeof b.text === 'string' ? b.text : '').join('\n').trim();
      } else if (typeof content === 'string') {
        text = content.trim();
      }
      map.set(msg.toolCallId, { text, isError: msg.isError || false, toolName: msg.toolName || '' });
    }
  }
  return map;
}

export function renderMessages() {
  const transcript = state.transcript || [];
  productivityHooks.refreshArtifacts();
  const toolResultMap = buildToolResultMap(transcript);
  const displayMessages = transcript.filter((msg) => msg.role !== 'toolResult');
  dom.messagesContainer.innerHTML = displayMessages.map((message, index) => {
    const role = inferMessageRole(message);
    const prevRole = index > 0 ? inferMessageRole(displayMessages[index - 1]) : null;
    return renderMessage(message, index, { toolResultMap, showHeader: role !== prevRole });
  }).join('');

  if (state.streamingMessage) {
    dom.messagesContainer.insertAdjacentHTML('beforeend', buildStreamingMessageHtml(state.streamingMessage));
  }

  productivityHooks.refreshMinimap();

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

// ─── streaming-in-place helpers ──────────────────────────────────────────────

export function applyStreamingChunk() {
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

export function buildStreamingMessageHtml(message) {
  return `<article id="streaming-bubble" class="message message-assistant streaming-live">${buildStreamingMessageInner(message)}</article>`;
}

function buildStreamingMessageInner(message) {
  const blocks = normalizeMessageBlocks(message);
  const nonEmpty = blocks.filter((b) => b.value || b.name || b.src);
  return `
    <div class="message-avatar message-avatar-assistant message-avatar-streaming" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="7" width="18" height="13" rx="3"/><path d="M8 7V5a4 4 0 0 1 8 0v2"/><circle cx="9" cy="14" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="14" r="1" fill="currentColor" stroke="none"/></svg></div>
    <div class="message-content">
      <div class="message-meta">
        <span class="message-author">Assistant</span>
        <span class="streaming-cursor" aria-hidden="true"></span>
      </div>
      <div class="message-body">
        ${nonEmpty.length
          ? nonEmpty.map((b) => renderMessageBlock(b, 'assistant', { streaming: true })).join('')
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
  const artifactsHere = (productivityHooks.getArtifactsByMessage().get(index) || []).length;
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

// ─── tool block rendering ────────────────────────────────────────────────────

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
    // When artifactsMode is on, outgoing user turns get wrapped with an
    // instruction + artifacts_context preamble so the model sees current
    // canonical state each turn. Strip that wrapping before display so the
    // chat shows only what the user actually typed.
    const value = role === 'user' ? unwrapArtifactsPayload(block.value) : block.value;
    return `<div class="message-rich-text">${markdownToHtml(value, role === 'user')}</div>`;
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

// ─── live tool bar (just above composer) ─────────────────────────────────────

export function renderLiveToolBar() {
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

// ─── transcript operations (copy / fork / export / edit-regenerate) ─────────

export function scrollToMessage(index) {
  const target = dom.messagesContainer.querySelector(`[data-message-index="${index}"]`);
  if (!target) return;
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  target.classList.add('message-flash');
  setTimeout(() => target.classList.remove('message-flash'), 900);
}

export function insertComposerText(text) {
  if (!text) return;
  const existing = dom.composerInput.value.trim();
  dom.composerInput.value = existing ? `${existing}\n\n${text}` : text;
  dom.composerInput.dispatchEvent(new Event('input'));
  dom.composerInput.focus();
}

export function lastAssistantIndex() {
  const transcript = state.transcript || [];
  for (let i = transcript.length - 1; i >= 0; i -= 1) {
    if (inferMessageRole(transcript[i]) === 'assistant') return i;
  }
  return null;
}

export async function copyMessage(index) {
  const message = state.transcript?.[index];
  if (!message) return;
  const text = extractText(message) || stringifyForDisplay(message.content);
  try {
    await navigator.clipboard.writeText(text);
    showToast('Message copied to clipboard.');
  } catch (err) {
    showToast(err.message || 'Unable to copy.', 'error');
  }
}

export async function forkFromMessage(index) {
  if (!state.activeSessionId) return;
  const transcript = state.transcript || [];
  if (index < 0 || index >= transcript.length) return;

  try {
    const entries = await pi.listSessionEntries(state.activeSessionId);
    const messageEntries = entries?.entries || [];
    const target = messageEntries[index];
    if (!target) {
      showToast('Could not match the selected message to an entry.', 'error');
      return;
    }
    const baseTitle = state.activeSession?.title || 'chat';
    const snapshot = await pi.forkSession(state.activeSessionId, {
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

export function currentTranscriptMarkdown({ includeThinking = false, includeTools = true } = {}) {
  const workspace = currentWorkspace();
  return transcriptToMarkdown(state.transcript || [], {
    title: state.activeSession?.title || 'Conversation',
    workspaceTitle: workspace?.title,
    model: state.activeSession?.model ? `${state.activeSession.model.provider}/${state.activeSession.model.id}` : undefined,
    generatedAt: new Date().toISOString(),
    includeThinking,
    includeTools
  });
}

export function exportCurrentTranscript() {
  if (!state.activeSessionId || !(state.transcript?.length)) {
    showToast('There is nothing to export yet.', 'error');
    return;
  }
  try {
    const body = currentTranscriptMarkdown();
    const slug = slugForFilename(state.activeSession?.title || 'conversation');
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

export async function copyCurrentTranscript() {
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

// `editingIndex` is a per-feature singleton — only one inline edit at a time.
let editingIndex = null;

export function beginEditMessage(index) {
  if (!state.activeSessionId) return;
  if (editingIndex != null) return;

  const article = dom.messagesContainer.querySelector(`[data-message-index="${index}"]`);
  if (!article) return;
  const message = state.transcript?.[index];
  if (!message) return;
  if (inferMessageRole(message) !== 'user') return;

  editingIndex = index;

  const body = article.querySelector('.message-body');
  const originalHtml = body ? body.innerHTML : '';
  const originalText = extractText(message);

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
    editingIndex = null;
  };

  cancelBtn.addEventListener('click', (event) => {
    event.preventDefault();
    finish(true);
  });

  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); finish(true); }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const plan = planEditRegenerate(state.transcript, index, textarea.value);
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

export async function executeEditRegenerate(plan) {
  if (!state.activeSessionId) throw new Error('No active chat.');
  const sourceSessionId = state.activeSessionId;
  const baseTitle = state.activeSession?.title || 'chat';

  let targetSessionId;
  if (plan.forkAtIndex >= 0) {
    const entries = await pi.listSessionEntries(sourceSessionId);
    const messageEntries = entries?.entries || [];
    const target = messageEntries[plan.forkAtIndex];
    if (!target) throw new Error('Could not resolve fork point.');
    const snapshot = await pi.forkSession(sourceSessionId, {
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
    const snapshot = await pi.createSession({
      workspaceId,
      title: `Edit of ${baseTitle}`,
      ...(modelRef ? { model: modelRef } : {})
    });
    upsertSession(snapshot);
    await openSession(snapshot.sessionId);
    targetSessionId = snapshot.sessionId;
  }

  const disallowedTools = [...getDisabledTools()];
  await pi.sendMessage(targetSessionId, {
    text: plan.newUserText,
    ...(disallowedTools.length ? { disallowedTools } : {})
  });
  await refreshActiveSession();
  showToast('Regenerating on a new branch…');
}
