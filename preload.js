const { contextBridge, shell } = require('electron');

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

async function jsonFetch(path, opts = {}) {
  const response = await fetch(`${currentServerUrl}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...opts
  });

  if (!response.ok) {
    let message;
    try {
      message = (await response.json()).error;
    } catch {
      message = response.statusText;
    }
    throw new Error(message || `HTTP ${response.status}`);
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
  addWorkspace: (path, title) =>
    jsonFetch('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ path, title })
    }),
  renameWorkspace: (id, title) =>
    jsonFetch(`/api/workspaces/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title })
    }),
  listProjectFiles: (id) => jsonFetch(`/api/workspaces/${id}/files`),
  removeWorkspace: (id) =>
    jsonFetch(`/api/workspaces/${id}`, {
      method: 'DELETE'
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

  openPath: (filePath) => shell.openPath(filePath),
  openExternal: (url) => shell.openExternal(url)
};

contextBridge.exposeInMainWorld('pi', api);
