// Right-side browser dock. One instance per app, shows the live screencast
// of the *active chat's* browser. Toggled from the top-right header
// button — see `header/header.js` for the trigger and `app.dock` state.
//
// The dock is mounted lazily into <body> on first open. We don't tear the
// DOM down on close — the canvas stays mounted so re-opening the dock
// shows frames immediately without waiting for a fresh WS handshake.
// Closing the dock does, however, stop the BrowserClient (which closes
// the WS); the server-side browser stays open so re-attaching is fast.
//
// ── State model ──────────────────────────────────────────────────────────
// One BrowserClient per chat session, cached in `clientsByChatId`. When
// the active chat changes, we detach the old client (stop its WS, keep
// its frame data on the hidden canvas) and attach the new chat's
// client (or build one if it doesn't exist yet).
//
// ── Input forwarding ─────────────────────────────────────────────────────
// The canvas captures pointer + keyboard events. Coordinates are scaled
// from the canvas's *displayed* size to the browser's *viewport* size
// before forwarding so a 600px-wide dock displaying a 1280-wide page
// still clicks the right pixel.
//
// ── Why JPEG-into-canvas instead of <img> ────────────────────────────────
// `<img src="data:image/jpeg;base64,…">` works but allocates a fresh
// HTMLImageElement per frame (Chrome's GC keeps a live decode queue,
// dock latency drifts up to seconds under load). A single OffscreenImage
// + canvas drawImage path stays at 30fps.

import { pi } from '../../services/ipc.js';
import { state, render } from '../../state/store.js';
import { BrowserClient } from './browser-client.js';
import { showToast } from '../../ui/toast.js';

const DOCK_DEFAULT_WIDTH_PX = 520;
const DOCK_MIN_WIDTH_PX = 360;
const DOCK_MAX_WIDTH_FRACTION = 0.6;   // never take more than 60% of the window

// Keys are chat session ids. Values are { client, lastSnapshot } records.
const clientsByChatId = new Map();
let dockEl = null;
let canvasEl = null;
let urlInputEl = null;
let titleEl = null;
let tabStripEl = null;
let modeBadgeEl = null;
let activeClient = null;
let activeSnapshot = null;
let resizeObserver = null;

// Single reusable image — frame draw path bypasses the GC.
const frameImage = typeof Image !== 'undefined' ? new Image() : null;

export function isBrowserDockOpen() {
  return Boolean(state.browserDock && state.browserDock.open);
}

// Public toggle — bound to the header button.
export async function toggleBrowserDock() {
  if (!state.browserDock) state.browserDock = defaultDockState();
  state.browserDock.open = !state.browserDock.open;
  if (state.browserDock.open) {
    ensureMounted();
    await attachToActiveChat();
    document.body.classList.add('browser-dock-open');
  } else {
    detachActiveClient();
    document.body.classList.remove('browser-dock-open');
    if (dockEl) dockEl.classList.add('hidden');
  }
  render();
}

// Called by the session feature whenever the active chat changes. If the
// dock is open, we swap the streamed view to the new chat's browser. If
// closed, we just remember to attach when it next opens.
export async function onActiveChatChanged() {
  if (!isBrowserDockOpen()) return;
  await attachToActiveChat();
}

// Called when a chat session is closed (on the server). Drop our client
// + cached snapshot. Server already torn down the browser.
export function onChatSessionClosed(chatSessionId) {
  const record = clientsByChatId.get(chatSessionId);
  if (!record) return;
  try { record.client.stop({ closeServerSession: false }); } catch { /* ignore */ }
  clientsByChatId.delete(chatSessionId);
  if (activeClient === record.client) {
    activeClient = null;
    activeSnapshot = null;
    clearCanvas();
  }
}

function defaultDockState() {
  // Width persists across opens but is recomputed against the window
  // each render so a small window doesn't get stuck with a too-wide dock.
  return {
    open: false,
    widthPx: DOCK_DEFAULT_WIDTH_PX,
    status: 'idle'
  };
}

