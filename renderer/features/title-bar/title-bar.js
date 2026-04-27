// In-app title bar wiring.
//
// Replaces the OS-native window chrome (Electron BrowserWindow is created
// with `frame:false` — see main.js). This module:
//   • Wires the minimize / maximize-restore / close buttons to the IPC
//     bridge installed by preload.js (window.pi.window.*).
//   • Listens for the maximize-state change event from main and toggles
//     `data-maximized` on the title-bar element so CSS can swap the
//     maximize/restore icons.
//   • Adds a sidebar drawer toggle for narrow viewports — clicking the
//     hamburger sets `body[data-sidebar-drawer]`. The CSS in
//     components/title-bar.css and styles/layout.css owns the actual
//     show/hide animation.
//   • Tracks viewport breakpoints so the drawer is auto-closed when the
//     window is widened past the breakpoint (avoids ghost open state).
//   • Stamps `body[data-platform]` so platform-specific CSS (the macOS
//     traffic-light spacing in title-bar.css) can target reliably.
//
// All listeners are idempotent — calling init() twice is a no-op (we use
// dataset flags to dedupe). That matches the rest of the renderer's init
// posture and survives Vite HMR cleanly.

import { pi } from '../../services/ipc.js';

const NARROW_BREAKPOINT_PX = 980;

let unsubscribeMaximized = null;

export function initTitleBar() {
  const titleBar = document.getElementById('titleBar');
  if (!titleBar) return;
  if (titleBar.dataset.initialized === '1') return;
  titleBar.dataset.initialized = '1';

  // Mark the platform on <body> so CSS can hide our right-side controls on
  // macOS (where Electron keeps the native traffic-light buttons).
  const platform = pi?.window?.platform || (typeof navigator !== 'undefined' ? detectPlatform() : 'unknown');
  document.body.dataset.platform = platform;

  bindButtons(titleBar);
  bindHamburger();
  bindBreakpointWatcher();

  // Subscribe to maximize state changes from the main process so the
  // maximize/restore icon stays accurate after the user double-clicks the
  // drag region (which Electron auto-handles) or uses the OS shortcut.
  if (pi?.window?.onMaximizedChanged) {
    unsubscribeMaximized?.();
    unsubscribeMaximized = pi.window.onMaximizedChanged((isMaximized) => {
      titleBar.dataset.maximized = String(Boolean(isMaximized));
    });
  }

  // Initial sync — the renderer may have hot-reloaded after the window was
  // already maximized.
  if (pi?.window?.isMaximized) {
    pi.window.isMaximized()
      .then((value) => {
        titleBar.dataset.maximized = String(Boolean(value));
      })
      .catch((err) => {
        console.warn('[title-bar] isMaximized failed:', err?.message || err);
      });
  }
}

function detectPlatform() {
  // Best-effort fallback for non-Electron contexts (e.g. tests that mount
  // index.html in a regular browser). Returns one of darwin / win32 / linux.
  const ua = navigator.userAgent || '';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'darwin';
  if (/Windows/i.test(ua)) return 'win32';
  return 'linux';
}

function bindButtons(titleBar) {
  const minBtn = titleBar.querySelector('#winMinimizeBtn');
  const maxBtn = titleBar.querySelector('#winMaximizeBtn');
  const closeBtn = titleBar.querySelector('#winCloseBtn');

  // Defensively no-op if the bridge isn't there. This keeps the renderer
  // testable in a plain browser (the buttons just don't do anything).
  const safeInvoke = (label, fn) => {
    if (typeof fn !== 'function') return;
    Promise.resolve()
      .then(() => fn())
      .catch((err) => console.warn(`[title-bar] ${label} failed:`, err?.message || err));
  };

  if (minBtn) {
    minBtn.addEventListener('click', () => safeInvoke('minimize', pi?.window?.minimize));
  }
  if (maxBtn) {
    maxBtn.addEventListener('click', () => safeInvoke('maximizeToggle', pi?.window?.maximizeToggle));
  }
  if (closeBtn) {
    closeBtn.addEventListener('click', () => safeInvoke('close', pi?.window?.close));
  }

  // Double-click on the empty drag region toggles maximize, mirroring the
  // OS-native title bar behaviour. Listening on the title bar root and
  // checking the target keeps `.no-drag` regions immune.
  titleBar.addEventListener('dblclick', (event) => {
    if (event.target.closest('.no-drag')) return;
    safeInvoke('maximizeToggle', pi?.window?.maximizeToggle);
  });
}

function bindHamburger() {
  const menuBtn = document.getElementById('titleBarMenuBtn');
  const scrim = document.getElementById('sidebarScrim');

  if (menuBtn) {
    menuBtn.addEventListener('click', () => {
      const isOpen = document.body.dataset.sidebarDrawer === 'open';
      setDrawer(!isOpen);
    });
  }
  if (scrim) {
    scrim.addEventListener('click', () => setDrawer(false));
  }

  // Esc closes the drawer (mirrors how modals close). Bound on document so
  // it works regardless of focus.
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && document.body.dataset.sidebarDrawer === 'open') {
      setDrawer(false);
    }
  });

  // Tapping a sidebar action on a narrow viewport should auto-close the
  // drawer — otherwise the chosen item is hidden behind the panel that
  // just slid open. Delegated on the sidebar so future buttons inherit.
  const sidebar = document.querySelector('.app-sidebar');
  if (sidebar) {
    sidebar.addEventListener('click', (event) => {
      if (window.innerWidth > NARROW_BREAKPOINT_PX) return;
      // Don't auto-close while the user is in the middle of typing in the
      // search box or renaming a thread.
      if (event.target.closest('input, textarea, [contenteditable="true"], [data-rename-input]')) return;
      // Drawer-relevant triggers: any button or session/project row.
      const trigger = event.target.closest('button, [data-action="open-session"], [data-session-row], [data-project-row]');
      if (!trigger) return;
      // The collapse button only makes sense on wide layouts; ignore.
      if (trigger.id === 'sidebarToggleBtn') return;
      setDrawer(false);
    });
  }
}

export function setDrawer(open) {
  if (open) {
    document.body.dataset.sidebarDrawer = 'open';
  } else {
    delete document.body.dataset.sidebarDrawer;
  }
}

function bindBreakpointWatcher() {
  // When the window is resized past the narrow breakpoint, the drawer
  // would otherwise stay flagged open and trap the scrim under the now-
  // docked sidebar. Close it eagerly.
  const mq = typeof window.matchMedia === 'function'
    ? window.matchMedia(`(max-width: ${NARROW_BREAKPOINT_PX}px)`)
    : null;
  if (!mq) return;
  const onChange = (event) => {
    if (!event.matches) setDrawer(false);
  };
  // matchMedia.addEventListener is the modern API; addListener is kept for
  // older Electron embedders. We attach both so HMR doesn't break either.
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
  else if (typeof mq.addListener === 'function') mq.addListener(onChange);
}
