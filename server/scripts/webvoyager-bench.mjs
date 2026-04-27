#!/usr/bin/env node
//
// WebVoyager benchmark runner for Open Claude Cowork's browser agent.
//
// Two modes — both load the same task suite and use the same judge:
//
//   --mode harness  (default)  Spins up a real pi-coding-agent session
//                              with the `browser` skill auto-loaded from
//                              .claude/skills/browser/SKILL.md and the
//                              `browser_act` tool wired in. The agent
//                              reads the skill, decides which actions
//                              to call, loops to completion. This is
//                              the production code path the user
//                              actually invokes from chat.
//
//   --mode verb                Calls `actVerb` directly with the task
//                              question as goal. Skips the session +
//                              skill layer. Useful as an A/B against
//                              harness mode to see how much the skill
//                              and the agent loop contribute.
//
// Usage examples:
//
//   ANTHROPIC_API_KEY=sk-ant-... node scripts/webvoyager-bench.mjs --limit 3
//   node scripts/webvoyager-bench.mjs --site Allrecipes --output .webvoyager/runs/allrecipes
//   node scripts/webvoyager-bench.mjs --task-id Booking--12 --mode verb
//   node scripts/webvoyager-bench.mjs --eval-only --output .webvoyager/runs/<run-id>
//
// Output layout (per run):
//   <output-dir>/
//     summary.json            aggregate stats
//     summary.md              human-readable summary
//     <task-id>/
//       run.json              {goal, url, durationMs, finalAnswer, …}
//       transcript.json       full assistant message history (harness mode)
//       trace.json            actVerb trace (verb mode)
//       screenshots/          step-NN.jpg  (one per browser_act screenshot)
//       eval.json             {result: SUCCESS|NOT SUCCESS, reasoning}
//
// Judge prompt (`EVALUATION_PROMPT`) is verbatim from
// https://github.com/MinorJerry/WebVoyager — keeps scores comparable
// to numbers published in the literature and on competing agents.

