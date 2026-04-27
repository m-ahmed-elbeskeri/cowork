// Pure helpers for the composer's stale-session self-heal path. Kept
// dependency-free (no DOM, no IPC, no state) so the unit tests can import
// them in plain Node and the composer keeps a single source of truth for
// "is this an Unknown session error?" / "what payload should we send?".

// The server's PiDriver throws `Error: Unknown session: <uuid>` from
// getSessionRecord whenever the requested session ID is missing from the
// in-memory Map. preload.js promotes that string to err.message, so any
// caller (composer submit, queue flush, refresh) can detect the case with
// a substring check. Centralising that check keeps the heuristic in one
// place — change it here and every recovery path agrees.
export function isUnknownSessionError(err) {
  if (!err || typeof err.message !== 'string') return false;
  return err.message.includes('Unknown session');
}

// Detect "the backend is unreachable" — the dev server bouncing on a code
// edit, an EADDRINUSE-during-restart race, a laptop losing wifi, etc.
// Symptoms vary by browser/Electron build:
//
//   • fetch() rejects with TypeError "Failed to fetch" (Chromium)
//   • fetch() rejects with TypeError "NetworkError when attempting to fetch"
//   • preload.js wraps AbortSignal.timeout into "Request timed out after 30s"
//   • Connection refused / reset surfaces as TypeError with message "Failed to fetch"
//
// We deliberately *don't* match HTTP errors (4xx/5xx) — those mean the
// server answered, just unhappily, and they have their own recovery paths
// (Unknown session → clearUnknownSession; 4xx with a body → toast). The
// "network down" state has no body and no status, so we key off the
// TypeError shape and the canonical message strings.
export function isNetworkError(err) {
  if (!err) return false;
  // err.status is set by preload.js on HTTP errors. If it exists the
  // server responded, so this is not a network outage.
  if (typeof err.status === 'number') return false;
  const message = typeof err.message === 'string' ? err.message : '';
  if (!message) return false;
  if (message === 'Failed to fetch') return true;
  if (message.startsWith('NetworkError')) return true;
  if (message.startsWith('Request timed out after')) return true;
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT/.test(message)) return true;
  // Electron sometimes surfaces these as plain TypeError with no message
  // at all — fall back to the constructor name.
  if (err.name === 'TypeError' && message === '') return true;
  return false;
}

// Build the body the server expects on POST /api/sessions/:id/message.
// Pure — takes an already-resolved session snapshot, the wrapped outgoing
// text, the attachment array, and the disabled-tools array. The composer
// rebuilds this against a fresh session on retry, so the output must depend
// only on its inputs (in particular, `deliverAs` flips when retrying against
// a brand-new session whose `isStreaming` is false).
export function buildMessagePayload(session, outgoingText, attachments = [], disallowedTools = []) {
  const followUp = Boolean(session && session.isStreaming);
  const tools = disallowedTools.length ? { disallowedTools: [...disallowedTools] } : {};

  if (attachments.length === 0) {
    return {
      text: outgoingText,
      deliverAs: followUp ? 'followUp' : undefined,
      ...tools
    };
  }

  const contentBlocks = [];
  for (const att of attachments) {
    if (typeof att?.type === 'string' && att.type.startsWith('image/')) {
      contentBlocks.push({ type: 'image_url', image_url: { url: att.dataUrl } });
    } else {
      const fallbackBody = att?.textContent || att?.dataUrl || '';
      contentBlocks.push({ type: 'text', text: `[File: ${att?.name ?? 'attachment'}]\n${fallbackBody}` });
    }
  }
  contentBlocks.push({ type: 'text', text: outgoingText });

  return {
    content: contentBlocks,
    deliverAs: followUp ? 'followUp' : undefined,
    ...tools
  };
}
