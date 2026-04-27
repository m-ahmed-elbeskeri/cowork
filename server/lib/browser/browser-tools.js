// `browser_act` — single agent tool for the browser feature.
//
// We deliberately ship ONE tool (not ten `browser_*` tools) and pair it
// with a Skill (`.claude/skills/browser/SKILL.md`) that documents the
// action grammar. Reasons:
//
//   1. Tool sprawl bloats the agent's tool list; ten tools each described
//      separately means more tokens up front and more decision branches
//      in the model. One tool with a structured `action` field is cheaper.
//
//   2. The skill markdown gives the model rich, human-readable patterns
//      ("to log in: navigate → click email field → type → click password
//      → type → click submit") that don't fit cleanly into a JSON schema
//      description. The skill loads on demand, the tool stays small.
//
//   3. Adding a new browser action (e.g. `download`, `record-network`)
//      means extending one switch + one Skill section, not registering a
//      new tool and updating tool indexes.
//
// The agent gets the tool always; whether the renderer surfaces a UI to
// open a browser is a separate question (see `browser-panel.js`). The
// tool resolves the chat session id from `sessionRef.current` so the
// agent doesn't have to thread it through every call.

import { Type } from '@mariozechner/pi-ai';
import { defineTool } from '@mariozechner/pi-coding-agent';
import { actVerb, findVerb, findBestVerb, checkVerb, extractVerb, renderActorAction } from './agent-verbs.js';

const SUPPORTED_ACTIONS = [
  // Lifecycle.
  'open',
  'close',
  'status',
  // Page navigation.
  'navigate',
  // Primitives — selector / coordinate based (unchanged).
  'click',
  'type',
  'press',
  'scroll',
  'screenshot',
  'extract',
  'wait',
  'evaluate',
  // Tabs.
  'tab.new',
  'tab.switch',
  'tab.close',
  // ── Tree-aware primitives (the LLM uses element ids from `tree`) ──
  'tree',                // build & return the pruned a11y XML
  'click_id',            // click by simplified element id
  'type_id',             // type by simplified element id
  'press_id',            // press a key while focused on the element id
  'hover_id',            // hover element id
  'scroll_into_view',    // scroll element id into view
  'wait_stability',      // wait for DOM + networkidle
  'batch',               // run an array of primitive actions back-to-back
  // ── High-level verbs (each = one or more LLM calls inside) ──
  'act',                 // run an entire goal end-to-end
  'find',                // locate an element by description, return its id
  'find_best',           // pick the best list item matching criteria (ranked, filtered)
  'check',               // visual assertion → {passed, reasoning}
  'extract_verb'         // structured extraction with screenshot + tree
];

// Render-line table for primitive actions (Magnitude pattern). Used in
// shapeResult so every browser action has a one-line, copy-pasteable
// description in the dock activity log. Verb-internal actor calls have
// their own renderer in agent-verbs.js.
const RENDER = {
  open:        () => '◉ open browser',
  close:       () => '⊗ close browser',
  status:      () => 'ⓘ status',
  navigate:    (p) => `⛓︎ navigate to ${p?.url || '?'}`,
  click:       (p) => p?.selector ? `⊙ click ${p.selector}` : `⊙ click (${p?.x ?? '?'}, ${p?.y ?? '?'})`,
  type:        (p) => `⌨︎ type ${quote(p?.text)}${p?.selector ? ` into ${p.selector}` : ''}`,
  press:       (p) => `⌨︎ press ${p?.key || '?'}`,
  scroll:      (p) => `↕ scroll ${p?.deltaY ? `${p.deltaY}px ${p.deltaY > 0 ? 'down' : 'up'}` : ''}`,
  screenshot:  () => '📷 screenshot',
  extract:     (p) => `📑 extract ${p?.kind || 'text'} from ${p?.selector || 'body'}`,
  wait:        (p) => `⏳ wait for ${p?.selector} (${p?.state || 'visible'})`,
  evaluate:    (p) => `λ evaluate ${shortExpr(p?.expression)}`,
  'tab.new':   (p) => `⊞ new tab${p?.url ? ` → ${p.url}` : ''}`,
  'tab.switch':(p) => `⧉ switch to tab ${p?.index ?? 0}`,
  'tab.close': (p) => `✕ close tab ${p?.index ?? 0}`,
  tree:        () => '🌲 fetch a11y tree',
  click_id:    (p) => `⊙ click #${p?.id}`,
  type_id:     (p) => `⌨︎ type ${quote(p?.text)} into #${p?.id}`,
  press_id:    (p) => `⌨︎ press ${p?.key} on #${p?.id}`,
  hover_id:    (p) => `↟ hover #${p?.id}`,
  scroll_into_view: (p) => `↧ scroll #${p?.id} into view`,
  wait_stability:   () => '⌛ wait for stability',
  batch:       (p) => `▦ batch (${(p?.actions || []).length} steps)`,
  act:         (p) => `🤖 act: ${shortText(p?.goal)}`,
  find:        (p) => `🔎 find: ${shortText(p?.description)}`,
  find_best:   (p) => `🏆 find_best: ${shortText(p?.description)}`,
  check:       (p) => `✅ check: ${shortText(p?.statement)}`,
  extract_verb:(p) => `📑 extract: ${shortText(p?.instructions)}`
};