import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Load .env from the repo root the same way the server does. Without
// this, ANTHROPIC_API_KEY / MISTRAL_API_KEY / etc. aren't visible to
// the standalone runner unless the user manually exports them.
import { config as loadDotenv } from 'dotenv';
loadDotenv({ path: resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env') });

import {
  AuthStorage,
  ModelRegistry,
  SessionManager,
  createAgentSessionServices,
  createAgentSessionFromServices
} from '@mariozechner/pi-coding-agent';
import { completeSimple, getModel as getPiModel, getEnvApiKey } from '@mariozechner/pi-ai';

import { BrowserManager } from '../lib/browser/browser-manager.js';
import { actVerb } from '../lib/browser/agent-verbs.js';
import { createBrowserTools } from '../lib/browser/browser-tools.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..', '..');

const DEFAULT_PATCHED_TASKS = resolve(
  PROJECT_ROOT,
  'reference/magnitude-browser-agent/evals/webvoyager/data/patchedTasks.jsonl'
);
const FALLBACK_TASKS = resolve(
  PROJECT_ROOT,
  'reference/webvoyager/data/WebVoyager_data.jsonl'
);

// Verbatim from WebVoyager paper; preserved so scores are comparable.
// Source: https://github.com/MinorJerry/WebVoyager/blob/main/evaluation/auto_eval.py
const EVALUATION_PROMPT = `As an evaluator, you will be presented with three primary components to assist you in your role:

1. Web Task Instruction: This is a clear and specific directive provided in natural language, detailing the online activity to be carried out. These requirements may include conducting searches, verifying information, comparing prices, checking availability, or any other action relevant to the specified web service (such as Amazon, Apple, ArXiv, BBC News, Booking etc).

2. Result Screenshots: This is a visual representation of the screen showing the result or intermediate state of performing a web task. It serves as visual proof of the actions taken in response to the instruction.

3. Result Response: This is a textual response obtained after the execution of the web task. It serves as textual result in response to the instruction.

-- You DO NOT NEED to interact with web pages or perform actions such as booking flights or conducting searches on websites.
-- You SHOULD NOT make assumptions based on information not presented in the screenshots when comparing it to the instructions.
-- Your primary responsibility is to conduct a thorough assessment of the web task instruction against the outcome depicted in the screenshots and in the response, evaluating whether the actions taken align with the given instructions.
-- NOTE that the instruction may involve more than one task, for example, locating the garage and summarizing the review. Failing to complete either task, such as not providing a summary, should be considered unsuccessful.
-- NOTE that the screenshots are authentic, but the response provided by LLM is generated at the end of web browsing, and there may be discrepancies between the text and the screenshots.
-- Note the difference: 1) Result response may contradict the screenshots, then the content of the screenshots prevails, 2) The content in the Result response is not mentioned on the screenshots, choose to believe the content.

You should elaborate on how you arrived at your final evaluation and then provide a definitive verdict on whether the task has been successfully accomplished, either as 'SUCCESS' or 'NOT SUCCESS'. Respond ONLY with a JSON object: { "reasoning": string, "result": "SUCCESS" | "NOT SUCCESS" }`;

// The user message we send the harnessed agent. Keeps the goal +
// starting URL up front; tells it to use the browser skill; asks for a
// concise final answer (which is what the judge evaluates).
const HARNESS_TASK_PROMPT = (task) => `Use the \`browser\` skill to complete this WebVoyager task. Drive a real Chromium session via the \`browser_act\` tool — open the browser, navigate, click, type, extract — and verify the answer visually before reporting back.

Starting site: ${task.web_name} (${task.web})

Task: ${task.ques}

When you have observed the answer, respond with a single short paragraph that quotes the specific evidence (price, title, count, etc.) you saw on the page. Do not pad with caveats or process narration.`;

// ─── CLI parsing ────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = {
    mode: 'harness',
    tasks: null,
    output: null,
    site: null,
    taskId: null,
    limit: null,
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    judgeProvider: null,
    judgeModel: null,
    skipEval: false,
    evalOnly: false,
    timeoutMs: 15 * 60 * 1000,
    maxTurns: 60,
    maxSteps: 12,
    help: false
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    switch (a) {
      case '--mode':            args.mode = next(); break;
      case '--tasks':           args.tasks = next(); break;
      case '--output':          args.output = next(); break;
      case '--site':            args.site = next(); break;
      case '--task-id':         args.taskId = next(); break;
      case '--limit':           args.limit = Number(next()); break;
      case '--provider':        args.provider = next(); break;
      case '--model':           args.model = next(); break;
      case '--judge-provider':  args.judgeProvider = next(); break;
      case '--judge-model':     args.judgeModel = next(); break;
      case '--skip-eval':       args.skipEval = true; break;
      case '--eval-only':       args.evalOnly = true; break;
      case '--timeout-min':     args.timeoutMs = Number(next()) * 60_000; break;
      case '--max-turns':       args.maxTurns = Number(next()); break;
      case '--max-steps':       args.maxSteps = Number(next()); break;
      case '-h':
      case '--help':            args.help = true; break;
      default:
        if (a.startsWith('--')) {
          console.error(`unknown flag: ${a}`);
          process.exit(2);
        }
    }
  }
  if (!['harness', 'verb'].includes(args.mode)) {
    console.error(`--mode must be "harness" or "verb"`);
    process.exit(2);
  }
  return args;
}

const HELP = `WebVoyager benchmark for the Open Claude Cowork browser agent.

Mode (default: harness):
  --mode harness        Full pi-coding-agent session with the browser skill loaded
                        from .claude/skills/browser/SKILL.md and browser_act wired
                        up. Tests the production code path end-to-end.
  --mode verb           Direct actVerb() call. Skips the agent loop / skill layer.

Selection:
  --tasks <path>        JSONL of WebVoyager-format tasks (default: magnitude's
                        patchedTasks.jsonl, fallback: upstream WebVoyager_data.jsonl)
  --site <name>         Filter to one site (Allrecipes, Amazon, Apple, ArXiv,
                        BBC News, Booking, Cambridge Dictionary, Coursera, ESPN,
                        GitHub, Google Flights, Google Map, Google Search,
                        Huggingface, Wolfram Alpha)
  --task-id <id>        Run exactly one task (e.g. "Booking--12")
  --limit <N>           Cap to first N tasks (round-robin across sites by default)

Models:
  --provider <p>        LLM provider for the agent (default: anthropic)
  --model <id>          Model id (default: claude-sonnet-4-5)
  --judge-provider <p>  Judge LLM provider (default: same as agent)
  --judge-model <id>    Judge model (default: same as agent)

Outputs:
  --output <dir>        Output dir (default: .webvoyager/runs/<timestamp>)
  --skip-eval           Run tasks but don't auto-evaluate
  --eval-only           Don't run; only re-eval completed tasks under --output

Limits:
  --timeout-min <N>     Per-task timeout (default: 15)
  --max-turns <N>       Max LLM turns per task in harness mode (default: 60)
  --max-steps <N>       Max planner→actor iterations in verb mode (default: 12)

Env:
  ANTHROPIC_API_KEY     Required for Claude provider (default).
  OPENAI_API_KEY / GOOGLE_API_KEY for the corresponding providers.

Cost: a full 590-task harness run with Claude Sonnet typically takes 8-15 hrs and
costs $300-600 depending on per-task action counts. Start with --limit 3 to verify
the harness works before committing to a full sweep.`;

