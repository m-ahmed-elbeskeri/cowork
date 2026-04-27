// Header scroll-collapse hook.
//
// The chat-header is permanently visible at the top of the chat-stage; what
// we detect here is whether the messages container has scrolled past a
// small threshold, in which case we add `.is-stuck` to the header and set
// `state.headerStuck = true`. Compact-mode CSS in components/header.css
// uses that class to demote the header (smaller padding, hidden breadcrumb
// + status line, condensed controls).
//
// Implementation: a scroll listener on the messages container, throttled
// via requestAnimationFrame so we never run more than once per paint. The
// threshold uses an 8px deadband so flicking up by a pixel doesn't cause
// the header to ping back and forth.

import { state } from '../../state/store.js';

const STICK_THRESHOLD_PX = 8;
const UNSTICK_THRESHOLD_PX = 2;

let scheduled = false;
let attached = false;

// Compute the scrollTop of whatever element is actually scrolling messages.
// In normal renders this is `#messagesContainer`; in some legacy layouts the
// container itself doesn't scroll and the chat-stage does. We accept both
// without asking.
function activeScrollTop(messagesContainer) {
  if (!messagesContainer) return 0;
  return Math.max(0, messagesContainer.scrollTop || 0);
}

function measureAndApply(headerEl, messagesContainer) {
  scheduled = false;
  if (!headerEl || !messagesContainer) return;
  const scrollTop = activeScrollTop(messagesContainer);
  const wasStuck = headerEl.classList.contains('is-stuck');
  let nextStuck = wasStuck;
  if (!wasStuck && scrollTop > STICK_THRESHOLD_PX) nextStuck = true;
  else if (wasStuck && scrollTop < UNSTICK_THRESHOLD_PX) nextStuck = false;
  if (nextStuck === wasStuck) return;
  headerEl.classList.toggle('is-stuck', nextStuck);
  headerEl.dataset.stuck = String(nextStuck);
  state.headerStuck = nextStuck;
}

function schedule(headerEl, messagesContainer) {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => measureAndApply(headerEl, messagesContainer));
}

// Wire the sticky observer. Idempotent — calling twice does nothing on the
// second call. Pass the elements explicitly so this function stays
// dependency-free (the hot reloader in dev re-runs initializers).
export function initStickyHeader({ headerEl, messagesContainer } = {}) {
  if (attached) return;
  if (!headerEl || !messagesContainer) return;
  attached = true;

  const onScroll = () => schedule(headerEl, messagesContainer);
  messagesContainer.addEventListener('scroll', onScroll, { passive: true });

  // ResizeObserver catches programmatic scroll resets (e.g. switching
  // sessions); without it the header would remain in compact mode after
  // jumping into a fresh chat.
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => schedule(headerEl, messagesContainer));
    ro.observe(messagesContainer);
  }

  // Initial paint — call once so a session restored mid-scroll lands in
  // the right state without needing a user scroll event.
  schedule(headerEl, messagesContainer);
}

// Programmatic reset — used by session.js when a new chat is opened, since
// the messages container's scrollTop drops to 0 but the scroll event may
// not fire on every browser (notably Electron under some Chromium builds).
export function resetStickyHeader(headerEl) {
  if (!headerEl) return;
  if (headerEl.classList.contains('is-stuck')) {
    headerEl.classList.remove('is-stuck');
    headerEl.dataset.stuck = 'false';
    state.headerStuck = false;
  }
}
