// xterm.js-backed terminal panel rendered inside the workspace-review drawer.
// Owns one xterm Terminal per active tab and a TerminalClient that handles
// transport. Designed to be mounted/unmounted on demand — every time the user
// switches into the Terminal tab we either create a new tab or rebind to the
// existing one.
//
// One panel may host many tabs (terminals). Tab IDs are short slugs ("default",
// "tests", "build") that round-trip through the server URL. Keeping them
// renderer-controlled lets the panel reattach to a server-side session after
// a refresh without having to fetch a list first — the user sees their tabs
// exactly where they left them.

import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';

import { pi } from '../../services/ipc.js';
import { state } from '../../state/store.js';
import { TerminalClient } from './terminal-client.js';
import { showToast } from '../../ui/toast.js';
import { isFeatureEnabled } from '../../lib/project-types.js';

const TERMINAL_THEMES = {
  dark: {
    background: '#0b0d12',
    foreground: '#e6edf3',
    cursor: '#a3e0ff',
    cursorAccent: '#0b0d12',
    selectionBackground: 'rgba(120, 160, 230, 0.35)',
    black: '#1d2026', red: '#ff6b8a', green: '#5fcf86', yellow: '#f1c971',
    blue: '#6cb6ff', magenta: '#c39bff', cyan: '#56d8c1', white: '#cdd6e2',
    brightBlack: '#5a6376', brightRed: '#ff90a8', brightGreen: '#86e2a3',
    brightYellow: '#f8d98c', brightBlue: '#9bd0ff', brightMagenta: '#d6b8ff',
    brightCyan: '#7ce6d4', brightWhite: '#ffffff'
  },
  light: {
    background: '#fafaf7', foreground: '#1f2024', cursor: '#bf7743',
    cursorAccent: '#fafaf7', selectionBackground: 'rgba(191, 119, 67, 0.25)',
    black: '#2c2e33', red: '#c14056', green: '#1f8654', yellow: '#a0651b',
    blue: '#1f6db1', magenta: '#7a3aa3', cyan: '#137a83', white: '#3a3d44',
    brightBlack: '#5a5d65', brightRed: '#d6555b', brightGreen: '#359868',
    brightYellow: '#bf8233', brightBlue: '#3382c2', brightMagenta: '#9659bf',
    brightCyan: '#1f9ba6', brightWhite: '#1c1d22'
  }
};

const FONT_STACK = '"JetBrains Mono", "Fira Code", "Cascadia Mono", "Menlo", "Consolas", monospace';

export function workspaceTerminalsEnabled(workspace) {
  if (!workspace) return false;
  return isFeatureEnabled(workspace, 'terminal');
}

function pickTheme() {
  const dark = !document.body.dataset.theme || ['terminal', 'noir', 'tokyo', 'carbon'].includes(document.body.dataset.theme);
  return dark ? TERMINAL_THEMES.dark : TERMINAL_THEMES.light;
}

function nextDefaultTabId(existing) {
  if (!existing.length) return 'default';
  let n = 2;
  while (existing.includes(`shell-${n}`)) n += 1;
  return `shell-${n}`;
}

