// Session lifecycle: draft → create → subscribe → refresh → archive. Owns the
// SSE subscription and forwards relevant events to the live tool bar and the
// subagents panel.

import { state, render } from '../../state/store.js';
import { SESSION_REFRESH_DELAY_MS } from '../../state/constants.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { delay, titleFromPrompt } from '../../lib/format.js';
import {
  upsertSession,
  firstVisibleWorkspaceId
} from '../../state/helpers.js';
import { splitModelKey, firstAvailableModelKey } from '../../services/models.js';
import { renderMessages, renderLiveToolBar, applyStreamingChunk } from '../conversation/conversation.js';
import { renderComposerQueue, updateSendState } from '../composer/composer.js';
import { loadPinnedMessages } from '../pinned/pinned.js';
import { clearSessionTrust } from '../tools/tools.js';
import { isNetworkError } from '../../lib/session-recovery.js';
import { markBackendDown, markBackendUp } from '../connection/connection.js';

// The subagents panel instance is owned by main.js. It gets registered here so
// event forwarding doesn't reach across modules via globals.
let subagentsPanel = null;
export function bindSubagentsPanel(panel) { subagentsPanel = panel; }

export function clearLocalQueue() {
  state.queuedMessages = [];
  state.isFlushingQueuedMessage = false;
  state.isPausingForQueue = false;
}

export function startDraft(workspaceId = state.standaloneWorkspaceId) {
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
  render();
  if (state.review?.open) {
    import('../workspace-review/workspace-review.js')
      .then((mod) => mod.refreshWorkspaceReview())
      .catch(() => {});
  }
}

export async function openSession(sessionId) {
  if (!sessionId) return;

  if (state.activeSessionId !== sessionId) {
    clearSubscription();
    clearLocalQueue();
    state.activeSessionId = sessionId;
    state.activeSession = state.sessions.find((s) => s.sessionId === sessionId) || null;
    state.draftWorkspaceId = state.activeSession?.workspaceId || state.draftWorkspaceId;
    loadPinnedMessages();
    subscribeToSession(sessionId);
    // Browser dock follows the active chat: if the dock is open and the
    // user switches to a different chat, the dock re-points at that
    // chat's browser (or shows "no browser yet" if none was opened).
    // Lazy-loaded so this branch costs nothing for users who never use
    // the dock.
    void import('../browser/browser-panel.js').then((mod) => {
      if (mod.isBrowserDockOpen?.()) mod.onActiveChatChanged?.();
    }).catch(() => { /* dock module not loaded yet */ });
  }

  try {
    await refreshActiveSession();
    if (state.review?.open) {
      const mod = await import('../workspace-review/workspace-review.js');
      await mod.refreshWorkspaceReview();
    }
  } catch (error) {
    showToast(error.message || 'Unable to open that chat.', 'error');
  }
}

