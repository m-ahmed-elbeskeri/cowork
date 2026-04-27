// High-level "verbs" on top of the primitive `browser_act` grammar.
// Conceptually borrowed from alumnium-hq's `Alumni.do/check/get/find`
// and magnitudedev's `agent.act/extract/check`. Both are MIT/Apache 2;
// the implementation here is a fresh JS port that uses our
// BrowserManager directly (no LangChain, no BAML).
//
// The verbs all share the same pattern:
//   1. Snapshot the page (a11y tree, optionally + screenshot + content).
//   2. Ask the LLM to produce a structured response (steps, true/false,
//      element-id, extracted JSON).
//   3. Execute against the BrowserManager.
//   4. Return both the result and a per-step trace for the dock.
//
// We accept the LLM client as `complete` so tests can pass a fake.
// Real callers wire in `completeSimple` from `@mariozechner/pi-ai`.

import { Type } from '@mariozechner/pi-ai';

// ─── prompts ─────────────────────────────────────────────────────────────────
//
// Ported from alumnium's `prompts/planner/openai/system.md` and
// `prompts/actor/openai/system.md` and the `task:done {evidence}`
// pattern from magnitude's `taskActions.ts`. Kept intentionally short —
// big preludes inflate token cost without measurably improving quality
// once the structured-output schema does the steering.

const PLANNER_SYSTEM = `You are an AI agent that plans actions to achieve a goal on a webpage. You see the page as a pruned accessibility tree where every interactive element has an integer id.

When formulating your plan:
  1. Look for relevant elements that match the goal.
  2. Pay attention to roles (button, textbox, link, …) and attributes (placeholder, value, required, …).
  3. Aim to minimise the number of steps. If one step suffices, do not break it down.
  4. Use natural-language step descriptions, not selectors. Example: "click the button labelled 'Sign in'", or "type 'jane@example.com' into the email textbox".
  5. If the goal cannot be accomplished with the visible tree, return an empty steps list and explain why.

Respond ONLY with the structured JSON your tool requires.`;

const ACTOR_SYSTEM = `You are an AI agent that executes ONE step of a plan against a webpage.

You see the page as a pruned accessibility tree where every interactive element has an integer id. For the current step you must produce a small list of tool calls (1-5) that accomplish the step.

Rules:
  - Reference elements by id (the integer in the \`id="N"\` attribute).
  - For typing, click the field first if it isn't focused — but only when needed (most modern fields focus on click).
  - Mark the step done by emitting a \`step_done\` action with concrete evidence (a string quoting what you OBSERVED, not what you predict will happen).
  - If the page state means the step cannot be completed, emit \`step_fail\` with a brief reason.
  - Do NOT predict outcomes. Only act on what's currently in the tree.`;

const FIND_SYSTEM = `You are an AI agent that locates a single element on a webpage.
The page is shown as a pruned accessibility tree where every interactive element has an integer id.
Return the id of the element that best matches the description, or null if no element matches.`;

const CHECK_SYSTEM = `You are an AI agent that evaluates whether a stated condition holds on the webpage shown.
You will see a screenshot and the most recent action history. Return your reasoning and a strict pass/fail.
Do NOT speculate beyond what the screenshot supports; if you cannot tell, mark it failed.`;

const EXTRACT_SYSTEM = `You extract structured data from a webpage. You see the page as a pruned accessibility tree plus a screenshot. Follow the user's instructions and respond ONLY with the structured JSON the schema requires. Quote text verbatim from what you see; never invent values.`;

const FIND_BEST_SYSTEM = `You are an AI agent that finds list items on a webpage matching a description and extracts specified fields per item.

The page is shown as a pruned accessibility tree where every interactive element has an integer id.

For each candidate that semantically matches the description:
  - Extract every requested field by reading the tree.
  - For 'text', return the candidate's display text (title / heading).
  - For 'rating', return the numeric rating (e.g. 4.6 from "Rated 4.6 out of 5", "★ 4.6", or "4.6 stars").
  - For 'number' with a 'from' hint (e.g. from: "reviews"), find the integer near that label (e.g. 1286 from "1,286 reviews" or "(1,286)"). Strip commas.
  - For 'href', return the URL of the candidate's main link if present in the tree.
  - For 'price', return a number; strip currency symbols and grouping commas.
  - For 'date', return ISO 8601 (YYYY-MM-DD) when possible.
  - If a field is unknown or not on the page for that candidate, set it to null. Do NOT invent values.

Always include 'nodeId' set to the candidate's most-clickable element id (the link or card heading id from the tree). Always include a short 'evidence' string quoting the tree text that anchors the candidate.

Respond ONLY with a JSON object: { "candidates": [ { ...fields..., "nodeId": number|null, "evidence": string } ] }`;