// ─── task loading ────────────────────────────────────────────────────────────

async function loadTasks(args) {
  let tasksPath = args.tasks;
  if (!tasksPath) {
    if (existsSync(DEFAULT_PATCHED_TASKS)) tasksPath = DEFAULT_PATCHED_TASKS;
    else if (existsSync(FALLBACK_TASKS)) tasksPath = FALLBACK_TASKS;
    else {
      throw new Error(
        `No tasks file found. Pass --tasks <path> or clone reference repos:\n` +
        `  git clone --depth 1 https://github.com/MinorJerry/WebVoyager reference/webvoyager`
      );
    }
  }
  const text = await readFile(tasksPath, 'utf8');
  const all = text.split(/\r?\n/).filter(Boolean).map((line, i) => {
    try { return JSON.parse(line); }
    catch (err) { throw new Error(`tasks line ${i + 1}: ${err.message}`); }
  });
  let tasks = all;
  if (args.taskId) tasks = tasks.filter((t) => t.id === args.taskId);
  if (args.site) tasks = tasks.filter((t) => t.web_name === args.site);
  if (Number.isFinite(args.limit) && args.limit > 0) {
    if (!args.site && tasks.length > args.limit) {
      tasks = pickRoundRobin(tasks, args.limit);
    } else {
      tasks = tasks.slice(0, args.limit);
    }
  }
  return { tasks, tasksPath };
}

function pickRoundRobin(tasks, n) {
  const bySite = new Map();
  for (const t of tasks) {
    if (!bySite.has(t.web_name)) bySite.set(t.web_name, []);
    bySite.get(t.web_name).push(t);
  }
  const buckets = [...bySite.values()];
  const picked = [];
  let i = 0;
  while (picked.length < n) {
    let advanced = false;
    for (const bucket of buckets) {
      if (bucket.length > i) {
        picked.push(bucket[i]);
        advanced = true;
        if (picked.length >= n) break;
      }
    }
    if (!advanced) break;
    i += 1;
  }
  return picked;
}

// ─── message-content helpers ────────────────────────────────────────────────

function pickAssistantText(message) {
  if (!message) return '';
  if (typeof message === 'string') return message;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
      .trim();
  }
  return '';
}

function parseFirstJson(text) {
  if (!text) return null;
  const t = String(text).trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const fenced = /```(?:json)?\s*([\s\S]+?)```/m.exec(t);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch { /* fall through */ }
  }
  const objStart = t.indexOf('{');
  const objEnd = t.lastIndexOf('}');
  if (objStart !== -1 && objEnd > objStart) {
    try { return JSON.parse(t.slice(objStart, objEnd + 1)); } catch { /* fall */ }
  }
  return null;
}

