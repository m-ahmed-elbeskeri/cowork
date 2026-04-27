// Drives the renderer chat flow via Playwright/Chromium against the running
// Vite dev server (http://127.0.0.1:5173) and backend (http://localhost:3001).
//
// Polyfills `window.pi` — normally provided by Electron's preload — with a
// fetch/EventSource shim that talks to the same backend the Electron app uses.
// That way every code path the renderer takes is the real path.
//
// Usage: node scripts/playwright-chat-smoke.mjs [--prompt "..."] [--model k]
//        [--keep-open] [--headed]

import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';

const args = process.argv.slice(2);
const headed = args.includes('--headed');
const keepOpen = args.includes('--keep-open');
const promptArg = (() => {
  const i = args.indexOf('--prompt');
  return i >= 0 && args[i + 1] ? args[i + 1] : 'Reply with the single word: pong.';
})();

const RENDERER_URL = 'http://127.0.0.1:5173/';
const BACKEND_URL = 'http://localhost:3001';

function fmt(value) {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

const log = (...parts) => console.log('[smoke]', ...parts.map(fmt));

const piPolyfillSrc = `
(function installPiPolyfill() {
  if (window.pi) return;

  let serverUrl = '${BACKEND_URL}';
  const TIMEOUT = 30000;

  async function jsonFetch(path, opts = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    let res;
    try {
      res = await fetch(serverUrl + path, {
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        ...opts,
      });
    } finally { clearTimeout(timer); }
    if (!res.ok) {
      let msg, code = null;
      try { const b = await res.json(); msg = b.error; if (typeof b.code === 'string') code = b.code; }
      catch { msg = res.statusText; }
      const err = new Error(msg || 'HTTP ' + res.status);
      if (code) err.code = code;
      err.status = res.status;
      throw err;
    }
    if (res.status === 204) return null;
    return await res.json();
  }

  window.pi = {
    getDefaultServerUrl: () => '${BACKEND_URL}',
    getServerUrl: () => serverUrl,
    setServerUrl: (u) => { serverUrl = String(u).replace(/\\/+$/, ''); return serverUrl; },
    resetServerUrl: () => { serverUrl = '${BACKEND_URL}'; return serverUrl; },

    getModels: () => jsonFetch('/api/models'),
    getHealth: () => jsonFetch('/api/health'),

    getSettings: () => jsonFetch('/api/settings'),
    updateSettings: (p) => jsonFetch('/api/settings', { method: 'PATCH', body: JSON.stringify(p || {}) }),

    listWorkspaces: () => jsonFetch('/api/workspaces'),
    addWorkspace: (a, b) => {
      const body = (typeof a === 'object' && a !== null) ? a : { path: a, title: b };
      return jsonFetch('/api/workspaces', { method: 'POST', body: JSON.stringify(body) });
    },
    renameWorkspace: (id, title) => jsonFetch('/api/workspaces/' + id, { method: 'PATCH', body: JSON.stringify({ title }) }),
    updateWorkspace: (id, patch) => jsonFetch('/api/workspaces/' + id, { method: 'PATCH', body: JSON.stringify(patch || {}) }),
    listProjectFiles: (id) => jsonFetch('/api/workspaces/' + id + '/files'),
    listWorkspaceTree: (id, o = {}) => jsonFetch('/api/workspaces/' + id + '/tree' + (o.limit ? '?limit=' + o.limit : '')),
    getWorkspaceReview: (id) => jsonFetch('/api/workspaces/' + id + '/review'),
    getDevServer: (id) => jsonFetch('/api/workspaces/' + id + '/dev-server'),
    removeWorkspace: (id) => jsonFetch('/api/workspaces/' + id, { method: 'DELETE' }),

    listKanban: (wid) => jsonFetch('/api/kanban' + (wid ? '?workspaceId=' + encodeURIComponent(wid) : '')),
    listAgentProfiles: () => jsonFetch('/api/agent-profiles'),
    saveAgentProfile: (b) => jsonFetch('/api/agent-profiles', { method: 'POST', body: JSON.stringify(b || {}) }),
    deleteAgentProfile: (id) => jsonFetch('/api/agent-profiles/' + encodeURIComponent(id), { method: 'DELETE' }),

    listAutomations: () => jsonFetch('/api/automations'),
    saveAutomation: (b) => jsonFetch('/api/automations', { method: 'POST', body: JSON.stringify(b || {}) }),
    deleteAutomation: (id) => jsonFetch('/api/automations/' + encodeURIComponent(id), { method: 'DELETE' }),
    runAutomationNow: (id) => jsonFetch('/api/automations/' + encodeURIComponent(id) + '/run-now', { method: 'POST' }),
    toggleAutomationEnabled: (id, on) => jsonFetch('/api/automations/' + encodeURIComponent(id) + '/toggle', { method: 'POST', body: JSON.stringify({ enabled: !!on }) }),
    previewAutomationRuns: (id, n = 5) => jsonFetch('/api/automations/' + encodeURIComponent(id) + '/preview?count=' + n),
    previewAutomationFromInput: (p, n = 5) => jsonFetch('/api/automations/preview', { method: 'POST', body: JSON.stringify({ ...(p || {}), count: n }) }),

    listSessions: (wid) => jsonFetch('/api/sessions' + (wid ? '?workspaceId=' + encodeURIComponent(wid) : '')),
    createSession: (b) => jsonFetch('/api/sessions', { method: 'POST', body: JSON.stringify(b) }),
    getSession: (id) => jsonFetch('/api/sessions/' + id),
    getTranscript: (id) => jsonFetch('/api/sessions/' + id + '/transcript'),
    getCommands: (id) => jsonFetch('/api/sessions/' + id + '/commands'),
    sendMessage: (id, b) => jsonFetch('/api/sessions/' + id + '/message', { method: 'POST', body: JSON.stringify(b) }),
    abortSession: (id) => jsonFetch('/api/sessions/' + id + '/abort', { method: 'POST' }),
    compactSession: (id, c) => jsonFetch('/api/sessions/' + id + '/compact', { method: 'POST', body: JSON.stringify({ customInstructions: c }) }),
    setSessionModel: (id, b) => jsonFetch('/api/sessions/' + id + '/model', { method: 'POST', body: JSON.stringify(b) }),
    renameSession: (id, t) => jsonFetch('/api/sessions/' + id, { method: 'PATCH', body: JSON.stringify({ title: t }) }),
    setThinkingLevel: (id, lv) => jsonFetch('/api/sessions/' + id + '/thinking-level', { method: 'POST', body: JSON.stringify({ level: lv }) }),
    closeSession: (id) => jsonFetch('/api/sessions/' + id, { method: 'DELETE' }),
    resetAllData: () => jsonFetch('/api/catalog', { method: 'DELETE' }),
    autoTitleSession: (id, force = false) => jsonFetch('/api/sessions/' + id + '/auto-title', { method: 'POST', body: JSON.stringify({ force }) }),
    generateSuggestions: (id) => jsonFetch('/api/sessions/' + id + '/suggestions', { method: 'POST', body: JSON.stringify({}) }),
    clearSuggestions: (id) => jsonFetch('/api/sessions/' + id + '/suggestions', { method: 'DELETE' }),
    listSessionEntries: (id) => jsonFetch('/api/sessions/' + id + '/entries'),
    forkSession: (id, { messageIndex, title } = {}) => jsonFetch('/api/sessions/' + id + '/fork', { method: 'POST', body: JSON.stringify({ messageIndex, title }) }),

    respondToApproval: (id, aid, d) => jsonFetch('/api/sessions/' + id + '/approvals/' + aid, { method: 'POST', body: JSON.stringify({ decision: d }) }),
    respondToUserInput: (id, rid, ans) => jsonFetch('/api/sessions/' + id + '/user-inputs/' + rid, { method: 'POST', body: JSON.stringify({ answers: ans }) }),
    explainOption: (id, rid, opts) => jsonFetch('/api/sessions/' + id + '/user-inputs/' + rid + '/explain', { method: 'POST', body: JSON.stringify(opts) }),

    searchSessions: (q, wid) => jsonFetch('/api/search?q=' + encodeURIComponent(q) + (wid ? '&workspaceId=' + encodeURIComponent(wid) : '')),
    writeWorkspaceFile: (wid, rel, c) => jsonFetch('/api/workspaces/' + wid + '/write-file', { method: 'POST', body: JSON.stringify({ relativePath: rel, contents: c }) }),
    readWorkspaceFileBinary: (wid, rel) => jsonFetch('/api/workspaces/' + wid + '/file-binary?relativePath=' + encodeURIComponent(rel)),
    writeWorkspaceFileBinary: (wid, rel, b64) => jsonFetch('/api/workspaces/' + wid + '/write-file-binary', { method: 'POST', body: JSON.stringify({ relativePath: rel, base64: b64 }) }),

    deck: {
      list: (wid) => jsonFetch('/api/workspaces/' + wid + '/decks'),
      create: (wid, sid, t) => jsonFetch('/api/decks', { method: 'POST', body: JSON.stringify({ workspaceId: wid, ownerSessionId: sid, title: t }) }),
      open: (wid, sid, rel) => jsonFetch('/api/decks/open', { method: 'POST', body: JSON.stringify({ workspaceId: wid, ownerSessionId: sid, relativePath: rel }) }),
      close: (id) => jsonFetch('/api/decks/' + id, { method: 'DELETE' }),
      operation: (id, op) => jsonFetch('/api/decks/' + id + '/operation', { method: 'POST', body: JSON.stringify(op) }),
      save: (id, rel) => jsonFetch('/api/decks/' + id + '/save', { method: 'POST', body: JSON.stringify(rel ? { relativePath: rel } : {}) }),
      media: (id, b64, mime, name) => jsonFetch('/api/decks/' + id + '/media', { method: 'POST', body: JSON.stringify({ base64: b64, mime, originalName: name }) }),
      snapshot: (id) => jsonFetch('/api/decks/' + id + '/snapshot'),
      outline: (id) => jsonFetch('/api/decks/' + id + '/outline'),
      slideView: (id, sid) => jsonFetch('/api/decks/' + id + '/slide/' + sid),
    },

    doc: {
      list: (wid) => jsonFetch('/api/workspaces/' + wid + '/docs'),
      create: (wid, sid, t) => jsonFetch('/api/docs', { method: 'POST', body: JSON.stringify({ workspaceId: wid, ownerSessionId: sid, title: t }) }),
      open: (wid, sid, rel) => jsonFetch('/api/docs/open', { method: 'POST', body: JSON.stringify({ workspaceId: wid, ownerSessionId: sid, relativePath: rel }) }),
      close: (id) => jsonFetch('/api/docs/' + id, { method: 'DELETE' }),
      operation: (id, op) => jsonFetch('/api/docs/' + id + '/operation', { method: 'POST', body: JSON.stringify(op) }),
      save: (id, rel) => jsonFetch('/api/docs/' + id + '/save', { method: 'POST', body: JSON.stringify(rel ? { relativePath: rel } : {}) }),
      snapshot: (id) => jsonFetch('/api/docs/' + id + '/snapshot'),
      outline: (id) => jsonFetch('/api/docs/' + id + '/outline'),
    },

    subscribe: (sessionId, { onEvent, onError } = {}) => {
      const src = new EventSource(serverUrl + '/api/sessions/' + sessionId + '/events');
      src.onmessage = (e) => { try { onEvent && onEvent(JSON.parse(e.data)); } catch (err) { onError && onError(err); } };
      src.onerror = (e) => { onError && onError(e); };
      return { close: () => src.close() };
    },

    listTerminalSessions: (wid) => jsonFetch('/api/terminal/sessions' + (wid ? '?workspaceId=' + encodeURIComponent(wid) : '')),
    openTerminalSession: (b) => jsonFetch('/api/terminal/sessions', { method: 'POST', body: JSON.stringify(b || {}) }),
    describeTerminalSession: (wid, tid) => jsonFetch('/api/terminal/sessions/' + encodeURIComponent(wid) + '/' + encodeURIComponent(tid)),
    resizeTerminalSession: (wid, tid, c, r) => jsonFetch('/api/terminal/sessions/' + encodeURIComponent(wid) + '/' + encodeURIComponent(tid) + '/resize', { method: 'POST', body: JSON.stringify({ cols: c, rows: r }) }),
    clearTerminalSession: (wid, tid) => jsonFetch('/api/terminal/sessions/' + encodeURIComponent(wid) + '/' + encodeURIComponent(tid) + '/clear', { method: 'POST' }),
    closeTerminalSession: (wid, tid) => jsonFetch('/api/terminal/sessions/' + encodeURIComponent(wid) + '/' + encodeURIComponent(tid), { method: 'DELETE' }),
    connectTerminalStream: () => ({ send: () => false, readyState: () => 3, close: () => {}, whenOpen: () => Promise.reject(new Error('terminal stream not supported in browser smoke')) }),

    listAgentTypes: () => jsonFetch('/api/agent-types'),
    listSkills: () => jsonFetch('/api/skills'),
    listSubagents: (pid) => jsonFetch('/api/subagents' + (pid ? '?parentSessionId=' + encodeURIComponent(pid) : '')),
    getSubagentResult: (id) => jsonFetch('/api/subagents/' + id),
    steerSubagent: (id, msg) => jsonFetch('/api/subagents/' + id + '/steer', { method: 'POST', body: JSON.stringify({ message: msg }) }),
    abortSubagent: (id) => jsonFetch('/api/subagents/' + id, { method: 'DELETE' }),
    pauseSubagent: (id) => jsonFetch('/api/subagents/' + id + '/pause', { method: 'POST' }),
    resumeSubagent: (id) => jsonFetch('/api/subagents/' + id + '/resume', { method: 'POST' }),
    prioritizeSubagent: (id) => jsonFetch('/api/subagents/' + id + '/prioritize', { method: 'POST' }),

    openPath: () => Promise.resolve(''),
    pickFolder: () => Promise.resolve(null),
    openExternal: () => Promise.resolve(),
  };
})();
`;

async function main() {
  log('launching chromium', { headed, keepOpen, prompt: promptArg });
  const browser = await chromium.launch({ headless: !headed });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });

  // Polyfill window.pi BEFORE the renderer's main.js runs.
  await context.addInitScript({ content: piPolyfillSrc });

  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  page.on('console', (msg) => {
    const type = msg.type();
    if (type === 'error' || type === 'warning') {
      const text = msg.text();
      console.log(`[page:${type}]`, text);
      if (type === 'error') consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => {
    console.log('[page:pageerror]', err.message);
    pageErrors.push(err.message);
  });
  page.on('requestfailed', (req) => {
    const f = req.failure();
    console.log('[page:requestfailed]', req.url(), f?.errorText);
    failedRequests.push({ url: req.url(), err: f?.errorText });
  });

  log('navigating to', RENDERER_URL);
  const resp = await page.goto(RENDERER_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  log('http status:', resp?.status());

  // Give the renderer a moment to bootstrap and pull settings/models.
  await page.waitForSelector('#composerInput', { timeout: 15_000 });
  await sleep(2000);

  // Snapshot state BEFORE typing.
  const before = await page.evaluate(() => ({
    sendDisabled: document.getElementById('sendBtn')?.disabled,
    sendText: document.getElementById('sendBtn')?.textContent?.trim(),
    welcomeShown: !document.getElementById('welcomeView')?.classList.contains('hidden'),
    messagesShown: !document.getElementById('messagesContainer')?.classList.contains('hidden'),
    modelOptions: Array.from(document.querySelectorAll('#modelSelect option')).map(o => o.value).slice(0, 5),
    selectedModel: document.getElementById('modelSelect')?.value,
    profileOptions: Array.from(document.querySelectorAll('#agentProfileSelect option')).map(o => o.value).slice(0, 5),
  }));
  log('state before submit:', before);

  await page.screenshot({ path: 'scripts/.smoke/01-initial.png', fullPage: false });

  // Type the prompt.
  await page.fill('#composerInput', promptArg);

  const afterTyping = await page.evaluate(() => ({
    sendDisabled: document.getElementById('sendBtn')?.disabled,
    sendText: document.getElementById('sendBtn')?.textContent?.trim(),
    composerValue: document.getElementById('composerInput')?.value,
  }));
  log('state after typing:', afterTyping);

  // Watch network for the create-session and message POSTs.
  const sessionPostP = page.waitForResponse((r) =>
    r.url().endsWith('/api/sessions') && r.request().method() === 'POST',
    { timeout: 30_000 }
  ).then(async (r) => ({ status: r.status(), body: await r.json().catch(() => null) }))
   .catch((err) => ({ error: err.message }));

  const messagePostP = page.waitForResponse((r) =>
    /\/api\/sessions\/[^/]+\/message$/.test(r.url()) && r.request().method() === 'POST',
    { timeout: 30_000 }
  ).then(async (r) => ({ status: r.status(), url: r.url(), body: await r.json().catch(() => null) }))
   .catch((err) => ({ error: err.message }));

  // Submit.
  await page.click('#sendBtn');

  const sessionPost = await sessionPostP;
  log('POST /api/sessions →', sessionPost);

  const messagePost = await messagePostP;
  log('POST /api/sessions/:id/message →', messagePost);

  // Wait for an assistant message bubble to render (or timeout).
  let assistantText = null;
  try {
    await page.waitForFunction(() => {
      const c = document.getElementById('messagesContainer');
      if (!c || c.classList.contains('hidden')) return false;
      const bubbles = c.querySelectorAll('.message-assistant, [data-role="assistant"], .assistant-message, .message[data-role="assistant"]');
      if (bubbles.length === 0) {
        // Fall back: any text content beyond the initial state.
        return c.textContent && c.textContent.trim().length > 5;
      }
      return Array.from(bubbles).some(b => b.textContent && b.textContent.trim().length > 0);
    }, null, { timeout: 60_000 });

    assistantText = await page.evaluate(() => {
      const c = document.getElementById('messagesContainer');
      return c ? c.textContent.trim().slice(0, 1000) : null;
    });
    log('assistant text snippet:', assistantText);
  } catch (err) {
    log('TIMED OUT waiting for assistant reply:', err.message);
  }

  await page.screenshot({ path: 'scripts/.smoke/02-after-send.png', fullPage: true });

  const after = await page.evaluate(() => ({
    sendText: document.getElementById('sendBtn')?.textContent?.trim(),
    welcomeShown: !document.getElementById('welcomeView')?.classList.contains('hidden'),
    messagesShown: !document.getElementById('messagesContainer')?.classList.contains('hidden'),
    messageCount: document.querySelectorAll('#messagesContainer > *').length,
    bodyText: document.getElementById('messagesContainer')?.innerText?.slice(0, 500),
    toasts: Array.from(document.querySelectorAll('#toastRegion .toast, #toastRegion > *')).map(t => t.textContent),
  }));
  log('state after send:', after);

  log('== SUMMARY ==');
  log('console errors:', consoleErrors.length, consoleErrors);
  log('page errors:', pageErrors.length, pageErrors);
  log('failed requests:', failedRequests.length, failedRequests);
  log('session create:', sessionPost);
  log('message post:', messagePost);
  log('assistant text length:', assistantText ? assistantText.length : 0);

  if (keepOpen) {
    log('keeping browser open — Ctrl+C to exit');
    await new Promise(() => {});
  }

  await context.close();
  await browser.close();

  const ok = !sessionPost?.error
    && (messagePost?.status === 200)
    && assistantText
    && assistantText.length > 5;

  process.exit(ok ? 0 : 1);
}

main().catch((err) => { console.error('[smoke] fatal:', err); process.exit(2); });