function quote(s) {
  if (s == null) return '""';
  const t = String(s);
  return t.length > 40 ? `"${t.slice(0, 39)}…"` : `"${t}"`;
}
function shortExpr(s) {
  if (!s) return '?';
  return s.length > 60 ? s.slice(0, 59) + '…' : s;
}
function shortText(s) {
  if (!s) return '?';
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > 80 ? t.slice(0, 79) + '…' : t;
}

export function describeAction(action, params) {
  const fn = RENDER[action];
  if (typeof fn !== 'function') return action;
  try { return fn(params || {}); }
  catch { return action; }
}

// Map an action result to the {content, details} shape pi-coding-agent
// expects from a tool. We always include a `text` content block with a
// short status line so the agent has *something* to read; `details`
// carries the raw data for richer surfaces (transcript, debug pane).
function shapeResult(action, result, params) {
  if (!result) return { content: [{ type: 'text', text: `${action}: ok` }] };

  // For screenshots, return the image inline. The agent SDK supports
  // image content blocks with `media_type` + base64 source — this lets
  // the model "see" the page visually when it asks for one.
  if (action === 'screenshot' && result.base64) {
    return {
      content: [
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: result.mime,
            data: result.base64
          }
        },
        {
          type: 'text',
          text: `screenshot ok (${result.bytes} bytes, ${result.mime}). url=${result.url}`
        }
      ],
      details: { ...result, base64: '[…elided in details…]' }
    };
  }

  if (action === 'extract') {
    const value = typeof result.value === 'string' ? result.value : JSON.stringify(result.value);
    return {
      content: [{ type: 'text', text: value }],
      details: { selector: result.selector, kind: result.kind, length: value?.length || 0 }
    };
  }

  if (action === 'tree') {
    // The tree XML is the high-value content; the rest is metadata.
    return {
      content: [{
        type: 'text',
        text: result.xml
          ? `Accessibility tree (${result.nodeCount} nodes${result.truncated ? ', truncated' : ''}):\n${result.xml}`
          : 'Accessibility tree: empty'
      }],
      details: { url: result.url, title: result.title, nodeCount: result.nodeCount, truncated: result.truncated }
    };
  }

  if (action === 'find') {
    return {
      content: [{
        type: 'text',
        text: result.found
          ? `find: id=${result.id} role=${result.role || '?'} name=${quote(result.name)}\n${result.reasoning || ''}`
          : `find: no match. ${result.reasoning || ''}`
      }],
      details: result
    };
  }

  if (action === 'find_best') {
    const lines = [];
    if (result.found && result.picked) {
      const p = result.picked;
      const fieldEntries = Object.entries(p)
        .filter(([k]) => k !== 'nodeId' && k !== 'evidence' && k !== '_reject');
      const summary = fieldEntries
        .map(([k, v]) => `${k}=${typeof v === 'string' ? quote(v) : (v == null ? 'null' : v)}`)
        .join('  ');
      lines.push(`find_best: picked nodeId=${p.nodeId ?? 'null'}`);
      if (summary) lines.push(`  ${summary}`);
      if (p.evidence) lines.push(`  evidence: ${p.evidence}`);
      const ranked = result.rankedBy
        ? ` ranked by ${result.rankedBy} (${result.rankOrder})`
        : '';
      lines.push(`  ${result.candidates.length} candidate(s) passed criteria${ranked}; ${result.rejected.length} rejected; ${result.totalSeen} seen.`);
      // Show 1-2 alternatives so the agent can fall back without re-running.
      const alts = result.candidates.slice(1, 3);
      for (const alt of alts) {
        const altSummary = Object.entries(alt)
          .filter(([k]) => k !== 'nodeId' && k !== 'evidence' && k !== '_reject')
          .map(([k, v]) => `${k}=${typeof v === 'string' ? quote(v) : (v == null ? 'null' : v)}`)
          .join('  ');
        lines.push(`  alt nodeId=${alt.nodeId ?? 'null'}: ${altSummary}`);
      }
    } else {
      lines.push('find_best: no candidate passed the criteria.');
      if (result.totalSeen) {
        lines.push(`  ${result.totalSeen} candidate(s) seen; all rejected. Top reasons:`);
        for (const r of result.rejected.slice(0, 3)) {
          const id = r.nodeId == null ? '?' : r.nodeId;
          lines.push(`    nodeId=${id}: ${r._reject || 'unknown'}`);
        }
      } else if (result.raw) {
        lines.push(`  model returned no parseable candidates. Raw: ${result.raw}`);
      }
    }
    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      details: result
    };
  }

  if (action === 'check') {
    return {
      content: [{
        type: 'text',
        text: `check: ${result.passed ? 'PASS' : 'FAIL'}\n${result.reasoning || ''}`
      }],
      details: result
    };
  }

  if (action === 'extract_verb') {
    if (!result.ok) {
      return {
        content: [{ type: 'text', text: `extract failed: ${result.reason}\n${result.raw || ''}` }],
        details: result
      };
    }
    let text;
    try { text = JSON.stringify(result.value, null, 2); }
    catch { text = '[unserializable result]'; }
    return { content: [{ type: 'text', text }], details: { url: result.url } };
  }

  if (action === 'act') {
    if (!result.ok) {
      return {
        content: [{ type: 'text', text: `act stopped: ${result.reason || 'unknown'}` }],
        details: result
      };
    }
    const lines = [];
    lines.push(`act: ${result.completed ? 'completed' : 'partial'}`);
    if (result.evidence) lines.push(`evidence: ${result.evidence}`);
    // Render the trace as one-liners so the agent can see what the
    // verb actually did inside.
    for (const t of (result.trace || []).slice(0, 30)) {
      if (t.kind === 'plan') {
        lines.push(`  plan: ${t.steps.length} step(s) — ${t.explanation || ''}`);
      } else if (t.kind === 'actor') {
        lines.push(`  step: ${t.step}`);
      } else if (t.kind === 'execute') {
        lines.push(`    ${t.ok ? '✓' : '✗'} ${t.render}${t.error ? ` — ${t.error}` : ''}`);
      }
    }
    return {
      content: [{ type: 'text', text: lines.join('\n') }],
      details: result
    };
  }

  if (action === 'batch') {
    const lines = [`batch: ${result.completed ? 'completed' : `stopped at step ${result.stoppedAt}`}`];
    const stepParams = Array.isArray(params?.actions) ? params.actions : [];
    for (const s of (result.steps || []).slice(0, 30)) {
      const stepArg = stepParams[s.index] || {};
      lines.push(`  ${s.ok ? '✓' : '✗'} ${describeAction(s.action, stepArg)}${s.error ? ` — ${s.error}` : ''}`);
    }
    return { content: [{ type: 'text', text: lines.join('\n') }], details: result };
  }

  // Generic shape: serialize the result so the agent has something to grok.
  let text;
  try { text = `${action}: ${JSON.stringify(result)}`; }
  catch { text = `${action}: ok`; }
  return { content: [{ type: 'text', text }], details: result };
}

