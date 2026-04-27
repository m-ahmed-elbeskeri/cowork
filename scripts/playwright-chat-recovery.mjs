// End-to-end Playwright check that exercises BOTH paths the renderer fix
// covers:
//   1. Happy path: type → send → assistant streams a reply → bubble renders.
//   2. Stale-session recovery: with a thread already open, force-delete the
//      session on the server (the moral equivalent of `node --watch`
//      restarting and wiping in-memory sessions). Type → send. Composer must
//      transparently spin up a fresh session and the message must land.
//
// Talks to the same Vite dev renderer (5173) and backend (3001) the Electron
// app uses, with a `window.pi` polyfill so the renderer's services/ipc.js
// finds the bridge it expects.
//
// Usage: node scripts/playwright-chat-recovery.mjs [--headed]
//        Exit code 0 if both paths pass, non-zero otherwise.

import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdir } from 'node:fs/promises';

const headed = process.argv.includes('--headed');
const RENDERER_URL = 'http://127.0.0.1:5173/';
const BACKEND_URL = 'http://localhost:3001';
const SCREENSHOT_DIR = 'scripts/.smoke';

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
      res = await fetch(serverUrl + path, { signal: ctrl.signal, headers: { 'Content-Type': 'application/json' }, ...opts });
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
    addWorkspace: (a, b) => jsonFetch('/api/workspaces', { method: 'POST', body: JSON.stringify(typeof a === 'object' ? a : { path: a, title: b }) }),
    renameWorkspace: (id, t) => jsonFetch('/api/workspaces/' + id, { method: 'PATCH', body: JSON.stringify({ title: t }) }),
    updateWorkspace: (id, p) => jsonFetch('/api/workspaces/' + id, { method: 'PATCH', body: JSON.stringify(p || {}) }),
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
    deck: { list: () => Promise.resolve({ decks: [] }), create: () => Promise.reject(new Error('decks unavailable')), open: () => Promise.reject(new Error('decks unavailable')) },
    doc: { list: () => Promise.resolve({ docs: [] }), create: () => Promise.reject(new Error('docs unavailable')), open: () => Promise.reject(new Error('docs unavailable')) },
    subscribe: (sessionId, { onEvent, onError } = {}) => {
      const src = new EventSource(serverUrl + '/api/sessions/' + sessionId + '/events');
      src.onmessage = (e) => { try { onEvent && onEvent(JSON.parse(e.data)); } catch (err) { onError && onError(err); } };
      src.onerror = (e) => { onError && onError(e); };
      return { close: () => src.close() };
    },
    listTerminalSessions: () => Promise.resolve({ sessions: [] }),
    openTerminalSession: () => Promise.reject(new Error('terminals unavailable in browser smoke')),
    describeTerminalSession: () => Promise.reject(new Error('terminals unavailable')),
    resizeTerminalSession: () => Promise.resolve(),
    clearTerminalSession: () => Promise.resolve(),
    closeTerminalSession: () => Promise.resolve(),
    connectTerminalStream: () => ({ send: () => false, readyState: () => 3, close: () => {}, whenOpen: () => Promise.reject(new Error('terminal stream unavailable')) }),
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

const log = (...parts) => console.log('[recovery]', ...parts);

// Wait until the messages container has at least one user bubble AND one
// assistant bubble whose text isn't empty. Polls a snapshot that includes
// both class-based and data-role-based markers, since the renderer uses
// .message-user / .message-assistant most of the time but other features
// (forks, edits) tag with data-role.
async function waitForAssistantReply(page, expectedSessionId, timeout = 60_000) {
  await page.waitForFunction(
    (sid) => {
      const c = document.getElementById('messagesContainer');
      if (!c || c.classList.contains('hidden')) return false;
      const bubbles = Array.from(c.querySelectorAll('.message'));
      const hasUser = bubbles.some(b => /(?:^|\s)message-user(?:\s|$)/.test(b.className) || b.dataset.role === 'user');
      const hasAssistant = bubbles.some(b => {
        const roleMatch = /(?:^|\s)message-assistant(?:\s|$)/.test(b.className) || b.dataset.role === 'assistant';
        return roleMatch && b.innerText && b.innerText.trim().length > 0;
      });
      // sid is informational only — render driven by activeSessionId, but
      // the DOM doesn't tag bubbles with sessionId. Returning hasUser && hasAssistant
      // is sufficient: when the session changed under us, the bubbles get re-rendered.
      void sid;
      return hasUser && hasAssistant;
    },
    expectedSessionId,
    { timeout }
  );
}

