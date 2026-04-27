const { contextBridge, shell, ipcRenderer } = require('electron');
const path = require('path');

const DEFAULT_SERVER_URL = 'http://localhost:3001';
let currentServerUrl = DEFAULT_SERVER_URL;

function normalizeServerUrl(url) {
  const value = String(url ?? '').trim();
  if (!value) {
    throw new Error('Server URL is required.');
  }

  const withProtocol = /^https?:\/\//i.test(value)
    ? value
    : `http://${value}`;

  return withProtocol.replace(/\/+$/, '');
}

const FETCH_TIMEOUT_MS = 30_000;

async function jsonFetch(path, opts = {}) {
  let response;
  try {
    response = await fetch(`${currentServerUrl}${path}`, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      ...opts
    });
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      throw new Error(`Request timed out after ${FETCH_TIMEOUT_MS / 1000}s: ${path}`);
    }
    throw err;
  }

  if (!response.ok) {
    let message;
    let code = null;
    try {
      const body = await response.json();
      message = body.error;
      // Server-side endpoints attach `code` for cases the UI needs to branch
      // on (e.g. NO_UPSTREAM → offer "set upstream"). Plain Error.message would
      // collapse that to free-text the renderer would have to regex.
      if (typeof body.code === 'string') code = body.code;
    } catch {
      message = response.statusText;
    }
    const err = new Error(message || `HTTP ${response.status}`);
    if (code) err.code = code;
    err.status = response.status;
    throw err;
  }

  if (response.status === 204) {
    return null;
  }

  return await response.json();
}