export function subscribeToSession(sessionId) {
  clearSubscription();
  // Each fresh subscription starts with a clean backoff curve — switching
  // between sessions shouldn't inherit a stale "we're at 4.8s waits" state.
  sseRetryAttempt = 0;
  state.subscription = pi.subscribe(sessionId, {
    onEvent: (payload) => {
      if (payload?.sessionId !== state.activeSessionId) return;
      if (payload?.type === 'connected') {
        // The 'connected' frame is the server's hello and is the most
        // direct proof the backend is reachable — clear the pill here
        // even if the consumer's events haven't arrived yet.
        sseRetryAttempt = 0;
        markBackendUp();
        return;
      }

      const event = payload.event;
      if (!event) return;

      // Presentation editor — synthetic deck:patch / deck:saved / workspace:updated
      // events are forwarded so the editor can update its view-model without
      // opening a separate SSE channel. Done before the chat-message branches
      // because deck events are dispatched on the same session channel.
      if (event.type === 'deck:patch' || event.type === 'deck:saved' || event.type === 'workspace:updated') {
        try {
          const mod = window.__pptEditorEvents;
          if (mod && typeof mod.handleDeckSseEvent === 'function') mod.handleDeckSseEvent(payload);
        } catch (err) {
          console.warn('[ppt-editor] sse dispatch failed:', err?.message || err);
        }
        // Continue — workspace:updated also matters for the rest of the app
        // (header, sidebar) so don't return.
      }

      // Document editor — same pattern as the deck dispatch above.
      // workspace:updated is handled by both editors when it carries either
      // `presentations` or `documents`; each editor checks its own field.
      if (event.type === 'doc:patch' || event.type === 'doc:saved' || event.type === 'workspace:updated') {
        try {
          const mod = window.__docEditorEvents;
          if (mod && typeof mod.handleDocSseEvent === 'function') mod.handleDocSseEvent(payload);
        } catch (err) {
          console.warn('[doc-editor] sse dispatch failed:', err?.message || err);
        }
      }

      // Forward tool_execution events to the doc editor too so its timeline
      // can show running document_* tools without opening a side channel.
      if ((event.type === 'tool_execution_start' || event.type === 'tool_execution_end')
          && typeof event.toolName === 'string' && event.toolName.startsWith('document_')) {
        try {
          const mod = window.__docEditorEvents;
          if (mod && typeof mod.handleDocSseEvent === 'function') mod.handleDocSseEvent(payload);
        } catch (err) {
          console.warn('[doc-editor] tool dispatch failed:', err?.message || err);
        }
        // Don't return — the live-tool-bar below also needs to know.
      }

      // Assistant message begins — show empty streaming bubble immediately.
      if (event.type === 'message_start' && event.message?.role === 'assistant') {
        state.streamingMessage = event.message;
        state.isStreaming = true;
        if (state.activeSession) state.activeSession = { ...state.activeSession, isStreaming: true, status: 'running' };
        renderMessages();
        updateSendState();
        renderComposerQueue();
        return;
      }

      // Streaming chunk — update bubble in-place and track in-progress tool calls.
      if (event.type === 'message_update' && event.message?.role === 'assistant') {
        state.streamingMessage = event.message;
        state.isStreaming = true;

        if (!state.liveToolExecution?.executing) {
          const content = Array.isArray(event.message.content) ? event.message.content : [];
          const activeToolBlock = content.find((b) =>
            b.type === 'toolCall' || b.type === 'tool_call' || (b.name && b.id)
          );
          if (activeToolBlock) {
            state.liveToolExecution = {
              toolName: activeToolBlock.name || null,
              args: activeToolBlock.arguments || activeToolBlock.input || null,
              streaming: true
            };
            renderLiveToolBar();
          } else if (state.liveToolExecution?.streaming) {
            state.liveToolExecution = null;
            renderLiveToolBar();
          }
        }

        applyStreamingChunk();
        return;
      }

      if (event.type === 'message_end') {
        state.streamingMessage = null;
        state.isStreaming = false;
        if (state.activeSession) state.activeSession = { ...state.activeSession, isStreaming: false };
        if (state.liveToolExecution?.streaming) {
          state.liveToolExecution = null;
          renderLiveToolBar();
        }
        void refreshActiveSession();
        return;
      }

      if (event.type === 'agent_start') {
        state.isStreaming = true;
        if (state.activeSession) state.activeSession = { ...state.activeSession, isStreaming: true, status: 'running' };
        updateSendState();
        renderComposerQueue();
        return;
      }

      if (event.type === 'agent_end') {
        state.streamingMessage = null;
        state.liveToolExecution = null;
        state.isStreaming = false;
        if (state.activeSession) state.activeSession = { ...state.activeSession, isStreaming: false, status: 'idle' };
        renderLiveToolBar();
        void refreshActiveSession();
        return;
      }

      if (event.type === 'tool_execution_start') {
        state.liveToolExecution = { toolName: event.toolName, args: event.args, executing: true, startedAt: Date.now() };
        renderLiveToolBar();
        return;
      }

      if (event.type === 'tool_execution_end') {
        state.liveToolExecution = null;
        renderLiveToolBar();
        return;
      }

      if (event.type.startsWith('subagent_')) {
        subagentsPanel?.handleEvent(event);
        return;
      }

      // All other events — turn_*, compaction_*, session_renamed, etc.
      // A successful event is also implicit proof the backend is up; reset
      // the SSE backoff and clear any 'reconnecting' pill so the header
      // stops flashing the moment the server comes back.
      sseRetryAttempt = 0;
      markBackendUp();
      clearTimeout(state.sessionRefreshTimer);
      state.sessionRefreshTimer = setTimeout(() => {
        void refreshActiveSession();
      }, SESSION_REFRESH_DELAY_MS);
    },
    // EventSource fires `onerror` repeatedly during a server bounce — once
    // when the connection drops and again on every failed reconnect (the
    // browser auto-retries without our help). The previous handler queued
    // a `refreshActiveSession()` per event which then re-threw `Failed to
    // fetch` into an unhandled rejection, blowing up the console. Now we:
    //
    //   • flag the backend as 'reconnecting' so the user sees the pill
    //   • back off exponentially (capped) on retries — no thundering herd
    //   • debounce against multiple consecutive errors via the timer
    //
    // `refreshActiveSession` itself swallows network errors, so the actual
    // refresh is safe to fire even while the server is still down.
    onError: () => {
      markBackendDown(new Error('SSE event stream dropped'));
      const delayMs = sseBackoffDelay(sseRetryAttempt);
      sseRetryAttempt = Math.min(sseRetryAttempt + 1, SSE_MAX_BACKOFF_STEP);
      clearTimeout(state.sessionRefreshTimer);
      state.sessionRefreshTimer = setTimeout(() => {
        void refreshActiveSession();
      }, delayMs);
    }
  });
}

