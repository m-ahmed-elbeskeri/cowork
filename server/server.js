import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { PiDriver } from './pi-driver.js';
import { logger } from './logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '..', '.env') });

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
    const { path: wsPath, title } = req.body || {};
    const ws = await driver.addWorkspace({ path: wsPath, title });
    res.json(ws);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch('/api/workspaces/:id', async (req, res) => {
  try {
    const { title } = req.body || {};
    const ok = await driver.renameWorkspace(req.params.id, title);
    res.json({ success: ok });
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

app.delete('/api/workspaces/:id', async (req, res) => {
  try {
    const ok = await driver.removeWorkspace(req.params.id);
    res.json({ success: ok });
  } catch (err) {
    res.status(500).json({ error: err.message });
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

  const app = createApp(driver);
  const server = app.listen(PORT, () => {
    console.log(`\n✓ Backend on http://localhost:${PORT}`);
    console.log(`  agentDir: ${driver.agentDir}`);
    console.log(`  workspaces: ${driver.listWorkspaces().length}`);
    console.log(`  models: ${driver.listModels().length} (${driver.listModels().filter(m => m.available).length} available)\n`);
  });

  server.on('error', err => logger.error({ err }, 'server.error'));

  const FORCE_EXIT_MS = 5000;

  async function gracefulShutdown(signal) {
    console.log(`\nReceived ${signal}. Shutting down...`);
    const killTimer = setTimeout(() => {
      console.error('[server] gracefulShutdown: force exit after', FORCE_EXIT_MS, 'ms');
      process.exit(1);
    }, FORCE_EXIT_MS);
    killTimer.unref();
    server.close(() => process.exit(0));
  }

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}
