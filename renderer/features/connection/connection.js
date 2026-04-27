// Backend connection state — drives the header reconnect pill and acts as
// a single chokepoint for "we lost the server" / "we got it back" signals.
//
// Why this module exists at all:
//
// In dev the Express backend runs under `node --watch`, so it bounces on
// every server-file save. Each bounce produces a 1–4 s window where the
// renderer's fetches reject with `TypeError: Failed to fetch`
// (ERR_CONNECTION_REFUSED) and the open SSE EventSource fires `onerror`.
// Before this module existed, that window flooded the console with
// unhandled rejections and `Error: Failed to fetch` lines, and the user
// had no UI cue that the freeze was a transient backend bounce vs an app
// crash. The fix is twofold:
//
//   1. Code paths that talk to the backend call `markBackendDown(err)` on
//      a network failure instead of throwing, and `markBackendUp()` on
//      the next success. The store flips `state.backendStatus` between
//      'connected' and 'reconnecting'; the SSE EventSource auto-reconnects
//      under the hood and triggers a refresh once the server is back.
//
//   2. `renderConnectionPill()` paints a small yellow pill into
//      #connectionPill in the chat header. We deliberately don't show
//      anything in the 'connected' state — the pill only appears while
//      we're reaching for the backend, so it never adds visual noise to
//      the happy path.
//
// The module is intentionally tiny: no fetches, no timers, no SSE work.
// The owners of those (session.js, environment.js, composer.js) call in
// when *they* observe a network outcome — that keeps the "are we online"
// signal collocated with the actual proof rather than racing a heartbeat.

import { state, render } from '../../state/store.js';
import { escapeHtml } from '../../lib/format.js';

// Internal helper — keep the reason short enough to fit in the title
// attribute. Network errors all have similar wording across browsers.
function summarizeReason(err) {
  if (!err) return 'Backend unreachable';
  const message = typeof err.message === 'string' ? err.message : String(err);
  if (!message) return 'Backend unreachable';
  // Trim and cap so the tooltip can't grow unboundedly from a server
  // stack trace that snuck through.
  return message.length > 140 ? message.slice(0, 137) + '…' : message;
}

// Called by anyone who observes a network failure (refresh, send, SSE).
// Idempotent — re-calling while we're already 'reconnecting' just refreshes
// the reason. We deliberately don't render() if nothing changed; the pill
// flickers otherwise on rapid retry loops.
export function markBackendDown(err) {
  const nextReason = summarizeReason(err);
  if (state.backendStatus === 'reconnecting' && state.backendStatusReason === nextReason) {
    return;
  }
  state.backendStatus = 'reconnecting';
  state.backendStatusReason = nextReason;
  render();
}

// Called by anyone who observes a successful backend response. We don't
// distinguish "first success after a blip" from "success while already
// connected" — both collapse to the connected state, which is what the
// user wants to see.
export function markBackendUp() {
  if (state.backendStatus === 'connected' && state.backendStatusReason === null) return;
  state.backendStatus = 'connected';
  state.backendStatusReason = null;
  render();
}

// Public read accessor — mostly for tests and feature flags. The renderer
// itself just calls `renderConnectionPill()` and reads `state.backendStatus`.
export function getBackendStatus() {
  return { status: state.backendStatus, reason: state.backendStatusReason };
}

// Pill renderer — main.js wires this into the renderer's pass alongside
// `renderOfficeConnectionPill` so it repaints whenever any state changes.
export function renderConnectionPill() {
  const host = document.getElementById('connectionPill');
  if (!host) return;
  if (state.backendStatus !== 'reconnecting') {
    host.classList.add('hidden');
    host.innerHTML = '';
    host.removeAttribute('title');
    return;
  }
  host.classList.remove('hidden');
  const reason = state.backendStatusReason || 'Backend unreachable';
  host.setAttribute('title', `Reconnecting to backend — ${reason}`);
  // Single span — no popover or button. The pill is informational; the
  // user's recovery action is "wait" or "restart the dev server", not
  // "click me". A button would only invite mis-clicks.
  host.innerHTML = `
    <span class="connection-pill" role="status" aria-live="polite">
      <span class="connection-pill-dot" aria-hidden="true"></span>
      <span class="connection-pill-label">Reconnecting…</span>
      <span class="visually-hidden">${escapeHtml(reason)}</span>
    </span>
  `;
}
