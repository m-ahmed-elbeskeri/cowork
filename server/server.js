import express from 'express';
import cors from 'cors';
import path from 'path';
import https from 'node:https';
import os from 'node:os';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { readdir, readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { PiDriver } from './pi-driver.js';
import { logger } from './logger.js';
import { createTerminalManager } from './lib/terminal/terminal-manager.js';
import {
  mountTerminalRoutes,
  attachTerminalWebsocket
} from './lib/terminal/terminal-transport.js';
import { mountOfficeAddinStatic } from './lib/office-bridge/static.js';
import { attachOfficeBridge } from './lib/office-bridge/ws-server.js';
import { officeBridge } from './lib/office-bridge/registry.js';
import {
  mountBrowserRoutes,
  attachBrowserWebsocket
} from './lib/browser/browser-transport.js';
import { detectInstalledBrowser, detectAllInstalledBrowsers } from './lib/browser/browser-manager.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '..', '.env') });

// ─── lazy browser manager proxy ─────────────────────────────────────────────
//
// The BrowserManager owns Playwright + Chromium. We don't construct it at
// boot — the dep is heavy and a chromium binary may not even be installed
// in CI / sandboxed environments. Instead, the driver materializes one on
// first use via `driver.getBrowserManager()` (async).
//
// The HTTP route handlers and WebSocket transport need a manager-shaped
// object NOW, before any tool call has materialized it. This proxy
// satisfies that: each method call hits the driver's lazy builder,
// resolves the real manager, and forwards. Failures (e.g. playwright
// missing) surface as clean rejections that the transport translates into
// HTTP 503s instead of throwing inside a handler with no recovery path.
export function makeLazyBrowserManagerProxy(driver) {
  // For event-emitter methods (`on`, `off`, `emit`) we proxy through to
  // a one-time materialized instance — frame events fire from the same
  // manager throughout the process lifetime, so caching is safe.
  let cached = null;
  let pending = null;
  const ensure = () => {
    if (cached) return Promise.resolve(cached);
    if (pending) return pending;
    pending = driver.getBrowserManager().then((m) => {
      cached = m;
      pending = null;
      return m;
    }, (err) => {
      pending = null;
      throw err;
    });
    return pending;
  };

  // Async forwarders. Wrap every async method with the same lazy ensure().
  const asyncMethods = [
    'open', 'close', 'shutdown',
    'navigate', 'click', 'type', 'press', 'scroll', 'screenshot',
    'extract', 'waitFor', 'evaluate',
    'newTab', 'switchTab', 'closeTab',
    'dispatchMouse', 'dispatchKey', 'resize', 'ackScreencastFrame',
    'clearProfile'
  ];
  // Sync forwarders — callers that hit `list`/`describe`/`detectInstalled`
  // before the manager is built get a sane fallback rather than an error.
  const syncFallbacks = {
    list: () => [],
    describe: () => null,
    // Detection is a pure filesystem / registry probe — no Playwright
    // needed. Calling the standalone function directly means the
    // settings UI's "what's installed?" probe works on FIRST open,
    // before any tool/UI use has materialized the heavy BrowserManager.
    // Without this, every fresh boot would show "Neither Chrome nor
    // Edge detected" until the user happened to launch a browser
    // session for some other reason — see issue surfaced 2026-04.
    detectInstalled: () => detectInstalledBrowser(),
    detectAllInstalled: () => detectAllInstalledBrowsers()
  };

  const proxy = {};
  for (const name of asyncMethods) {
    proxy[name] = (...args) => ensure().then((m) => m[name](...args));
  }
  for (const [name, fallback] of Object.entries(syncFallbacks)) {
    proxy[name] = (...args) => (cached ? cached[name](...args) : fallback(...args));
  }
  // Event API — register on the real manager once it exists. We buffer
  // listeners pre-materialization so transport setup at boot doesn't lose
  // events that fire later.
  const pendingListeners = [];
  proxy.on = (event, listener) => {
    if (cached) cached.on(event, listener);
    else pendingListeners.push(['on', event, listener]);
    // Lazy materialize so the proxy actually emits real events.
    ensure().then((m) => {
      if (!cached) cached = m;
      // Drain any listeners queued before the cache was set.
      while (pendingListeners.length) {
        const [op, ev, fn] = pendingListeners.shift();
        m[op](ev, fn);
      }
    }).catch(() => { /* boot failure surfaces via async methods */ });
    return proxy;
  };
  proxy.off = (event, listener) => {
    if (cached) cached.off(event, listener);
    return proxy;
  };
  proxy.emit = (event, ...args) => (cached ? cached.emit(event, ...args) : false);

  return proxy;
}

// ─── app factory ─────────────────────────────────────────────────────────────
// createApp() wires all routes onto a fresh Express instance using the provided
// driver. Called by the direct-run block below AND by integration tests (which
// supply a test-scoped PiDriver pointed at a temp directory).
export function createApp(driver) {
  const app = express();

  app.use(cors({
    origin: (origin, cb) => {
      // Electron renderer fetches (file:// context) have no Origin header → pass through.
      // localhost and 127.0.0.1 on any port are allowed for dev scenarios.
      if (
        !origin ||
        origin === 'null' ||
        /^(file:|http:\/\/localhost(:\d+)?$|http:\/\/127\.0\.0\.1(:\d+)?$)/.test(origin)
      ) {
        return cb(null, true);
      }
      cb(new Error('CORS: origin not allowed'));
    }
  }));
  app.use(express.json({ limit: '20mb' }));

  // Per-session rate limit for the /explain endpoint (outbound Anthropic API calls).
  const EXPLAIN_RATE_LIMIT = { windowMs: 60_000, maxCalls: 10 };
  const explainRateMap = new Map(); // sessionId -> { count, windowStart }

  // ─── terminal ───
  // The terminal manager is owned by the app instance (one per createApp call)
  // so tests get a fresh registry each run. The cwd resolver hops through the
  // driver's workspace registry, mirroring how dev-server resolves its cwd.
  const terminalManager = createTerminalManager({
    resolveCwd: (workspaceId) => {
      try {
        const ws = driver.getWorkspace(workspaceId);
        return ws?.dataDir || ws?.path || null;
      } catch {
        return null;
      }
    }
  });
  mountTerminalRoutes(app, { manager: terminalManager });
  // The WebSocket has to attach to the http.Server, which createApp doesn't
  // own. We expose it on the returned app so the direct-run / test setup can
  // wire it after listen().
  app.locals.terminalManager = terminalManager;

  // ─── office add-in static + connection inventory ───
  // The actual WebSocket upgrade is wired post-listen() in the direct-run
  // block below (same lifecycle as the terminal WS). The static route is
  // safe to mount synchronously here.
  mountOfficeAddinStatic(app);

  // Debug endpoint — used by the renderer's connection pill to show live
  // Office sessions. Cheap (in-memory snapshot) so polling is fine.
  app.get('/api/office/connections', (_req, res) => {
    res.json({ connections: officeBridge.list() });
  });

  // ─── browser routes ───
  //
  // The BrowserManager is built lazily by the driver — playwright is
  // imported on demand so a system without the chromium binary installed
  // doesn't crash the whole server at boot. We hand the route layer a
  // thin proxy that materializes the manager on each call, surfacing
  // ENOENT-style failures as a clean 503 instead of a stack trace.
  mountBrowserRoutes(app, {
    manager: makeLazyBrowserManagerProxy(driver)
  });

// ─── models ───
app.get('/api/models', (_req, res) => {
  try {
    const models = driver.listModels();
    const grouped = models.reduce((acc, m) => {
      (acc[m.provider] ||= []).push(m);
      return acc;
    }, {});
    res.json({ models, grouped, providers: driver.listProvidersWithAuth() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── workspaces ───
app.get('/api/workspaces', (_req, res) => {
  res.json({ workspaces: driver.listWorkspaces() });
});

app.post('/api/workspaces', async (req, res) => {
  try {
    // path is now optional — omit to auto-create a sandboxed data dir.
    const {
      path: wsPath,
      title,
      useWorktree,
      worktreeBase,
      projectTypes,
      featureOverrides
    } = req.body || {};
    const ws = await driver.addWorkspace({
      path: wsPath,
      title,
      useWorktree,
      worktreeBase,
      projectTypes,
      featureOverrides
    });
    res.json(ws);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/workspaces/:id', async (req, res) => {
  try {
    const ws = await driver.updateWorkspace(req.params.id, req.body || {});
    res.json({ success: true, workspace: ws });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/workspaces/:id/files', async (req, res) => {
  try {
    const files = await driver.listProjectFiles(req.params.id);
    res.json({ files });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.get('/api/workspaces/:id/tree', async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(10_000, Number(req.query?.limit) || 4000));
    res.json(await driver.listWorkspaceTree(req.params.id, { limit }));
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/write-file', async (req, res) => {
  try {
    const result = await driver.writeWorkspaceFile(
      req.params.id,
      req.body?.relativePath,
      req.body?.contents ?? '',
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/workspaces/:id/file-binary', async (req, res) => {
  try {
    const rel = req.query?.relativePath;
    if (typeof rel !== 'string' || !rel) {
      return res.status(400).json({ error: 'relativePath is required' });
    }
    const { buffer, path: absPath } = await driver.readWorkspaceFileBinary(req.params.id, rel);
    res.json({
      workspaceId: req.params.id,
      relativePath: rel,
      path: absPath,
      bytes: buffer.length,
      base64: buffer.toString('base64')
    });
  } catch (err) {
    const code = /not allowed|outside|null bytes/.test(err.message) ? 400 : 404;
    res.status(code).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/write-file-binary', async (req, res) => {
  try {
    const rel = req.body?.relativePath;
    const b64 = req.body?.base64 ?? '';
    if (typeof rel !== 'string' || !rel) {
      return res.status(400).json({ error: 'relativePath is required' });
    }
    if (typeof b64 !== 'string') {
      return res.status(400).json({ error: 'base64 must be a string' });
    }
    const buf = Buffer.from(b64, 'base64');
    const result = await driver.writeWorkspaceFileBinary(req.params.id, rel, buf);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── decks ───
app.get('/api/workspaces/:id/decks', async (req, res) => {
  try {
    const decks = await driver.listWorkspaceDecks(req.params.id);
    res.json({ decks });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.post('/api/decks', async (req, res) => {
  try {
    const { workspaceId, ownerSessionId, title } = req.body || {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    if (!ownerSessionId) return res.status(400).json({ error: 'ownerSessionId required' });
    const deck = await driver.createDeck({ workspaceId, ownerSessionId, title });
    res.json(deck);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/decks/open', async (req, res) => {
  try {
    const { workspaceId, ownerSessionId, relativePath } = req.body || {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    if (!ownerSessionId) return res.status(400).json({ error: 'ownerSessionId required' });
    if (!relativePath) return res.status(400).json({ error: 'relativePath required' });
    const deck = await driver.openDeck({ workspaceId, ownerSessionId, relPath: relativePath });
    res.json(deck);
  } catch (err) {
    const code = /not found/i.test(err.message) ? 404 : 400;
    res.status(code).json({ error: err.message });
  }
});

app.delete('/api/decks/:deckId', async (req, res) => {
  try {
    const ok = driver.closeDeck(req.params.deckId);
    res.json({ closed: ok });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/decks/:deckId/operation', async (req, res) => {
  try {
    const result = await driver.applyDeckOperation(req.params.deckId, req.body || {});
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/decks/:deckId/save', async (req, res) => {
  try {
    const result = await driver.saveDeck(req.params.deckId, {
      relativePath: req.body?.relativePath
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/decks/:deckId/media', async (req, res) => {
  try {
    const b64 = req.body?.base64 ?? '';
    const buf = Buffer.from(b64, 'base64');
    const result = await driver.addDeckMedia(req.params.deckId, {
      buffer: buf,
      mime: req.body?.mime,
      originalName: req.body?.originalName
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/decks/:deckId/snapshot', async (req, res) => {
  try {
    const deck = await driver.getDeckSnapshot(req.params.deckId);
    res.json(deck);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.get('/api/decks/:deckId/outline', async (req, res) => {
  try {
    const outline = await driver.getDeckOutline(req.params.deckId);
    res.json(outline);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.get('/api/decks/:deckId/slide/:slideId', async (req, res) => {
  try {
    const view = await driver.getDeckSlideView(req.params.deckId, req.params.slideId);
    res.json(view);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

// ─── documents (.docx) ───
app.get('/api/workspaces/:id/docs', async (req, res) => {
  try {
    const docs = await driver.listWorkspaceDocs(req.params.id);
    res.json({ docs });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.post('/api/docs', async (req, res) => {
  try {
    const { workspaceId, ownerSessionId, title } = req.body || {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    if (!ownerSessionId) return res.status(400).json({ error: 'ownerSessionId required' });
    const doc = await driver.createDoc({ workspaceId, ownerSessionId, title });
    res.json(doc);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/docs/open', async (req, res) => {
  try {
    const { workspaceId, ownerSessionId, relativePath } = req.body || {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    if (!ownerSessionId) return res.status(400).json({ error: 'ownerSessionId required' });
    if (!relativePath) return res.status(400).json({ error: 'relativePath required' });
    const doc = await driver.openDoc({ workspaceId, ownerSessionId, relPath: relativePath });
    res.json(doc);
  } catch (err) {
    const code = /not found/i.test(err.message) ? 404 : 400;
    res.status(code).json({ error: err.message });
  }
});

app.delete('/api/docs/:docId', async (req, res) => {
  try {
    const ok = driver.closeDoc(req.params.docId);
    res.json({ closed: ok });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/docs/:docId/operation', async (req, res) => {
  try {
    const result = await driver.applyDocOperation(req.params.docId, req.body || {});
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/docs/:docId/save', async (req, res) => {
  try {
    const result = await driver.saveDoc(req.params.docId, {
      relativePath: req.body?.relativePath
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/docs/:docId/snapshot', async (req, res) => {
  try {
    const doc = await driver.getDocSnapshot(req.params.docId);
    res.json(doc);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.get('/api/docs/:docId/outline', async (req, res) => {
  try {
    const outline = await driver.getDocOutline(req.params.docId);
    res.json(outline);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.delete('/api/workspaces/:id', async (req, res) => {
  try {
    const ok = await driver.removeWorkspace(req.params.id);
    res.json({ success: ok });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/workspaces/:id/review', async (req, res) => {
  try {
    res.json(await driver.getWorkspaceReview(req.params.id));
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/dev-server/start', async (req, res) => {
  try {
    res.json(await driver.startDevServer(req.params.id, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/dev-server/stop', async (req, res) => {
  try {
    res.json(await driver.stopDevServer(req.params.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/workspaces/:id/dev-server', (req, res) => {
  try {
    res.json(driver.getDevServer(req.params.id));
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/pr', async (req, res) => {
  try {
    res.json(await driver.createWorkspacePullRequest(req.params.id, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/pr/describe', async (req, res) => {
  try {
    const result = await driver.generatePrDescription(req.params.id, req.body || {});
    if (!result) return res.status(409).json({ error: 'No description could be generated.' });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/merge', async (req, res) => {
  try {
    res.json(await driver.mergeWorkspaceBranch(req.params.id, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/rebase', async (req, res) => {
  try {
    res.json(await driver.rebaseWorkspaceBranch(req.params.id, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/git/init', async (req, res) => {
  try {
    res.json(await driver.initGitRepo(req.params.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/workspaces/:id/git/branches', async (req, res) => {
  try {
    res.json(await driver.listGitBranches(req.params.id));
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/git/checkout', async (req, res) => {
  try {
    res.json(await driver.checkoutGitBranch(req.params.id, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/git/branch', async (req, res) => {
  try {
    res.json(await driver.createGitBranch(req.params.id, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/git/commit', async (req, res) => {
  try {
    res.json(await driver.commitWorkspace(req.params.id, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/workspaces/:id/git/push', async (req, res) => {
  try {
    res.json(await driver.pushWorkspace(req.params.id, req.body || {}));
  } catch (err) {
    // Surface the structured "no upstream" error so the renderer can prompt
    // for set-upstream without parsing free-text stderr.
    const status = err.code === 'NO_UPSTREAM' ? 409 : 400;
    res.status(status).json({ error: err.message, code: err.code || null });
  }
});

app.post('/api/workspaces/:id/cleanup-run', async (req, res) => {
  try {
    const result = await driver.runWorkspaceCleanupScript(req.params.id, req.body?.sessionId || null);
    if (!result) return res.json({ ran: false, reason: 'no cleanup script configured' });
    res.json({ ran: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── kanban ───
app.get('/api/kanban', (req, res) => {
  try {
    res.json(driver.listKanban({ workspaceId: req.query?.workspaceId }));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/kanban/issues', async (req, res) => {
  try {
    res.json(await driver.createKanbanIssue(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/kanban/issues/:id', async (req, res) => {
  try {
    res.json(await driver.updateKanbanIssue(req.params.id, req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/kanban/issues/:id', async (req, res) => {
  try {
    res.json({ success: await driver.deleteKanbanIssue(req.params.id) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── agent profiles ───
app.get('/api/agent-profiles', (_req, res) => {
  res.json({ profiles: driver.listAgentProfiles() });
});

app.post('/api/agent-profiles', async (req, res) => {
  try {
    res.json(await driver.saveAgentProfile(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/agent-profiles/:id', async (req, res) => {
  try {
    const ok = await driver.deleteAgentProfile(req.params.id);
    res.json({ success: ok });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── automations (scheduled prompts) ───
app.get('/api/automations', (_req, res) => {
  res.json({ automations: driver.listAutomations() });
});

app.post('/api/automations', async (req, res) => {
  try {
    res.json(await driver.saveAutomation(req.body || {}));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/automations/:id', async (req, res) => {
  try {
    const body = { ...(req.body || {}), id: req.params.id };
    res.json(await driver.saveAutomation(body));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/automations/:id', async (req, res) => {
  try {
    const ok = await driver.deleteAutomation(req.params.id);
    res.json({ success: ok });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/automations/:id/run-now', async (req, res) => {
  try {
    res.json(await driver.runAutomationNow(req.params.id));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/automations/:id/toggle', async (req, res) => {
  try {
    const enabled = req.body?.enabled !== false;
    res.json(await driver.setAutomationEnabled(req.params.id, enabled));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Project the next N fires for a saved automation, or for a not-yet-saved
// payload (the editor uses this for the "Next 5 runs" preview while the
// user types).
app.get('/api/automations/:id/preview', (req, res) => {
  try {
    const count = Math.max(1, Math.min(50, Number(req.query?.count) || 5));
    res.json({ runs: driver.previewAutomationRuns(req.params.id, count) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/automations/preview', (req, res) => {
  try {
    const count = Math.max(1, Math.min(50, Number(req.body?.count) || 5));
    res.json({ runs: driver.previewAutomationFromInput(req.body || {}, count) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── sessions ───
app.get('/api/sessions', (req, res) => {
  const { workspaceId } = req.query;
  res.json({ sessions: driver.listSessions(workspaceId) });
});

app.post('/api/sessions', async (req, res) => {
  try {
    const snap = await driver.createSession(req.body);
    res.json(snap);
  } catch (err) {
    logger.error({ err, workspaceId: req.body?.workspaceId }, 'sessions.create_failed');
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/sessions/:id', (req, res) => {
  try { res.json(driver.getSession(req.params.id)); }
  catch (err) { res.status(404).json({ error: err.message }); }
});

app.patch('/api/sessions/:id', (req, res) => {
  try {
    const { title } = req.body || {};
    if (!title || typeof title !== 'string') {
      throw new Error('title is required');
    }
    const ok = driver.renameSession(req.params.id, title.trim());
    res.json({ success: ok });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/sessions/:id/transcript', (req, res) => {
  try { res.json(driver.getTranscript(req.params.id)); }
  catch (err) { res.status(404).json({ error: err.message }); }
});

app.get('/api/sessions/:id/commands', (req, res) => {
  try { res.json(driver.getCommands(req.params.id)); }
  catch (err) { res.status(404).json({ error: err.message }); }
});

app.get('/api/search', (req, res) => {
  try {
    const results = driver.searchSessions(req.query?.q, req.query?.workspaceId);
    res.json({ results });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:id/message', async (req, res) => {
  try {
    await driver.sendUserMessage(req.params.id, req.body);
    res.json({ success: true });
  } catch (err) {
    logger.error({ err, sessionId: req.params.id }, 'sessions.send_failed');
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:id/abort', async (req, res) => {
  try { await driver.abort(req.params.id); res.json({ success: true }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.post('/api/sessions/:id/compact', async (req, res) => {
  try {
    const result = await driver.compact(req.params.id, req.body?.customInstructions);
    res.json({ success: true, result });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:id/model', async (req, res) => {
  try { await driver.setModel(req.params.id, req.body); res.json({ success: true }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.post('/api/sessions/:id/thinking-level', (req, res) => {
  try { driver.setThinkingLevel(req.params.id, req.body?.level); res.json({ success: true }); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

app.post('/api/sessions/:id/approvals/:approvalId', async (req, res) => {
  try {
    const result = await driver.respondToApproval(
      req.params.id,
      req.params.approvalId,
      req.body?.decision,
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:id/user-inputs/:requestId', async (req, res) => {
  try {
    const result = await driver.respondToUserInput(
      req.params.id,
      req.params.requestId,
      req.body?.answers,
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:id/user-inputs/:requestId/explain', async (req, res) => {
  // Per-session rate limit: max 10 calls per 60 s to bound Anthropic quota usage.
  const now = Date.now();
  const key = req.params.id;
  const entry = explainRateMap.get(key);
  if (entry && (now - entry.windowStart) < EXPLAIN_RATE_LIMIT.windowMs) {
    if (entry.count >= EXPLAIN_RATE_LIMIT.maxCalls) {
      res.set('Retry-After', Math.ceil((entry.windowStart + EXPLAIN_RATE_LIMIT.windowMs - now) / 1000));
      return res.status(429).json({ error: 'Too many /explain calls for this session; retry after window.' });
    }
    entry.count++;
  } else {
    explainRateMap.set(key, { count: 1, windowStart: now });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'No Anthropic API key configured.' });

  const { questionText, optionLabel, optionDescription, optionConsequence } = req.body || {};
  if (!questionText || !optionLabel) return res.status(400).json({ error: 'questionText and optionLabel are required.' });

  const contextParts = [
    optionDescription && `Description: ${optionDescription}`,
    optionConsequence && `Consequence: ${optionConsequence}`,
  ].filter(Boolean).join('\n');

  const userMessage =
    `Question being asked: "${questionText}"\n` +
    `Option being considered: "${optionLabel}"\n` +
    (contextParts ? `${contextParts}\n` : '') +
    `\nIn 2–3 sentences explain the key tradeoffs or practical implications of choosing this option. Be concrete, not generic.`;

  const EXPLAIN_TIMEOUT_MS = 10_000;
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 200,
        messages: [{ role: 'user', content: userMessage }],
      }),
      signal: AbortSignal.timeout(EXPLAIN_TIMEOUT_MS),
    });
    const data = await response.json();
    const explanation = data.content?.[0]?.text?.trim() || 'Unable to generate explanation.';
    res.json({ explanation });
  } catch (err) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      return res.status(504).json({ error: 'upstream_timeout' });
    }
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/sessions/:id/auto-title', async (req, res) => {
  try {
    const result = await driver.generateSessionTitle(req.params.id, { force: Boolean(req.body?.force) });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/sessions/:id/suggestions', async (req, res) => {
  try {
    const result = await driver.generateSessionSuggestions(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/sessions/:id/suggestions', (req, res) => {
  try {
    driver.clearSessionSuggestions(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/sessions/:id/entries', (req, res) => {
  try {
    res.json({ entries: driver.getSessionMessageEntries(req.params.id) });
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.post('/api/sessions/:id/fork', async (req, res) => {
  try {
    const snapshot = await driver.forkSession({
      sourceSessionId: req.params.id,
      messageIndex: req.body?.messageIndex,
      title: req.body?.title
    });
    res.json(snapshot);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/catalog', async (req, res) => {
  try {
    await driver.resetAllData();
    res.json({ success: true });
  } catch (err) {
    logger.error({ err }, 'catalog.reset_failed');
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/sessions/:id', async (req, res) => {
  try {
    await driver.closeSession(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── SSE events per session ───
app.get('/api/sessions/:id/events', (req, res) => {
  let unsub = null;
  try {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    res.write(`data: ${JSON.stringify({ type: 'connected', sessionId: req.params.id })}\n\n`);

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) res.write(': heartbeat\n\n');
    }, 15000);

    unsub = driver.subscribe(
      req.params.id,
      wrapped => {
        if (res.writableEnded) return;
        res.write(`data: ${JSON.stringify(wrapped)}\n\n`);
      },
      { replayHistory: req.query?.replay !== '0' },
    );
    logger.info({ sessionId: req.params.id }, 'sse.subscribed');

    req.on('close', () => {
      clearInterval(heartbeat);
      logger.info({ sessionId: req.params.id }, 'sse.client_disconnected');
      try { unsub?.(); } catch {}
    });
  } catch (err) {
    logger.error({ err, sessionId: req.params.id }, 'sse.setup_failed');
    try { unsub?.(); } catch {}
    if (!res.headersSent) {
      if (/Too many SSE subscribers/.test(err.message)) {
        res.status(503).json({ error: err.message });
      } else {
        res.status(404).json({ error: err.message });
      }
    } else {
      res.end();
    }
  }
});

// ─── agent types ───
app.get('/api/agent-types', (_req, res) => {
  try { res.json({ agentTypes: driver.listAgentTypes() }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ─── skills ───
app.get('/api/skills', async (_req, res) => {
  try {
    const skillsDir = path.join(__dirname, '..', '.claude', 'skills');
    res.json({ skills: await discoverSkills(skillsDir) });
  } catch {
    res.json({ skills: [] });
  }
});

// ─── subagents ───
app.get('/api/subagents', (req, res) => {
  try {
    const { parentSessionId } = req.query;
    res.json({ subagents: driver.listSubagents(parentSessionId) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/subagents/:id', (req, res) => {
  try { res.json(driver.getSubagentResult(req.params.id)); }
  catch (err) { res.status(404).json({ error: err.message }); }
});

app.post('/api/subagents/:id/steer', async (req, res) => {
  try {
    await driver.steerSubagent(req.params.id, req.body?.message);
    res.json({ success: true });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.delete('/api/subagents/:id', (req, res) => {
  try {
    const ok = driver.abortSubagent(req.params.id);
    res.json({ success: ok });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.post('/api/subagents/:id/pause', (req, res) => {
  try {
    const ok = driver.subagentManager.pause(req.params.id);
    res.json({ success: ok });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.post('/api/subagents/:id/resume', (req, res) => {
  try {
    const ok = driver.subagentManager.resume(req.params.id);
    res.json({ success: ok });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.post('/api/subagents/:id/prioritize', (req, res) => {
  try {
    const ok = driver.subagentManager.prioritize(req.params.id);
    res.json({ success: ok });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

app.get('/api/settings', (_req, res) => {
  res.json({ settings: driver.getSettings() });
});

app.patch('/api/settings', async (req, res) => {
  try {
    const settings = await driver.updateSettings(req.body || {});
    res.json({ settings });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/health', (_req, res) => {
  const checks = { modelRegistry: 'ok', providers: [] };
  let modelRegistryOk = true;

  // Probe the model registry; a throw here means the backend cannot serve model lookups.
  try {
    driver.modelRegistry.refresh();
    driver.modelRegistry.getAll();
  } catch (err) {
    modelRegistryOk = false;
    checks.modelRegistry = 'error';
    logger.error({ err }, 'health.model_registry_failed');
  }

  // Per-provider auth summary — used to mark the service "degraded" when no
  // provider has working credentials, without failing the liveness check.
  let providerSummary = [];
  try {
    providerSummary = driver.listProvidersWithAuth();
  } catch (err) {
    logger.warn({ err }, 'health.providers_enumeration_failed');
  }
  checks.providers = providerSummary.map(p => ({
    provider: p.provider,
    authed: !!p.authed,
    models: p.models
  }));
  const anyProviderAuthed = checks.providers.some(p => p.authed);

  const fatalUnready = !modelRegistryOk;
  const degraded = !fatalUnready && !anyProviderAuthed;

  // Keep `status: 'ok'` on the happy path for backwards compatibility with
  // existing callers; additive fields (`healthy`, `checks`) layer on top.
  const status = fatalUnready ? 'error' : (degraded ? 'degraded' : 'ok');
  const healthy = !fatalUnready;

  res.status(fatalUnready ? 503 : 200).json({
    status,
    healthy,
    timestamp: new Date().toISOString(),
    workspaces: driver.listWorkspaces().length,
    environment: driver.getEnvironmentInfo(),
    checks
  });
});

  return app;
} // end createApp()

// ─── skills helpers ───────────────────────────────────────────────────────────

function parseSkillFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return meta;
}

async function discoverSkills(dir) {
  if (!existsSync(dir)) return [];
  const skills = [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillPath = path.join(dir, entry.name, 'SKILL.md');
      if (!existsSync(skillPath)) continue;
      try {
        const text = await readFile(skillPath, 'utf8');
        const meta = parseSkillFrontmatter(text);
        skills.push({
          slug: entry.name,
          name: meta.name || entry.name,
          description: meta.description || ''
        });
      } catch (err) {
        logger.warn({ err, dir: path.join(dir, entry.name) }, 'skills.discover_failed');
      }
    }
  } catch (err) {
    logger.warn({ err, dir }, 'skills.discover_failed');
  }
  return skills;
}

// ─── direct-run entry point ───────────────────────────────────────────────────
// Only execute when this file is run directly (`node server.js`), not when it is
// imported by tests or other modules.

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isMain) {
  const PORT = process.env.PORT || 3001;
  const driver = new PiDriver();

  await driver.initialize();
  driver.startAutomationScheduler();

  const app = createApp(driver);

  // Attach the error handler BEFORE listen() so EADDRINUSE on the very first
  // tick is caught — Node fires 'error' synchronously after a failed bind on
  // some platforms (notably Windows dual-stack: one address family binds, the
  // other errors). Without this guard the success line printed and *then* the
  // EADDRINUSE error fired, leaving the operator confused about whether a
  // second server stole the port.
  let bindFailed = false;
  const server = app.listen(PORT);

  server.on('error', (err) => {
    // EADDRINUSE means another process (often a stale `node --watch` child
    // that didn't exit cleanly) is still bound to PORT. If we just log and
    // continue, this process becomes a useless ghost: no listener attached,
    // but a live event loop holding terminal/console resources. Then the
    // *next* `npm run dev:server` collides with that ghost on top of the
    // original orphan. Fail loudly + exit so the operator sees the cause and
    // the next start finds a clean slot.
    if (err && err.code === 'EADDRINUSE') {
      bindFailed = true;
      logger.error({ err, port: PORT }, 'server.port_in_use');
      console.error(
        `\n✗ Port ${PORT} is already in use. Another server (likely a previous ` +
        `\`node --watch\` child) is still bound to it.\n` +
        `  Kill it before starting a new server, or set PORT=<other> to use a different port.\n`
      );
      process.exit(1);
    }
    logger.error({ err }, 'server.error');
  });

  server.on('listening', () => {
    // Defer the success line one tick so a same-tick EADDRINUSE on a partial
    // bind (Windows dual-stack) wins the race and prints its own diagnostic
    // instead. By the time setImmediate fires, bindFailed has been set if the
    // bind actually failed, and we suppress the misleading "✓ Backend" line.
    setImmediate(() => {
      if (bindFailed) return;
      console.log(`\n✓ Backend on http://localhost:${PORT}`);
      console.log(`  agentDir: ${driver.agentDir}`);
      console.log(`  workspaces: ${driver.listWorkspaces().length}`);
      console.log(`  models: ${driver.listModels().length} (${driver.listModels().filter(m => m.available).length} available)\n`);
    });
  });

  // Attach the terminal stream WebSocket to the listening http.Server. Done
  // after listen() so the upgrade handler is registered before clients can
  // connect, but before any teardown so reconnects during a restart cleanly
  // fail rather than hanging.
  if (app.locals.terminalManager) {
    attachTerminalWebsocket(server, { manager: app.locals.terminalManager, logger });
  }

  // Attach the Office add-in WebSocket bridge. Same lifecycle as the
  // terminal WS — needs the listening http.Server so it can hook into the
  // 'upgrade' event before clients can connect. Path-routed inside the
  // bridge (only /api/office/socket is claimed) so it coexists with the
  // terminal upgrade handler above without coordination.
  const officeBridgeHandle = attachOfficeBridge(server, { driver, logger });

  // Attach the browser stream WebSocket. Path-routed inside the transport
  // (only /api/browser/stream/:chatSessionId is claimed) so it coexists
  // with the terminal + office upgrade handlers without coordination.
  // Uses the same lazy proxy as the routes — pre-registers listeners so
  // boot ordering doesn't drop frames.
  const browserBridgeHandle = attachBrowserWebsocket(server, {
    manager: makeLazyBrowserManagerProxy(driver),
    logger
  });

  // ─── HTTPS sibling for the Office add-in ────────────────────────────
  //
  // Microsoft 365's Trusted-Catalog sideload validator REJECTS any
  // manifest whose SourceLocation / icon URLs use http://. We can't drop
  // HTTP on 3001 (the Electron renderer + tests + smoke harness all
  // assume it), so we add a parallel HTTPS listener on 3002 that runs
  // the same Express app with the same WS upgrade handlers. The Office
  // add-in's manifest references https://localhost:3002 exclusively;
  // everything else stays on http://localhost:3001.
  //
  // Cert + key live at ~/.office-addin-dev-certs/ (created by
  //   npx office-addin-dev-certs install
  // — see scripts/install-addin.ps1). If the cert is missing we skip
  // the HTTPS bind and warn — the HTTP server still works for in-app
  // editing, and the user gets a clear hint about what to install.
  let httpsServer = null;
  let httpsBridgeHandle = null;
  try {
    const certDir  = path.join(os.homedir(), '.office-addin-dev-certs');
    const certPath = path.join(certDir, 'localhost.crt');
    const keyPath  = path.join(certDir, 'localhost.key');
    if (existsSync(certPath) && existsSync(keyPath)) {
      const HTTPS_PORT = process.env.HTTPS_PORT || 3002;
      httpsServer = https.createServer({
        cert: readFileSync(certPath),
        key:  readFileSync(keyPath),
      }, app);
      httpsServer.on('error', (err) => {
        if (err && err.code === 'EADDRINUSE') {
          logger.error({ err, port: HTTPS_PORT }, 'server.https_port_in_use');
          console.error(`\n✗ HTTPS port ${HTTPS_PORT} is in use; Office add-in won't be reachable over HTTPS.`);
          return;
        }
        logger.error({ err }, 'server.https_error');
      });
      httpsServer.on('listening', () => {
        console.log(`✓ HTTPS sibling on https://localhost:${HTTPS_PORT} (Office add-in target)`);
      });
      httpsServer.listen(HTTPS_PORT);
      // Mirror the WS upgrade handlers onto the HTTPS server so the
      // add-in's wss:// connection lands on the same registry + routing.
      if (app.locals.terminalManager) {
        attachTerminalWebsocket(httpsServer, { manager: app.locals.terminalManager, logger });
      }
      httpsBridgeHandle = attachOfficeBridge(httpsServer, { driver, logger });
    } else {
      console.log(
        `\n⚠  Office add-in HTTPS sibling not started — dev cert missing.\n` +
        `   Run:  npx --yes office-addin-dev-certs install\n` +
        `   then restart the server. The in-app editor still works without this.\n`
      );
    }
  } catch (err) {
    logger.error({ err }, 'server.https_init_failed');
    console.error(`\n⚠  Could not start HTTPS sibling: ${err.message}\n`);
  }

  const FORCE_EXIT_MS = 5000;

  async function gracefulShutdown(signal) {
    console.log(`\nReceived ${signal}. Shutting down...`);
    const killTimer = setTimeout(() => {
      console.error('[server] gracefulShutdown: force exit after', FORCE_EXIT_MS, 'ms');
      process.exit(1);
    }, FORCE_EXIT_MS);
    killTimer.unref();
    try { app.locals.terminalManager?.shutdownSync(); } catch { /* ignore */ }
    try { officeBridgeHandle?.shutdown(); }            catch { /* ignore */ }
    try { httpsBridgeHandle?.shutdown(); }             catch { /* ignore */ }
    try { browserBridgeHandle?.shutdown(); }           catch { /* ignore */ }
    // Close every Chromium context owned by this process. Async, but
    // bounded by the FORCE_EXIT timer — if Chromium hangs, we still die.
    try { await driver.getBrowserManagerSync()?.shutdown(); } catch { /* ignore */ }
    try { httpsServer?.close(); }                      catch { /* ignore */ }
    server.close(() => process.exit(0));
  }

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}