function truncate(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

// ─── browser-manager screenshot taps ────────────────────────────────────────
//
// We do TWO things here, both critical for benchmark correctness:
//
// (1) `attachScreenshotTap` wraps `manager.screenshot` so any explicit
//     screenshot the agent takes lands in our screenshots[] array.
//
// (2) `attachAutoSnapshots` wraps every state-changing manager method
//     (navigate, click, click_id, type, type_id, …) so that AFTER each
//     mutation we automatically take a screenshot regardless of what
//     the agent asked for. This is the difference between the judge
//     evaluating against actual page state vs. rubber-stamping the
//     agent's text claims — without it, an agent that drives the page
//     entirely with the a11y tree (which Mistral Small does) leaves
//     the judge with zero images and a self-fulfilling SUCCESS.
//
// Both helpers filter by chatSessionId so a future parallel runner
// won't cross-contaminate streams.

function attachScreenshotTap(manager, chatSessionId, screenshots) {
  const orig = manager.screenshot.bind(manager);
  manager.screenshot = async (id, params) => {
    const snap = await orig(id, params);
    if (id === chatSessionId && snap && snap.base64) {
      screenshots.push({
        ts: Date.now(),
        url: snap.url,
        mime: snap.mime,
        base64: snap.base64,
        kind: 'explicit'
      });
    }
    return snap;
  };
  return () => { manager.screenshot = orig; };
}

const STATE_CHANGING_METHODS = [
  'navigate',
  'click', 'type', 'press', 'scroll',
  'clickById', 'typeById', 'pressById', 'hoverById', 'scrollIntoView',
  'runActions'
];

function attachAutoSnapshots(manager, chatSessionId, screenshots, { maxAuto = 80 } = {}) {
  const originals = {};
  let autoCount = 0;

  for (const name of STATE_CHANGING_METHODS) {
    const orig = manager[name];
    if (typeof orig !== 'function') continue;
    originals[name] = orig.bind(manager);
    manager[name] = async (id, ...args) => {
      const result = await originals[name](id, ...args);
      if (id === chatSessionId && autoCount < maxAuto) {
        // Best-effort snapshot. Some calls (close, navigate to about:blank)
        // can leave the page transiently inert — soft-fail and move on.
        try {
          const snap = await manager.screenshot(id, { type: 'jpeg' });
          if (snap && snap.base64) {
            screenshots.push({
              ts: Date.now(),
              url: snap.url,
              mime: snap.mime,
              base64: snap.base64,
              kind: 'auto',
              afterAction: name
            });
            autoCount += 1;
          }
        } catch { /* page may be navigating — fine */ }
      }
      return result;
    };
  }

  return () => {
    for (const name of STATE_CHANGING_METHODS) {
      if (originals[name]) manager[name] = originals[name];
    }
  };
}

// ─── verb mode runner ──────────────────────────────────────────────────────

async function runTaskVerb({ task, agentDir, model, opts }) {
  const start = Date.now();
  const sessionId = `wv-${task.id.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100)}`;
  const manager = new BrowserManager({ agentDir });
  const screenshots = [];
  const detachTap = attachScreenshotTap(manager, sessionId, screenshots);
  const detachAuto = attachAutoSnapshots(manager, sessionId, screenshots);
  const detach = () => { detachAuto(); detachTap(); };
  let result = null;
  let error = null;

  try {
    await manager.open({ chatSessionId: sessionId, mode: 'sandbox', engine: 'auto' });
    await manager.navigate(sessionId, { url: task.web, waitUntil: 'load' });

    const timeout = new Promise((_resolve, reject) => {
      const t = setTimeout(() => reject(new Error('task: timed out')), opts.timeoutMs);
      t.unref?.();
    });
    result = await Promise.race([
      actVerb(manager, sessionId, {
        goal: task.ques,
        model,
        complete: completeSimple,
        options: { maxSteps: opts.maxSteps, treeMaxBytes: 32_000 }
      }),
      timeout
    ]);
  } catch (err) {
    error = err.message || String(err);
  } finally {
    detach();
    try { await manager.close(sessionId); } catch { /* ignore */ }
    try { await manager.shutdown(); } catch { /* ignore */ }
  }

  const finalAnswer =
    result?.evidence
    || (result?.completed ? '(no explicit evidence; agent reported completion)' : '(no answer; agent did not finish)');

  return {
    task,
    mode: 'verb',
    durationMs: Date.now() - start,
    error,
    completed: !!result?.completed,
    finalAnswer,
    screenshots,
    trace: result?.trace || [],
    transcript: null,
    raw: result
  };
}

// ─── harness mode runner ───────────────────────────────────────────────────
//
// Spins up a real pi-coding-agent session with the browser skill loaded
// from `.claude/skills/browser/SKILL.md` (auto-discovered because we
// set cwd = project root) and the `browser_act` tool wired in. Sends
// the WebVoyager task as a user message; waits for `agent_end`; reads
// the last assistant message as the final answer.

async function runTaskHarness({ task, cwd, agentDir, authStorage, modelRegistry, model, opts }) {
  const start = Date.now();
  const screenshots = [];
  const transcript = [];
  let detachTap = null;
  let detachAuto = null;
  let session = null;
  let unsubscribe = null;
  let manager = null;
  let error = null;
  let finishedReason = null;

  try {
    // Fresh BrowserManager per task — keeps each task's session in its
    // own working profile dir and avoids cross-task screenshot/state
    // contamination.
    manager = new BrowserManager({ agentDir });

    const sessionRef = { current: null };

    // Wire the browser tool the same way pi-driver does. The tool reads
    // sessionRef.current as the chatSessionId for the BrowserManager.
    const customTools = createBrowserTools({
      manager,
      sessionRef,
      // No persisted settings — the agent will pass whatever mode it
      // wants in `browser_act { action: "open", mode: ... }`.
      getSettings: () => null,
      // High-level verbs (act/find/check/extract_verb) need a model.
      // We hand them the same model the agent itself is using.
      getModel: () => model,
      complete: completeSimple
    });

    const services = await createAgentSessionServices({
      cwd,                 // project root
      agentDir,
      authStorage,
      modelRegistry,
      resourceLoaderOptions: {
        // pi-coding-agent's default skill discovery looks at
        // ~/.agents/skills/, NOT .claude/skills/. So we explicitly
        // point it at our project's browser skill — otherwise the
        // agent ends up reading whatever generic "browser" skill the
        // user has installed system-wide, which doesn't know about
        // our `browser_act` action grammar.
        additionalSkillPaths: [join(cwd, '.claude', 'skills', 'browser')],
        appendSystemPrompt: []
      }
    });

    const sessionManager = SessionManager.create(cwd);
    const created = await createAgentSessionFromServices({
      services,
      sessionManager,
      model,
      customTools
    });
    session = created.session;
    sessionRef.current = session.sessionId;

    // Attach screenshot taps AFTER sessionRef.current is set so the
    // chatSessionId filter matches. Two layers:
    //   - tap captures explicit `screenshot` calls the agent makes
    //   - auto layer takes a snapshot after every state-changing
    //     manager call, regardless of agent behaviour. This is the
    //     critical fix that gives the judge real visual evidence —
    //     without it, an agent that drives via the a11y tree alone
    //     produces zero screenshots and the judge rubber-stamps.
    detachTap = attachScreenshotTap(manager, session.sessionId, screenshots);
    detachAuto = attachAutoSnapshots(manager, session.sessionId, screenshots);

    // Watch for completion. We resolve on `agent_end` (one fires per
    // sendUserMessage call when the agent has fully drained its tool
    // calls). We also cap at `maxTurns` turns so a stuck agent doesn't
    // loop forever — the per-task timeout below catches the same case
    // from the wall-clock side.
    let resolveDone;
    const done = new Promise((r) => { resolveDone = r; });
    let turnCount = 0;
    unsubscribe = session.subscribe((event) => {
      switch (event.type) {
        case 'turn_end':
          turnCount += 1;
          if (turnCount >= opts.maxTurns) {
            finishedReason = `max-turns(${opts.maxTurns})`;
            // Force the agent to stop by aborting; the agent_end will fire next.
            session.abort().catch(() => {});
          }
          break;
        case 'agent_end':
          finishedReason = finishedReason || 'agent_end';
          resolveDone();
          break;
        case 'message_end':
          if (event.message && event.message.role === 'assistant') {
            transcript.push({
              role: 'assistant',
              content: event.message.content,
              ts: Date.now()
            });
          } else if (event.message && event.message.role === 'user') {
            transcript.push({
              role: 'user',
              content: event.message.content,
              ts: Date.now()
            });
          }
          break;
        default:
          break;
      }
    });

    await session.sendUserMessage(HARNESS_TASK_PROMPT(task));

    const timeout = new Promise((_resolve, reject) => {
      const t = setTimeout(() => reject(new Error('task: timed out')), opts.timeoutMs);
      t.unref?.();
    });
    await Promise.race([done, timeout]);
  } catch (err) {
    error = err.message || String(err);
    if (session) {
      try { await session.abort(); } catch { /* ignore */ }
    }
  } finally {
    if (unsubscribe) try { unsubscribe(); } catch { /* ignore */ }
    if (detachAuto) detachAuto();
    if (detachTap) detachTap();
    if (manager) {
      // Best-effort cleanup. Closing the session id this run used is
      // safe even if it was never opened.
      try { await manager.close(`wv-${task.id}`); } catch { /* ignore */ }
      try { await manager.shutdown(); } catch { /* ignore */ }
    }
  }

  // The last assistant message text is what the judge will compare to
  // the screenshots. Drop tool-use blocks; keep only `text` content.
  const lastAssistantMsg = [...transcript].reverse().find((m) => m.role === 'assistant');
  const finalAnswer = lastAssistantMsg
    ? pickAssistantText(lastAssistantMsg) || '(empty assistant response)'
    : '(no assistant response)';

  return {
    task,
    mode: 'harness',
    durationMs: Date.now() - start,
    error,
    completed: !!finishedReason && finishedReason === 'agent_end',
    finishedReason,
    finalAnswer,
    screenshots,
    trace: null,
    transcript,
    raw: null
  };
}

// ─── auto-eval ──────────────────────────────────────────────────────────────

async function evaluateTask({ task, runRecord, judgeModel }) {
  // Trim screenshots: keep first + last 5. WebVoyager's official eval
  // samples ~5 screenshots; using both ends gives the judge a clear
  // before/after.
  const allShots = runRecord.screenshots || [];
  let chosenShots = [];
  if (allShots.length <= 6) {
    chosenShots = allShots;
  } else {
    chosenShots = [allShots[0], ...allShots.slice(-5)];
  }

  const userText = [
    `TASK: ${task.ques}`,
    `WEBSITE: ${task.web_name} — ${task.web}`,
    '',
    `RESULT RESPONSE: ${runRecord.finalAnswer}`
  ].join('\n');

  const message = await completeSimple(judgeModel, {
    systemPrompt: EVALUATION_PROMPT,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: userText },
        ...chosenShots.map((s) => ({
          type: 'image',
          data: s.base64,
          mimeType: s.mime || 'image/jpeg'
        }))
      ]
    }]
  }, { reasoning: 'off' });

  const text = pickAssistantText(message);
  const json = parseFirstJson(text) || {};
  const verdict = String(json.result || '').toUpperCase();
  return {
    result: verdict === 'SUCCESS' ? 'SUCCESS' : 'NOT SUCCESS',
    reasoning: String(json.reasoning || text.slice(0, 1000)),
    judgeModel: `${judgeModel.provider}/${judgeModel.id}`,
    raw: text.slice(0, 2000)
  };
}