// ─── small utilities ────────────────────────────────────────────────────────

function trimExtraSpaces(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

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

// pi-ai's `completeSimple` returns an `AssistantMessage`. The model
// often emits its JSON response inside a ```json … ``` fence or with a
// brief preamble; tolerate both. Returns parsed JSON or `null`.
function parseFirstJson(text) {
  if (!text) return null;
  const t = String(text).trim();
  // Try a direct parse first — fast path when the model obeys.
  try { return JSON.parse(t); } catch { /* fall through */ }
  // Fenced code block.
  const fenced = /```(?:json)?\s*([\s\S]+?)```/m.exec(t);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch { /* fall through */ }
  }
  // First {…} or […] span.
  const objStart = t.indexOf('{');
  const objEnd = t.lastIndexOf('}');
  if (objStart !== -1 && objEnd > objStart) {
    try { return JSON.parse(t.slice(objStart, objEnd + 1)); } catch { /* fall */ }
  }
  const arrStart = t.indexOf('[');
  const arrEnd = t.lastIndexOf(']');
  if (arrStart !== -1 && arrEnd > arrStart) {
    try { return JSON.parse(t.slice(arrStart, arrEnd + 1)); } catch { /* fall */ }
  }
  return null;
}

// Render a one-line summary of an actor tool call for the dock /
// transcript. Mirrors magnitude's per-action `render(input)` pattern.
export function renderActorAction(call) {
  if (!call || typeof call !== 'object') return '?';
  switch (call.action) {
    case 'click_id':       return `⊙ click #${call.id}`;
    case 'type_id':        return `⌨︎ type ${JSON.stringify(call.text || '')} into #${call.id}`;
    case 'press_id':       return `⌨︎ press ${call.key} on #${call.id}`;
    case 'hover_id':       return `↟ hover #${call.id}`;
    case 'scroll_into_view': return `↧ scroll #${call.id} into view`;
    case 'wait_ms':        return `◴ wait ${call.ms}ms`;
    case 'navigate':       return `⛓︎ navigate to ${call.url}`;
    case 'step_done':      return `✓ step done — ${trimExtraSpaces(call.evidence)}`;
    case 'step_fail':      return `✕ step fail — ${trimExtraSpaces(call.reason)}`;
    case 'task_done':      return `✓✓ task done — ${trimExtraSpaces(call.evidence)}`;
    case 'task_fail':      return `✕✕ task fail — ${trimExtraSpaces(call.reason)}`;
    default:               return `? ${call.action || 'unknown'}`;
  }
}

// ─── act ─────────────────────────────────────────────────────────────────────
//
// Two-stage planner→actor loop. The planner sees the goal + a11y tree
// + screenshot; emits a steps array. For each step we re-fetch the
// tree (the page state changes after every action), the actor emits 1-5
// tool calls keyed by element id, we execute them, then move on.
//
// `task_done` is emitted by the actor when sufficient evidence has been
// observed; it short-circuits any remaining steps. `task_fail` aborts.
// Hard step cap to keep cost bounded.

const ACT_DEFAULTS = {
  maxSteps: 12,
  maxActorCallsPerStep: 5,
  treeMaxBytes: 32_000,
  llmReasoning: 'off'
};

