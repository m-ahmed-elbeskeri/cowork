import {
  AuthStorage,
  ModelRegistry,
  SessionManager,
  createAgentSessionFromServices,
  createAgentSessionServices,
  getAgentDir
} from '@mariozechner/pi-coding-agent';
import { mkdir, readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApprovalExtension, createRequestUserInputTool } from './session-enhancers.js';
import { createAgentTool, createGetSubagentResultTool, createSteerSubagentTool } from './subagent-tools.js';
import { SubagentManager } from './subagent-manager.js';
import { refreshRegistry, getAgentConfig, listAgents } from './agent-registry.js';
import { generateTitle, shouldAutoTitle, hasEnoughTranscript } from './title-generator.js';
import { generateSuggestions } from './suggestions-generator.js';
import { pickCheapModel } from './cheap-model.js';
import { logger } from './logger.js';

const MAX_HISTORY_EVENTS_PER_SESSION = 500;
const MAX_SSE_SUBSCRIBERS = 20;

export function normalizeSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    autoTitleEnabled: source.autoTitleEnabled !== false,
    autoSuggestionsEnabled: source.autoSuggestionsEnabled !== false
  };
}
const APPEND_SYSTEM_PROMPT = [
  'When you need the user to choose between a few concrete options or answer a short clarifying questionnaire, use the request_user_input tool instead of asking a long plain-text question.',
  'When you propose implementation work, prefer a clear markdown plan with a "## Plan" heading and concise bullet points.',
  'Prefer incremental, safe tool usage because file edits and shell commands may require user approval in the app.',
].join('\n');

export class PiDriver {
  constructor({ agentDir, catalogPath, projectsRoot, chatsRoot } = {}) {
    this.agentDir = resolve(agentDir ?? getAgentDir());
    this.authStorage = AuthStorage.create(join(this.agentDir, 'auth.json'));
    this.modelRegistry = ModelRegistry.create(this.authStorage, join(this.agentDir, 'models.json'));

    this.projectsRoot = resolve(projectsRoot ?? join(homedir(), '.cowork', 'projects'));
    this.chatsRoot = resolve(chatsRoot ?? join(homedir(), '.cowork', 'chats'));
    this.catalogPath = catalogPath ?? join(this.agentDir, 'cowork-catalog.json');
    this.settingsPath = join(this.agentDir, 'cowork-settings.json');
    this.workspaces = new Map();
    this.sessions = new Map();
    this.sessionListeners = new Map();
    this.catalogLoaded = false;
    this.serverLabel = process.env.COWORK_SERVER_LABEL?.trim() || `${hostname()} workspace`;
    this.settings = { autoTitleEnabled: true, autoSuggestionsEnabled: true };
    this.subagentManager = new SubagentManager();
  }

  async initialize() {
    await mkdir(this.agentDir, { recursive: true });
    await mkdir(this.projectsRoot, { recursive: true });
    await mkdir(this.chatsRoot, { recursive: true });
    await this.loadCatalog();
    await this.loadSettings();
    await refreshRegistry(this.agentDir);
  }

  // ─── settings ─────────────────────────────────────────────────
  async loadSettings() {
    try {
      if (existsSync(this.settingsPath)) {
        const raw = JSON.parse(await readFile(this.settingsPath, 'utf8'));
        this.settings = normalizeSettings({ ...this.settings, ...raw });
      }
    } catch (err) {
      logger.warn({ err, path: this.settingsPath }, 'pi-driver.settings_load_failed');
    }
  }