const api = {
  getDefaultServerUrl: () => DEFAULT_SERVER_URL,
  getServerUrl: () => currentServerUrl,
  setServerUrl: (url) => {
    currentServerUrl = normalizeServerUrl(url);
    return currentServerUrl;
  },
  resetServerUrl: () => {
    currentServerUrl = DEFAULT_SERVER_URL;
    return currentServerUrl;
  },

  getModels: () => jsonFetch('/api/models'),
  getHealth: () => jsonFetch('/api/health'),

  getSettings: () => jsonFetch('/api/settings'),
  updateSettings: (patch) =>
    jsonFetch('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch || {})
    }),

  listWorkspaces: () => jsonFetch('/api/workspaces'),
  // Schema v2: a path is required. The renderer's project modal blocks
  // submission until pickFolder() returns a real folder, so callers should
  // never reach the server with an empty path.
  //
  // Call signature:
  //   addWorkspace(path, title)                — legacy positional
  //   addWorkspace({ path, title, useWorktree, worktreeBase })
  addWorkspace: (pathOrOpts, titleMaybe) => {
    const body = typeof pathOrOpts === 'object' && pathOrOpts !== null
      ? pathOrOpts
      : { path: pathOrOpts, title: titleMaybe };
    return jsonFetch('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify(body)
    });
  },
  renameWorkspace: (id, title) =>
    jsonFetch(`/api/workspaces/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title })
    }),
  updateWorkspace: (id, patch) =>
    jsonFetch(`/api/workspaces/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch || {})
    }),
  listProjectFiles: (id) => jsonFetch(`/api/workspaces/${id}/files`),
  listWorkspaceTree: (id, { limit } = {}) =>
    jsonFetch(`/api/workspaces/${id}/tree${limit ? `?limit=${encodeURIComponent(limit)}` : ''}`),
  getWorkspaceReview: (id) => jsonFetch(`/api/workspaces/${id}/review`),
  getDevServer: (id) => jsonFetch(`/api/workspaces/${id}/dev-server`),
  startDevServer: (id, command) =>
    jsonFetch(`/api/workspaces/${id}/dev-server/start`, {
      method: 'POST',
      body: JSON.stringify({ command })
    }),
  stopDevServer: (id) =>
    jsonFetch(`/api/workspaces/${id}/dev-server/stop`, {
      method: 'POST'
    }),
  createWorkspacePr: (id, options = {}) =>
    jsonFetch(`/api/workspaces/${id}/pr`, {
      method: 'POST',
      body: JSON.stringify(options)
    }),
  generatePrDescription: (id, options = {}) =>
    jsonFetch(`/api/workspaces/${id}/pr/describe`, {
      method: 'POST',
      body: JSON.stringify(options)
    }),
  mergeWorkspaceBranch: (id, targetBranch) =>
    jsonFetch(`/api/workspaces/${id}/merge`, {
      method: 'POST',
      body: JSON.stringify({ targetBranch })
    }),
  rebaseWorkspaceBranch: (id, options = {}) =>
    jsonFetch(`/api/workspaces/${id}/rebase`, {
      method: 'POST',
      body: JSON.stringify(options)
    }),
  initGitRepo: (id) =>
    jsonFetch(`/api/workspaces/${id}/git/init`, { method: 'POST' }),
  listGitBranches: (id) => jsonFetch(`/api/workspaces/${id}/git/branches`),
  checkoutGitBranch: (id, body) =>
    jsonFetch(`/api/workspaces/${id}/git/checkout`, {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  createGitBranch: (id, body) =>
    jsonFetch(`/api/workspaces/${id}/git/branch`, {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  commitWorkspace: (id, body) =>
    jsonFetch(`/api/workspaces/${id}/git/commit`, {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  pushWorkspace: (id, body) =>
    jsonFetch(`/api/workspaces/${id}/git/push`, {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  runWorkspaceCleanup: (id, sessionId) =>
    jsonFetch(`/api/workspaces/${id}/cleanup-run`, {
      method: 'POST',
      body: JSON.stringify({ sessionId })
    }),
  removeWorkspace: (id) =>
    jsonFetch(`/api/workspaces/${id}`, {
      method: 'DELETE'
    }),

  listKanban: (workspaceId) =>
    jsonFetch(`/api/kanban${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  createKanbanIssue: (body) =>
    jsonFetch('/api/kanban/issues', {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  updateKanbanIssue: (id, patch) =>
    jsonFetch(`/api/kanban/issues/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch || {})
    }),
  deleteKanbanIssue: (id) =>
    jsonFetch(`/api/kanban/issues/${id}`, {
      method: 'DELETE'
    }),

  listAgentProfiles: () => jsonFetch('/api/agent-profiles'),
  saveAgentProfile: (body) =>
    jsonFetch('/api/agent-profiles', {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  deleteAgentProfile: (id) =>
    jsonFetch(`/api/agent-profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    }),

  listAutomations: () => jsonFetch('/api/automations'),
  saveAutomation: (body) =>
    jsonFetch('/api/automations', {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  deleteAutomation: (id) =>
    jsonFetch(`/api/automations/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    }),
  runAutomationNow: (id) =>
    jsonFetch(`/api/automations/${encodeURIComponent(id)}/run-now`, {
      method: 'POST'
    }),
  toggleAutomationEnabled: (id, enabled) =>
    jsonFetch(`/api/automations/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled: Boolean(enabled) })
    }),
  previewAutomationRuns: (id, count = 5) =>
    jsonFetch(`/api/automations/${encodeURIComponent(id)}/preview?count=${encodeURIComponent(count)}`),
  previewAutomationFromInput: (payload, count = 5) =>
    jsonFetch('/api/automations/preview', {
      method: 'POST',
      body: JSON.stringify({ ...(payload || {}), count })
    }),

  listSessions: (workspaceId) =>
    jsonFetch(`/api/sessions${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  createSession: (body) =>
    jsonFetch('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  getSession: (id) => jsonFetch(`/api/sessions/${id}`),
  getTranscript: (id) => jsonFetch(`/api/sessions/${id}/transcript`),
  getCommands: (id) => jsonFetch(`/api/sessions/${id}/commands`),
  sendMessage: (id, body) =>
    jsonFetch(`/api/sessions/${id}/message`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  abortSession: (id) =>
    jsonFetch(`/api/sessions/${id}/abort`, {
      method: 'POST'
    }),
  compactSession: (id, customInstructions) =>
    jsonFetch(`/api/sessions/${id}/compact`, {
      method: 'POST',
      body: JSON.stringify({ customInstructions })
    }),
  setSessionModel: (id, body) =>
    jsonFetch(`/api/sessions/${id}/model`, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
  renameSession: (id, title) =>
    jsonFetch(`/api/sessions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title })
    }),
  setThinkingLevel: (id, level) =>
    jsonFetch(`/api/sessions/${id}/thinking-level`, {
      method: 'POST',
      body: JSON.stringify({ level })
    }),
  closeSession: (id) =>
    jsonFetch(`/api/sessions/${id}`, {
      method: 'DELETE'
    }),

  resetAllData: () => jsonFetch('/api/catalog', { method: 'DELETE' }),

  autoTitleSession: (id, force = false) =>
    jsonFetch(`/api/sessions/${id}/auto-title`, {
      method: 'POST',
      body: JSON.stringify({ force })
    }),
  generateSuggestions: (id) =>
    jsonFetch(`/api/sessions/${id}/suggestions`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  clearSuggestions: (id) =>
    jsonFetch(`/api/sessions/${id}/suggestions`, {
      method: 'DELETE'
    }),
  listSessionEntries: (id) => jsonFetch(`/api/sessions/${id}/entries`),
  forkSession: (id, { messageIndex, title } = {}) =>
    jsonFetch(`/api/sessions/${id}/fork`, {
      method: 'POST',
      body: JSON.stringify({ messageIndex, title })
    }),

  respondToApproval: (id, approvalId, decision) =>
    jsonFetch(`/api/sessions/${id}/approvals/${approvalId}`, {
      method: 'POST',
      body: JSON.stringify({ decision })
    }),
  respondToUserInput: (id, requestId, answers) =>
    jsonFetch(`/api/sessions/${id}/user-inputs/${requestId}`, {
      method: 'POST',
      body: JSON.stringify({ answers })
    }),
  explainOption: (id, requestId, { questionText, optionLabel, optionDescription, optionConsequence }) =>
    jsonFetch(`/api/sessions/${id}/user-inputs/${requestId}/explain`, {
      method: 'POST',
      body: JSON.stringify({ questionText, optionLabel, optionDescription, optionConsequence })
    }),
  searchSessions: (query, workspaceId) =>
    jsonFetch(`/api/search?q=${encodeURIComponent(query)}${workspaceId ? `&workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  writeWorkspaceFile: (workspaceId, relativePath, contents) =>
    jsonFetch(`/api/workspaces/${workspaceId}/write-file`, {
      method: 'POST',
      body: JSON.stringify({ relativePath, contents })
    }),

  // Binary file IO. Both endpoints carry base64 strings inside JSON bodies so
  // they cap out at the 20 MB express limit on the server (decks are typically
  // under 5 MB).
  readWorkspaceFileBinary: (workspaceId, relativePath) =>
    jsonFetch(
      `/api/workspaces/${workspaceId}/file-binary?relativePath=${encodeURIComponent(relativePath)}`
    ),
  writeWorkspaceFileBinary: (workspaceId, relativePath, base64) =>
    jsonFetch(`/api/workspaces/${workspaceId}/write-file-binary`, {
      method: 'POST',
      body: JSON.stringify({ relativePath, base64 })
    }),

  // Deck (presentation) APIs — every mutation routes through the server's
  // per-deck mutex; renderer never touches the in-memory zip directly.
  deck: {
    list: (workspaceId) => jsonFetch(`/api/workspaces/${workspaceId}/decks`),
    create: (workspaceId, ownerSessionId, title) =>
      jsonFetch('/api/decks', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, ownerSessionId, title })
      }),
    open: (workspaceId, ownerSessionId, relativePath) =>
      jsonFetch('/api/decks/open', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, ownerSessionId, relativePath })
      }),
    close: (deckId) => jsonFetch(`/api/decks/${deckId}`, { method: 'DELETE' }),
    operation: (deckId, op) =>
      jsonFetch(`/api/decks/${deckId}/operation`, {
        method: 'POST',
        body: JSON.stringify(op)
      }),
    save: (deckId, relativePath) =>
      jsonFetch(`/api/decks/${deckId}/save`, {
        method: 'POST',
        body: JSON.stringify(relativePath ? { relativePath } : {})
      }),
    media: (deckId, base64, mime, originalName) =>
      jsonFetch(`/api/decks/${deckId}/media`, {
        method: 'POST',
        body: JSON.stringify({ base64, mime, originalName })
      }),
    snapshot: (deckId) => jsonFetch(`/api/decks/${deckId}/snapshot`),
    outline: (deckId) => jsonFetch(`/api/decks/${deckId}/outline`),
    slideView: (deckId, slideId) => jsonFetch(`/api/decks/${deckId}/slide/${slideId}`)
  },

  // Document (.docx) APIs — same shape as deck.* and same per-doc mutex
  // contract on the server. Renderer never touches the in-memory zip.
  doc: {
    list: (workspaceId) => jsonFetch(`/api/workspaces/${workspaceId}/docs`),
    create: (workspaceId, ownerSessionId, title) =>
      jsonFetch('/api/docs', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, ownerSessionId, title })
      }),
    open: (workspaceId, ownerSessionId, relativePath) =>
      jsonFetch('/api/docs/open', {
        method: 'POST',
        body: JSON.stringify({ workspaceId, ownerSessionId, relativePath })
      }),
    close: (docId) => jsonFetch(`/api/docs/${docId}`, { method: 'DELETE' }),
    operation: (docId, op) =>
      jsonFetch(`/api/docs/${docId}/operation`, {
        method: 'POST',
        body: JSON.stringify(op)
      }),
    save: (docId, relativePath) =>
      jsonFetch(`/api/docs/${docId}/save`, {
        method: 'POST',
        body: JSON.stringify(relativePath ? { relativePath } : {})
      }),
    snapshot: (docId) => jsonFetch(`/api/docs/${docId}/snapshot`),
    outline: (docId) => jsonFetch(`/api/docs/${docId}/outline`)
  },

  subscribe: (sessionId, { onEvent, onError } = {}) => {
    const source = new EventSource(`${currentServerUrl}/api/sessions/${sessionId}/events`);

    source.onmessage = (event) => {
      try {
        onEvent?.(JSON.parse(event.data));
      } catch (error) {
        onError?.(error);
      }
    };

    source.onerror = (error) => {
      onError?.(error);
    };

    return {
      close: () => source.close()
    };
  },

  // ─── terminal ────────────────────────────────────────────────────────────
  // The terminal feature follows a two-step pattern. First, POST to create or
  // attach to a session — this returns a snapshot + replayable history so
  // xterm has something to render before the WebSocket arrives. Second, open
  // the WebSocket for live IO. Splitting them lets the renderer survive a
  // dropped WS connection (just reopen) without losing terminal state.
  listTerminalSessions: (workspaceId) =>
    jsonFetch(`/api/terminal/sessions${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`),
  openTerminalSession: (body) =>
    jsonFetch('/api/terminal/sessions', {
      method: 'POST',
      body: JSON.stringify(body || {})
    }),
  describeTerminalSession: (workspaceId, terminalId) =>
    jsonFetch(`/api/terminal/sessions/${encodeURIComponent(workspaceId)}/${encodeURIComponent(terminalId)}`),
  resizeTerminalSession: (workspaceId, terminalId, cols, rows) =>
    jsonFetch(`/api/terminal/sessions/${encodeURIComponent(workspaceId)}/${encodeURIComponent(terminalId)}/resize`, {
      method: 'POST',
      body: JSON.stringify({ cols, rows })
    }),
  clearTerminalSession: (workspaceId, terminalId) =>
    jsonFetch(`/api/terminal/sessions/${encodeURIComponent(workspaceId)}/${encodeURIComponent(terminalId)}/clear`, {
      method: 'POST'
    }),
  closeTerminalSession: (workspaceId, terminalId) =>
    jsonFetch(`/api/terminal/sessions/${encodeURIComponent(workspaceId)}/${encodeURIComponent(terminalId)}`, {
      method: 'DELETE'
    }),
  connectTerminalStream: (workspaceId, terminalId, { onMessage, onClose, onError } = {}) => {
    // Translate http(s) origin to ws(s); keeps the renderer agnostic about
    // whether the user reconfigured the server URL via /remote.
    const wsBase = currentServerUrl
      .replace(/^http:/i, 'ws:')
      .replace(/^https:/i, 'wss:');
    const path = `/api/terminal/stream/${encodeURIComponent(workspaceId)}/${encodeURIComponent(terminalId)}`;
    const ws = new WebSocket(`${wsBase}${path}`);
    ws.addEventListener('message', (event) => {
      try {
        onMessage?.(JSON.parse(event.data));
      } catch (err) {
        onError?.(err);
      }
    });
    ws.addEventListener('close', (event) => {
      onClose?.({ code: event.code, reason: event.reason });
    });
    ws.addEventListener('error', (event) => {
      onError?.(event);
    });
    return {
      send: (message) => {
        if (ws.readyState !== WebSocket.OPEN) return false;
        ws.send(JSON.stringify(message));
        return true;
      },
      readyState: () => ws.readyState,
      close: (code, reason) => {
        try { ws.close(code, reason); } catch { /* already closing */ }
      },
      whenOpen: () => new Promise((resolve, reject) => {
        if (ws.readyState === WebSocket.OPEN) return resolve();
        if (ws.readyState === WebSocket.CLOSED) return reject(new Error('socket already closed'));
        ws.addEventListener('open', () => resolve(), { once: true });
        ws.addEventListener('error', () => reject(new Error('socket failed to open')), { once: true });
      })
    };
  },

  // ─── browser ─────────────────────────────────────────────────────────────
  // Per-chat headful Chromium browser. Two surfaces:
  //   · `pi.browser.*`  REST + WebSocket helpers used by the right-side dock.
  //   · The agent talks to the same backend through the `browser_act` tool;
  //     gestures the user makes in the dock and tool calls the agent makes
  //     end up in the same BrowserManager. See server/lib/browser/.
  browser: {
    detectInstalled: () => jsonFetch('/api/browser/installed'),
    listSessions: () => jsonFetch('/api/browser/sessions'),
    open: (body) =>
      jsonFetch('/api/browser/sessions', {
        method: 'POST',
        body: JSON.stringify(body || {})
      }),
    describe: (chatSessionId) =>
      jsonFetch(`/api/browser/sessions/${encodeURIComponent(chatSessionId)}`),
    close: (chatSessionId) =>
      jsonFetch(`/api/browser/sessions/${encodeURIComponent(chatSessionId)}`, {
        method: 'DELETE'
      }),
    resize: (chatSessionId, width, height) =>
      jsonFetch(`/api/browser/sessions/${encodeURIComponent(chatSessionId)}/resize`, {
        method: 'POST',
        body: JSON.stringify({ width, height })
      }),
    clearProfile: (chatSessionId) =>
      jsonFetch(`/api/browser/sessions/${encodeURIComponent(chatSessionId)}/profile/clear`, {
        method: 'POST'
      }),
    navigate: (chatSessionId, url, waitUntil) =>
      jsonFetch(`/api/browser/sessions/${encodeURIComponent(chatSessionId)}/navigate`, {
        method: 'POST',
        body: JSON.stringify({ url, waitUntil })
      }),
    newTab: (chatSessionId, url) =>
      jsonFetch(`/api/browser/sessions/${encodeURIComponent(chatSessionId)}/tabs`, {
        method: 'POST',
        body: JSON.stringify({ url })
      }),
    switchTab: (chatSessionId, index) =>
      jsonFetch(`/api/browser/sessions/${encodeURIComponent(chatSessionId)}/tabs/switch`, {
        method: 'POST',
        body: JSON.stringify({ index })
      }),
    closeTab: (chatSessionId, index) =>
      jsonFetch(`/api/browser/sessions/${encodeURIComponent(chatSessionId)}/tabs/close`, {
        method: 'POST',
        body: JSON.stringify({ index })
      }),
    connectStream: (chatSessionId, { onMessage, onClose, onError } = {}) => {
      // Translate http(s) → ws(s) so users that re-pointed the server URL
      // still get the right scheme. Mirror the terminal stream contract.
      const wsBase = currentServerUrl
        .replace(/^http:/i, 'ws:')
        .replace(/^https:/i, 'wss:');
      const path = `/api/browser/stream/${encodeURIComponent(chatSessionId)}`;
      const ws = new WebSocket(`${wsBase}${path}`);
      ws.addEventListener('message', (event) => {
        try { onMessage?.(JSON.parse(event.data)); }
        catch (err) { onError?.(err); }
      });
      ws.addEventListener('close', (event) => {
        onClose?.({ code: event.code, reason: event.reason });
      });
      ws.addEventListener('error', (event) => {
        onError?.(event);
      });
      return {
        send: (message) => {
          if (ws.readyState !== WebSocket.OPEN) return false;
          ws.send(JSON.stringify(message));
          return true;
        },
        readyState: () => ws.readyState,
        close: (code, reason) => {
          try { ws.close(code, reason); } catch { /* already closing */ }
        },
        whenOpen: () => new Promise((resolve, reject) => {
          if (ws.readyState === WebSocket.OPEN) return resolve();
          if (ws.readyState === WebSocket.CLOSED) return reject(new Error('socket already closed'));
          ws.addEventListener('open', () => resolve(), { once: true });
          ws.addEventListener('error', () => reject(new Error('socket failed to open')), { once: true });
        })
      };
    }
  },

  listAgentTypes: () => jsonFetch('/api/agent-types'),
  listSkills: () => jsonFetch('/api/skills'),

  listSubagents: (parentSessionId) =>
    jsonFetch(`/api/subagents${parentSessionId ? `?parentSessionId=${encodeURIComponent(parentSessionId)}` : ''}`),
  getSubagentResult: (id) => jsonFetch(`/api/subagents/${id}`),
  steerSubagent: (id, message) =>
    jsonFetch(`/api/subagents/${id}/steer`, {
      method: 'POST',
      body: JSON.stringify({ message })
    }),
  abortSubagent: (id) =>
    jsonFetch(`/api/subagents/${id}`, { method: 'DELETE' }),
  pauseSubagent: (id) =>
    jsonFetch(`/api/subagents/${id}/pause`, { method: 'POST' }),
  resumeSubagent: (id) =>
    jsonFetch(`/api/subagents/${id}/resume`, { method: 'POST' }),
  prioritizeSubagent: (id) =>
    jsonFetch(`/api/subagents/${id}/prioritize`, { method: 'POST' }),

  openPath: (filePath) => {
    if (typeof filePath !== 'string') {
      throw new Error('openPath: filePath must be a string');
    }
    // Block anything that looks like a URL (e.g. file://, http://, javascript://)
    if (/^[a-zA-Z][a-zA-Z0-9+\-.]*:\/\//i.test(filePath)) {
      throw new Error(`openPath: refusing URL-shaped argument: ${filePath}`);
    }
    // Must be an absolute path
    if (!path.isAbsolute(filePath)) {
      throw new Error(`openPath: path must be absolute, got: ${filePath}`);
    }
    // Reject paths that contain .. segments after normalization
    const normalized = path.normalize(filePath);
    if (normalized !== filePath && normalized.includes('..')) {
      throw new Error(`openPath: path traversal detected in: ${filePath}`);
    }
    const segments = filePath.split(/[\\/]/);
    if (segments.includes('..')) {
      throw new Error(`openPath: path traversal detected in: ${filePath}`);
    }
    return shell.openPath(filePath);
  },
  // Native folder picker. Returns an absolute path or null if the user cancels.
  // The renderer cannot show OS dialogs directly — this hops to the main
  // process via IPC, where main.js handles 'pick-folder'.
  pickFolder: async (options) => {
    const opts = options && typeof options === 'object' ? options : {};
    const safeOptions = {
      title: typeof opts.title === 'string' ? opts.title : undefined,
      defaultPath: typeof opts.defaultPath === 'string' ? opts.defaultPath : undefined
    };
    const result = await ipcRenderer.invoke('pick-folder', safeOptions);
    return typeof result === 'string' ? result : null;
  },
  openExternal: (url) => {
    if (typeof url !== 'string') {
      throw new Error('openExternal: url must be a string');
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`openExternal: invalid URL: ${url}`);
    }
    const ALLOWED_PROTOCOLS = ['https:', 'http:', 'mailto:'];
    if (!ALLOWED_PROTOCOLS.includes(parsed.protocol)) {
      throw new Error(
        `openExternal: protocol '${parsed.protocol}' is not allowed. ` +
        `Allowed: ${ALLOWED_PROTOCOLS.join(', ')}`
      );
    }
    return shell.openExternal(url);
  },

  // Window controls for the in-app custom title bar. The Electron main
  // process owns the BrowserWindow handle; the renderer drives min/max/
  // close through these IPC invokes. `onMaximizedChanged` returns an
  // unsubscribe so the renderer can clean up listeners on hot reload.
  window: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximizeToggle: () => ipcRenderer.invoke('window:maximize-toggle'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    platform: process.platform,
    onMaximizedChanged: (handler) => {
      if (typeof handler !== 'function') {
        throw new Error('onMaximizedChanged: handler must be a function');
      }
      const listener = (_event, value) => {
        try { handler(Boolean(value)); }
        catch (err) { console.error('[preload] window maximize listener threw:', err); }
      };
      ipcRenderer.on('window:maximized-changed', listener);
      return () => ipcRenderer.removeListener('window:maximized-changed', listener);
    }
  }
};

contextBridge.exposeInMainWorld('pi', api);