export async function actVerb(manager, chatSessionId, params) {
  const goal = String(params?.goal || '').trim();
  if (!goal) throw new Error('act: goal is required');
  const data = params?.data == null ? null : params.data;
  const model = params?.model;
  if (!model) throw new Error('act: model is required');
  const complete = params?.complete;
  if (typeof complete !== 'function') throw new Error('act: complete fn is required');
  const opts = { ...ACT_DEFAULTS, ...(params?.options || {}) };
  // Spreading `{ maxSteps: undefined }` clobbers the default. Restore
  // the defaults for any fields that ended up missing or non-finite —
  // common when callers do `options: { maxSteps: params.maxSteps }`
  // without filtering undefined.
  if (!Number.isFinite(opts.maxSteps)) opts.maxSteps = ACT_DEFAULTS.maxSteps;
  if (!Number.isFinite(opts.maxActorCallsPerStep)) opts.maxActorCallsPerStep = ACT_DEFAULTS.maxActorCallsPerStep;
  if (!Number.isFinite(opts.treeMaxBytes)) opts.treeMaxBytes = ACT_DEFAULTS.treeMaxBytes;

  const trace = [];

  // Step 1: plan.
  const initialTree = await manager.accessibilityTree(chatSessionId, { maxBytes: opts.treeMaxBytes });
  const initialShot = await manager.screenshot(chatSessionId, { type: 'jpeg' });

  const planMessage = await complete(model, {
    systemPrompt: PLANNER_SYSTEM,
    messages: [{
      role: 'user',
      content: [
        {
          type: 'text',
          text: buildPlannerUserText({ goal, data, url: initialTree.url, title: initialTree.title, xml: initialTree.xml })
        },
        ...(initialShot.base64 ? [{
          type: 'image',
          data: initialShot.base64,
          mimeType: initialShot.mime || 'image/jpeg'
        }] : [])
      ]
    }]
  }, { reasoning: opts.llmReasoning });

  const planJson = parseFirstJson(pickAssistantText(planMessage));
  if (!planJson || !Array.isArray(planJson.steps)) {
    return {
      ok: false,
      reason: 'planner returned no steps',
      raw: pickAssistantText(planMessage).slice(0, 500),
      trace
    };
  }
  trace.push({ kind: 'plan', explanation: planJson.explanation || '', steps: planJson.steps });

  if (!planJson.steps.length) {
    return { ok: true, completed: true, explanation: planJson.explanation || 'goal already satisfied', trace };
  }

  // Step 2: execute each step; re-fetch tree per step.
  let stepsExecuted = 0;
  for (let i = 0; i < planJson.steps.length && stepsExecuted < opts.maxSteps; i++) {
    const stepText = String(planJson.steps[i] || '').trim();
    if (!stepText) continue;

    // Refresh the tree so the actor sees post-action state. We could
    // skip this on i===0 and reuse `initialTree`, but a planner+actor
    // pair often spends the planner call dwelling on the page; by the
    // time the actor runs, the tree may already have shifted.
    const stepTree = await manager.accessibilityTree(chatSessionId, { maxBytes: opts.treeMaxBytes });
    const stepShot = await manager.screenshot(chatSessionId, { type: 'jpeg' });

    const actorMessage = await complete(model, {
      systemPrompt: ACTOR_SYSTEM,
      messages: [{
        role: 'user',
        content: [
          {
            type: 'text',
            text: buildActorUserText({
              goal,
              step: stepText,
              data,
              url: stepTree.url,
              title: stepTree.title,
              xml: stepTree.xml,
              maxCalls: opts.maxActorCallsPerStep
            })
          },
          ...(stepShot.base64 ? [{
            type: 'image',
            data: stepShot.base64,
            mimeType: stepShot.mime || 'image/jpeg'
          }] : [])
        ]
      }]
    }, { reasoning: opts.llmReasoning });

    const actorJson = parseFirstJson(pickAssistantText(actorMessage));
    const calls = Array.isArray(actorJson?.actions) ? actorJson.actions : [];
    if (!calls.length) {
      trace.push({ kind: 'actor', step: stepText, error: 'no actions emitted', raw: pickAssistantText(actorMessage).slice(0, 300) });
      return { ok: false, completed: false, reason: `actor returned no actions for step "${stepText}"`, trace };
    }
    trace.push({ kind: 'actor', step: stepText, reasoning: actorJson?.reasoning || '', calls });

    const stepRes = await executeActorCalls(manager, chatSessionId, calls, { stepIndex: i, trace });

    stepsExecuted += 1;
    if (stepRes.taskDone) {
      return { ok: true, completed: true, evidence: stepRes.evidence || '', trace };
    }
    if (stepRes.taskFail) {
      return { ok: false, completed: false, reason: stepRes.reason || 'task_fail emitted', trace };
    }
    if (stepRes.stepFail && !opts.continueOnStepFail) {
      return { ok: false, completed: false, reason: stepRes.reason || `step "${stepText}" failed`, trace };
    }
  }

  return { ok: true, completed: stepsExecuted === planJson.steps.length, stepsExecuted, trace };
}

function buildPlannerUserText({ goal, data, url, title, xml }) {
  const lines = [
    `URL: ${url || '(none)'}`,
    `Title: ${title || '(none)'}`,
    '',
    'Accessibility tree:',
    '```xml',
    xml || '<empty/>',
    '```',
    ''
  ];
  if (data) {
    lines.push('Use this data where appropriate:');
    lines.push('```json');
    try { lines.push(JSON.stringify(data, null, 2)); }
    catch { lines.push(String(data)); }
    lines.push('```');
    lines.push('');
  }
  lines.push(`Goal: ${goal}`);
  lines.push('');
  lines.push('Respond with a JSON object:');
  lines.push('  { "explanation": string, "steps": string[] }');
  return lines.join('\n');
}