  async saveSettings() {
    await writeFile(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf8');
  }

  getSettings() {
    return { ...this.settings };
  }

  async updateSettings(patch) {
    const next = normalizeSettings({ ...this.settings, ...(patch || {}) });
    this.settings = next;
    await this.saveSettings();
    return { ...this.settings };
  }

  // ─── catalog ──────────────────────────────────────────────────
  async loadCatalog() {
    if (this.catalogLoaded) return;
    try {
      if (existsSync(this.catalogPath)) {
        const raw = JSON.parse(await readFile(this.catalogPath, 'utf8'));
        for (const ws of raw.workspaces || []) {
          this.workspaces.set(ws.id, ws);
        }
      }
    } catch (err) {
      logger.warn({ err, path: this.catalogPath }, 'pi-driver.catalog_load_failed');
    }
    this.catalogLoaded = true;
  }

  async saveCatalog() {
    const payload = { workspaces: Array.from(this.workspaces.values()) };
    await writeFile(this.catalogPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  // ─── workspaces ───────────────────────────────────────────────
  listWorkspaces() {
    return Array.from(this.workspaces.values()).sort((a, b) => a.title.localeCompare(b.title));
  }

  async addWorkspace(pathOrOpts, titleMaybe) {
    // Support both new `{ title?, path? }` call style and legacy `(path, title)` positional.
    let title, path;
    if (typeof pathOrOpts === 'object' && pathOrOpts !== null) {
      title = pathOrOpts.title;
      path = pathOrOpts.path;
    } else {
      path = pathOrOpts;
      title = titleMaybe;
    }

    // Linked mode: user supplied a filesystem path to bind the project to.
    if (path) {
      const resolved = resolve(path);
      if (!existsSync(resolved)) throw new Error(`Path does not exist: ${resolved}`);
      for (const ws of this.workspaces.values()) {
        if (ws.path === resolved) return ws;
      }
      const id = randomUUID();
      const ws = {
        id,
        path: resolved,
        dataDir: resolved,
        title: title || resolved.split(/[\\/]/).filter(Boolean).pop() || 'Project',
        linked: true,
        createdAt: new Date().toISOString()
      };
      this.workspaces.set(id, ws);
      await this.saveCatalog();
      return ws;
    }

    // Auto mode: allocate a sandboxed data directory for the project.
    const id = randomUUID();
    const dataDir = join(this.projectsRoot, id);
    await mkdir(dataDir, { recursive: true });
    const ws = {
      id,
      path: dataDir,
      dataDir,
      title: title || 'New project',
      linked: false,
      createdAt: new Date().toISOString()
    };
    this.workspaces.set(id, ws);
    await this.saveCatalog();
    return ws;
  }

  async renameWorkspace(id, title) {
    const ws = this.workspaces.get(id);
    if (!ws) return false;
    ws.title = title;
    await this.saveCatalog();
    return true;
  }

  async listProjectFiles(id) {
    const ws = this.getWorkspace(id);
    try {
      const names = await readdir(ws.dataDir);
      const entries = await Promise.all(names.map(async name => {
        try {
          const s = await stat(join(ws.dataDir, name));
          return {
            name,
            size: s.size,
            isDir: s.isDirectory(),
            modifiedAt: s.mtime.toISOString()
          };
        } catch { return null; }
      }));
      return entries.filter(Boolean);
    } catch {
      return [];
    }
  }

  async removeWorkspace(id) {
    if (!this.workspaces.has(id)) return false;
    for (const record of this.sessions.values()) {
      if (record.workspaceId === id) {
        await this.closeSession(record.sessionId);
      }
    }
    this.workspaces.delete(id);
    await this.saveCatalog();
    return true;
  }

  getWorkspace(id) {
    const ws = this.workspaces.get(id);
    if (!ws) throw new Error(`Unknown workspace: ${id}`);
    return ws;
  }

  getEnvironmentInfo() {
    return {
      label: this.serverLabel,
      agentDir: this.agentDir
    };
  }

  async writeWorkspaceFile(workspaceId, relativePath, contents) {
    if (typeof relativePath !== 'string' || relativePath.includes('\0')) {
      throw new Error('Invalid relativePath: null bytes not allowed');
    }
    const ws = this.getWorkspace(workspaceId);
    const root = resolve(ws.dataDir || ws.path);
    const targetPath = resolve(root, relativePath);
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;

    if (targetPath !== root && !targetPath.startsWith(prefix)) {
      throw new Error('Refusing to write outside the workspace root.');
    }

    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, contents, 'utf8');

    return {
      workspaceId,
      relativePath,
      path: targetPath
    };
  }

  // ─── models ───────────────────────────────────────────────────
  listModels() {
    this.modelRegistry.refresh();
    const all = this.modelRegistry.getAll();
    const available = new Set(this.modelRegistry.getAvailable().map(m => `${m.provider}/${m.id}`));
    return all.map(m => ({
      id: m.id,
      provider: m.provider,
      label: m.name,
      api: m.api,
      reasoning: !!m.reasoning,
      inputs: m.input,
      contextWindow: m.contextWindow,
      maxTokens: m.maxTokens,
      available: available.has(`${m.provider}/${m.id}`)
    }));
  }

  listProvidersWithAuth() {
    const models = this.modelRegistry.getAll();
    const byProvider = new Map();
    for (const m of models) {
      const has = byProvider.get(m.provider) || { provider: m.provider, models: 0, authed: false };
      has.models += 1;
      has.authed = has.authed || this.modelRegistry.hasConfiguredAuth(m);
      byProvider.set(m.provider, has);
    }
    return Array.from(byProvider.values()).sort((a, b) => a.provider.localeCompare(b.provider));
  }

  resolveModel(providerName, modelId) {
    const m = this.modelRegistry.find(providerName, modelId);
    if (!m) throw new Error(`Unknown model ${providerName}/${modelId}`);
    return m;
  }

  // ─── sessions ─────────────────────────────────────────────────
  async createSession({ workspaceId, title, model, thinkingLevel }) {
    return this.#instantiateSession({
      workspaceId,
      title: title || 'New chat',
      model,
      thinkingLevel
    });
  }

