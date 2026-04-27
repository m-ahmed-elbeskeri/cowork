// Office handoff — launches the user's real Word / PowerPoint with the
// chosen file, after which the Cowork add-in's task pane (sideloaded
// separately, see scripts/install-addin.{ps1,sh}) connects back to the
// backend's /api/office/socket and hosts the chat there.
//
// This module owns:
//   · openPptInOffice(workspaceId, relativePath) — launches PowerPoint
//   · openDocInOffice(workspaceId, relativePath) — launches Word
//   · openPptPickerForOffice() / openDocPickerForOffice() — picker
//     variant of the existing pickers, but the picked file goes to Office
//     instead of the in-app editor
//   · refreshOfficeConnections() + getOfficeConnections() — polled list
//     of live add-in sessions, used by the connection pill
//
// Why we don't open the file ourselves first: PowerPoint/Word lock the
// file the moment they open it. If we touched the in-memory zip pipeline
// (driver.openDeck/openDoc), we'd race the Office process. The handoff
// path deliberately bypasses driver.openDeck — when the add-in connects,
// the bridge mints a fresh chat session whose tool surface is the
// office_* family, which talks to the open Office window via Office.js.

import { state, render } from '../../state/store.js';
import { activeWorkspace } from '../../state/helpers.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { openPicker } from '../ppt-editor/picker.js';
import { openPicker as openDocPicker } from '../doc-editor/picker.js';

// ─── public API ─────────────────────────────────────────────────────────

export async function openPptInOffice({ relativePath } = {}) {
  if (!relativePath) {
    openPptPickerForOffice();
    return;
  }
  await launchInOffice('PowerPoint', relativePath);
}

export async function openDocInOffice({ relativePath } = {}) {
  if (!relativePath) {
    openDocPickerForOffice();
    return;
  }
  await launchInOffice('Word', relativePath);
}

export function openPptPickerForOffice() {
  openPicker({
    onPick: ({ relativePath }) => openPptInOffice({ relativePath })
  });
}

export function openDocPickerForOffice() {
  openDocPicker({
    onPick: ({ relativePath }) => openDocInOffice({ relativePath })
  });
}

// ─── connection pill (polled) ───────────────────────────────────────────

const POLL_INTERVAL_MS = 4000;
let pollTimer = null;

export function startOfficeConnectionPolling() {
  // Cheap GET; the endpoint returns an in-memory snapshot. Stops on its
  // own when the user signs out (state.activeServerUrl null) or closes
  // the app — we don't need explicit teardown.
  if (pollTimer) return;
  refreshOfficeConnections();
  pollTimer = setInterval(refreshOfficeConnections, POLL_INTERVAL_MS);
}

export function stopOfficeConnectionPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

export async function refreshOfficeConnections() {
  try {
    const res = await fetch(`${state.activeServerUrl || 'http://localhost:3001'}/api/office/connections`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const next = Array.isArray(body.connections) ? body.connections : [];
    // Only re-render when the list actually changed — avoids needless
    // paints on every 4 s tick.
    const prev = state.officeConnections || [];
    if (!shallowEqualConnections(prev, next)) {
      state.officeConnections = next;
      render();
    }
  } catch {
    // Backend down or wrong port — clear so the pill hides.
    if ((state.officeConnections || []).length) {
      state.officeConnections = [];
      render();
    }
  }
}

export function getOfficeConnections() {
  return state.officeConnections || [];
}

// ─── pill render ────────────────────────────────────────────────────────

export function renderOfficeConnectionPill() {
  const host = document.getElementById('officeConnectionPill');
  if (!host) return;
  const connections = getOfficeConnections();
  if (!connections.length) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }
  host.classList.remove('hidden');
  // One pill summarises all live sessions so the header stays compact;
  // hover/click expands into a popover listing each one.
  const total = connections.length;
  const label = total === 1
    ? `Live in ${escapeHtml(connections[0].host)}${connections[0].filename ? ' · ' + escapeHtml(truncate(connections[0].filename, 22)) : ''}`
    : `${total} Office sessions live`;
  host.innerHTML = `
    <button type="button" class="office-pill" id="officePillBtn" aria-haspopup="true" aria-expanded="${state.officePopover?.open ? 'true' : 'false'}" title="Open the popover for details">
      <span class="office-pill-dot" aria-hidden="true"></span>
      <span class="office-pill-label">${label}</span>
    </button>
    ${state.officePopover?.open ? renderPopover(connections) : ''}
  `;
  const btn = host.querySelector('#officePillBtn');
  if (btn) btn.addEventListener('click', () => {
    state.officePopover = { open: !state.officePopover?.open };
    render();
  });
  // Wire popover row clicks (focus that session by activating the matching
  // chat in the sidebar, if it exists).
  for (const row of host.querySelectorAll('[data-office-session]')) {
    row.addEventListener('click', async () => {
      const sid = row.getAttribute('data-office-session');
      if (sid) {
        const { openSession } = await import('../session/session.js');
        await openSession(sid);
        state.officePopover = { open: false };
        render();
      }
    });
  }
}