async function main() {
  await mkdir(SCREENSHOT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: !headed });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  await context.addInitScript({ content: piPolyfillSrc });
  const page = await context.newPage();

  const failedRequests = [];
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
  page.on('requestfailed', (r) => failedRequests.push({ url: r.url(), err: r.failure()?.errorText }));

  log('navigating to renderer');
  await page.goto(RENDERER_URL, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await page.waitForSelector('#composerInput', { timeout: 15_000 });
  await sleep(2000);

  // ─── PHASE 1: happy path ────────────────────────────────────────────────
  log('PHASE 1 — happy path');
  await page.fill('#composerInput', 'Reply with the single word: ping.');

  const session1Resp = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/sessions') && r.request().method() === 'POST', { timeout: 30_000 }),
    page.click('#sendBtn'),
  ]).then(([r]) => r.json());
  log('session1 created:', session1Resp.sessionId);

  await waitForAssistantReply(page, session1Resp.sessionId, 60_000);
  await sleep(2000); // let streaming settle
  await page.screenshot({ path: `${SCREENSHOT_DIR}/recovery-01-happy.png`, fullPage: false });

  const after1 = await page.evaluate(() => ({
    messages: Array.from(document.querySelectorAll('#messagesContainer .message')).map(m => ({
      role: m.dataset.role || m.className,
      text: m.innerText?.trim().slice(0, 200)
    })),
    toasts: Array.from(document.querySelectorAll('#toastRegion > *')).map(t => t.textContent),
  }));
  log('phase1 messages:', after1.messages.length, 'toasts:', after1.toasts);
  if (after1.messages.length < 2) throw new Error('phase1 failed: expected user + assistant message');

  // ─── PHASE 2: force-delete session, then send another message ───────────
  log('PHASE 2 — server forgets session, renderer must self-heal');

  // Delete the session on the server. Renderer still holds the ID in
  // state.activeSessionId. This is exactly the post-restart scenario.
  log('deleting session on server:', session1Resp.sessionId);
  const delResp = await fetch(`${BACKEND_URL}/api/sessions/${session1Resp.sessionId}`, { method: 'DELETE' });
  log('DELETE status:', delResp.status);
  if (!delResp.ok) throw new Error('failed to delete session on server: ' + delResp.status);

  // Wait for the next /api/sessions POST that will happen DURING the retry
  // (after the first send fails with Unknown session). This is the proof the
  // self-heal is working.
  await page.fill('#composerInput', 'Recovery test: reply with the single word: pong.');

  const [recoveryCreate, secondMessage] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/api/sessions') && r.request().method() === 'POST',
      { timeout: 30_000 }
    ).then(async (r) => ({ status: r.status(), body: await r.json().catch(() => null) })),
    page.waitForResponse(
      (r) => /\/api\/sessions\/[^/]+\/message$/.test(r.url()) && r.request().method() === 'POST' && r.status() === 200,
      { timeout: 30_000 }
    ).then(async (r) => ({ status: r.status(), url: r.url() })),
    page.click('#sendBtn'),
  ]);

  log('recovery created session:', recoveryCreate.body?.sessionId);
  log('successful message POST URL:', secondMessage.url);
  if (!recoveryCreate.body?.sessionId) throw new Error('phase2 failed: renderer did not create a fresh session on retry');
  if (recoveryCreate.body.sessionId === session1Resp.sessionId) {
    throw new Error('phase2 failed: retry reused the dead sessionId');
  }
  if (!secondMessage.url.includes(recoveryCreate.body.sessionId)) {
    throw new Error('phase2 failed: successful message POST did not target the fresh session');
  }

  await waitForAssistantReply(page, recoveryCreate.body.sessionId, 60_000);
  await sleep(2000);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/recovery-02-after-recover.png`, fullPage: false });

  const after2 = await page.evaluate(() => ({
    messages: Array.from(document.querySelectorAll('#messagesContainer .message')).map(m => ({
      role: m.dataset.role || m.className,
      text: m.innerText?.trim().slice(0, 200)
    })),
    toasts: Array.from(document.querySelectorAll('#toastRegion > *')).map(t => t.textContent),
    composerValue: document.getElementById('composerInput')?.value,
  }));
  log('phase2 messages:', after2.messages.length, 'toasts:', after2.toasts);
  log('composer value after recovery (should be empty):', JSON.stringify(after2.composerValue));

  if (after2.messages.length < 2) throw new Error('phase2 failed: no assistant reply on the new session');
  const lostToast = (after2.toasts || []).some(t => /Previous chat was lost/.test(t));
  if (!lostToast) log('warning: expected a "Previous chat was lost" toast (informational, not fatal)');

  log('== SUMMARY ==');
  log('console errors:', consoleErrors.length);
  log('failed requests:', failedRequests.length);
  log('PHASE 1: PASS');
  log('PHASE 2: PASS — renderer self-healed from a dead session');

  await context.close();
  await browser.close();
  process.exit(0);
}

main().catch((err) => { console.error('[recovery] FATAL:', err); process.exit(1); });