// ─── persistence ────────────────────────────────────────────────────────────

async function writeTaskArtifacts(taskDir, runRecord, evalResult) {
  await mkdir(join(taskDir, 'screenshots'), { recursive: true });
  await writeFile(
    join(taskDir, 'run.json'),
    JSON.stringify({
      task: runRecord.task,
      mode: runRecord.mode,
      durationMs: runRecord.durationMs,
      error: runRecord.error,
      completed: runRecord.completed,
      finalAnswer: runRecord.finalAnswer,
      finishedReason: runRecord.finishedReason || null,
      screenshotCount: (runRecord.screenshots || []).length,
      ts: new Date().toISOString()
    }, null, 2)
  );
  if (runRecord.transcript) {
    await writeFile(
      join(taskDir, 'transcript.json'),
      JSON.stringify({ transcript: runRecord.transcript }, null, 2)
    );
  }
  if (runRecord.trace) {
    await writeFile(
      join(taskDir, 'trace.json'),
      JSON.stringify({ trace: runRecord.trace }, null, 2)
    );
  }
  for (let i = 0; i < runRecord.screenshots.length; i++) {
    const s = runRecord.screenshots[i];
    const ext = (s.mime || '').includes('png') ? 'png' : 'jpg';
    const idx = String(i + 1).padStart(2, '0');
    await writeFile(
      join(taskDir, 'screenshots', `step-${idx}.${ext}`),
      Buffer.from(s.base64, 'base64')
    );
  }
  if (evalResult) {
    await writeFile(join(taskDir, 'eval.json'), JSON.stringify(evalResult, null, 2));
  }
}

