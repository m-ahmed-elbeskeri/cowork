// Open the renderer, send a chat, wait for the assistant to finish, then dump
// the rendered DOM + a high-res screenshot so we can see exactly what's
// visible to the user — and what's broken.

import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdir, writeFile } from 'node:fs/promises';

const BACKEND_URL = 'http://localhost:3001';
const RENDERER_URL = 'http://127.0.0.1:5173/';
const OUT = 'scripts/.smoke';

const piPolyfillSrc = `
(function installPiPolyfill() {
  if (window.pi) return;
  let serverUrl = '${BACKEND_URL}';
  async function jsonFetch(path, opts = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    let res;
    try { res = await fetch(serverUrl + path, { signal: ctrl.signal, headers: { 'Content-Type': 'application/json' }, ...opts }); }
    finally { clearTimeout(timer); }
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
    getDefaultServerUrl: () => '${BACKEND_URL}', getServerUrl: () => serverUrl,
    setServerUrl: (u) => { serverUrl = String(u).replace(/\\/+$/, ''); return serverUrl; },
    resetServerUrl: () => { serverUrl = '${BACKEND_URL}'; return serverUrl; },
    getModels: () => jsonFetch('/api/models'), getHealth: () => jsonFetch('/api/health'),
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
    forkSession: (id, opts = {}) => jsonFetch('/api/sessions/' + id + '/fork', { method: 'POST', body: JSON.stringify(opts) }),
    respondToApproval: (id, aid, d) => jsonFetch('/api/sessions/' + id + '/approvals/' + aid, { method: 'POST', body: JSON.stringify({ decision: d }) }),
    respondToUserInput: (id, rid, ans) => jsonFetch('/api/sessions/' + id + '/user-inputs/' + rid, { method: 'POST', body: JSON.stringify({ answers: ans }) }),
    explainOption: (id, rid, opts) => jsonFetch('/api/sessions/' + id + '/user-inputs/' + rid + '/explain', { method: 'POST', body: JSON.stringify(opts) }),
    searchSessions: (q, wid) => jsonFetch('/api/search?q=' + encodeURIComponent(q) + (wid ? '&workspaceId=' + encodeURIComponent(wid) : '')),
    writeWorkspaceFile: (wid, rel, c) => jsonFetch('/api/workspaces/' + wid + '/write-file', { method: 'POST', body: JSON.stringify({ relativePath: rel, contents: c }) }),
    readWorkspaceFileBinary: (wid, rel) => jsonFetch('/api/workspaces/' + wid + '/file-binary?relativePath=' + encodeURIComponent(rel)),
    writeWorkspaceFileBinary: (wid, rel, b64) => jsonFetch('/api/workspaces/' + wid + '/write-file-binary', { method: 'POST', body: JSON.stringify({ relativePath: rel, base64: b64 }) }),
    deck: { list: () => Promise.resolve({ decks: [] }) }, doc: { list: () => Promise.resolve({ docs: [] }) },
    subscribe: (sessionId, { onEvent, onError } = {}) => {
      const src = new EventSource(serverUrl + '/api/sessions/' + sessionId + '/events');
      src.onmessage = (e) => { try { onEvent && onEvent(JSON.parse(e.data)); } catch (err) { onError && onError(err); } };
      src.onerror = (e) => { onError && onError(e); };
      return { close: () => src.close() };
    },
    listTerminalSessions: () => Promise.resolve({ sessions: [] }),
    openTerminalSession: () => Promise.reject(new Error('na')),
    describeTerminalSession: () => Promise.reject(new Error('na')),
    resizeTerminalSession: () => Promise.resolve(), clearTerminalSession: () => Promise.resolve(), closeTerminalSession: () => Promise.resolve(),
    connectTerminalStream: () => ({ send: () => false, readyState: () => 3, close: () => {}, whenOpen: () => Promise.reject(new Error('na')) }),
    listAgentTypes: () => jsonFetch('/api/agent-types'), listSkills: () => jsonFetch('/api/skills'),
    listSubagents: (pid) => jsonFetch('/api/subagents' + (pid ? '?parentSessionId=' + encodeURIComponent(pid) : '')),
    getSubagentResult: (id) => jsonFetch('/api/subagents/' + id),
    steerSubagent: (id, msg) => jsonFetch('/api/subagents/' + id + '/steer', { method: 'POST', body: JSON.stringify({ message: msg }) }),
    abortSubagent: (id) => jsonFetch('/api/subagents/' + id, { method: 'DELETE' }),
    pauseSubagent: (id) => jsonFetch('/api/subagents/' + id + '/pause', { method: 'POST' }),
    resumeSubagent: (id) => jsonFetch('/api/subagents/' + id + '/resume', { method: 'POST' }),
    prioritizeSubagent: (id) => jsonFetch('/api/subagents/' + id + '/prioritize', { method: 'POST' }),
    openPath: () => Promise.resolve(''), pickFolder: () => Promise.resolve(null), openExternal: () => Promise.resolve(),
  };
})();
`;

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 });
  await context.addInitScript({ content: piPolyfillSrc });
  const page = await context.newPage();

  const consoleEvents = [];
  page.on('console', m => consoleEvents.push({ type: m.type(), text: m.text() }));
  page.on('pageerror', e => consoleEvents.push({ type: 'pageerror', text: e.message }));

  await page.goto(RENDERER_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#composerInput');
  await sleep(1500);

  await page.screenshot({ path: `${OUT}/visual-01-empty.png`, fullPage: false });

  // Send a message and wait LONG so we can see the full final state.
  await page.fill('#composerInput', 'Reply with exactly: pong (one word, lowercase, no punctuation).');
  await page.click('#sendBtn');

  // Wait for the FIRST agent_end event (turn complete) by polling for the
  // assistant bubble's text content stabilising.
  await page.waitForFunction(() => {
    const c = document.getElementById('messagesContainer');
    if (!c) return false;
    const assistant = c.querySelector('.message-assistant, [data-role="assistant"], .message[data-role="assistant"]');
    if (!assistant) return false;
    return (assistant.innerText || '').trim().length > 0;
  }, null, { timeout: 60_000 }).catch(() => {});

  await sleep(4000); // let any final streaming settle

  // Grab a structured snapshot of the rendered chat. Walk into the renderer's
  // module graph via a debug hook (we need module-level state since
  // `state` is not on `window`). The renderer stashes nothing on window, so
  // we sneak a peek by importing the store via a dynamic ESM eval.
  await page.exposeFunction('__noop', () => {});
  const stateSnapshot = await page.evaluate(async () => {
    try {
      const mod = await import('/state/store.js');
      const s = mod.state;
      return {
        activeSessionId: s.activeSessionId,
        transcriptLen: (s.transcript || []).length,
        transcript: (s.transcript || []).map((m) => ({
          role: m.role,
          contentType: Array.isArray(m.content) ? 'array' : typeof m.content,
          contentLen: Array.isArray(m.content) ? m.content.length : (typeof m.content === 'string' ? m.content.length : 0),
          stopReason: m.stopReason || null,
          errorMessage: m.errorMessage || null,
          timestamp: m.timestamp || null,
        })),
        streamingMessage: s.streamingMessage ? { role: s.streamingMessage.role, contentLen: (s.streamingMessage.content || []).length } : null,
        isStreaming: s.isStreaming,
        activeSession: s.activeSession ? { sessionId: s.activeSession.sessionId, isStreaming: s.activeSession.isStreaming, status: s.activeSession.status } : null,
      };
    } catch (e) { return { err: e.message }; }
  });
  console.log('--- STATE SNAPSHOT ---');
  console.log(JSON.stringify(stateSnapshot, null, 2));

  // Manually trigger render to see if welcome would actually hide given
  // current state. If yes, render isn't being called when it should be. If
  // no, the toggle logic itself is broken.
  const afterManualRender = await page.evaluate(async () => {
    const conv = await import('/features/conversation/conversation.js');
    const before = !document.getElementById('welcomeView')?.classList.contains('hidden');
    conv.renderConversation();
    const after = !document.getElementById('welcomeView')?.classList.contains('hidden');
    return { welcomeShownBefore: before, welcomeShownAfter: after };
  });
  console.log('--- MANUAL RENDER PROBE ---');
  console.log(JSON.stringify(afterManualRender, null, 2));

  const snapshot = await page.evaluate(() => {
    const c = document.getElementById('messagesContainer');
    return {
      welcomeShown: !document.getElementById('welcomeView')?.classList.contains('hidden'),
      messagesContainerHidden: c?.classList.contains('hidden'),
      messagesContainerInnerHTML: c?.innerHTML?.slice(0, 4000),
      messageBubbles: Array.from(c?.querySelectorAll('.message') || []).map((b, i) => ({
        i,
        classes: b.className,
        dataRole: b.dataset?.role,
        innerHTMLLen: b.innerHTML?.length,
        innerHTML: b.innerHTML?.slice(0, 2000),
        innerText: (b.innerText || '').trim().slice(0, 500),
      })),
      sendBtn: document.getElementById('sendBtn')?.textContent?.trim(),
      bodyClasses: document.body.className,
    };
  });

  await page.screenshot({ path: `${OUT}/visual-02-after-reply.png`, fullPage: false });
  await page.screenshot({ path: `${OUT}/visual-03-fullpage.png`, fullPage: true });

  await writeFile(`${OUT}/visual-snapshot.json`, JSON.stringify({ snapshot, consoleEvents }, null, 2));

  console.log('messages container hidden?', snapshot.messagesContainerHidden);
  console.log('welcome shown?', snapshot.welcomeShown);
  console.log('bubble count:', snapshot.messageBubbles.length);
  for (const b of snapshot.messageBubbles) {
    console.log(`  [${b.i}] role=${b.dataRole || '(none)'} classes="${b.classes}" textLen=${b.innerText.length}`);
    if (b.innerText.length === 0) {
      console.log('    EMPTY innerText — innerHTML follows:');
      console.log('    ' + b.innerHTML?.replace(/\n/g, '\n    '));
    } else {
      console.log('    text:', JSON.stringify(b.innerText.slice(0, 200)));
    }
  }
  console.log('--- console events ---');
  for (const ev of consoleEvents.slice(-20)) console.log(`  [${ev.type}]`, ev.text);

  await browser.close();
}

main().catch(e => { console.error('FATAL', e); process.exit(1); });
