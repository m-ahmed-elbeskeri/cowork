// Composer + queue + slash commands. Owns `handleComposerSubmit` and everything
// the message-send pipeline does locally.

import { state, render } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { escapeHtml, humanizeQueueMode, stripProtocol } from '../../lib/format.js';
import { extractQueueText } from '../../state/helpers.js';
import { getDisabledTools } from '../tools/tools.js';
import { renderAttachmentStrip } from '../attachments/attachments.js';
import { collectFromTranscript } from '../artifacts/artifacts.js';
import { wrapUserMessageWithArtifacts } from '../artifacts/context.js';
import {
  ensureSessionForMessage,
  refreshActiveSession,
  waitForSessionToSettle,
  clearUnknownSession
} from '../session/session.js';
import {
  switchToLocalEnvironment,
  connectToRemote,
  parseRemoteArgs
} from '../../services/environment.js';
import { buildRemoteOptions } from '../../services/models.js';
import { isUnknownSessionError, buildMessagePayload } from '../../lib/session-recovery.js';

// ─── artifacts-mode outbound wrapper ─────────────────────────────────────────
// When artifactsMode === 'markers', every outgoing user turn is prepended with
// the marker instruction + the <artifacts_context> block. messageIndex is used
// as the lastTouched signal (latest mention wins) — this works transparently
// with collectFromTranscript's marker-id dedupe across turns.
function wrapOutgoingText(text) {
  if (state.settings?.artifactsMode !== 'markers') return text;
  const artifacts = collectFromTranscript(state.transcript || []);
  const lastTouched = new Map();
  for (const a of artifacts) lastTouched.set(a.id, a.messageIndex ?? 0);
  return wrapUserMessageWithArtifacts({
    userText: text,
    artifacts,
    lastTouched
  });
}

// ─── composer state (view) ───────────────────────────────────────────────────

export function autoResizeComposer() {
  if (!dom.composerInput) return;
  dom.composerInput.style.height = '0px';
  const height = Math.min(dom.composerInput.scrollHeight, 240);
  dom.composerInput.style.height = `${height}px`;
}

export function updateSendState() {
  const hasText = dom.composerInput.value.trim().length > 0;
  const isStreaming = state.isStreaming || state.activeSession?.isStreaming;
  const canQueue = isStreaming || (state.isSending && Boolean(state.activeSessionId));

  dom.sendBtn.disabled = !hasText || state.isPausingForQueue || (state.isSending && !canQueue);

  if (state.isPausingForQueue) dom.sendBtn.textContent = 'Pausing...';
  else if (canQueue) dom.sendBtn.textContent = 'Queue';
  else if (state.isSending) dom.sendBtn.textContent = 'Sending...';
  else dom.sendBtn.textContent = 'Send';
}