function ensureMounted() {
  if (dockEl) {
    dockEl.classList.remove('hidden');
    return;
  }
  dockEl = document.createElement('aside');
  dockEl.className = 'browser-dock';
  dockEl.setAttribute('role', 'complementary');
  dockEl.setAttribute('aria-label', 'Chat browser');
  dockEl.style.setProperty('--browser-dock-width', `${state.browserDock.widthPx}px`);
  dockEl.innerHTML = `
    <div class="browser-dock-resizer" data-role="dock-resize" aria-hidden="true"></div>
    <header class="browser-dock-head">
      <div class="browser-dock-mode" data-role="dock-mode" title="Browser mode">user</div>
      <div class="browser-dock-address">
        <button type="button" class="browser-dock-back" data-role="dock-back" title="Back" aria-label="Back">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <button type="button" class="browser-dock-fwd" data-role="dock-fwd" title="Forward" aria-label="Forward">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
        <button type="button" class="browser-dock-reload" data-role="dock-reload" title="Reload" aria-label="Reload">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        </button>
        <input type="url" class="browser-dock-url" data-role="dock-url" placeholder="Enter a URL or search" spellcheck="false">
      </div>
      <div class="browser-dock-actions">
        <button type="button" class="browser-dock-newtab" data-role="dock-newtab" title="New tab" aria-label="New tab">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        </button>
        <button type="button" class="browser-dock-close" data-role="dock-close" title="Hide browser" aria-label="Hide browser">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
    </header>
    <nav class="browser-dock-tabs" data-role="dock-tabs" aria-label="Browser tabs"></nav>
    <div class="browser-dock-stage" data-role="dock-stage" tabindex="0">
      <canvas class="browser-dock-canvas" data-role="dock-canvas"></canvas>
      <div class="browser-dock-overlay" data-role="dock-overlay"></div>
    </div>
    <footer class="browser-dock-foot">
      <span class="browser-dock-title" data-role="dock-title">No browser session.</span>
      <span class="browser-dock-status" data-role="dock-status">idle</span>
    </footer>
  `;
  document.body.appendChild(dockEl);

  canvasEl = dockEl.querySelector('[data-role="dock-canvas"]');
  urlInputEl = dockEl.querySelector('[data-role="dock-url"]');
  titleEl = dockEl.querySelector('[data-role="dock-title"]');
  tabStripEl = dockEl.querySelector('[data-role="dock-tabs"]');
  modeBadgeEl = dockEl.querySelector('[data-role="dock-mode"]');

  bindDockEvents();
  bindResizer();
}

function bindDockEvents() {
  dockEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-role]');
    if (!button) return;
    switch (button.dataset.role) {
      case 'dock-close':
        toggleBrowserDock();
        break;
      case 'dock-back':
        if (activeClient) activeClient.key('down', { key: 'BrowserBack', modifiers: 0 });
        break;
      case 'dock-fwd':
        if (activeClient) activeClient.key('down', { key: 'BrowserForward', modifiers: 0 });
        break;
      case 'dock-reload':
        if (activeClient) activeClient.key('down', { key: 'F5' });
        break;
      case 'dock-newtab':
        if (activeClient) activeClient.newTab(promptForUrl());
        break;
      default:
        break;
    }
  });

  // Address bar — Enter navigates.
  urlInputEl.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const url = urlInputEl.value.trim();
    if (!url || !activeClient) return;
    activeClient.navigate(url);
  });

  // Tab strip click → switch / close.
  tabStripEl.addEventListener('click', (event) => {
    const tab = event.target.closest('[data-tab-index]');
    if (!tab) return;
    const idx = Number(tab.dataset.tabIndex);
    if (event.target.closest('[data-tab-close]')) {
      activeClient?.closeTab(idx);
      return;
    }
    activeClient?.switchTab(idx);
  });

  // Pointer + keyboard forwarding.
  bindCanvasInput();
}

function bindCanvasInput() {
  if (!canvasEl) return;
  const stage = dockEl.querySelector('[data-role="dock-stage"]');

  // Map a pointer event in CSS pixels to the browser's logical viewport.
  const toViewport = (event) => {
    const rect = canvasEl.getBoundingClientRect();
    if (!rect.width || !rect.height || !activeSnapshot?.viewport) return null;
    const vw = activeSnapshot.viewport.width;
    const vh = activeSnapshot.viewport.height;
    const x = ((event.clientX - rect.left) / rect.width) * vw;
    const y = ((event.clientY - rect.top) / rect.height) * vh;
    return { x: Math.round(x), y: Math.round(y) };
  };

  const buttonName = (e) => {
    if (e.button === 1) return 'middle';
    if (e.button === 2) return 'right';
    return 'left';
  };

  canvasEl.addEventListener('pointermove', (event) => {
    if (!activeClient) return;
    const p = toViewport(event); if (!p) return;
    activeClient.mouse('move', { x: p.x, y: p.y });
  });
  canvasEl.addEventListener('pointerdown', (event) => {
    if (!activeClient) return;
    canvasEl.setPointerCapture?.(event.pointerId);
    stage.focus();
    const p = toViewport(event); if (!p) return;
    activeClient.mouse('down', { x: p.x, y: p.y, button: buttonName(event), clickCount: event.detail || 1 });
  });
  canvasEl.addEventListener('pointerup', (event) => {
    if (!activeClient) return;
    const p = toViewport(event); if (!p) return;
    activeClient.mouse('up', { x: p.x, y: p.y, button: buttonName(event), clickCount: event.detail || 1 });
  });
  canvasEl.addEventListener('contextmenu', (event) => event.preventDefault());
  canvasEl.addEventListener('wheel', (event) => {
    if (!activeClient) return;
    event.preventDefault();
    const p = toViewport(event); if (!p) return;
    activeClient.mouse('wheel', {
      x: p.x, y: p.y,
      deltaX: event.deltaX,
      deltaY: event.deltaY
    });
  }, { passive: false });

  // Keyboard — only forward when the stage is focused so the dock doesn't
  // steal global shortcuts (Ctrl+K palette, Ctrl+L address bar focus, …).
  stage.addEventListener('keydown', (event) => {
    if (!activeClient) return;
    // Don't capture devtools / app-level shortcuts.
    if ((event.ctrlKey || event.metaKey) && ['Tab', 'w', 'W', 'q', 'Q'].includes(event.key)) return;
    event.preventDefault();
    activeClient.key('down', {
      key: event.key,
      code: event.code,
      modifiers: encodeModifiers(event)
    });
    // For printable characters, also send a `char` event so inputs that
    // listen to `keypress`/`input` get the value.
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
      activeClient.key('char', { text: event.key });
    }
  });
  stage.addEventListener('keyup', (event) => {
    if (!activeClient) return;
    event.preventDefault();
    activeClient.key('up', {
      key: event.key,
      code: event.code,
      modifiers: encodeModifiers(event)
    });
  });
}