function buildActorUserText({ goal, step, data, url, title, xml, maxCalls }) {
  const lines = [
    `URL: ${url || '(none)'}`,
    `Title: ${title || '(none)'}`,
    '',
    'Accessibility tree:',
    '```xml',
    xml || '<empty/>',
    '```',
    ''
  ];
  if (data) {
    lines.push('Available data:');
    lines.push('```json');
    try { lines.push(JSON.stringify(data, null, 2)); }
    catch { lines.push(String(data)); }
    lines.push('```');
    lines.push('');
  }
  lines.push(`Overall goal: ${goal}`);
  lines.push(`Current step: ${step}`);
  lines.push('');
  lines.push(`Respond with a JSON object containing reasoning and up to ${maxCalls} actions:`);
  lines.push(`  { "reasoning": string, "actions": Action[] }`);
  lines.push('Where each Action is one of:');
  lines.push('  { "action": "click_id", "id": number }');
  lines.push('  { "action": "type_id", "id": number, "text": string, "clear"?: boolean }');
  lines.push('  { "action": "press_id", "id": number, "key": "Enter"|"Tab"|"Escape"|"ArrowDown"|... }');
  lines.push('  { "action": "hover_id", "id": number }');
  lines.push('  { "action": "scroll_into_view", "id": number }');
  lines.push('  { "action": "wait_ms", "ms": number }       // 0..10000');
  lines.push('  { "action": "navigate", "url": string }');
  lines.push('  { "action": "step_done", "evidence": string }   // emit when this STEP is complete');
  lines.push('  { "action": "step_fail", "reason": string }     // emit if this STEP cannot be completed');
  lines.push('  { "action": "task_done", "evidence": string }   // emit when the overall GOAL is achieved');
  lines.push('  { "action": "task_fail", "reason": string }     // emit if the overall GOAL is impossible');
  lines.push('');
  lines.push('Important: evidence and reason MUST quote what you actually observed. Do NOT predict.');
  return lines.join('\n');
}

// Execute a list of actor tool calls. Returns flags so the caller can
// decide whether to continue, stop, or report success. We never throw
// on a failed action — instead we record the error in the trace and
// return; the planner+actor will re-plan on the next iteration.
async function executeActorCalls(manager, chatSessionId, calls, { stepIndex, trace }) {
  let taskDone = false, taskFail = false, stepFail = false;
  let evidence = '', reason = '';
  for (let j = 0; j < calls.length; j++) {
    const call = calls[j] || {};
    try {
      switch (call.action) {
        case 'click_id':
          await manager.clickById(chatSessionId, { id: call.id });
          break;
        case 'type_id':
          await manager.typeById(chatSessionId, { id: call.id, text: String(call.text || ''), clear: call.clear !== false });
          break;
        case 'press_id':
          await manager.pressById(chatSessionId, { id: call.id, key: String(call.key || 'Enter') });
          break;
        case 'hover_id':
          await manager.hoverById(chatSessionId, { id: call.id });
          break;
        case 'scroll_into_view':
          await manager.scrollIntoView(chatSessionId, { id: call.id });
          break;
        case 'wait_ms': {
          const ms = Math.max(0, Math.min(10_000, Number(call.ms) || 0));
          await new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
          break;
        }
        case 'navigate':
          await manager.navigate(chatSessionId, { url: String(call.url || '') });
          break;
        case 'step_done':
          stepFail = false;
          break;
        case 'step_fail':
          stepFail = true;
          reason = String(call.reason || '');
          break;
        case 'task_done':
          taskDone = true;
          evidence = String(call.evidence || '');
          break;
        case 'task_fail':
          taskFail = true;
          reason = String(call.reason || '');
          break;
        default:
          throw new Error(`unknown actor action "${call.action}"`);
      }
      trace.push({ kind: 'execute', stepIndex, callIndex: j, render: renderActorAction(call), ok: true });
      if (taskDone || taskFail) break;
    } catch (err) {
      trace.push({ kind: 'execute', stepIndex, callIndex: j, render: renderActorAction(call), ok: false, error: err.message });
      // Don't propagate — the LLM will get to react via the next tree.
      // But we mark stepFail so the caller knows this step didn't land
      // cleanly.
      stepFail = true;
      reason = err.message;
      break;
    }
    // Tiny stability wait between actor calls — `runActions` does this
    // for us when called as a batch, but here we issue them one at a
    // time so we can break on `task_done`/`task_fail`.
    await manager.waitForStability(chatSessionId, { timeoutMs: 1500 }).catch(() => {});
  }
  return { taskDone, taskFail, stepFail, evidence, reason };
}

// ─── find ───────────────────────────────────────────────────────────────────
//
// One LLM call. Used either as a primitive ("which element is the
// 'submit' button?") or as the locator step inside an extract verb.