async function loadTaskArtifacts(taskDir) {
  const runJson = JSON.parse(await readFile(join(taskDir, 'run.json'), 'utf8'));
  const screenshots = [];
  const shotsDir = join(taskDir, 'screenshots');
  if (existsSync(shotsDir)) {
    const files = (await readdir(shotsDir))
      .filter((f) => /^step-\d+\.(jpe?g|png)$/i.test(f))
      .sort();
    for (const f of files) {
      const buf = await readFile(join(shotsDir, f));
      screenshots.push({
        url: '',
        mime: f.endsWith('.png') ? 'image/png' : 'image/jpeg',
        base64: buf.toString('base64')
      });
    }
  }
  return { runJson, screenshots };
}

// ─── summary ────────────────────────────────────────────────────────────────

async function writeSummary(outputDir, taskRecords, runMeta) {
  const total = taskRecords.length;
  let succeeded = 0;
  let evaluated = 0;
  let totalMs = 0;
  const perSite = new Map();
  for (const rec of taskRecords) {
    const site = rec.task.web_name;
    if (!perSite.has(site)) perSite.set(site, { n: 0, ok: 0, ms: 0, evaluated: 0 });
    const s = perSite.get(site);
    s.n += 1;
    s.ms += rec.durationMs || 0;
    totalMs += rec.durationMs || 0;
    if (rec.eval) {
      s.evaluated += 1;
      evaluated += 1;
      if (rec.eval.result === 'SUCCESS') {
        s.ok += 1;
        succeeded += 1;
      }
    }
  }
  const summary = {
    runMeta,
    total,
    evaluated,
    succeeded,
    successRate: evaluated ? succeeded / evaluated : null,
    totalDurationMs: totalMs,
    avgDurationMs: total ? Math.round(totalMs / total) : 0,
    perSite: Object.fromEntries(
      [...perSite.entries()].map(([site, s]) => [site, {
        ...s,
        successRate: s.evaluated ? s.ok / s.evaluated : null,
        avgDurationMs: s.n ? Math.round(s.ms / s.n) : 0
      }])
    ),
    ts: new Date().toISOString()
  };
  await writeFile(join(outputDir, 'summary.json'), JSON.stringify(summary, null, 2));

  const lines = [];
  lines.push('# WebVoyager benchmark — summary');
  lines.push('');
  if (runMeta) {
    lines.push(`- **Mode:** \`${runMeta.mode}\``);
    lines.push(`- **Agent model:** \`${runMeta.model}\``);
    lines.push(`- **Judge model:** \`${runMeta.judgeModel}\``);
  }
  lines.push(`- **Tasks run:** ${total}`);
  lines.push(`- **Auto-evaluated:** ${evaluated}`);
  if (evaluated) {
    const pct = (summary.successRate * 100).toFixed(1);
    lines.push(`- **Success rate:** ${succeeded}/${evaluated} (${pct} %)`);
  }
  lines.push(`- **Wall time:** ${(totalMs / 60_000).toFixed(1)} min total, ${(summary.avgDurationMs / 1000).toFixed(1)} s avg`);
  lines.push('');
  lines.push('## Per site');
  lines.push('');
  lines.push('| Site | Pass | Avg duration |');
  lines.push('|---|---|---|');
  for (const [site, s] of Object.entries(summary.perSite)) {
    const pass = s.evaluated ? `${s.ok}/${s.evaluated} (${(s.successRate * 100).toFixed(0)} %)` : '—';
    lines.push(`| ${site} | ${pass} | ${(s.avgDurationMs / 1000).toFixed(1)} s |`);
  }
  await writeFile(join(outputDir, 'summary.md'), lines.join('\n'));
  return summary;
}