function encodeModifiers(event) {
  // CDP modifier bitfield: 1=alt, 2=ctrl, 4=meta, 8=shift.
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
}

function bindResizer() {
  const grip = dockEl.querySelector('[data-role="dock-resize"]');
  if (!grip) return;
  let dragging = false;
  let startX = 0;
  let startWidth = 0;

  grip.addEventListener('pointerdown', (event) => {
    dragging = true;
    startX = event.clientX;
    startWidth = dockEl.getBoundingClientRect().width;
    grip.setPointerCapture(event.pointerId);
    document.body.classList.add('dock-resizing');
  });
  grip.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const next = Math.max(
      DOCK_MIN_WIDTH_PX,
      Math.min(window.innerWidth * DOCK_MAX_WIDTH_FRACTION, startWidth + (startX - event.clientX))
    );
    dockEl.style.setProperty('--browser-dock-width', `${next}px`);
    state.browserDock.widthPx = next;
    if (activeClient && activeSnapshot) {
      // Resize the server-side viewport too so screencasts come back at
      // the right native resolution. Debounced inside the client.
      activeClient.resize(Math.round(next * window.devicePixelRatio || next), activeSnapshot.viewport.height);
    }
  });
  grip.addEventListener('pointerup', () => {
    dragging = false;
    document.body.classList.remove('dock-resizing');
  });
}

// Pick the best chat to attach to.
function activeChatId() {
  return state.activeSessionId || null;
}

async function attachToActiveChat() {
  const chatId = activeChatId();
  if (!chatId) {
    setStatus('idle');
    setTitle('No active chat. Open or start a chat to use the browser.');
    detachActiveClient();
    clearCanvas();
    return;
  }
  // Reuse a cached client if we have one.
  let record = clientsByChatId.get(chatId);
  if (!record) {
    record = await buildClient(chatId);
    if (!record) return;     // build failed — error toast already shown.
    clientsByChatId.set(chatId, record);
  }
  // Detach the previous client's stage handlers — they share the same
  // canvas, so we don't need to remount, just point at the new client.
  detachActiveClient();
  activeClient = record.client;
  activeSnapshot = record.lastSnapshot || null;
  refreshHeader();
  setStatus('attached');
  // Re-establish the WS if it was closed during the previous detach.
  try { await activeClient.start(); }
  catch (err) {
    setStatus('error');
    showToast(`Browser open failed: ${err.message}`, 'error');
  }
}