export async function findVerb(manager, chatSessionId, params) {
  const description = String(params?.description || '').trim();
  if (!description) throw new Error('find: description is required');
  const model = params?.model;
  if (!model) throw new Error('find: model is required');
  const complete = params?.complete;
  if (typeof complete !== 'function') throw new Error('find: complete fn is required');
  const opts = { treeMaxBytes: 32_000, llmReasoning: 'off', ...(params?.options || {}) };
  if (!Number.isFinite(opts.treeMaxBytes)) opts.treeMaxBytes = 32_000;

  const tree = await manager.accessibilityTree(chatSessionId, { maxBytes: opts.treeMaxBytes });

  const message = await complete(model, {
    systemPrompt: FIND_SYSTEM,
    messages: [{
      role: 'user',
      content: [{
        type: 'text',
        text: [
          `URL: ${tree.url || '(none)'}`,
          'Accessibility tree:',
          '```xml',
          tree.xml || '<empty/>',
          '```',
          '',
          `Description: ${description}`,
          '',
          'Respond with a JSON object: { "id": number|null, "role": string|null, "name": string|null, "reasoning": string }'
        ].join('\n')
      }]
    }]
  }, { reasoning: opts.llmReasoning });

  const json = parseFirstJson(pickAssistantText(message)) || {};
  // `Number(null)` is 0 — guard explicitly so a null id from the model
  // doesn't masquerade as element 0. We require a numeric id (or a
  // string that parses cleanly to one).
  let id = null;
  if (json.id != null && (typeof json.id === 'number' || typeof json.id === 'string')) {
    const n = Number(json.id);
    if (Number.isFinite(n) && String(json.id).trim() !== '') id = n;
  }
  return {
    found: id != null,
    id,
    role: json.role || null,
    name: json.name || null,
    reasoning: json.reasoning || ''
  };
}

// ─── check ──────────────────────────────────────────────────────────────────
//
// One LLM call against a screenshot. Returns `{passed, reasoning}`.
// Borrowed verbatim from magnitude's `TestCaseAgent.check`. We don't
// re-use the agent's full memory the way magnitude does — our agent
// loop runs in-LLM rather than in this process, so the caller is
// responsible for any extra context (passed via `options.context`).

export async function checkVerb(manager, chatSessionId, params) {
  const statement = String(params?.statement || '').trim();
  if (!statement) throw new Error('check: statement is required');
  const model = params?.model;
  if (!model) throw new Error('check: model is required');
  const complete = params?.complete;
  if (typeof complete !== 'function') throw new Error('check: complete fn is required');
  const opts = { llmReasoning: 'off', ...(params?.options || {}) };

  const shot = await manager.screenshot(chatSessionId, { type: 'jpeg' });

  const message = await complete(model, {
    systemPrompt: CHECK_SYSTEM,
    messages: [{
      role: 'user',
      content: [
        {
          type: 'text',
          text: [
            `Check to evaluate: ${statement}`,
            opts.context ? `\nContext:\n${opts.context}` : '',
            '',
            'Respond with a JSON object: { "reasoning": string, "passed": boolean }'
          ].filter(Boolean).join('\n')
        },
        ...(shot.base64 ? [{
          type: 'image',
          data: shot.base64,
          mimeType: shot.mime || 'image/jpeg'
        }] : [])
      ]
    }]
  }, { reasoning: opts.llmReasoning });

  const json = parseFirstJson(pickAssistantText(message)) || {};
  return {
    passed: !!json.passed,
    reasoning: String(json.reasoning || ''),
    url: shot.url
  };
}

// ─── extract ────────────────────────────────────────────────────────────────
//
// Replaces the existing `extract` primitive when called via the verb
// path. Pulls the a11y tree + a screenshot + (optionally) iframe-
// inlined HTML, asks the LLM to produce JSON matching the schema
// description.

export async function extractVerb(manager, chatSessionId, params) {
  const instructions = String(params?.instructions || '').trim();
  if (!instructions) throw new Error('extract: instructions are required');
  const model = params?.model;
  if (!model) throw new Error('extract: model is required');
  const complete = params?.complete;
  if (typeof complete !== 'function') throw new Error('extract: complete fn is required');
  const schemaDescription = params?.schemaDescription || 'Plain JSON output, freeform.';
  const includeContent = params?.includeContent === true;     // off by default — can be huge
  const opts = { treeMaxBytes: 32_000, llmReasoning: 'off', ...(params?.options || {}) };
  if (!Number.isFinite(opts.treeMaxBytes)) opts.treeMaxBytes = 32_000;

  const tree = await manager.accessibilityTree(chatSessionId, { maxBytes: opts.treeMaxBytes });
  const shot = await manager.screenshot(chatSessionId, { type: 'jpeg' });
  let pageContent = null;
  if (includeContent) {
    pageContent = await manager.getPageContent(chatSessionId, { maxBytes: 60_000 }).catch(() => null);
  }

  const userText = [
    `URL: ${tree.url || '(none)'}`,
    `Title: ${tree.title || '(none)'}`,
    '',
    'Accessibility tree:',
    '```xml',
    tree.xml || '<empty/>',
    '```',
    pageContent && pageContent.html ? '\nFull-page HTML (iframes inlined):\n```html\n' + pageContent.html + '\n```\n' : '',
    `Instructions: ${instructions}`,
    '',
    `Schema: ${schemaDescription}`,
    '',
    'Respond ONLY with the JSON value matching the schema. No prose.'
  ].filter(Boolean).join('\n');

  const message = await complete(model, {
    systemPrompt: EXTRACT_SYSTEM,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: userText },
        ...(shot.base64 ? [{
          type: 'image',
          data: shot.base64,
          mimeType: shot.mime || 'image/jpeg'
        }] : [])
      ]
    }]
  }, { reasoning: opts.llmReasoning });

  const raw = pickAssistantText(message);
  const json = parseFirstJson(raw);
  if (json == null) {
    return { ok: false, reason: 'extract: model did not return parseable JSON', raw: raw.slice(0, 500) };
  }
  return { ok: true, value: json, url: tree.url };
}

