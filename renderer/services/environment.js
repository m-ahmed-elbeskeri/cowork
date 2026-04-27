// Environment bootstrap + remote switching. Owns all calls that reshape the
// top-level "which server are we talking to" portion of state.

import { state, render } from '../state/store.js';
import { STORAGE_KEYS } from '../state/constants.js';
import { pi } from './ipc.js';
import { showToast } from '../ui/toast.js';
import { loadJson, saveJson, remove as lsRemove } from '../lib/storage.js';
import { deriveRemoteLabel } from '../lib/format.js';
import {
  sortSessions,
  standaloneWorkspaceStorageKey,
  findWorkspace,
  firstVisibleWorkspaceId
} from '../state/helpers.js';
import { groupModelsByProvider } from './models.js';
import { renderSidebar } from '../features/sidebar/sidebar.js';

// ─── models refresh ──────────────────────────────────────────────────────────

export async function refreshModels() {
  try {
    const modelsResponse = await pi.getModels();
    state.models = modelsResponse.models || [];
    state.groupedModels = modelsResponse.grouped || groupModelsByProvider(state.models);
    render();
  } catch {
    // server unreachable — leave stale data
  }
}

// ─── sidebar search over all sessions ────────────────────────────────────────

export async function runSearch() {
  const query = state.searchQuery;
  if (!query) {
    state.searchResults = [];
    renderSidebar();
    return;
  }

  try {
    const response = await pi.searchSessions(query);
    if (state.searchQuery !== query) return;
    state.searchResults = response.results || [];
    renderSidebar();
  } catch (error) {
    showToast(error.message || 'Search failed.', 'error');
  }
}

// ─── environment boot ────────────────────────────────────────────────────────

// `lifecycle` is injected by main.js so this service doesn't import from
// session.js (which would be a cycle — session imports environment for
// ensureStandaloneWorkspace).
let lifecycle = {
  clearSubscription: () => {},
  clearLocalQueue: () => {},
  refreshActiveSession: async () => {},
  startDraft: () => {}
};

export function bindSessionLifecycle(api) {
  lifecycle = { ...lifecycle, ...api };
}

export async function initializeEnvironment(allowFallback) {
  state.isBooting = true;
  render();

  try {
    const [
      healthResponse,
      modelsResponse,
      workspacesResponse,
      sessionsResponse,
      settingsResponse,
      skillsResponse,
      profilesResponse
    ] = await Promise.all([
      pi.getHealth(),
      pi.getModels(),
      pi.listWorkspaces(),
      pi.listSessions(),
      pi.getSettings().catch(() => ({ settings: state.settings })),
      pi.listSkills().catch(() => ({ skills: [] })),
      pi.listAgentProfiles().catch(() => ({ profiles: [] }))
    ]);

    state.activeServerUrl = pi.getServerUrl();
    state.health = healthResponse;
    state.models = modelsResponse.models || [];
    state.groupedModels = modelsResponse.grouped || groupModelsByProvider(state.models);
    state.workspaces = workspacesResponse.workspaces || [];
    state.sessions = sortSessions(sessionsResponse.sessions || []);
    if (settingsResponse?.settings) {
      state.settings = { ...state.settings, ...settingsResponse.settings };
    }
    state.skills = skillsResponse?.skills || [];
    state.agentProfiles = profilesResponse?.profiles || [];
    if (!state.agentProfiles.some((profile) => profile.id === state.selectedAgentProfileId)) {
      state.selectedAgentProfileId = state.agentProfiles[0]?.id || 'default';
      localStorage.setItem(STORAGE_KEYS.selectedAgentProfile, state.selectedAgentProfileId);
    }

    await ensureStandaloneWorkspace();

    if (state.searchQuery) await runSearch();

    if (state.activeSessionId && !state.sessions.some((s) => s.sessionId === state.activeSessionId)) {
      lifecycle.clearSubscription();
      lifecycle.clearLocalQueue();
      state.activeSessionId = null;
      state.activeSession = null;
      state.transcript = [];
      state.transcriptStats = null;
      state.commands = { tools: [], activeTools: [] };
    }

    if (!state.draftWorkspaceId || !findWorkspace(state.draftWorkspaceId)) {
      state.draftWorkspaceId = state.standaloneWorkspaceId || firstVisibleWorkspaceId();
    }

    if (state.activeSessionId) await lifecycle.refreshActiveSession();
    else render();
  } catch (error) {
    if (allowFallback && pi.getServerUrl() !== state.defaultServerUrl) {
      pi.resetServerUrl();
      state.activeServerUrl = state.defaultServerUrl;
      lsRemove(STORAGE_KEYS.activeRemote);
      showToast('Saved remote was unavailable, so the app returned to local.', 'error');
      await initializeEnvironment(false);
      return;
    }
    throw error;
  } finally {
    state.isBooting = false;
    render();
  }
}