function renderPopover(connections) {
  return `
    <div class="office-popover" role="dialog" aria-label="Live Office sessions">
      <header class="office-popover-head">
        <span>Live in Office</span>
      </header>
      <ul class="office-popover-list">
        ${connections.map(connectionRow).join('')}
      </ul>
      <footer class="office-popover-foot">
        Each row is a Word/PowerPoint window with the Cowork sidebar attached.
      </footer>
    </div>
  `;
}

function connectionRow(c) {
  const filename = c.filename || '(no file)';
  return `
    <li>
      <button type="button" class="office-popover-row" data-office-session="${escapeHtml(c.sessionId)}">
        <span class="office-popover-host">${escapeHtml(c.host)}</span>
        <span class="office-popover-file">${escapeHtml(truncate(filename, 28))}</span>
        <span class="office-popover-pending">${c.pendingCount > 0 ? c.pendingCount + ' pending' : 'idle'}</span>
      </button>
    </li>
  `;
}

// ─── internals ──────────────────────────────────────────────────────────

async function launchInOffice(host, relativePath) {
  const ws = activeWorkspace();
  if (!ws) {
    showToast('Pick a project in the sidebar first.', 'error');
    return;
  }
  // We need an absolute path on disk — the picker returns a workspace-
  // relative path. Resolve it via the workspace's known root.
  const root = ws.dataDir || ws.path;
  if (!root) {
    showToast('This workspace has no on-disk root, so we can\'t open it in Office.', 'error');
    return;
  }
  const absolutePath = joinPath(root, relativePath);

  // Snapshot the file list of currently-connected add-ins BEFORE launching
  // so the post-launch check can tell which connection (if any) is the
  // freshly-spawned Word/PowerPoint window. Without this snapshot we'd
  // false-positive whenever any other Office window is already paired.
  const connectedBefore = new Set((state.officeConnections || []).map((c) => c.clientId));

  showToast(`Opening ${truncate(relativePath, 32)} in ${host}…`);
  try {
    // pi.openPath validates absoluteness + traversal in preload, so the
    // renderer can pass user-derived paths safely.
    const result = await pi.openPath(absolutePath);
    // Electron's shell.openPath returns '' on success and an error string
    // on failure. The most common failure: the host isn't installed.
    if (result) {
      showToast(`${host} couldn't open the file: ${result}. Is ${host} installed?`, 'error');
      return;
    }
    showToast(`${host} is launching. The Cowork sidebar will appear once the file is open.`);

    // Kick a refresh so the pill picks up the connection ASAP, then a
    // delayed health-check that prompts the user to sideload if no new
    // connection arrives. 10 s is comfortably longer than a cold Word
    // start (~3-6 s on most machines) plus the add-in's WS handshake.
    setTimeout(refreshOfficeConnections, 1500);
    setTimeout(() => verifyOrPromptSideload(host, connectedBefore), 10_000);
  } catch (err) {
    showToast(`Couldn't launch ${host}: ${err.message || err}`, 'error');
  }
}

// Check whether a fresh add-in connection from the right host appeared
// within the verification window. If not, the most likely cause is that
// the add-in was never sideloaded — surface that with a copyable command
// so the user knows exactly what to do next.
async function verifyOrPromptSideload(expectedHost, connectedBefore) {
  // Force one final refresh in case the polling tick hasn't run yet.
  await refreshOfficeConnections();
  const fresh = (state.officeConnections || []).find(
    (c) => !connectedBefore.has(c.clientId) && c.host === expectedHost
  );
  if (fresh) return; // Sidebar connected — silent success.

  // Build a host-specific instruction. The sideload command is platform-
  // dependent; isWindows() decides which one to surface. Toast the headline
  // and dump the full guidance into the chat input so the user can read +
  // act on it without opening the README.
  const cmd = isWindows()
    ? '.\\scripts\\install-addin.ps1'
    : './scripts/install-addin.sh';
  showToast(
    `${expectedHost} opened but the Cowork sidebar didn't connect. Most likely the add-in isn't sideloaded yet — run ${cmd} from the project folder, then close + reopen ${expectedHost}.`,
    'error'
  );
}

// Path joiner that survives Windows backslashes coming from the workspace
// root + forward slashes from the picker. We don't import 'path' — that's
// a Node module, not available in the browser-side renderer.
function joinPath(a, b) {
  const left = String(a).replace(/[\\/]+$/, '');
  const right = String(b).replace(/^[\\/]+/, '').replace(/\//g, isWindows() ? '\\' : '/');
  return left + (isWindows() ? '\\' : '/') + right;
}

function isWindows() {
  // navigator.userAgentData.platform is the modern API; userAgent fallback
  // covers older Electron releases.
  if (navigator.userAgentData && typeof navigator.userAgentData.platform === 'string') {
    return /win/i.test(navigator.userAgentData.platform);
  }
  return /win/i.test(navigator.userAgent || '');
}

function shallowEqualConnections(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].sessionId !== b[i].sessionId) return false;
    if (a[i].pendingCount !== b[i].pendingCount) return false;
    if (a[i].filename !== b[i].filename) return false;
  }
  return true;
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function truncate(s, n) {
  return s && s.length > n ? s.slice(0, n - 1) + '…' : s;
}