// ─── find_best ──────────────────────────────────────────────────────────────
//
// Given a list-shaped page (search results, product listings, recipe
// cards, table rows, etc.), pick ONE row that semantically matches a
// description and clears a set of numeric criteria — in a single tool
// call.
//
// The cost the agent normally pays without this verb:
//   - tree
//   - read tree, decide which result is best from heading text alone
//   - click into a candidate (often blocked by consent overlays)
//   - tree the detail page, hunt for the rating with 4-6 selector guesses
//   - if the candidate fails the criteria, navigate to a different one
//   - finally answer
//
// Five to fifteen turns of LLM-driven flailing on top of one tree call
// the agent already made. `find_best` collapses that into:
//   1. one LLM call (extract candidates with all requested fields)
//   2. deterministic numeric filtering and ranking
//   3. return picked + alternatives + reasons for rejection
//
// Determinism boundary: the LLM does the messy semantic match and field
// extraction. Filtering by `criteria.min`/`max` and ranking by
// `rank.by` happens in JS. So a model that hallucinates a fake field
// value still has to produce a number — and that number is judged by
// the same rule the caller asked for.

const FIND_BEST_DEFAULTS = {
  treeMaxBytes: 32_000,
  llmReasoning: 'off',
  limit: 1,
  // The verb already sees criteria/rank, so we don't ask the LLM to
  // sort. We DO ask it to extract structured fields — that's where it
  // shines.
  candidateCap: 50
};

export async function findBestVerb(manager, chatSessionId, params) {
  const description = String(params?.description || '').trim();
  if (!description) throw new Error('find_best: description is required');
  const fields = params?.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).length === 0) {
    throw new Error('find_best: fields is required (e.g. { title: { kind: "text" }, href: { kind: "href" } })');
  }
  const model = params?.model;
  if (!model) throw new Error('find_best: model is required');
  const complete = params?.complete;
  if (typeof complete !== 'function') throw new Error('find_best: complete fn is required');

  const criteria = normalizeCriteria(params?.criteria);
  const rank = normalizeRank(params?.rank, fields);
  const limit = clampPositiveInt(params?.limit, FIND_BEST_DEFAULTS.limit);
  const opts = { ...FIND_BEST_DEFAULTS, ...(params?.options || {}) };
  if (!Number.isFinite(opts.treeMaxBytes)) opts.treeMaxBytes = FIND_BEST_DEFAULTS.treeMaxBytes;
  if (!Number.isFinite(opts.candidateCap) || opts.candidateCap <= 0) opts.candidateCap = FIND_BEST_DEFAULTS.candidateCap;

  // Validate field specs early so the agent gets a clean error instead
  // of a confused LLM response.
  const fieldSpecs = validateFieldSpecs(fields);

  const tree = await manager.accessibilityTree(chatSessionId, { maxBytes: opts.treeMaxBytes });

  const userText = buildFindBestUserText({
    description,
    fieldSpecs,
    criteria,
    rank,
    limit,
    url: tree.url,
    title: tree.title,
    xml: tree.xml
  });

  const message = await complete(model, {
    systemPrompt: FIND_BEST_SYSTEM,
    messages: [{
      role: 'user',
      content: [{ type: 'text', text: userText }]
    }]
  }, { reasoning: opts.llmReasoning });

  const raw = pickAssistantText(message);
  const json = parseFirstJson(raw);

  let extracted = [];
  if (json) {
    if (Array.isArray(json.candidates)) extracted = json.candidates;
    else if (Array.isArray(json)) extracted = json;
  }
  if (extracted.length > opts.candidateCap) extracted = extracted.slice(0, opts.candidateCap);

  // Coerce, strip junk, drop anything that can't even be a candidate.
  const normalized = [];
  for (const cand of extracted) {
    const norm = normalizeCandidate(cand, fieldSpecs);
    if (norm) normalized.push(norm);
  }

  // Deterministic numeric filter + ranking.
  const passed = [];
  const rejected = [];
  for (const cand of normalized) {
    const reason = checkCriteria(cand, criteria);
    if (reason) {
      rejected.push({ ...cand, _reject: reason });
    } else {
      passed.push(cand);
    }
  }

  if (rank.by) {
    passed.sort((a, b) => compareByField(a, b, rank.by, rank.order));
  }

  const picked = passed[0] || null;
  const candidates = passed.slice(0, Math.max(limit, 5));

  return {
    found: picked != null,
    picked,
    candidates,
    rejected: rejected.slice(0, 10),
    totalSeen: normalized.length,
    rankedBy: rank.by || null,
    rankOrder: rank.by ? rank.order : null,
    raw: picked == null ? raw.slice(0, 500) : null,
    url: tree.url || null
  };
}