class TerminalTab {
  constructor({ workspaceId, terminalId, container, onStatusChange, onExit }) {
    this.workspaceId = workspaceId;
    this.terminalId = terminalId;
    this.container = container;
    this._onStatusChange = onStatusChange;
    this._onExit = onExit;
    this._snapshot = null;
    this._status = 'idle';

    this.terminal = new Terminal({
      cursorBlink: true,
      cursorStyle: 'bar',
      fontFamily: FONT_STACK,
      fontSize: 13,
      lineHeight: 1.2,
      letterSpacing: 0,
      scrollback: 8_000,
      allowProposedApi: true,
      theme: pickTheme(),
      windowsMode: navigator.platform?.startsWith('Win'),
      convertEol: false
    });
    this.fitAddon = new FitAddon();
    this.terminal.loadAddon(this.fitAddon);
    this.terminal.loadAddon(new WebLinksAddon((event, uri) => {
      if (event.button !== 0) return;
      try { pi.openExternal(uri); }
      catch (err) { showToast(err.message || 'Could not open link.', 'error'); }
    }));

    this.terminal.open(container);
    this.terminal.attachCustomKeyEventHandler((event) => {
      // Let the host page handle Ctrl+C as a copy when text is selected, just
      // like a real terminal. xterm normally swallows it as SIGINT.
      if (event.type === 'keydown' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        if (this.terminal.hasSelection()) {
          const selection = this.terminal.getSelection();
          if (selection) {
            navigator.clipboard?.writeText(selection).catch(() => { /* fallback to default */ });
            return false;
          }
        }
      }
      // Let Ctrl+Shift+V paste from clipboard.
      if (event.type === 'keydown' && event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
        navigator.clipboard?.readText().then((text) => {
          if (text) this.client?.send(text);
        }).catch(() => { /* clipboard denied */ });
        return false;
      }
      return true;
    });
    this._fitTimer = null;
    queueMicrotask(() => this.fit());

    this.client = new TerminalClient({
      pi,
      workspaceId,
      terminalId,
      cols: this.terminal.cols,
      rows: this.terminal.rows,
      onStatus: (status) => {
        this._status = status;
        this._onStatusChange?.(this);
      },
      onSnapshot: (snapshot) => {
        this._snapshot = snapshot;
        this._onStatusChange?.(this);
      },
      onHistory: (history) => {
        // Replay history. The CSI 2J / cursor-home reset before the write
        // mirrors the t3code behaviour and keeps the second-attach view tidy
        // when the existing buffer overlaps.
        this.terminal.reset();
        this.terminal.write(history);
      },
      onOutput: (chunk) => {
        if (chunk === 'c') { this.terminal.clear(); return; }
        this.terminal.write(chunk);
      },
      onExit: ({ exitCode, exitSignal }) => {
        this.terminal.write(`\r\n\x1b[2m[process exited code=${exitCode ?? '?'}${exitSignal != null ? ` signal=${exitSignal}` : ''}]\x1b[m\r\n`);
        this._onExit?.(this);
      },
      onError: (err) => {
        const message = err?.message || String(err);
        this.terminal.write(`\r\n\x1b[31m[terminal error] ${message}\x1b[m\r\n`);
      }
    });
    this._dataDisposable = this.terminal.onData((data) => this.client.send(data));
    this._resizeDisposable = this.terminal.onResize(({ cols, rows }) => this.client.resize(cols, rows));
  }

  get status() { return this._status; }
  get snapshot() { return this._snapshot; }

  applyTheme() {
    this.terminal.options.theme = pickTheme();
  }

  fit() {
    try {
      this.fitAddon.fit();
    } catch {
      // Container may have zero size during the initial render — try again on
      // the next frame.
      if (this._fitTimer) clearTimeout(this._fitTimer);
      this._fitTimer = setTimeout(() => { this._fitTimer = null; try { this.fitAddon.fit(); } catch { /* still hidden */ } }, 50);
    }
  }

  focus() {
    this.terminal.focus();
  }

  async start() {
    await this.client.start();
    this.fit();
  }

  async destroy() {
    if (this._fitTimer) clearTimeout(this._fitTimer);
    this._dataDisposable?.dispose();
    this._resizeDisposable?.dispose();
    try { await this.client.destroy(); } catch { /* ignore */ }
    try { this.terminal.dispose(); } catch { /* ignore */ }
  }
}