export function renderSlashCommandHint() {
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

// ─── queue rendering ─────────────────────────────────────────────────────────

export function renderComposerQueue() {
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
  if (!all.length) { dom.composerQueue.innerHTML = ''; return; }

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

// ─── queue operations ────────────────────────────────────────────────────────

export function queueComposerMessage(text, mode) {
  state.queuedMessages.push({
    id: `queue_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    text,
    mode,
    createdAt: new Date().toISOString()
  });
}

export function cancelQueuedMessage(queueId) {
  state.queuedMessages = state.queuedMessages.filter((item) => item.id !== queueId);
  render();
}

function removeQueuedMessage(queueId) {
  const index = state.queuedMessages.findIndex((item) => item.id === queueId);
  if (index === -1) return null;
  const [item] = state.queuedMessages.splice(index, 1);
  return item;
}

export async function pauseAndSendQueuedMessage(queueId) {
  const item = removeQueuedMessage(queueId);
  if (!item || !state.activeSessionId) return;

  try {
    if (state.isStreaming || state.activeSession?.isStreaming) {
      state.isPausingForQueue = true;
      render();
      await pi.abortSession(state.activeSessionId);
      await waitForSessionToSettle();
    }
    await dispatchQueuedMessage(item);
  } catch (error) {
    if ((error?.message || '').includes('Unknown session')) {
      clearUnknownSession(state.activeSessionId);
      showToast('Chat session was lost. Start a new chat.', 'error');
    } else {
      state.queuedMessages.unshift(item);
      showToast(error.message || 'Unable to pause and send the queued message.', 'error');
    }
  } finally {
    state.isPausingForQueue = false;
    render();
  }
}

async function dispatchQueuedMessage(item) {
  if (!state.activeSessionId) {
    throw new Error('No active chat is available for the queued message.');
  }
  await pi.sendMessage(state.activeSessionId, { text: item.text });
  await refreshActiveSession();
}

export async function maybeFlushQueuedMessages() {
  if (!state.activeSessionId || !state.queuedMessages.length) return;
  if (state.isStreaming || state.activeSession?.isStreaming || state.isFlushingQueuedMessage || state.isPausingForQueue) return;

  // Drain the entire queue at once: first message normally, 2+ as followUp so
  // the agent receives them without waiting for each reply in between.
  const items = state.queuedMessages.splice(0);
  if (!items.length) return;

  async function dispatchAll(sessionId) {
    for (let i = 0; i < items.length; i++) {
      await pi.sendMessage(sessionId, {
        text: items[i].text,
        ...(i > 0 ? { deliverAs: 'followUp' } : {})
      });
    }
  }

  try {
    state.isFlushingQueuedMessage = true;
    render();
    try {
      await dispatchAll(state.activeSessionId);
    } catch (firstError) {
      // If the active session was lost between queueing and flushing, build a
      // fresh one (titled from the first queued message) and retry the whole
      // batch. The user keeps their queued items instead of losing them to a
      // server restart.
      if (!isUnknownSessionError(firstError)) throw firstError;
      const lostId = state.activeSessionId;
      clearUnknownSession(lostId);
      const session = await ensureSessionForMessage(items[0].text);
      showToast('Previous chat was lost — replaying queued messages on a new one.');
      await dispatchAll(session.sessionId);
    }
    await refreshActiveSession();
  } catch (error) {
    if (isUnknownSessionError(error)) {
      clearUnknownSession(state.activeSessionId);
      // Re-queue so the user can hit send again once they manually start a chat.
      state.queuedMessages.unshift(...items);
      showToast('Chat session was lost and a new one could not be opened. Try again.', 'error');
    } else {
      state.queuedMessages.unshift(...items);
      showToast(error.message || 'Unable to send queued messages.', 'error');
    }
  } finally {
    state.isFlushingQueuedMessage = false;
    render();
  }
}

// ─── submit pipeline ─────────────────────────────────────────────────────────

export async function handleComposerSubmit() {
  const rawText = dom.composerInput.value;
  const text = rawText.trim();
  if (!text) return;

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

  // Queue if agent is busy. `isSending` also counts as busy so a second msg
  // sent during the initial network call gets queued rather than dropped.
  const agentBusy = state.activeSessionId && (state.isStreaming || state.activeSession?.isStreaming || state.isSending);
  if (agentBusy) {
    queueComposerMessage(text, 'followUp');
    dom.composerInput.value = '';
    autoResizeComposer();
    updateSendState();
    renderSlashCommandHint();
    render();
    showToast('Follow-up queued.');
    return;
  }

  if (state.isSending) return;

  state.isSending = true;
  updateSendState();

  // Snapshot the inputs the user just authored. We capture before clearing
  // the textarea so a stale-session retry can resend exactly what they typed
  // (and re-attach the same files). Without this, the message vanishes on
  // server restart and the user has to retype everything.
  const attachmentsAtSubmit = state.attachments.slice();
  const disallowedTools = [...getDisabledTools()];
  const outgoingText = wrapOutgoingText(text);

  async function sendOnce() {
    const session = await ensureSessionForMessage(text);
    const payload = buildMessagePayload(session, outgoingText, attachmentsAtSubmit, disallowedTools);
    await pi.sendMessage(session.sessionId, payload);
    return session;
  }

  try {
    // Optimistically clear the composer so the UI feels responsive. If the
    // first attempt fails with "Unknown session" we reach into the catch and
    // retry against a fresh session — the user never sees the slot empty.
    dom.composerInput.value = '';
    autoResizeComposer();
    renderSlashCommandHint();

    try {
      await sendOnce();
    } catch (firstError) {
      if (!isUnknownSessionError(firstError)) throw firstError;

      // Server forgot this session (process restarted, eviction, manual
      // delete). Drop the stale state so ensureSessionForMessage builds a
      // fresh one, then resend the same message. The user just sees a brief
      // toast — no lost text, no manual "start a new chat".
      const lostId = state.activeSessionId;
      clearUnknownSession(lostId);
      showToast('Previous chat was lost — starting a new one.');
      await sendOnce();
    }

    state.attachments = [];
    renderAttachmentStrip();
    await refreshActiveSession();
  } catch (error) {
    // Restore the user's text on hard failure so they don't have to retype.
    // Skip restoration when the input already has new content (they kept
    // typing while the request was in flight).
    if (!dom.composerInput.value) {
      dom.composerInput.value = rawText;
      autoResizeComposer();
    }

    if (isUnknownSessionError(error)) {
      clearUnknownSession(state.activeSessionId);
      showToast('Chat session was lost and a new one could not be opened. Try again.', 'error');
    } else {
      showToast(error.message || 'Message failed to send.', 'error');
    }
  } finally {
    state.isSending = false;
    updateSendState();
  }
}

// ─── slash commands ──────────────────────────────────────────────────────────

export async function handleSlashCommand(text) {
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
    const labels = buildRemoteOptions().map((remote) => remote.label).join(', ');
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

// ─── project form submit ────────────────────────────────────────────────────

export async function handleProjectSubmit(event) {
  event.preventDefault();
  const title = dom.projectTitleInput.value.trim();
  const path = dom.projectPathInput.value.trim();

  const settings = await import('../settings/settings.js');
  const modalState = settings.getProjectModalState();
  const isEdit = modalState.mode === 'edit';

  // Schema v2: a project requires both a folder (picked via the OS dialog)
  // and a name. The submit button is disabled until both are present, but we
  // re-validate here in case the form is submitted via Enter on an edge case.
  if (!isEdit && !path) {
    showToast('Pick a folder for the project first.', 'error');
    return;
  }
  if (!title) {
    showToast('Give the project a name first.', 'error');
    return;
  }
  if (!modalState.projectTypes.length) {
    showToast('Pick at least one project type.', 'error');
    return;
  }

  if (dom.projectSubmitBtn) dom.projectSubmitBtn.disabled = true;
  try {
    if (isEdit) {
      // Edit mode: PATCH the existing workspace. featureOverrides patch is
      // computed via diffOverridesForPatch so removed keys flow through as
      // explicit `null` (the server treats null as "delete this override").
      const { diffOverridesForPatch } = await import('../../lib/project-modal-controls.js');
      const overridesPatch = diffOverridesForPatch(
        modalState.originalFeatureOverrides,
        modalState.featureOverrides
      );
      const patch = {
        title,
        projectTypes: modalState.projectTypes,
        ...(Object.keys(overridesPatch).length ? { featureOverrides: overridesPatch } : {})
      };
      const result = await pi.updateWorkspace(modalState.workspaceId, patch);
      const refreshed = await pi.listWorkspaces();
      state.workspaces = refreshed.workspaces || [];
      settings.closeProjectModal();
      render();
      showToast('Project updated.');
      return;
    }

    // Create mode: addWorkspace. We deliberately omit `useWorktree` so the
    // server auto-detects whether the folder is a git repo and uses a fresh
    // worktree branch when so. The previous "Isolate in a git worktree"
    // checkbox was removed in favour of this default-on-for-repos workflow.
    const workspace = await pi.addWorkspace({
      path,
      title,
      projectTypes: modalState.projectTypes,
      ...(Object.keys(modalState.featureOverrides).length
        ? { featureOverrides: modalState.featureOverrides }
        : {})
    });
    const refreshed = await pi.listWorkspaces();
    state.workspaces = refreshed.workspaces || [];
    settings.closeProjectModal();
    const { startDraft } = await import('../session/session.js');
    startDraft(workspace.id);
    // Switch the sidebar to projects mode so the new project is visible.
    const { setSidebarMode } = await import('../sidebar/sidebar.js');
    setSidebarMode('projects');
    render();
    showToast('Project created.');
  } catch (error) {
    showToast(error.message || (isEdit ? 'Unable to save the project.' : 'Unable to create the project.'), 'error');
  } finally {
    // Re-enable in case the modal stayed open due to an error.
    settings.syncProjectSubmitState();
  }
}