// ─── find_best helpers ──────────────────────────────────────────────────────

const SUPPORTED_FIELD_KINDS = new Set(['text', 'href', 'rating', 'number', 'price', 'date']);

function validateFieldSpecs(fields) {
  const specs = {};
  for (const [name, raw] of Object.entries(fields)) {
    if (!name || typeof name !== 'string') {
      throw new Error('find_best: field names must be non-empty strings');
    }
    if (name === 'nodeId' || name === 'evidence' || name === '_reject') {
      throw new Error(`find_best: field name "${name}" is reserved`);
    }
    const spec = raw && typeof raw === 'object' ? raw : { kind: String(raw || 'text') };
    const kind = String(spec.kind || 'text').toLowerCase();
    if (!SUPPORTED_FIELD_KINDS.has(kind)) {
      throw new Error(`find_best: field "${name}" has unsupported kind "${kind}". Use one of: ${[...SUPPORTED_FIELD_KINDS].join(', ')}`);
    }
    specs[name] = {
      kind,
      from: spec.from ? String(spec.from) : null
    };
  }
  return specs;
}

function normalizeCriteria(raw) {
  const out = { min: {}, max: {} };
  if (!raw || typeof raw !== 'object') return out;
  if (raw.min && typeof raw.min === 'object') {
    for (const [k, v] of Object.entries(raw.min)) {
      const n = Number(v);
      if (Number.isFinite(n)) out.min[k] = n;
    }
  }
  if (raw.max && typeof raw.max === 'object') {
    for (const [k, v] of Object.entries(raw.max)) {
      const n = Number(v);
      if (Number.isFinite(n)) out.max[k] = n;
    }
  }
  return out;
}

function normalizeRank(raw, fields) {
  const out = { by: null, order: 'desc' };
  if (raw && typeof raw === 'object') {
    if (raw.by && typeof raw.by === 'string') out.by = raw.by;
    if (raw.order === 'asc' || raw.order === 'desc') out.order = raw.order;
  }
  // If no explicit rank, default to the first numeric-ish field. This
  // gives a sensible "highest rating wins" / "highest reviewCount wins"
  // behaviour without the caller having to think about it. Agents that
  // want unranked output can pass `rank: { by: null }` explicitly.
  if (!out.by && fields && typeof fields === 'object') {
    for (const [name, spec] of Object.entries(fields)) {
      const kind = (spec && typeof spec === 'object' && spec.kind) ? String(spec.kind) : String(spec || '');
      if (kind === 'rating' || kind === 'number' || kind === 'price') {
        out.by = name;
        break;
      }
    }
  }
  return out;
}

function clampPositiveInt(n, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return fallback;
  return Math.floor(v);
}

function compareByField(a, b, fieldName, order) {
  const av = Number(a[fieldName]);
  const bv = Number(b[fieldName]);
  const aFinite = Number.isFinite(av);
  const bFinite = Number.isFinite(bv);
  // Sort missing values to the end regardless of asc/desc; a candidate
  // with a missing rank field is always less preferred than one with a
  // value, so it shouldn't push past a real number to the top of an
  // ascending sort.
  if (!aFinite && !bFinite) return 0;
  if (!aFinite) return 1;
  if (!bFinite) return -1;
  return order === 'asc' ? av - bv : bv - av;
}