export class WorkspaceTerminalPanel {
  constructor({ workspaceId, mountEl }) {
    if (!workspaceId) throw new Error('WorkspaceTerminalPanel: workspaceId required');
    if (!mountEl) throw new Error('WorkspaceTerminalPanel: mountEl required');
    this.workspaceId = workspaceId;
    this.mountEl = mountEl;
    this.mountEl.classList.add('terminal-panel');
    this.mountEl.innerHTML = `
      <div class="terminal-panel-toolbar" data-role="toolbar">
        <div class="terminal-tab-strip" role="tablist" data-role="tabs"></div>
        <div class="terminal-panel-actions">
          <button type="button" class="ghost-icon-btn" data-action="add" title="New terminal">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19"/>
              <line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          </button>
          <button type="button" class="ghost-icon-btn" data-action="clear" title="Clear (Ctrl+L)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <path d="M3 6h18"/>
              <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
            </svg>
          </button>
          <button type="button" class="ghost-icon-btn" data-action="kill" title="Kill terminal">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <line x1="6" y1="6" x2="18" y2="18"/>
              <line x1="6" y1="18" x2="18" y2="6"/>
            </svg>
          </button>
        </div>
      </div>
      <div class="terminal-panel-status" data-role="status" aria-live="polite"></div>
      <div class="terminal-panel-stage" data-role="stage"></div>
    `;
    this._tabsEl = this.mountEl.querySelector('[data-role="tabs"]');
    this._stageEl = this.mountEl.querySelector('[data-role="stage"]');
    this._statusEl = this.mountEl.querySelector('[data-role="status"]');
    this._tabs = []; // { id, container, tab }
    this._activeId = null;

    this.mountEl.addEventListener('click', (event) => this._handleClick(event));
    this._resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => this._fitActive())
      : null;
    if (this._resizeObserver) this._resizeObserver.observe(this._stageEl);
    this._themeObserver = new MutationObserver(() => {
      for (const entry of this._tabs) entry.tab.applyTheme();
    });
    this._themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
  }

  async ensureFirstTab() {
    if (this._tabs.length) return;
    await this.addTab();
  }

  async addTab(terminalId) {
    const id = terminalId || nextDefaultTabId(this._tabs.map((entry) => entry.id));
    const container = document.createElement('div');
    container.className = 'terminal-tab-host';
    container.dataset.terminalId = id;
    container.style.display = 'none';
    this._stageEl.appendChild(container);
    const tab = new TerminalTab({
      workspaceId: this.workspaceId,
      terminalId: id,
      container,
      onStatusChange: () => this._renderStatus(),
      onExit: () => this._renderStatus()
    });
    this._tabs.push({ id, container, tab });
    this._renderTabs();
    this.activate(id);
    try {
      await tab.start();
    } catch (err) {
      showToast(err.message || 'Could not start terminal', 'error');
    }
    return id;
  }

  activate(id) {
    const target = this._tabs.find((entry) => entry.id === id);
    if (!target) return;
    this._activeId = id;
    for (const entry of this._tabs) {
      entry.container.style.display = entry.id === id ? '' : 'none';
    }
    this._renderTabs();
    this._renderStatus();
    queueMicrotask(() => {
      target.tab.fit();
      target.tab.focus();
    });
  }

  async closeTab(id) {
    const idx = this._tabs.findIndex((entry) => entry.id === id);
    if (idx === -1) return;
    const [removed] = this._tabs.splice(idx, 1);
    try { await removed.tab.destroy(); } catch { /* ignore */ }
    removed.container.remove();
    if (!this._tabs.length) {
      // Recreate a default tab so the panel never sits empty.
      await this.addTab('default');
      return;
    }
    if (this._activeId === id) {
      const next = this._tabs[Math.max(0, idx - 1)] || this._tabs[0];
      this.activate(next.id);
    } else {
      this._renderTabs();
    }
  }

  async destroy() {
    if (this._resizeObserver) this._resizeObserver.disconnect();
    this._themeObserver.disconnect();
    for (const entry of this._tabs) {
      try { await entry.tab.destroy(); } catch { /* ignore */ }
    }
    this._tabs = [];
    this._stageEl.innerHTML = '';
  }

  fit() { this._fitActive(); }
  focus() {
    const active = this._tabs.find((entry) => entry.id === this._activeId);
    active?.tab.focus();
  }

  _activeTab() {
    return this._tabs.find((entry) => entry.id === this._activeId);
  }

  _fitActive() {
    const entry = this._activeTab();
    if (entry) entry.tab.fit();
  }

  _renderTabs() {
    this._tabsEl.innerHTML = this._tabs.map((entry) => {
      const isActive = entry.id === this._activeId;
      const status = entry.tab.status;
      const label = entry.id === 'default' ? 'shell' : entry.id;
      return `
        <button type="button" class="terminal-tab${isActive ? ' active' : ''}" role="tab" aria-selected="${isActive}" data-action="activate" data-id="${entry.id}">
          <span class="terminal-tab-dot terminal-tab-dot-${status}"></span>
          <span class="terminal-tab-label">${label}</span>
          <span class="terminal-tab-close" data-action="close" data-id="${entry.id}" title="Close">×</span>
        </button>
      `;
    }).join('');
  }

  _renderStatus() {
    this._renderTabs();
    const entry = this._activeTab();
    if (!entry) {
      this._statusEl.textContent = '';
      return;
    }
    const snapshot = entry.tab.snapshot;
    const status = entry.tab.status;
    const bits = [];
    if (snapshot?.shell) bits.push(snapshot.shell);
    if (snapshot?.cwd) bits.push(snapshot.cwd);
    if (status && status !== 'open') bits.push(`[${status}]`);
    if (snapshot?.adapter && snapshot.adapter !== 'node-pty') bits.push(`(${snapshot.adapter})`);
    this._statusEl.textContent = bits.join(' · ');
  }

  _handleClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    event.preventDefault();
    const action = target.dataset.action;
    const id = target.dataset.id;
    if (action === 'activate' && id) {
      // Don't activate if the click was on the close X.
      if (event.target.classList.contains('terminal-tab-close')) return;
      this.activate(id);
    } else if (action === 'close' && id) {
      void this.closeTab(id);
    } else if (action === 'add') {
      void this.addTab();
    } else if (action === 'clear') {
      const entry = this._activeTab();
      if (entry) {
        entry.tab.terminal.clear();
        void entry.tab.client.clear();
      }
    } else if (action === 'kill') {
      const entry = this._activeTab();
      if (entry) void this.closeTab(entry.id);
    }
  }
}