export function createBrowserActTool({
  manager, getManager, sessionRef, getSettings,
  // Verb dependencies. Optional — when missing, the verbs return a
  // clean error instead of half-running. Tests construct without
  // these; pi-driver wires them up so `act`/`check`/`find`/`extract`
  // can call the LLM directly.
  getModel,
  complete
}) {
  // The factory accepts EITHER an already-built `manager` (used by tests)
  // or a `getManager` async function (used by pi-driver to lazy-load the
  // playwright dep on first use). The execute() path resolves to a
  // manager — never both, never neither.
  const resolveManager = manager
    ? async () => manager
    : (typeof getManager === 'function' ? getManager : null);
  if (!resolveManager) {
    throw new Error('createBrowserActTool: pass either { manager } or { getManager }');
  }
  if (!sessionRef) throw new Error('createBrowserActTool: sessionRef required');

  // Optional getter into the persisted settings. When the agent calls
  // `browser_act { action: "open" }` without specifying mode/engine, we
  // honour whatever the user picked in the settings tab. Tests pass
  // `manager` directly without `getSettings`; in that case we just
  // fall through to the manager's own defaults.
  const readSettings = typeof getSettings === 'function'
    ? getSettings
    : () => null;

  // Resolve the LLM model + completion function used by the high-level
  // verbs. Both must be present at *call* time; if either is missing
  // we surface a clean error from the verb instead of crashing the
  // whole tool dispatch.
  const resolveVerbDeps = () => {
    const fn = typeof getModel === 'function' ? getModel : null;
    const model = fn ? fn() : null;
    return {
      model: model || null,
      complete: typeof complete === 'function' ? complete : null
    };
  };

  return defineTool({
    name: 'browser_act',
    label: 'Browser',
    description: [
      'Drive a real Chromium-based browser scoped to this chat. Use the `browser` skill (read .claude/skills/browser/SKILL.md) for the full action grammar — this description is a quick reference.',
      '',
      'Lifecycle / primitives:',
      '  open         start a browser session (mode: "user" reuses the user\'s Chrome/Edge cookies; "direct" uses their profile dir directly; "sandbox" is isolated)',
      '  close        end the session',
      '  status       describe the current session (url, title, tabs)',
      '  navigate     { url } — go to a page',
      '  click        { selector } or { x, y } — click an element',
      '  type         { selector?, text } — type into an input',
      '  press        { key } — keyboard key (Enter, Tab, Escape, …)',
      '  scroll       { x?, y?, deltaY } — wheel-scroll the page',
      '  screenshot   { fullPage? } — capture a PNG, returned as an image block',
      '  extract      { selector?, kind: text|html|href|value } — pull data from an element',
      '  wait         { selector, state?, timeoutMs? } — wait for visibility',
      '  evaluate     { expression } — run a JS expression in the page (returns JSON)',
      '  tab.new      { url? } — open a new tab',
      '  tab.switch   { index } — switch active tab',
      '  tab.close    { index } — close a tab',
      '',
      'Tree-aware (preferred over CSS for unfamiliar pages):',
      '  tree         build a compact a11y XML where each interactive element has an integer id',
      '  click_id     { id } — click element by tree id',
      '  type_id      { id, text, clear? } — type into element by tree id',
      '  press_id     { id, key } — press a key while focused on element',
      '  hover_id     { id } — hover an element',
      '  scroll_into_view { id }',
      '  wait_stability { timeoutMs?, networkIdleMs? } — wait for DOM + network idle',
      '  batch        { actions: [{action, ...}, …] } — run primitives back-to-back with stability between',
      '',
      'High-level (each = LLM-driven; cost more):',
      '  act          { goal, data? } — plan and execute a multi-step task end-to-end',
      '  find         { description } — locate one element, returns its tree id',
      '  find_best    { description, fields, criteria?, rank?, limit? } — pick the best list item, ranked + filtered, in one call. Use on search-results / product-listing pages instead of clicking into candidates one by one.',
      '  check        { statement } — visual assertion → { passed, reasoning }',
      '  extract_verb { instructions, schemaDescription? } — structured data with screenshot + tree',
      '',
      'The browser is shared with the user\'s right-side dock — they see every action in real time.'
    ].join('\n'),
    parameters: Type.Object({
      action: Type.String({
        description: `One of: ${SUPPORTED_ACTIONS.join(', ')}`
      }),
      // We accept a flexible `params` blob so the agent can pass the
      // shape relevant to its action without us having to model every
      // permutation in the JSON schema. Validation happens inside the
      // manager's per-action methods.
      url: Type.Optional(Type.String()),
      selector: Type.Optional(Type.String()),
      text: Type.Optional(Type.String()),
      key: Type.Optional(Type.String()),
      x: Type.Optional(Type.Number()),
      y: Type.Optional(Type.Number()),
      deltaX: Type.Optional(Type.Number()),
      deltaY: Type.Optional(Type.Number()),
      button: Type.Optional(Type.String()),
      clickCount: Type.Optional(Type.Number()),
      delay: Type.Optional(Type.Number()),
      state: Type.Optional(Type.String()),
      timeoutMs: Type.Optional(Type.Number()),
      fullPage: Type.Optional(Type.Boolean()),
      type: Type.Optional(Type.String()),
      kind: Type.Optional(Type.String()),
      expression: Type.Optional(Type.String()),
      index: Type.Optional(Type.Number()),
      mode: Type.Optional(Type.String()),
      engine: Type.Optional(Type.String()),
      waitUntil: Type.Optional(Type.String()),
      viewportWidth: Type.Optional(Type.Number()),
      viewportHeight: Type.Optional(Type.Number()),
      // Tree-aware action params.
      id: Type.Optional(Type.Number()),
      maxBytes: Type.Optional(Type.Number()),
      clear: Type.Optional(Type.Boolean()),
      networkIdleMs: Type.Optional(Type.Number()),
      // batch
      actions: Type.Optional(Type.Array(Type.Any())),
      continueOnError: Type.Optional(Type.Boolean()),
      // High-level verb params.
      goal: Type.Optional(Type.String()),
      data: Type.Optional(Type.Any()),
      description: Type.Optional(Type.String()),
      statement: Type.Optional(Type.String()),
      instructions: Type.Optional(Type.String()),
      schemaDescription: Type.Optional(Type.String()),
      includeContent: Type.Optional(Type.Boolean()),
      maxSteps: Type.Optional(Type.Number()),
      // find_best params. `fields`, `criteria`, and `rank` are accepted
      // as freeform objects so the schema doesn't have to enumerate every
      // possible field name; per-call validation lives in the verb.
      fields: Type.Optional(Type.Any()),
      criteria: Type.Optional(Type.Any()),
      rank: Type.Optional(Type.Any()),
      limit: Type.Optional(Type.Number())
    }),

    async execute(_toolCallId, params) {
      const chatSessionId = sessionRef.current;
      if (!chatSessionId) {
        return {
          content: [{ type: 'text', text: 'browser_act unavailable: no active chat session.' }]
        };
      }

      const action = String(params?.action || '').trim();
      if (!SUPPORTED_ACTIONS.includes(action)) {
        return {
          content: [{
            type: 'text',
            text: `browser_act: unknown action "${action}". Supported: ${SUPPORTED_ACTIONS.join(', ')}`
          }]
        };
      }

      let manager;
      try {
        manager = await resolveManager();
      } catch (err) {
        return {
          content: [{
            type: 'text',
            text: `browser_act unavailable: failed to load Playwright (${err.message}). Run \`npm install\` and try again.`
          }]
        };
      }

      try {
        let result;
        switch (action) {
          case 'open': {
            // Settings precedence: explicit tool params > user-saved
            // settings > manager defaults. The user clicking "Incognito"
            // in the settings tab should be respected by the agent
            // unless the agent explicitly asked for something different.
            const saved = readSettings() || {};
            result = await manager.open({
              chatSessionId,
              mode: params.mode || saved.mode || 'user',
              engine: params.engine || saved.engine || 'auto',
              viewportWidth: params.viewportWidth,
              viewportHeight: params.viewportHeight
            });
            break;
          }
          case 'close':
            result = { closed: await manager.close(chatSessionId) };
            break;
          case 'status': {
            const snap = manager.describe(chatSessionId);
            result = snap || { open: false };
            break;
          }
          case 'navigate':
            result = await manager.navigate(chatSessionId, {
              url: params.url,
              waitUntil: params.waitUntil
            });
            break;
          case 'click':
            result = await manager.click(chatSessionId, {
              selector: params.selector,
              x: params.x,
              y: params.y,
              button: params.button,
              clickCount: params.clickCount
            });
            break;
          case 'type':
            result = await manager.type(chatSessionId, {
              selector: params.selector,
              text: params.text,
              delay: params.delay
            });
            break;
          case 'press':
            result = await manager.press(chatSessionId, { key: params.key });
            break;
          case 'scroll':
            result = await manager.scroll(chatSessionId, {
              x: params.x, y: params.y,
              deltaX: params.deltaX, deltaY: params.deltaY
            });
            break;
          case 'screenshot':
            result = await manager.screenshot(chatSessionId, {
              fullPage: params.fullPage,
              type: params.type
            });
            break;
          case 'extract':
            result = await manager.extract(chatSessionId, {
              selector: params.selector,
              kind: params.kind
            });
            break;
          case 'wait':
            result = await manager.waitFor(chatSessionId, {
              selector: params.selector,
              state: params.state,
              timeoutMs: params.timeoutMs
            });
            break;
          case 'evaluate':
            result = await manager.evaluate(chatSessionId, { expression: params.expression });
            break;
          case 'tab.new':
            result = await manager.newTab(chatSessionId, { url: params.url });
            break;
          case 'tab.switch':
            result = await manager.switchTab(chatSessionId, { index: params.index });
            break;
          case 'tab.close':
            result = await manager.closeTab(chatSessionId, { index: params.index });
            break;

          // ── Tree-aware primitives ─────────────────────────────────
          case 'tree':
            result = await manager.accessibilityTree(chatSessionId, { maxBytes: params.maxBytes });
            break;
          case 'click_id':
            result = await manager.clickById(chatSessionId, {
              id: params.id, button: params.button, clickCount: params.clickCount
            });
            break;
          case 'type_id':
            result = await manager.typeById(chatSessionId, {
              id: params.id, text: params.text, clear: params.clear, delay: params.delay
            });
            break;
          case 'press_id':
            result = await manager.pressById(chatSessionId, { id: params.id, key: params.key });
            break;
          case 'hover_id':
            result = await manager.hoverById(chatSessionId, { id: params.id });
            break;
          case 'scroll_into_view':
            result = await manager.scrollIntoView(chatSessionId, { id: params.id });
            break;
          case 'wait_stability':
            result = await manager.waitForStability(chatSessionId, {
              timeoutMs: params.timeoutMs, networkIdleMs: params.networkIdleMs
            });
            break;
          case 'batch': {
            if (!Array.isArray(params.actions)) {
              throw new Error('batch: actions must be an array');
            }
            result = await manager.runActions(chatSessionId, params.actions, {
              continueOnError: !!params.continueOnError,
              stabilityTimeoutMs: params.timeoutMs
            });
            break;
          }

          // ── High-level verbs ──────────────────────────────────────
          case 'act': {
            const { model, complete: completeFn } = resolveVerbDeps();
            if (!model || !completeFn) {
              return verbUnavailable(action);
            }
            result = await actVerb(manager, chatSessionId, {
              goal: params.goal, data: params.data,
              model, complete: completeFn,
              options: {
                maxSteps: params.maxSteps,
                treeMaxBytes: params.maxBytes
              }
            });
            break;
          }
          case 'find': {
            const { model, complete: completeFn } = resolveVerbDeps();
            if (!model || !completeFn) {
              return verbUnavailable(action);
            }
            result = await findVerb(manager, chatSessionId, {
              description: params.description,
              model, complete: completeFn,
              options: { treeMaxBytes: params.maxBytes }
            });
            break;
          }
          case 'find_best': {
            const { model, complete: completeFn } = resolveVerbDeps();
            if (!model || !completeFn) {
              return verbUnavailable(action);
            }
            result = await findBestVerb(manager, chatSessionId, {
              description: params.description,
              fields: params.fields,
              criteria: params.criteria,
              rank: params.rank,
              limit: params.limit,
              model, complete: completeFn,
              options: { treeMaxBytes: params.maxBytes }
            });
            break;
          }
          case 'check': {
            const { model, complete: completeFn } = resolveVerbDeps();
            if (!model || !completeFn) {
              return verbUnavailable(action);
            }
            result = await checkVerb(manager, chatSessionId, {
              statement: params.statement,
              model, complete: completeFn
            });
            break;
          }
          case 'extract_verb': {
            const { model, complete: completeFn } = resolveVerbDeps();
            if (!model || !completeFn) {
              return verbUnavailable(action);
            }
            result = await extractVerb(manager, chatSessionId, {
              instructions: params.instructions,
              schemaDescription: params.schemaDescription,
              includeContent: !!params.includeContent,
              model, complete: completeFn,
              options: { treeMaxBytes: params.maxBytes }
            });
            break;
          }

          default:
            // Unreachable — guarded above.
            return { content: [{ type: 'text', text: `unknown action ${action}` }] };
        }
        return shapeResult(action, result, params);
      } catch (err) {
        return {
          content: [{
            type: 'text',
            text: `browser_act ${action} failed: ${err.message}`
          }],
          details: { action, error: err.message }
        };
      }
    }
  });
}

function verbUnavailable(action) {
  return {
    content: [{
      type: 'text',
      text: `browser_act ${action}: unavailable in this build (no model/complete wired). Use the primitive actions instead — call \`tree\` then \`click_id\`/\`type_id\`/etc.`
    }],
    details: { action, error: 'verb-deps-missing' }
  };
}

// Convenience wrapper for pi-driver: register the single tool. Kept here
// so the import surface mirrors the `createPresentationTools` etc. pattern.
export function createBrowserTools(deps) {
  return [createBrowserActTool(deps)];
}