// Coerce one LLM-emitted candidate into a clean object keyed by the
// caller's fields. Strings → numbers for numeric kinds, currencies and
// thousand-separators stripped, missing fields left as null. Returns
// `null` if the candidate has no recognisable shape.
function normalizeCandidate(cand, fieldSpecs) {
  if (!cand || typeof cand !== 'object') return null;
  const out = {};
  let anyFieldPresent = false;
  for (const [name, spec] of Object.entries(fieldSpecs)) {
    const v = cand[name];
    if (v == null || v === '') {
      out[name] = null;
      continue;
    }
    anyFieldPresent = true;
    switch (spec.kind) {
      case 'rating':
      case 'number':
      case 'price': {
        const n = parseNumberFromValue(v);
        out[name] = Number.isFinite(n) ? n : null;
        break;
      }
      case 'href':
      case 'date':
      case 'text':
      default:
        out[name] = trimExtraSpaces(String(v));
        break;
    }
  }
  if (!anyFieldPresent && cand.nodeId == null) return null;
  if (cand.nodeId != null) {
    const id = Number(cand.nodeId);
    out.nodeId = Number.isFinite(id) ? id : null;
  } else {
    out.nodeId = null;
  }
  if (cand.evidence != null) {
    out.evidence = trimExtraSpaces(String(cand.evidence)).slice(0, 240);
  } else {
    out.evidence = '';
  }
  return out;
}

// Numbers can arrive as actual numbers ({ rating: 4.6 }) or as strings
// ("4.6", "1,286", "$47.30", "Rated 4.6 out of 5"). Pull out the first
// numeric run we can find; tolerate currency symbols and commas.
function parseNumberFromValue(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v !== 'string') return NaN;
  // Try a clean parse first — common case is the model emitted "4.6".
  const direct = Number(v);
  if (Number.isFinite(direct)) return direct;
  // Strip groupings: digits, decimal points, leading minus.
  const m = v.replace(/[, _]/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!m) return NaN;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : NaN;
}

// Returns null if the candidate clears all numeric criteria, or a short
// human-readable reason describing the first violation.
function checkCriteria(cand, criteria) {
  for (const [k, threshold] of Object.entries(criteria.min)) {
    const cv = Number(cand[k]);
    if (!Number.isFinite(cv)) return `${k} missing (need ≥ ${threshold})`;
    if (cv < threshold) return `${k}=${cv} < min ${threshold}`;
  }
  for (const [k, threshold] of Object.entries(criteria.max)) {
    const cv = Number(cand[k]);
    if (!Number.isFinite(cv)) return `${k} missing (need ≤ ${threshold})`;
    if (cv > threshold) return `${k}=${cv} > max ${threshold}`;
  }
  return null;
}

function buildFindBestUserText({ description, fieldSpecs, criteria, rank, limit, url, title, xml }) {
  const lines = [
    `URL: ${url || '(none)'}`,
    `Title: ${title || '(none)'}`,
    '',
    'Accessibility tree:',
    '```xml',
    xml || '<empty/>',
    '```',
    '',
    `Find candidates that semantically match: ${description}`,
    ''
  ];
  lines.push('Fields to extract per candidate:');
  for (const [name, spec] of Object.entries(fieldSpecs)) {
    const fromHint = spec.from ? ` (look for it near "${spec.from}")` : '';
    lines.push(`  - ${name}: ${spec.kind}${fromHint}`);
  }
  lines.push('');

  // Numeric criteria are applied deterministically AFTER your response,
  // but telling the model about them helps it skip obviously failing
  // candidates and emit a tighter result set.
  const minKeys = Object.keys(criteria.min);
  const maxKeys = Object.keys(criteria.max);
  if (minKeys.length || maxKeys.length) {
    lines.push('Required (we will filter your response by these):');
    for (const k of minKeys) lines.push(`  - ${k} ≥ ${criteria.min[k]}`);
    for (const k of maxKeys) lines.push(`  - ${k} ≤ ${criteria.max[k]}`);
    lines.push('');
  }
  if (rank.by) {
    lines.push(`Order matters: candidates will be ranked by ${rank.by} (${rank.order === 'asc' ? 'ascending' : 'descending'}). You don't need to sort — just be sure to extract that field.`);
    lines.push('');
  }
  lines.push(`Return up to ${Math.max(limit, 5)} candidates so we have alternatives if the top pick fails the filter.`);
  lines.push('');
  lines.push('Respond ONLY with: { "candidates": [ { ' +
    Object.keys(fieldSpecs).join(', ') +
    ', nodeId, evidence } ] }');
  lines.push('Set any field that is genuinely not visible on the page for that candidate to null. Do NOT invent values.');
  return lines.join('\n');
}

// Tiny re-exports for the tool layer / tests that want to use the
// pi-ai schema typebox directly when registering downstream tools.
export { Type };

// Test seams — exposed so unit tests can validate parsing behaviour
// without spinning up an LLM. Not part of the public verb API.
export const __findBestInternals = {
  parseNumberFromValue,
  normalizeCandidate,
  checkCriteria,
  compareByField,
  validateFieldSpecs,
  normalizeCriteria,
  normalizeRank
};