async function buildClient(chatSessionId) {
  try {
    // Pull the user's saved choice from the settings tab, fall back to
    // detection-based defaults if no setting is set yet (first launch).
    const saved = (state.settings && state.settings.browser) || {};
    let preferredMode = saved.mode || 'user';
    let preferredEngine = saved.engine || 'auto';
    if (!saved.mode) {
      // No saved value — pick `user` if there's something to mirror,
      // `sandbox` otherwise. Non-fatal if probe fails.
      try {
        const probe = await pi.browser.detectInstalled();
        if (!probe?.installed) preferredMode = 'sandbox';
      } catch { /* ignore */ }
    }

    const client = new BrowserClient({
      pi,
      chatSessionId,
      mode: preferredMode,
      engine: preferredEngine,
      viewportWidth: state.browserDock.widthPx * (window.devicePixelRatio || 1),
      viewportHeight: 800,
      onStatus: (status) => setStatus(status),
      onSnapshot: (snap) => {
        const rec = clientsByChatId.get(chatSessionId);
        if (rec) rec.lastSnapshot = snap;
        if (activeClient && activeClient.chatSessionId === chatSessionId) {
          activeSnapshot = snap;
          refreshHeader();
        }
      },
      onFrame: ({ frameId, data }) => {
        if (!activeClient || activeClient.chatSessionId !== chatSessionId) return;
        drawFrame(data);
        // Ack only after the canvas accepted the frame so Chromium paces
        // the stream against our paint loop.
        activeClient.ack(frameId);
      },
      onError: (err) => {
        if (err?.message) showToast(`Browser: ${err.message}`, 'error');
      },
      onClosed: () => {
        clearCanvas();
        setStatus('closed');
      }
    });
    return { client, lastSnapshot: null };
  } catch (err) {
    showToast(`Browser unavailable: ${err.message}`, 'error');
    return null;
  }
}

function detachActiveClient() {
  if (!activeClient) return;
  try { activeClient.stop({ closeServerSession: false }); } catch { /* ignore */ }
  activeClient = null;
  activeSnapshot = null;
}

function refreshHeader() {
  if (!dockEl) return;
  if (!activeSnapshot) {
    setTitle('No browser session.');
    if (urlInputEl) urlInputEl.value = '';
    if (modeBadgeEl) modeBadgeEl.textContent = 'idle';
    if (tabStripEl) tabStripEl.innerHTML = '';
    return;
  }
  const tab = activeSnapshot.tabs?.[activeSnapshot.activeTabIndex];
  if (urlInputEl) urlInputEl.value = tab?.url || '';
  setTitle(tab?.title || tab?.url || 'New tab');
  if (modeBadgeEl) {
    modeBadgeEl.textContent = activeSnapshot.profileSource
      ? `${activeSnapshot.mode} · ${activeSnapshot.profileSource.split(' ')[0]}`
      : activeSnapshot.mode;
  }
  if (tabStripEl) {
    tabStripEl.innerHTML = (activeSnapshot.tabs || [])
      .map((t) => `
        <div class="browser-dock-tab${t.active ? ' active' : ''}" data-tab-index="${t.index}" title="${escapeAttr(t.url || '')}">
          <span class="browser-dock-tab-title">${escapeText(t.title || t.url || 'New tab')}</span>
          <button type="button" class="browser-dock-tab-close" data-tab-close aria-label="Close tab">×</button>
        </div>
      `).join('');
  }
}

function setStatus(status) {
  if (!dockEl) return;
  const el = dockEl.querySelector('[data-role="dock-status"]');
  if (el) el.textContent = status;
  if (state.browserDock) state.browserDock.status = status;
}

function setTitle(text) {
  if (!titleEl) return;
  titleEl.textContent = text;
}

// ─── frame drawing ──────────────────────────────────────────────────────────

let pendingFrame = null;

function drawFrame(base64) {
  if (!canvasEl || !frameImage) return;
  // Coalesce: if we're already mid-decode and a newer frame arrives,
  // throw the older one away. Latency wins over completeness.
  pendingFrame = base64;
  if (frameImage.__drawing) return;
  frameImage.__drawing = true;

  const start = (data) => {
    frameImage.onload = () => {
      const ctx = canvasEl.getContext('2d');
      // Match the canvas's backing-store size to the natural image size so
      // we don't blur. CSS sizes the canvas separately via .browser-dock-canvas.
      if (canvasEl.width !== frameImage.naturalWidth) canvasEl.width = frameImage.naturalWidth;
      if (canvasEl.height !== frameImage.naturalHeight) canvasEl.height = frameImage.naturalHeight;
      ctx.drawImage(frameImage, 0, 0);
      // If a newer frame arrived during decode, kick it.
      if (pendingFrame && pendingFrame !== data) {
        const next = pendingFrame;
        pendingFrame = null;
        start(next);
      } else {
        pendingFrame = null;
        frameImage.__drawing = false;
      }
    };
    frameImage.onerror = () => {
      frameImage.__drawing = false;
      pendingFrame = null;
    };
    frameImage.src = `data:image/jpeg;base64,${data}`;
  };
  start(base64);
}

function clearCanvas() {
  if (!canvasEl) return;
  const ctx = canvasEl.getContext('2d');
  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
}

// ─── tiny helpers ──────────────────────────────────────────────────────────

function promptForUrl() {
  // The user can leave it blank for an about:blank tab.
  return undefined;
}
function escapeText(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}
function escapeAttr(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