// ─── main ───────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) { console.log(HELP); return; }

  const apiKey = getEnvApiKey(args.provider);
  if (!apiKey) {
    console.error(
      `Missing API key for provider "${args.provider}". Set the appropriate env var ` +
      `(e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_API_KEY).`
    );
    process.exit(1);
  }
  const judgeProviderName = args.judgeProvider || args.provider;
  if (!getEnvApiKey(judgeProviderName)) {
    console.error(`Missing API key for judge provider "${judgeProviderName}".`);
    process.exit(1);
  }

  let model, judgeModel;
  try {
    model = getPiModel(args.provider, args.model);
  } catch (err) {
    console.error(`Failed to resolve agent model ${args.provider}/${args.model}: ${err.message}`);
    process.exit(1);
  }
  try {
    judgeModel = getPiModel(judgeProviderName, args.judgeModel || args.model);
  } catch (err) {
    console.error(`Failed to resolve judge model ${judgeProviderName}/${args.judgeModel || args.model}: ${err.message}`);
    process.exit(1);
  }

  const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outputDir = args.output
    ? resolve(args.output)
    : resolve(PROJECT_ROOT, '.webvoyager/runs', runId);
  await mkdir(outputDir, { recursive: true });

  // Each session needs an agentDir (auth.json + browser-profiles).
  // We use a per-run temp dir so a benchmark doesn't pollute the
  // user's normal ~/.cowork space.
  const agentDir = join(tmpdir(), `cowork-bench-${randomUUID()}`);
  await mkdir(agentDir, { recursive: true });

  // For harness mode we need an AuthStorage + ModelRegistry constructed
  // the same way pi-driver does. Both auto-fall back to env-var auth
  // if no auth.json exists.
  const authStorage = AuthStorage.create(join(agentDir, 'auth.json'));
  const modelRegistry = ModelRegistry.create(authStorage, join(agentDir, 'models.json'));

  if (args.evalOnly) {
    await reEvaluateExistingRuns({ outputDir, judgeModel });
    return;
  }

  const { tasks, tasksPath } = await loadTasks(args);
  if (!tasks.length) {
    console.error('No tasks matched your filters.');
    process.exit(1);
  }
  const runMeta = {
    mode: args.mode,
    model: `${args.provider}/${args.model}`,
    judgeModel: `${judgeProviderName}/${args.judgeModel || args.model}`,
    timeoutMin: args.timeoutMs / 60_000,
    maxTurns: args.maxTurns,
    maxSteps: args.maxSteps,
    tasksPath
  };
  console.log(`WebVoyager bench`);
  console.log(`  mode:     ${args.mode}`);
  console.log(`  output:   ${outputDir}`);
  console.log(`  tasks:    ${tasksPath} (${tasks.length} selected)`);
  console.log(`  agent:    ${runMeta.model}`);
  console.log(`  judge:    ${runMeta.judgeModel}`);
  console.log(`  timeout:  ${runMeta.timeoutMin} min/task`);
  console.log('');

  const records = [];
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const taskDir = join(outputDir, task.id.replace(/[^A-Za-z0-9._-]/g, '_'));
    await mkdir(taskDir, { recursive: true });

    console.log(`[${i + 1}/${tasks.length}] ${task.id} — ${truncate(task.ques, 80)}`);
    let runRec = null;
    try {
      runRec = args.mode === 'harness'
        ? await runTaskHarness({
            task,
            cwd: PROJECT_ROOT,        // skill auto-discovery
            agentDir,
            authStorage,
            modelRegistry,
            model,
            opts: args
          })
        : await runTaskVerb({ task, agentDir, model, opts: args });
    } catch (err) {
      console.error(`  ! task crashed: ${err.message}`);
      runRec = {
        task, mode: args.mode, durationMs: 0,
        error: err.message, completed: false, finalAnswer: '(crashed)',
        screenshots: [], trace: null, transcript: null
      };
    }

    if (runRec.completed) {
      console.log(`  → done in ${(runRec.durationMs / 1000).toFixed(1)}s; ${truncate(runRec.finalAnswer, 100)}`);
    } else if (runRec.error) {
      console.log(`  → error after ${(runRec.durationMs / 1000).toFixed(1)}s: ${runRec.error}`);
    } else {
      console.log(`  → partial after ${(runRec.durationMs / 1000).toFixed(1)}s; ${truncate(runRec.finalAnswer, 80)}`);
    }

    let evalResult = null;
    if (!args.skipEval) {
      try {
        evalResult = await evaluateTask({ task, runRecord: runRec, judgeModel });
        console.log(`  judge: ${evalResult.result}${evalResult.result === 'NOT SUCCESS' ? ` — ${truncate(evalResult.reasoning, 80)}` : ''}`);
      } catch (err) {
        console.log(`  judge failed: ${err.message}`);
      }
    }

    await writeTaskArtifacts(taskDir, runRec, evalResult).catch((err) => {
      console.warn(`  ! failed to write artifacts for ${task.id}: ${err.message}`);
    });

    records.push({ task, durationMs: runRec.durationMs, eval: evalResult });
  }

  const summary = await writeSummary(outputDir, records, runMeta);
  console.log('');
  console.log(`Summary written to ${join(outputDir, 'summary.md')}`);
  console.log(`  ${summary.evaluated} evaluated; ${summary.succeeded} success`);
  if (summary.successRate != null) {
    console.log(`  pass rate: ${(summary.successRate * 100).toFixed(1)} %`);
  }
}