export async function ensureStandaloneWorkspace() {
  const storageKey = standaloneWorkspaceStorageKey(pi.getServerUrl());
  const storedId = localStorage.getItem(storageKey);

  let standalone =
    state.workspaces.find((w) => w.id === storedId) ||
    state.workspaces.find((w) => !w.linked && /^(standalone|default|new project)$/i.test(w.title));

  if (!standalone) {
    standalone = await pi.addWorkspace(undefined, 'Standalone');
    const refreshed = await pi.listWorkspaces();
    state.workspaces = refreshed.workspaces || [];
  }

  state.standaloneWorkspaceId = standalone.id;
  localStorage.setItem(storageKey, standalone.id);
}

export async function connectToRemote(url, label) {
  const previousUrl = pi.getServerUrl();
  try {
    const normalizedUrl = pi.setServerUrl(url);
    const health = await pi.getHealth();

    state.health = health;
    state.activeServerUrl = normalizedUrl;
    rememberRemote({
      url: normalizedUrl,
      label: label || health.environment?.label || deriveRemoteLabel(normalizedUrl),
      lastUsedAt: new Date().toISOString()
    });
    saveJson(STORAGE_KEYS.activeRemote, {
      url: normalizedUrl,
      label: label || health.environment?.label || deriveRemoteLabel(normalizedUrl)
    });

    lifecycle.clearSubscription();
    lifecycle.clearLocalQueue();
    state.activeSessionId = null;
    state.activeSession = null;
    state.transcript = [];
    state.transcriptStats = null;
    state.commands = { tools: [], activeTools: [] };

    await initializeEnvironment(false);
    lifecycle.startDraft(state.standaloneWorkspaceId);
    showToast(`Connected to ${label || health.environment?.label || normalizedUrl}.`);
  } catch (error) {
    try {
      if (previousUrl === state.defaultServerUrl) pi.resetServerUrl();
      else pi.setServerUrl(previousUrl);
    } catch {}
    state.activeServerUrl = pi.getServerUrl();
    throw error;
  }
}

export async function switchToLocalEnvironment() {
  try {
    pi.resetServerUrl();
    state.activeServerUrl = state.defaultServerUrl;
    lsRemove(STORAGE_KEYS.activeRemote);
    lifecycle.clearSubscription();
    lifecycle.clearLocalQueue();
    state.activeSessionId = null;
    state.activeSession = null;
    state.transcript = [];
    state.transcriptStats = null;
    state.commands = { tools: [], activeTools: [] };
    await initializeEnvironment(false);
    lifecycle.startDraft(state.standaloneWorkspaceId);
    showToast('Switched back to the local environment.');
  } catch (error) {
    showToast(error.message || 'Unable to switch back to local.', 'error');
  }
}

export function rememberRemote(remote) {
  const next = [remote, ...state.remotes.filter((item) => item.url !== remote.url)]
    .slice(0, 8)
    .sort((left, right) => new Date(right.lastUsedAt) - new Date(left.lastUsedAt));
  state.remotes = next;
  saveJson(STORAGE_KEYS.remotes, next);
}

export function restoreRemotePreference() {
  const saved = loadJson(STORAGE_KEYS.activeRemote, null);
  if (!saved?.url) {
    state.activeServerUrl = pi.getServerUrl();
    return;
  }
  try {
    pi.setServerUrl(saved.url);
    state.activeServerUrl = pi.getServerUrl();
  } catch {
    pi.resetServerUrl();
    state.activeServerUrl = state.defaultServerUrl;
    lsRemove(STORAGE_KEYS.activeRemote);
  }
}

export function parseRemoteArgs(args) {
  const tokens = args.split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  if (tokens.length === 1) return { label: deriveRemoteLabel(tokens[0]), url: tokens[0] };
  return {
    label: tokens.slice(0, -1).join(' '),
    url: tokens[tokens.length - 1]
  };
}