// Module-level cache. The workspace-review panel re-creates its body innerHTML
// every render, so we mount the terminal panel once per (workspaceId, host)
// pair and re-attach the existing stage element on subsequent renders. This
// preserves the live xterm instance and the open WebSocket.
const cache = new Map();

export async function mountTerminalSection(host, workspace) {
  if (!host) return null;
  if (!workspace) return null;
  if (!workspaceTerminalsEnabled(workspace)) {
    host.innerHTML = '<div class="review-empty">Terminal is only available on Code projects. Toggle it in Project settings.</div>';
    return null;
  }
  let entry = cache.get(workspace.id);
  if (entry && entry.host !== host) {
    // Move the panel into the new host (workspace-review re-renders frequently).
    host.innerHTML = '';
    host.appendChild(entry.panel.mountEl);
    entry.host = host;
    entry.panel.fit();
    return entry.panel;
  }
  if (!entry) {
    host.innerHTML = '';
    const mountEl = document.createElement('div');
    mountEl.className = 'terminal-panel-host';
    host.appendChild(mountEl);
    const panel = new WorkspaceTerminalPanel({ workspaceId: workspace.id, mountEl });
    entry = { panel, host };
    cache.set(workspace.id, entry);
    await panel.ensureFirstTab();
  }
  entry.panel.fit();
  entry.panel.focus();
  return entry.panel;
}

export async function unmountAllTerminalSections() {
  const entries = [...cache.values()];
  cache.clear();
  for (const entry of entries) {
    try { await entry.panel.destroy(); } catch { /* ignore */ }
  }
}

export function disposeTerminalSection(workspaceId) {
  const entry = cache.get(workspaceId);
  if (!entry) return;
  cache.delete(workspaceId);
  void entry.panel.destroy();
}

// Re-export for tests that want to verify the gating logic without going
// through the live panel.
export { state };