async function reEvaluateExistingRuns({ outputDir, judgeModel }) {
  const entries = await readdir(outputDir, { withFileTypes: true }).catch(() => []);
  const taskDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  if (!taskDirs.length) {
    console.error(`No task directories under ${outputDir}.`);
    process.exit(1);
  }
  const records = [];
  for (let i = 0; i < taskDirs.length; i++) {
    const dirName = taskDirs[i];
    const taskDir = join(outputDir, dirName);
    const runPath = join(taskDir, 'run.json');
    if (!existsSync(runPath)) continue;
    const { runJson, screenshots } = await loadTaskArtifacts(taskDir);
    const task = runJson.task;
    console.log(`[${i + 1}/${taskDirs.length}] re-eval ${task.id}`);
    const runRecord = {
      task,
      mode: runJson.mode,
      finalAnswer: runJson.finalAnswer,
      screenshots,
      durationMs: runJson.durationMs
    };
    let evalResult = null;
    try {
      evalResult = await evaluateTask({ task, runRecord, judgeModel });
      await writeFile(join(taskDir, 'eval.json'), JSON.stringify(evalResult, null, 2));
      console.log(`  judge: ${evalResult.result}`);
    } catch (err) {
      console.log(`  judge failed: ${err.message}`);
    }
    records.push({ task, durationMs: runJson.durationMs || 0, eval: evalResult });
  }
  const summary = await writeSummary(outputDir, records, null);
  console.log('');
  console.log(`Re-evaluated ${summary.evaluated} tasks; ${summary.succeeded} success`);
  if (summary.successRate != null) {
    console.log(`pass rate: ${(summary.successRate * 100).toFixed(1)} %`);
  }
}

main().catch((err) => {
  console.error(`Fatal: ${err.stack || err.message || err}`);
  process.exit(1);
});