  async #instantiateSession({ workspaceId, title, model, thinkingLevel, sessionManager, autoTitleDone = false, extraSystemPrompt, parentSessionId, subagentId, depth }) {
    const ws = this.getWorkspace(workspaceId);
    const cwd = ws.dataDir || ws.path;
    const picked = model && model.provider ? this.#resolveModelSafe(`${model.provider}/${model.id}`) : (model ?? undefined);

    const manager = sessionManager || SessionManager.create(cwd);
    const sessionRef = { current: null };

    const appendPrompts = extraSystemPrompt
      ? [extraSystemPrompt, APPEND_SYSTEM_PROMPT]
      : [APPEND_SYSTEM_PROMPT];

    const services = await createAgentSessionServices({
      cwd,
      agentDir: this.agentDir,
      authStorage: this.authStorage,
      modelRegistry: this.modelRegistry,
      resourceLoaderOptions: {
        extensionFactories: [
          createApprovalExtension({
            driver: this,
            sessionRef
          })
        ],
        appendSystemPrompt: appendPrompts
      }
    });

    const { session } = await createAgentSessionFromServices({
      services,
      sessionManager: manager,
      ...(picked ? { model: picked } : {}),
      ...(thinkingLevel ? { thinkingLevel } : {}),
      customTools: [
        createRequestUserInputTool({ driver: this, sessionRef }),
        createAgentTool({ driver: this, sessionRef, subagentManager: this.subagentManager }),
        createGetSubagentResultTool({ subagentManager: this.subagentManager }),
        createSteerSubagentTool({ subagentManager: this.subagentManager })
      ]
    });
    sessionRef.current = session.sessionId;

    const record = {
      sessionId: session.sessionId,
      workspaceId: ws.id,
      workspacePath: cwd,
      title: title || 'New chat',
      session,
      unsubscribe: null,
      status: 'idle',
      updatedAt: new Date().toISOString(),
      history: [],
      pendingApprovals: new Map(),
      pendingUserInputs: new Map(),
      suggestions: [],
      _autoTitleDone: autoTitleDone,
      _autoTitleInFlight: false,
      _suggestionsInFlight: false,
      _lastSuggestedAfterAssistantAt: null,
      _isSubagent: !!parentSessionId,
      _subagentDepth: depth ?? 0,
      parentSessionId: parentSessionId ?? null,
      subagentId: subagentId ?? null
    };

    record.unsubscribe = session.subscribe(event => this.#handleSessionEvent(record, event));

    if (record.title) session.setSessionName(record.title);
    manager.appendSessionInfo?.(record.title);

    this.sessions.set(record.sessionId, record);
    return this.#snapshot(record);
  }