// Per-active-subscription retry counter. Reset whenever a fresh
// subscription opens (`subscribeToSession` resets via the closure-shared
// `let`) and whenever a successful SSE event arrives. The backoff curve
// goes 600ms → 1.2s → 2.4s → 4.8s → cap at ~10s, which keeps the UI
// responsive on a quick `node --watch` reboot but stops hammering the
// network on a deeper outage.
let sseRetryAttempt = 0;
const SSE_BASE_DELAY_MS = 600;
const SSE_MAX_BACKOFF_STEP = 5; // 600 * 2^5 ≈ 19s; we cap below that
const SSE_BACKOFF_CAP_MS = 10_000;

export function sseBackoffDelay(attempt) {
  const raw = SSE_BASE_DELAY_MS * Math.pow(2, Math.max(0, attempt));
  return Math.min(raw, SSE_BACKOFF_CAP_MS);
}

export function clearUnknownSession(sessionId) {
  clearSubscription();
  clearLocalQueue();
  state.activeSessionId = null;
  state.activeSession = null;
  state.transcript = [];
  state.transcriptStats = null;
  state.commands = { tools: [], activeTools: [] };
  if (sessionId) state.sessions = state.sessions.filter((s) => s.sessionId !== sessionId);
  render();
}

export function clearSubscription() {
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

export async function refreshActiveSession() {
  if (!state.activeSessionId) {
    render();
    return;
  }

  const sessionId = state.activeSessionId;
  const [sessionResult, transcriptResult, commandsResult] = await Promise.allSettled([
    pi.getSession(sessionId),
    pi.getTranscript(sessionId),
    pi.getCommands(sessionId)
  ]);

  if (state.activeSessionId !== sessionId) return;

  if (sessionResult.status !== 'fulfilled') {
    const reason = sessionResult.reason;
    if ((reason?.message || '').includes('Unknown session')) {
      // Server is up but doesn't know the session — likely a restart
      // without rehydration, or a manual delete from the catalog.
      markBackendUp();
      clearUnknownSession(sessionId);
      return;
    }
    if (isNetworkError(reason)) {
      // Backend bounced (dev `node --watch`, EADDRINUSE-during-restart, a
      // dropped tunnel). Don't throw — that becomes an unhandled rejection
      // in `void refreshActiveSession()` callers and floods the console.
      // Mark the link as reconnecting so the header pill explains the
      // freeze, and let the SSE EventSource's auto-reconnect bring us
      // back online (it'll trigger another refresh on success).
      markBackendDown(reason);
      return;
    }
    // Anything else (5xx, malformed body, …) is a real failure — surface
    // it. Callers like `openSession` already wrap us in try/catch, but
    // background callers like the SSE error handler use `void refresh…`
    // and would crash on throw — guard with a console.error so the
    // unhandled-rejection log line still tells the dev what happened
    // without crashing the app.
    console.error('[session] refresh failed with non-network error:', reason);
    markBackendUp();
    return;
  }

  // First successful fetch after a blip — flip the pill back to green.
  markBackendUp();

  state.activeSession = sessionResult.value;
  upsertSession(sessionResult.value);

  if (transcriptResult.status === 'fulfilled') {
    state.transcript = transcriptResult.value.messages || [];
    state.transcriptStats = transcriptResult.value.stats || null;
  }

  if (commandsResult.status === 'fulfilled') {
    state.commands = commandsResult.value || { tools: [], activeTools: [] };
  }

  render();
  const { maybeFlushQueuedMessages } = await import('../composer/composer.js');
  void maybeFlushQueuedMessages();
}

export async function ensureSessionForMessage(initialPrompt) {
  if (state.activeSessionId && state.activeSession) return state.activeSession;

  const workspaceId = state.draftWorkspaceId || state.standaloneWorkspaceId || firstVisibleWorkspaceId();
  if (!workspaceId) throw new Error('No workspace available. Please reload.');

  const model = splitModelKey(state.preferredModelKey || firstAvailableModelKey());
  const snapshot = await pi.createSession({
    workspaceId,
    title: titleFromPrompt(initialPrompt),
    profileId: state.selectedAgentProfileId || 'default',
    ...(model ? { model } : {})
  });

  state.activeSessionId = snapshot.sessionId;
  state.activeSession = snapshot;
  state.draftWorkspaceId = workspaceId;
  upsertSession(snapshot);
  subscribeToSession(snapshot.sessionId);
  render();
  return snapshot;
}

export async function archiveSession(sessionId) {
  if (!sessionId) return;
  const wasActive = sessionId === state.activeSessionId;
  await pi.closeSession(sessionId);
  state.sessions = state.sessions.filter((s) => s.sessionId !== sessionId);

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
    const { runSearch } = await import('../../services/environment.js');
    await runSearch();
  } else {
    render();
  }

  showToast('Chat archived.');
}

export async function waitForSessionToSettle() {
  for (let attempt = 0; attempt < 18; attempt += 1) {
    await refreshActiveSession();
    if (!state.activeSession?.isStreaming) return;
    await delay(180);
  }
}