  async forkSession({ sourceSessionId, messageIndex, title }) {
    const source = this.getSessionRecord(sourceSessionId);
    const manager = source.session.sessionManager;
    if (!manager?.isPersisted?.()) {
      throw new Error('This session is not persisted on disk, so it cannot be forked.');
    }

    const branch = manager.getBranch();
    const messageEntries = branch.filter((entry) => entry?.type === 'message');
    if (!messageEntries.length) {
      throw new Error('This session has no messages to fork from.');
    }

    const targetIndex = Number.isInteger(messageIndex) && messageIndex >= 0
      ? Math.min(messageIndex, messageEntries.length - 1)
      : messageEntries.length - 1;
    const targetEntry = messageEntries[targetIndex];
    if (!targetEntry?.id) {
      throw new Error('Could not resolve a valid entry id to fork from.');
    }

    const newSessionFile = manager.createBranchedSession(targetEntry.id);
    if (!newSessionFile) {
      throw new Error('Fork failed: the source session could not be written out.');
    }

    const forkedManager = SessionManager.open(newSessionFile, undefined, source.workspacePath);
    const forkTitle = (title && String(title).trim()) || `Fork of ${source.title || 'chat'}`;

    let currentModel;
    try {
      const m = source.session.model;
      if (m) currentModel = { provider: m.provider, id: m.id };
    } catch {
      currentModel = undefined;
    }

    const snapshot = await this.#instantiateSession({
      workspaceId: source.workspaceId,
      title: forkTitle,
      model: currentModel,
      thinkingLevel: source.session.thinkingLevel,
      sessionManager: forkedManager,
      autoTitleDone: true
    });

    return snapshot;
  }

  getSessionMessageEntries(sessionId) {
    const record = this.getSessionRecord(sessionId);
    const branch = record.session.sessionManager?.getBranch?.() || [];
    return branch
      .filter((entry) => entry?.type === 'message')
      .map((entry, index) => ({
        entryId: entry.id,
        index,
        role: entry.message?.role || 'unknown'
      }));
  }

  async generateSessionTitle(sessionId, { force = false } = {}) {
    const record = this.getSessionRecord(sessionId);
    if (!force && !shouldAutoTitle(record)) {
      return { title: record.title, changed: false };
    }

    const messages = record.session.messages;
    if (!hasEnoughTranscript(messages)) {
      throw new Error('Not enough conversation yet to generate a title.');
    }

    record._autoTitleInFlight = true;
    try {
      const model = pickCheapModel(this.modelRegistry, { fallbackModel: record.session.model });
      if (!model) throw new Error('No model is available to generate a title.');

      const title = await generateTitle({ model, messages });
      record.title = title;
      record.updatedAt = new Date().toISOString();
      record._autoTitleDone = true;
      record.session.setSessionName?.(title);

      this.#emitSyntheticEvent(record, { type: 'session_renamed', title });
      return { title, changed: true };
    } finally {
      record._autoTitleInFlight = false;
    }
  }

  async generateSessionSuggestions(sessionId) {
    const record = this.getSessionRecord(sessionId);
    if (record._suggestionsInFlight) {
      return { suggestions: record.suggestions || [], reused: true };
    }

    const messages = record.session.messages;
    record._suggestionsInFlight = true;
    try {
      const model = pickCheapModel(this.modelRegistry, { fallbackModel: record.session.model });
      if (!model) return { suggestions: [], reused: false };

      const suggestions = await generateSuggestions({ model, messages });
      record.suggestions = suggestions;
      record.updatedAt = new Date().toISOString();
      this.#emitSyntheticEvent(record, { type: 'suggestions_updated', suggestions });
      return { suggestions, reused: false };
    } finally {
      record._suggestionsInFlight = false;
    }
  }

  clearSessionSuggestions(sessionId) {
    const record = this.getSessionRecord(sessionId);
    if (!record.suggestions?.length) return;
    record.suggestions = [];
    this.#emitSyntheticEvent(record, { type: 'suggestions_updated', suggestions: [] });
  }

  getSessionRecord(sessionId) {
    const r = this.sessions.get(sessionId);
    if (!r) throw new Error(`Unknown session: ${sessionId}`);
    return r;
  }

  getSession(sessionId) {
    return this.#snapshot(this.getSessionRecord(sessionId));
  }

  listSessions(workspaceId) {
    return Array.from(this.sessions.values())
      .filter(r => !r._isSubagent && (!workspaceId || r.workspaceId === workspaceId))
      .map(r => this.#snapshot(r));
  }

  renameSession(sessionId, title) {
    const record = this.getSessionRecord(sessionId);
    record.title = title;
    record.updatedAt = new Date().toISOString();
    record.session.setSessionName?.(title);
    return true;
  }

  async sendUserMessage(sessionId, { text, images, deliverAs }) {
    const record = this.getSessionRecord(sessionId);
    const session = record.session;
    const isStreaming = session.isStreaming;

    // A new user prompt invalidates the stale follow-up chips — clear them
    // immediately so the UI doesn't show answers for a turn that's being superseded.
    if (record.suggestions?.length) {
      record.suggestions = [];
      this.#emitSyntheticEvent(record, { type: 'suggestions_updated', suggestions: [] });
    }

    const content = (images && images.length)
      ? [{ type: 'text', text }, ...images]
      : text;

    await session.sendUserMessage(content, deliverAs && isStreaming ? { deliverAs } : undefined);
    record.updatedAt = new Date().toISOString();
  }

  async abort(sessionId) {
    await this.getSessionRecord(sessionId).session.abort();
  }

  async compact(sessionId, customInstructions) {
    return this.getSessionRecord(sessionId).session.compact(customInstructions);
  }

  async setModel(sessionId, { provider, id }) {
    const record = this.getSessionRecord(sessionId);
    const model = this.resolveModel(provider, id);
    await record.session.setModel(model);
  }

  setThinkingLevel(sessionId, level) {
    this.getSessionRecord(sessionId).session.setThinkingLevel(level);
  }

  getQueue(sessionId) {
    const s = this.getSessionRecord(sessionId).session;
    return { steering: s.getSteeringMessages(), followUp: s.getFollowUpMessages() };
  }

  clearQueue(sessionId) {
    return this.getSessionRecord(sessionId).session.clearQueue();
  }

  getCommands(sessionId) {
    const s = this.getSessionRecord(sessionId).session;
    return {
      tools: (s.getAllTools() || []).map(t => ({ name: t.name, description: t.description })),
      activeTools: s.getActiveToolNames?.() || []
    };
  }

  getTranscript(sessionId) {
    const r = this.getSessionRecord(sessionId);
    return { sessionId, messages: r.session.messages, stats: r.session.getSessionStats?.() };
  }

  async requestToolApproval(sessionId, input) {
    const record = this.getSessionRecord(sessionId);
    const requestId = randomUUID();
    const request = {
      id: requestId,
      toolName: input.toolName,
      summary: input.summary,
      preview: input.preview,
      input: input.input,
      risk: input.risk || 'medium',
      createdAt: new Date().toISOString(),
      resolve: null
    };

    const decision = await new Promise((resolve) => {
      request.resolve = resolve;
      record.pendingApprovals.set(requestId, request);
      this.#emitSyntheticEvent(record, {
        type: 'approval_requested',
        approval: this.#serializeApprovalRequest(request)
      });
    });

    record.pendingApprovals.delete(requestId);
    this.#emitSyntheticEvent(record, {
      type: 'approval_resolved',
      approvalId: requestId,
      decision
    });

    return decision;
  }

  async respondToApproval(sessionId, approvalId, decision) {
    const record = this.getSessionRecord(sessionId);
    const approval = record.pendingApprovals.get(approvalId);
    if (!approval) {
      throw new Error(`Unknown approval request: ${approvalId}`);
    }

    approval.resolve?.(decision === 'accept' ? 'accept' : 'decline');
    return { success: true };
  }

  async requestUserInput(sessionId, { questions, signal, timeoutMs = 0 }) {
    const record = this.getSessionRecord(sessionId);
    const requestId = randomUUID();

    return await new Promise((resolve) => {
      let autoTimer = null;

      const request = {
        id: requestId,
        questions,
        nonBlocking: timeoutMs > 0,
        timeoutMs,
        createdAt: new Date().toISOString(),
        resolve: (answers) => {
          cleanup();
          resolve(answers);
        }
      };

      const cleanup = () => {
        if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
        record.pendingUserInputs.delete(requestId);
        signal?.removeEventListener?.('abort', onAbort);
      };

      const onAbort = () => {
        this.#emitSyntheticEvent(record, { type: 'user_input_resolved', requestId, answers: {} });
        request.resolve({});
      };

      if (signal?.aborted) { resolve({}); return; }

      signal?.addEventListener?.('abort', onAbort, { once: true });
      record.pendingUserInputs.set(requestId, request);
      this.#emitSyntheticEvent(record, {
        type: 'user_input_requested',
        request: this.#serializeUserInputRequest(request)
      });

      if (timeoutMs > 0) {
        autoTimer = setTimeout(() => {
          const defaultAnswers = {};
          for (const q of questions) {
            if (q.proceedWith) defaultAnswers[q.id] = q.proceedWith;
          }
          this.#emitSyntheticEvent(record, { type: 'user_input_resolved', requestId, answers: defaultAnswers });
          request.resolve(defaultAnswers);
        }, timeoutMs);
      }
    });
  }

  async respondToUserInput(sessionId, requestId, answers) {
    const record = this.getSessionRecord(sessionId);
    const request = record.pendingUserInputs.get(requestId);
    if (!request) {
      throw new Error(`Unknown user-input request: ${requestId}`);
    }

    this.#emitSyntheticEvent(record, {
      type: 'user_input_resolved',
      requestId,
      answers
    });
    request.resolve(answers ?? {});
    return { success: true };
  }

  searchSessions(query, workspaceId) {
    const normalizedQuery = String(query ?? '').trim().toLowerCase();
    if (!normalizedQuery) {
      return [];
    }

    return Array.from(this.sessions.values())
      .filter((record) => !workspaceId || record.workspaceId === workspaceId)
      .map((record) => {
        const workspace = this.workspaces.get(record.workspaceId);
        const transcriptText = this.#sessionMessagesToText(record.session.messages);
        const haystacks = [record.title, workspace?.title, transcriptText]
          .filter(Boolean)
          .map((value) => String(value).toLowerCase());
        const matched = haystacks.some((value) => value.includes(normalizedQuery));
        if (!matched) {
          return null;
        }

        const snippetSource =
          transcriptText
            .split(/\s+/)
            .find((part) => part.toLowerCase().includes(normalizedQuery))
          ?? transcriptText.slice(0, 240);

        return {
          sessionId: record.sessionId,
          workspaceId: record.workspaceId,
          title: record.title,
          workspaceTitle: workspace?.title ?? '',
          updatedAt: record.updatedAt,
          snippet: snippetSource.slice(0, 240)
        };
      })
      .filter(Boolean)
      .slice(0, 50);
  }

  async closeSession(sessionId) {
    const r = this.sessions.get(sessionId);
    if (!r) return;
    for (const approval of r.pendingApprovals.values()) {
      approval.resolve?.('decline');
    }
    for (const request of r.pendingUserInputs.values()) {
      request.resolve?.({});
    }
    try { await r.session.abort(); } catch (err) { logger.warn({ err, sessionId }, 'session.abort_failed'); }
    try { r.unsubscribe?.(); } catch (err) { logger.warn({ err, sessionId }, 'session.unsubscribe_failed'); }
    try { r.session.dispose(); } catch (err) { logger.warn({ err, sessionId }, 'session.dispose_failed'); }
    this.sessions.delete(sessionId);
    this.sessionListeners.delete(sessionId);
    logger.info({ sessionId }, 'session.closed');
  }

  // ─── event fan-out ────────────────────────────────────────────
  subscribe(sessionId, listener, { replayHistory = true } = {}) {
    const record = this.getSessionRecord(sessionId);
    let set = this.sessionListeners.get(sessionId);
    if (!set) { set = new Set(); this.sessionListeners.set(sessionId, set); }
    if (set.size >= MAX_SSE_SUBSCRIBERS) {
      throw new Error(`Too many SSE subscribers for session ${sessionId} (limit: ${MAX_SSE_SUBSCRIBERS})`);
    }
    set.add(listener);
    // Replay history to late joiner
    if (replayHistory) {
      for (const ev of record.history) listener(ev);
    }
    return () => { set.delete(listener); };
  }

  #serializeApprovalRequest(request) {
    return {
      id: request.id,
      toolName: request.toolName,
      summary: request.summary,
      preview: request.preview,
      input: request.input,
      risk: request.risk,
      createdAt: request.createdAt
    };
  }

  #serializeUserInputRequest(request) {
    return {
      id: request.id,
      questions: request.questions,
      nonBlocking: request.nonBlocking ?? false,
      timeoutMs: request.timeoutMs ?? 0,
      createdAt: request.createdAt
    };
  }

  #emitSyntheticEvent(record, event) {
    const wrapped = {
      sessionId: record.sessionId,
      timestamp: new Date().toISOString(),
      event
    };

    record.history.push(wrapped);
    if (record.history.length > MAX_HISTORY_EVENTS_PER_SESSION) {
      record.history.splice(0, record.history.length - MAX_HISTORY_EVENTS_PER_SESSION);
    }

    const listeners = this.sessionListeners.get(record.sessionId);
    if (!listeners) return;
    for (const listener of listeners) {
      try {
        listener(wrapped);
      } catch (err) {
        logger.error({ err, sessionId: record.sessionId }, 'pi-driver.synthetic_listener_error');
      }
    }
  }

  #sessionMessagesToText(messages) {
    return (messages || [])
      .map((message) => {
        if (typeof message?.content === 'string') {
          return message.content;
        }
        return (message?.content || [])
          .map((block) => {
            if (typeof block?.text === 'string') return block.text;
            if (typeof block?.thinking === 'string') return block.thinking;
            if (block?.type === 'toolCall') return block.name || '';
            return '';
          })
          .join(' ');
      })
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  #handleSessionEvent(record, event) {
    const normalized = { ...event };
    // Track status transitions
    if (event.type === 'agent_start') record.status = 'running';
    if (event.type === 'agent_end') record.status = 'idle';
    if (event.type === 'compaction_start') record.status = 'compacting';
    if (event.type === 'compaction_end') record.status = 'idle';
    record.updatedAt = new Date().toISOString();

    const wrapped = { sessionId: record.sessionId, timestamp: record.updatedAt, event: normalized };

    // Buffer minimal history so new clients can catch up
    record.history.push(wrapped);
    if (record.history.length > MAX_HISTORY_EVENTS_PER_SESSION) {
      record.history.splice(0, record.history.length - MAX_HISTORY_EVENTS_PER_SESSION);
    }

    const listeners = this.sessionListeners.get(record.sessionId);
    if (listeners) {
      for (const l of listeners) {
        try { l(wrapped); } catch (err) { logger.error({ err, sessionId: record.sessionId }, 'pi-driver.listener_error'); }
      }
    }

    // Post-turn side-effects: auto-title and refresh suggestions after the full assistant reply.
    if (event.type === 'agent_end') {
      queueMicrotask(() => void this.#afterAssistantTurn(record));
    }

    // Fan subagent session events to the parent session's SSE stream.
    if (record.parentSessionId && record.subagentId) {
      const parentListeners = this.sessionListeners.get(record.parentSessionId);
      if (parentListeners?.size) {
        const parentWrapped = {
          sessionId: record.parentSessionId,
          timestamp: record.updatedAt,
          event: {
            type: 'subagent_session_event',
            subagentId: record.subagentId,
            subagentSessionId: record.sessionId,
            innerEvent: normalized
          }
        };
        for (const l of parentListeners) {
          try { l(parentWrapped); } catch (err) { logger.warn({ err, sessionId: record.parentSessionId }, 'sse.parent_listener_throw'); }
        }
      }
    }
  }

  async #afterAssistantTurn(record) {
    if (!this.sessions.has(record.sessionId)) return;
    const messages = record.session.messages;

    if (this.settings.autoTitleEnabled && shouldAutoTitle(record) && hasEnoughTranscript(messages)) {
      try {
        await this.generateSessionTitle(record.sessionId);
      } catch (err) {
        logger.warn({ err, sessionId: record.sessionId }, 'pi-driver.auto_title_failed');
      }
    }

    if (!this.sessions.has(record.sessionId)) return;
    if (this.settings.autoSuggestionsEnabled) {
      try {
        await this.generateSessionSuggestions(record.sessionId);
      } catch (err) {
        logger.warn({ err, sessionId: record.sessionId }, 'pi-driver.suggestions_failed');
      }
    }
  }

  // ─── subagent API ─────────────────────────────────────────────────────────

  listAgentTypes() {
    return listAgents();
  }

  listSubagents(parentSessionId) {
    return this.subagentManager.list(parentSessionId).map(r => ({
      subagentId: r.subagentId,
      parentSessionId: r.parentSessionId,
      type: r.type,
      description: r.description,
      status: r.status,
      isBackground: r.isBackground,
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      turnCount: r.turnCount,
      toolCount: r.toolCount,
      error: r.error
    }));
  }

  getSubagentResult(subagentId) {
    return this.subagentManager.getResult(subagentId);
  }

  async steerSubagent(subagentId, message) {
    return this.subagentManager.steer(subagentId, message);
  }

  abortSubagent(subagentId) {
    return this.subagentManager.abort(subagentId);
  }

  // Public emit — used by subagent-tools to fan events to a parent session.
  emitToSession(sessionId, event) {
    const record = this.sessions.get(sessionId);
    if (!record) return;
    this.#emitSyntheticEvent(record, event);
  }

  async createSubagentSession({ parentSessionId, subagentId, type, prompt, depth }) {
    const parent = this.getSessionRecord(parentSessionId);
    const agentConfig = getAgentConfig(type);

    const resolvedModel = agentConfig.model
      ? this.#resolveModelSafe(agentConfig.model)
      : undefined;

    const snap = await this.#instantiateSession({
      workspaceId: parent.workspaceId,
      title: `[${agentConfig.displayName ?? type}] ${prompt.slice(0, 60)}`,
      model: resolvedModel,
      thinkingLevel: agentConfig.thinking ?? undefined,
      extraSystemPrompt: agentConfig.systemPrompt || undefined,
      parentSessionId,
      subagentId,
      depth,
      autoTitleDone: true
    });

    return snap.sessionId;
  }

  async closeSubagentSession(sessionId) {
    await this.closeSession(sessionId);
  }

  #resolveModelSafe(modelString) {
    if (!modelString) return undefined;
    const slash = modelString.indexOf('/');
    if (slash < 0) return undefined;
    try {
      return this.resolveModel(modelString.slice(0, slash), modelString.slice(slash + 1));
    } catch {
      return undefined;
    }
  }

  #snapshot(record) {
    const s = record.session;
    let model;
    try {
      const m = s.model;
      if (m) model = { provider: m.provider, id: m.id, label: m.name };
    } catch {}
    return {
      sessionId: record.sessionId,
      workspaceId: record.workspaceId,
      workspacePath: record.workspacePath,
      title: record.title,
      status: record.status,
      updatedAt: record.updatedAt,
      model,
      thinkingLevel: s.thinkingLevel,
      availableThinkingLevels: typeof s.getAvailableThinkingLevels === 'function' ? s.getAvailableThinkingLevels() : [],
      supportsThinking: s.supportsThinking?.() ?? false,
      isStreaming: s.isStreaming,
      queue: { steering: s.getSteeringMessages(), followUp: s.getFollowUpMessages() },
      pendingApprovals: Array.from(record.pendingApprovals.values()).map((approval) =>
        this.#serializeApprovalRequest(approval),
      ),
      pendingUserInputs: Array.from(record.pendingUserInputs.values()).map((request) =>
        this.#serializeUserInputRequest(request),
      ),
      suggestions: record.suggestions || []
    };
  }
}
