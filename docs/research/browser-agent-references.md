# Improving the browser agent — what to steal from `browserable`, `magnitude`, and `alumnium`

**Date:** 2026‑04‑26
**Scope:** decide which ideas from three open‑source browser‑agent projects are worth porting into Open Claude Cowork's `browser_act` tool, the `browser` skill, and `server/lib/browser/`.
**Reference repos** (cloned into `reference/`):

| Repo | Path | License | Stack |
|---|---|---|---|
| browserable | `reference/browserable/` | MIT | Node + Postgres + Redis + MinIO + Docker |
| magnitude-browser-agent | `reference/magnitude-browser-agent/` | Apache 2.0 | TypeScript monorepo, BAML, Playwright |
| alumnium | `reference/alumnium/` | MIT | TS + Python, LangChain, Playwright/Selenium/Appium |

Each is permissively licensed and we can vendor code with attribution. ATTRIBUTIONS.md will need entries when we do.

---

## TL;DR

Three high‑leverage upgrades stand out, in priority order:

1. **Give the agent a pruned accessibility tree as its primary view of the page.** Today our agent is DOM‑blind — it has to spend a `screenshot` or `evaluate` call before it knows anything. Alumnium's `ServerChromiumAccessibilityTree` (`reference/alumnium/packages/typescript/src/server/accessibility/ServerChromiumAccessibilityTree.ts:8-256`) prunes a CDP a11y tree down to a small XML where every interactive element has a stable integer `id`. The LLM picks the id; we resolve it back to a Playwright Locator via a `data-alumnium-id` attribute injected over CDP (`PlaywrightDriver.ts:391-409`). This is the single biggest blind‑spot fix.
2. **Batch multiple actions per LLM turn and auto‑wait for stability between them.** Magnitude's `Agent._act` (`reference/magnitude-browser-agent/packages/magnitude-core/src/agent/index.ts:337-412`) lets the planner emit `[click, click, type, click]` in one call and runs each through a harness that ends with `PageStabilityAnalyzer.waitForStability()` (`reference/magnitude-browser-agent/packages/magnitude-core/src/web/stability.ts`). On a five‑step form fill that's ~5× fewer LLM round‑trips. Easy to drop into our tool path.
3. **Add high‑level verbs `act`/`extract`/`check` on top of the existing primitives.** Today every `browser_act` is a single click/type/etc. that the agent has to compose. Alumnium's `do/check/get/find` (`reference/alumnium/packages/typescript/src/client/Alumni.ts:149-214`) and Magnitude's `act("Create a task")` show the win — the agent says "fill out the contact form with this data" and the verb runs its own internal planner→actor loop. We keep our primitive grammar, add the verbs as additional actions on `browser_act`.

Two more things are worth lifting verbatim because they're tiny and correct:

4. **`task:done` action with required `evidence: string` field** (`reference/magnitude-browser-agent/packages/magnitude-core/src/actions/taskActions.ts:5-15`) — the schema literally says *"Specific observed evidence that verifies the task's completion. Do NOT predict this evidence."* Cuts hallucinated completions. Five lines of code.
5. **An `agent.check(statement) → bool + reasoning`** verb (`reference/magnitude-browser-agent/packages/magnitude-test/src/agent/index.ts:18-67`) for visual assertions, reusing existing memory. Turns our browser agent into a QA agent for free.

Skip nearly everything from browserable's infra (Postgres/Redis/MinIO docker stack, vector RAG which is stubbed anyway), Magnitude's BAML DSL, and alumnium's Selenium/Appium drivers and HTTP AI server.

The rest of this document is the longer argument and the code sketches.

---

## 1. Where we are today

Reference: `server/lib/browser/browser-manager.js`, `server/lib/browser/browser-tools.js`, `.claude/skills/browser/SKILL.md`.

What we already do well:
- **`launchPersistentContext` against a mirrored copy of the user's Chrome/Edge profile** (`browser-manager.js:301-345, 480-524`). Cookies, logins, and extensions transfer on first launch and accumulate after. None of the three references can match this — browserable launches a fresh `chromium.launch`, magnitude's MCP creates an isolated `~/.magnitude/profiles/default`, alumnium expects you to pass in your own driver.
- **Live JPEG screencast over CDP** with single‑viewer fanout, mouse/keyboard input forwarding, and user takeover (`browser-manager.js:951-977`, `browser-transport.js:143-225`). The references either don't ship a viewer (browserable shows a remote provider's iframe; alumnium has none) or only ship a static cursor visualizer (magnitude).
- **Per‑chat session model** with auto‑close on chat delete and a profile clear endpoint (`browser-manager.js:906-917`, `browser-transport.js:104-111`).
- **Multi‑tab support** with active‑tab tracking and CDP screencast switching (`browser-manager.js:632-680, 966-977`).
- **Single tool with a structured `action` field plus a markdown skill** documenting the action grammar (`browser-tools.js:28-44, 113-303`, `.claude/skills/browser/SKILL.md`). Cheaper than ten separate tools.

What we don't do:
- **No structured page representation passed to the LLM.** The agent only sees what it asks for via `screenshot`, `extract`, or `evaluate`. It always starts blind.
- **No batched actions per LLM turn.** Each `browser_act` is one round trip.
- **No high‑level `act`/`extract`/`check` verbs.** Every interaction is hand‑composed from primitives.
- **No automatic wait‑for‑stability** between actions; the agent has to know to call `wait`.
- **No element overlay / numbered‑mark screenshots.**
- **No per‑action narration line** for the dock UI (we render text snippets but they're ad‑hoc).
- **No replay / GIF / Playwright‑trace artifacts.**
- **No cross‑task learning, no learned domain examples, no plan caching.**
- **No LLM cost/budget caps.**

---

## 2. The three references at a glance

### 2.1 browserable — `reference/browserable/`

A full open‑source platform: Express + Bull/Redis worker, Postgres for state, MinIO/S3 for screenshots, plus a forked Supabase stack and an admin UI. Entry point is the 7295‑line `tasks/agents/browserable.js`.

**Philosophy.** A two‑tier agent system ("Jarvis" picks an agent, the browser agent runs an inner planner→runner→verifier loop). The inner loop sees a numbered DOM stringification (`processElements`, `browserable.js:914-1008`) plus a screenshot, picks an integer index plus a Playwright method name, and resolves the index against a `selectorMap` of 3‑5 candidate xpaths per element (`browserable.js:574-587, 3686-3710`). Replans every 5 actions; up to 10 plans per high‑level step (`browserable.js:3350-3351`).

**Strongest ideas.** Multi‑xpath candidate fallback, two‑stage planner→runner, verify‑after‑act with current‑chunk → full‑DOM fallback (`browserable.js:2476-2722`), a spatial ASCII rendering of page text used for cheap text extraction (`formatText`, `browserable.js:78-196`), GIF replay built from `message_logs` screenshot URLs (`logic/logs.js:73`), per‑run/per‑node LLM call hard caps (`jarvis.js:57-190`), variable substitution `<|VAR|>` so secrets never enter LLM context (`browserable.js:5247-5254`), multi‑model fallback list per call (`services/llm.js:140-148`).

**Watch‑outs.** Massive infra coupling — every screenshot is uploaded to S3 before being sent to the LLM (`browserable.js:3290-3295`); Postgres + Redis + MongoDB + MinIO + a forked Supabase are all required for the platform to run. Vector RAG is stubbed (`logic/vectors.js:102-110`). `actHelper`, `actHelperWithVision`, `simpleActionHelper` are three full implementations of the inner loop in the same file, with two dead. No persistent local browser profile; no live dock; no user takeover. Profile reuse only works with paid remote providers (Hyperbrowser/Steel/Browserbase).

**Verdict for us.** Copy the *patterns*, not the code. The numbered‑DOM + xpath‑candidate ergonomics, the two‑stage loop, the verify‑after‑act idea, and the GIF replay are all worth lifting individually. Don't drag the docker stack along.

### 2.2 magnitude — `reference/magnitude-browser-agent/`

TypeScript monorepo: `magnitude-core` (the agent), `magnitude-extract` (DOM→markdown extractor), `magnitude-mcp` (thin MCP wrapper), `magnitude-test` (`.mag.ts` test runner with worker pool + ANSI term UI), `evals/webvoyager` (94 % score harness).

**Philosophy.** Vision‑first. The same big LLM (Claude Sonnet 4 by default) that plans also outputs raw `(x, y)` integers for clicks. Screenshots are resampled to 1024×768 because Claude is sticky on that resolution; coordinates are mapped back to real viewport via `transformCoordinates()` (`reference/magnitude-browser-agent/packages/magnitude-core/src/web/harness.ts:107-203`). No CSS selectors anywhere in the agent's action space (`reference/magnitude-browser-agent/packages/magnitude-core/src/actions/webActions.ts:8-126`). The agent loop emits N actions per turn and only re‑observes when forced to (`agent/index.ts:305-417`).

**Strongest ideas.** `task:done {evidence: string, "Do NOT predict this evidence"}` (`taskActions.ts:5-15`); per‑action `render(input)` for live narration (`actions/index.ts:13-30`); `PageStabilityAnalyzer.waitForStability` after every action (`stability.ts`); tab‑activity polling that auto‑switches the agent's "active tab" to wherever the user (or a redirect) most recently touched (`tabs.ts:115-253`); Anthropic prompt‑cache cycling on the last 3 messages with a freeze‑mask to keep the prefix byte‑stable (`memory/agentMemory.ts:73-100`, `memory/masking.ts`); iframe‑inlining before extraction (`agent/browserAgent.ts:62-105`); markdown + screenshot used together for `extract` (`baml_src/extract.baml:8-26`); `agent.check(statement)` reusing existing memory (`magnitude-test/src/agent/index.ts:18-67`); LLM "roles" `'act'|'extract'|'query'` so cheaper models handle reads (`ai/multiModelHarness.ts:12-72`).

**Watch‑outs.** Tightly coupled to **BAML** (BoundaryML's typed‑LLM‑call DSL). Every prompt lives in `.baml` files; the `TypeBuilder` step converts zod → JSON Schema → BAML's runtime types. Lifting any prompt verbatim drags BAML in. The `claude-code` provider literally spoofs `"You are Claude Code, Anthropic's official CLI for Claude"` as a system prompt (`baml_src/planner.baml:108-112`) so users can use Claude Pro/Max OAuth instead of API keys — irrelevant to us. The README's "deterministic recipe replay" is vaporware (the only CLI is fully commented out).

**Verdict for us.** Copy the *prompts and patterns*, rewrite without BAML — Anthropic SDK structured outputs cover the same ground. The `agent.check` and `task:done {evidence}` pieces are 30 LOC each.

### 2.3 alumnium — `reference/alumnium/`

A polyglot (Python + TS) library for AI‑driven E2E testing. Wraps Playwright/Selenium/Appium behind a `BaseDriver` abstraction. Public API is four verbs: `do`, `check`, `get`, `find` plus an `area`/`learn`/`quit`. There's an MCP server, an HTTP AI server, and a `NativeClient` that runs all six agents in‑process.

**Philosophy.** Treat the page as an XML accessibility tree. Build it from CDP `Accessibility.getFullAXTree` per frame (`reference/alumnium/packages/typescript/src/drivers/PlaywrightDriver.ts:139-271`), prune it heavily (`ServerChromiumAccessibilityTree.ts:104-238`), assign every interactive element a small simplified `id` (1..N), and feed *that* to the LLM. The PlannerAgent emits **natural‑language steps**, not tool calls (`PlannerAgent.ts:40-50`); the ActorAgent reads `goal + step + a11y XML` and returns tool calls keyed by `id`. Resolve back to a Playwright `Locator` by injecting a `data-alumnium-id` attribute over CDP and querying `[data-alumnium-id='...']`.

**Strongest ideas.** The pruned accessibility XML view (`#pruneRedundantName` strips child text out of parent `name`/`label` attributes — `ServerChromiumAccessibilityTree.ts:183-238`), simplified→raw id map (`BaseServerAccessibilityTree.ts:50-67`), CDP `data-alumnium-id` injection for locator resolution (`PlaywrightDriver.ts:391-409`), the `do/check/get/find` verb split, `ChangesAnalyzerAgent` that runs after every `do()` and produces a 1‑2 sentence "what just happened" diff (`Alumni.ts:201-210`), `ElementsCache` with fuzzy threshold‑95 token‑sort matching for plan reuse (`server/cache/ElementsCache/ElementsCache.ts:23-34`), `learn(goal, actions[])` for in‑memory few‑shot extension (`PlannerAgent.ts:138-147`), behave‑style `cache.save()` on pass / `cache.discard()` on fail.

**Watch‑outs.** LangChain dependency throughout the agent layer; the `runnable.invoke` / `withStructuredOutput` glue is heavy and the file `BaseAgent.ts:226-254` carries explicit comments about cross‑provider shape gymnastics. Multi‑provider prompt fan‑out (`prompts/{actor,planner,retriever}/{openai,anthropic,meta,mistralai,deepseek}/`) — we only need one variant. `data-alumnium-id` attribute is never cleaned up (admitted TODO at `PlaywrightDriver.ts:406-407`). HTTP AI server is unnecessary for an Electron client.

**Verdict for us.** This is the **highest‑value** of the three. Lift the accessibility‑tree pipeline almost verbatim. Skip the LangChain/HTTP/Selenium/Appium scaffolding.

---

## 3. What to steal — prioritized

Each item below has: **source**, **what it is**, **why**, **concrete sketch**, **rough effort**.

### TIER A — high impact, build now

#### A1. Pruned accessibility tree as primary page view

**Source.** `reference/alumnium/packages/typescript/src/server/accessibility/ServerChromiumAccessibilityTree.ts` (the pruner, 256 LOC) + `BaseServerAccessibilityTree.ts` (id map, ~80 LOC) + `Xml.ts` helpers (~80 LOC) + the CDP frame walker in `PlaywrightDriver.getAccessibilityTree` (`PlaywrightDriver.ts:139-271`).

**What.** A new method on `BrowserManager` that returns a small XML doc the LLM can read. Roles like `<button id="14" name="Sign in">`, `<textbox id="22" name="Email" required="true"/>`, `<link id="31" name="Forgot password">`. Whitespace‑only text nodes are dropped, `generic`/`none` roles are flattened, child text is stripped from parent `name`/`label`, attributes like `backendDOMNodeId`/`nodeId`/`expanded` are filtered out.

**Why.** Today our agent has zero structural knowledge of the page until it asks. Even then, `extract { selector }` is a single‑element pull and `evaluate` is freeform JS. Sites with 5k DOM nodes still serialize to 2‑5 KB of pruned a11y XML — well under any model's context budget. This is what makes alumnium's 1‑LLM‑call `find()` work and why their planner can pick correct elements first try.

**Sketch.**

```js
// new file: server/lib/browser/accessibility.js
//
// Build a pruned a11y XML for a Playwright Page via CDP.

import { Element, Text } from 'domhandler';

const SKIPPED_PROPERTIES = new Set([
  'backendDOMNodeId', 'ignored', 'name', 'nodeId', 'raw_id', 'expanded'
]);

export async function buildAccessibilityTree(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Accessibility.enable');
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');

  // Build idMap: simplified id → backendDOMNodeId
  let nextId = 1;
  const idMap = new Map();           // simplifiedId → backendDOMNodeId
  const reverseMap = new Map();       // backendDOMNodeId → simplifiedId

  // Tree of {role, name, properties, children, simplifiedId, backendDOMNodeId}
  const byNodeId = new Map(nodes.map(n => [n.nodeId, n]));
  // ... walk roots, prune StaticText/none/generic, collapse, prune redundant names ...
  // ... return { xml, idMap }
  await cdp.detach();
  return { xml, idMap };
}
```

Add a new `browser_act` action `tree` returning the XML directly, plus an internal `resolveId(simplifiedId, idMap)` used by future verbs.

**Locator resolution.** Copy the alumnium trick verbatim (`PlaywrightDriver.ts:391-409`):

```js
async function locatorForId(page, idMap, simplifiedId) {
  const backendNodeId = idMap.get(simplifiedId);
  if (!backendNodeId) throw new Error(`No element id ${simplifiedId}`);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  const { nodeIds } = await cdp.send('DOM.pushNodesByBackendIdsToFrontend',
                                     { backendNodeIds: [backendNodeId] });
  await cdp.send('DOM.setAttributeValue', {
    nodeId: nodeIds[0],
    name: 'data-occ-id',
    value: String(backendNodeId)
  });
  return page.locator(`css=[data-occ-id='${backendNodeId}']`);
}
```

We ship a small attribute‑cleanup pass on `navigate` to keep stale ids from accumulating (their open TODO).

**Effort.** ~1 day for the tree build + prune, ~half day for the locator injection, ~half day for tests. ~3 KLOC of code total, mostly mechanical port.

#### A2. Batched actions per LLM turn + auto wait‑for‑stability

**Source.** Magnitude's `Agent._act` loop (`reference/magnitude-browser-agent/packages/magnitude-core/src/agent/index.ts:337-412`) and `PageStabilityAnalyzer.waitForStability` (`reference/magnitude-browser-agent/packages/magnitude-core/src/web/stability.ts:1-90`). Their MCP also exposes the pattern explicitly: one `act` tool whose schema is `{ actions: Action[] }` (`reference/magnitude-browser-agent/packages/magnitude-mcp/src/index.ts:97-108, 162-164`).

**What.** Extend `browser_act` to accept either a single action or an array. When given an array, run sequentially and call `waitForStability()` after each, returning a single result (last URL/title + per‑action status array).

**Why.** A typical login flow is `click email → type → click password → type → click submit` — five LLM calls today, one with batching. Magnitude's eval results suggest this is most of the ergonomic win.

**Sketch.**

```js
// browser-tools.js — extend the schema
parameters: Type.Object({
  action: Type.Optional(Type.String()),
  actions: Type.Optional(Type.Array(Type.Object({
    action: Type.String(),
    // ...action-specific params, same union as today
  }))),
  // ...rest same as today
})

// execute()
const list = Array.isArray(params.actions) ? params.actions : [{ action, ...params }];
const results = [];
for (const step of list) {
  results.push(await dispatch(step));
  await manager.waitForStability(chatSessionId);  // new method
}
return shapeBatch(results);
```

```js
// browser-manager.js — new method, derived from magnitude's PageStabilityAnalyzer
async waitForStability(chatSessionId, { timeoutMs = 5000, networkIdleMs = 500 } = {}) {
  return this.#withLock(chatSessionId, async (record) => {
    const tab = record.tabs[record.activeTabIndex];
    await Promise.race([
      Promise.all([
        tab.page.waitForLoadState('domcontentloaded'),
        tab.page.waitForLoadState('networkidle', { timeout: networkIdleMs })
          .catch(() => {})  // soft-fail; networkidle is best-effort on streaming sites
      ]),
      new Promise((r) => setTimeout(r, timeoutMs))
    ]);
  });
}
```

We deliberately skip the visual‑pixel‑diff stability check from magnitude — they disable it by default for cost reasons (`harness.ts:44`).

**Effort.** ~half day code, ~half day testing the schema change against existing skill examples.

#### A3. High‑level verbs `act` / `extract` / `check` / `find`

**Source.** Alumnium's `Alumni.do/check/get/find` (`reference/alumnium/packages/typescript/src/client/Alumni.ts:149-264`); Magnitude's `Agent.act/extract`, `TestCaseAgent.check` (`reference/magnitude-browser-agent/packages/magnitude-test/src/agent/index.ts:18-67`).

**What.** Four new actions on `browser_act`:

| Action | Args | Returns | Internal behaviour |
|---|---|---|---|
| `act` | `{ goal: string, data?: object }` | `{ explanation, steps[] }` | Plan → execute steps via tree+id pipeline → verify |
| `extract` (replace existing) | `{ instructions: string, schema: zod-like }` | typed value | iframe‑inline + a11y tree + screenshot → LLM → zod validate |
| `check` | `{ statement: string }` | `{ passed: boolean, reasoning: string }` | Use latest screenshot + memory → LLM with `{passed, reasoning}` schema |
| `find` | `{ description: string }` | `{ id: number, role: string, name: string }` | Single LLM call over a11y tree, returns simplified id |

The existing primitives (`click`/`type`/etc.) stay — `act` is a power‑up, not a replacement.

**Why.** Right now the agent has to know to: screenshot, parse the screenshot, decide which selector, type it, retry on failure. With `act("Fill out the contact form with name X and email Y")` the agent says it once and we do all that internally — using A1's a11y tree, A2's batching, and a fresh planner→actor mini‑loop.

**Sketch.** `act` is the heaviest. Two‑agent shape from alumnium:

```js
// server/lib/browser/agent-verbs.js

import { buildAccessibilityTree, locatorForId } from './accessibility.js';

export async function actVerb(manager, chatSessionId, { goal, data, llm }) {
  const { xml: tree0 } = await buildAccessibilityTree(/* page */);
  const plan = await llm.plan({          // single LLM call, structured output
    system: PLANNER_SYSTEM_PROMPT,
    user: `Goal: ${goal}\n\nAccessibility tree:\n\`\`\`xml\n${tree0}\n\`\`\``,
    schema: { explanation: 'string', steps: 'string[]' }
  });

  for (let i = 0; i < plan.steps.length; i++) {
    const { xml, idMap } = i === 0 && plan.steps.length === 1
      ? { xml: tree0, idMap: tree0idMap }
      : await buildAccessibilityTree(/* page */);   // refresh between steps
    const { actions } = await llm.act({
      system: ACTOR_SYSTEM_PROMPT,
      user: `Goal: ${goal}\nStep: ${plan.steps[i]}\n\nTree:\n\`\`\`xml\n${xml}\n\`\`\``,
      tools: ACTOR_TOOLS  // click(id), type(id, text), pressKey(key), etc.
    });
    for (const a of actions) {
      const locator = await locatorForId(page, idMap, a.id);
      await dispatch(locator, a);
    }
  }

  return plan;
}
```

`PLANNER_SYSTEM_PROMPT` and `ACTOR_SYSTEM_PROMPT` are direct ports of `reference/alumnium/packages/typescript/src/server/agents/prompts/{planner,actor}/openai/system.md`.

`check` is much smaller (Magnitude's, verbatim concept):

```js
export async function checkVerb(manager, chatSessionId, { statement, llm }) {
  const screenshot = await manager.screenshot(chatSessionId, { type: 'jpeg' });
  const result = await llm.query({
    system: 'Given the actions of an LLM agent and a screenshot, evaluate whether the check passes.',
    user: `Check: ${statement}`,
    image: screenshot.base64,
    schema: { reasoning: 'string', passed: 'boolean' }
  });
  return result;
}
```

**Effort.** `act` is ~3 days (planner+actor prompts, tool plumbing, error handling, tests across 3‑4 real sites). `check`/`find`/`extract` ~1 day each.

### TIER B — medium impact, build next

#### B1. `task:done {evidence: string, "Do NOT predict this evidence"}`

**Source.** `reference/magnitude-browser-agent/packages/magnitude-core/src/actions/taskActions.ts:5-15`.

**What.** A 5‑line addition to the agent loop's exit condition. Don't let the agent declare a task done without quoting observed text/visual evidence.

**Why.** It's the cheapest hallucination guard in agent‑land. The schema description literally tells the model not to predict — and Anthropic's structured‑output validation enforces a non‑empty string.

**Sketch.** When we ship `act` (A3), include this in the actor's tool schema:

```js
// in agent-verbs.js
const ACTOR_TOOLS = [
  // ...click, type, etc.
  {
    name: 'task:done',
    description: 'Once you have seen sufficient evidence the task is complete, mark it done.',
    parameters: {
      type: 'object',
      required: ['evidence'],
      properties: {
        evidence: {
          type: 'string',
          description: 'Specific observed evidence that verifies the task is complete. Do NOT predict this evidence — quote what you actually saw.'
        }
      }
    }
  },
  {
    name: 'task:fail',
    description: 'Use only if the task was attempted but does not seem possible.',
    parameters: { type: 'object', properties: {} }
  }
];
```

**Effort.** Trivial; built into A3.

#### B2. Per‑action `render(input) → string` for the dock narrator

**Source.** `reference/magnitude-browser-agent/packages/magnitude-core/src/actions/webActions.ts:8-126` (every action defines `render`).

**What.** Each action knows how to render itself as a one‑line narration: `⊙ click (123, 456)`, `⌨︎ type "foo"`, `⛓︎ navigate to https://...`, `↕ scroll (-400px)`, `✓ done`.

**Why.** The dock currently shows free‑text status from the tool result. A render function gives us a consistent, copy‑pasteable activity log line for every action. Costs nothing, looks much more polished, and gives users post‑hoc traceability.

**Sketch.** In `browser-tools.js`:

```js
const RENDER = {
  navigate: ({ url }) => `⛓︎ navigate to ${url}`,
  click:    ({ selector, x, y }) => selector ? `⊙ click ${selector}` : `⊙ click (${x}, ${y})`,
  type:     ({ selector, text }) => `⌨︎ type ${JSON.stringify(text)}${selector ? ` into ${selector}` : ''}`,
  press:    ({ key }) => `⌨︎ press ${key}`,
  scroll:   ({ deltaY = 0 }) => `↕ scroll ${deltaY > 0 ? `${deltaY}px down` : `${-deltaY}px up`}`,
  screenshot: () => `📷 screenshot`,
  extract:  ({ selector, kind }) => `📑 extract ${kind} from ${selector || 'body'}`,
  wait:     ({ selector, state }) => `⏳ wait for ${selector} (${state || 'visible'})`,
  evaluate: ({ expression }) => `λ evaluate ${expression.slice(0, 60)}${expression.length > 60 ? '…' : ''}`,
  'tab.new': ({ url }) => `⊞ new tab${url ? ` → ${url}` : ''}`,
  'tab.switch': ({ index }) => `⧉ switch to tab ${index}`,
  'tab.close':  ({ index }) => `✕ close tab ${index}`,
};

// emit on every action — picked up by the dock via the existing 'updated' event
this.emit('action', {
  chatSessionId: record.chatSessionId,
  line: (RENDER[action] || (() => action))(params),
  ts: Date.now()
});
```

The renderer's `browser-panel.js` adds a small scrolling activity log under the live frame.

**Effort.** ~half day including the dock UI.

#### B3. `agent.check(statement)` for visual assertions

**Source.** `reference/magnitude-browser-agent/packages/magnitude-test/src/agent/index.ts:18-67`. Already covered as part of A3, called out separately because it deserves a dedicated path even when `act` isn't used.

**Why.** Independently useful. Users who don't want full agent autonomy still want "did the form submit successfully?" After A3 it's free.

#### B4. Tab‑activity tracking + auto‑switch

**Source.** `reference/magnitude-browser-agent/packages/magnitude-core/src/web/tabs.ts:115-253`.

**What.** A 200‑ms poll injected as a `<script>` into every page that tracks the most recent `mousedown`/`keydown`/`scroll`/`visibilitychange` event. The active "agent tab" auto‑switches to whichever page had the most recent activity (including redirects that open in a new tab).

**Why.** When a click opens a new tab (`target=_blank`, OAuth flows, payment popups), today the agent keeps acting on the original tab. Magnitude solves this in a generic, low‑cost way.

**Sketch.** Add to `wireContext` in `browser-manager.js`:

```js
async #attachTabActivityTracker(record) {
  await record.context.addInitScript(() => {
    window.__occLastActivity = Date.now();
    for (const ev of ['mousedown', 'keydown', 'scroll', 'visibilitychange']) {
      window.addEventListener(ev, () => { window.__occLastActivity = Date.now(); }, { capture: true, passive: true });
    }
  });

  // poll loop
  const tick = setInterval(async () => {
    if (record.destroyed) return clearInterval(tick);
    let bestIdx = record.activeTabIndex;
    let bestTs = 0;
    for (let i = 0; i < record.tabs.length; i++) {
      try {
        const ts = await record.tabs[i].page.evaluate(() => window.__occLastActivity || 0);
        if (ts > bestTs) { bestTs = ts; bestIdx = i; }
      } catch { /* page closed */ }
    }
    if (bestIdx !== record.activeTabIndex) {
      await this.#switchActiveTab(record, bestIdx);
    }
  }, 200);
}
```

We'd want to gate this behind a setting — agents that legitimately drive multiple tabs in parallel would be confused by auto‑switch. Default on, off via the settings panel.

**Effort.** ~1 day including the off switch.

#### B5. Iframe‑inlining before extraction

**Source.** `reference/magnitude-browser-agent/packages/magnitude-core/src/agent/browserAgent.ts:62-105`.

**What.** Before `extract` builds its DOM payload, walk every `<iframe>`, fetch `frame.content()`, parse it, and replace the iframe with a `<div data-was-iframe>` containing the inlined body (preserving stylesheets where possible).

**Why.** Embedded YouTube/Stripe/forms are invisible to a top‑level DOM dump. This solves it without per‑site hacks.

**Effort.** ~1 day. Self‑contained.

### TIER C — nice to have, do later

#### C1. Per‑run/per‑session LLM call hard caps + cost tracker

**Source.** `reference/browserable/tasks/agents/jarvis.js:57-190` (constants `LLM_CALL_LIMIT_PER_NODE=50`, `_RUN=1000`, `_FLOW_PER_DAY=1000`; enforcement at `checkLLMCallLimits`).

**What.** Per‑chat counters: actions, LLM calls, tokens, dollar cost. Hard cap configurable in settings. When exceeded, agent stops with an explicit error.

**Why.** Open Claude Cowork users run agents on their own keys. A runaway loop that screenshots a streaming page 200 times in 30 seconds will burn $$. Browserable's cap is unfussy and works.

**Effort.** ~half day. The hard part is wiring an LLM‑call counter into our pi‑driver loop.

#### C2. Variable substitution `<|VAR|>` for secrets

**Source.** `reference/browserable/tasks/agents/browserable.js:5247-5254` (`fillInVariables`).

**What.** When the agent's `type` action contains `<|GMAIL_PASSWORD|>`, the substitution happens at the *manager* layer, not in the LLM context. The LLM never sees the secret.

**Why.** Today, "log in to Gmail" requires the user to either type their password into the dock themselves or to embed it in the prompt. With this, the user sets `secrets.gmail_password = '...'` once in a settings vault; the agent says `type "<|gmail_password|>"`; the manager substitutes before keystrokes hit the page.

**Effort.** ~1 day. Pair with a settings UI for vault entries. Subtle privacy considerations — lock down the settings panel so only the user (not the LLM) can write to the vault.

#### C3. GIF / Playwright‑trace replay artifacts

**Sources.** Browserable: `logic/logs.js:73-100+` builds GIFs from logged screenshot URLs via `gifencoder` + `canvas`. Alumnium: writes Playwright tracing zip on `stop` (`McpState.ts:93-123`) and per‑step PNGs (`McpArtifactsStore.saveScreenshot`, `McpArtifactsStore.ts:29-64`).

**What.** Every agent run produces an artifact bundle: `recording.zip` (Playwright trace), `summary.gif`, `01-click-login-button.png`, ..., `cost.json`.

**Why.** Trust + debuggability. After the agent does something the user didn't expect, they want to scrub through what happened. Right now we only have whatever ended up in the chat transcript.

**Effort.** ~1‑2 days. Playwright tracing is a one‑liner (`context.tracing.start({...})`); GIF building from kept screenshots is ~50 LOC with `gif-encoder-2`.

#### C4. `learn(goal, actions[])` for in‑memory few‑shot extension

**Source.** `reference/alumnium/packages/typescript/src/server/agents/PlannerAgent.ts:138-147`.

**What.** A user‑exposed method that injects extra few‑shot examples into the planner's system prompt for the rest of the chat. e.g. user teaches "to delete an item in our internal CRM, click the row, then the dot‑dot‑dot, then 'archive', then confirm".

**Why.** Per‑project domain knowledge is the long tail of why agents fail on internal apps. Few‑shot is the cheapest fix.

**Effort.** ~half day after A3 lands.

#### C5. Spatial ASCII canvas for cheap text extraction

**Source.** `reference/browserable/tasks/agents/browserable.js:78-196` (`formatText`, `createTextBoundingBoxes`).

**What.** A text‑only renderer that uses live page bounding boxes to lay text on an ASCII grid (1 char ≈ 5 px) and bolds anything with `medianHeight > 25 px`.

**Why.** Cheaper than vision for pure text extraction. Captures spatial relationships (which row a number is in, etc.) better than markdown.

**Effort.** ~2 days. This is the cleverest single piece of code in the three repos and it's a self‑contained ~120 LOC port.

### TIER D — explicitly skip

| Skip | Why |
|---|---|
| Browserable's docker‑compose stack (Postgres, Redis, MongoDB, MinIO, Supabase) | We're an Electron app. Local SQLite + filesystem is the right model. |
| Browserable's `actHelperWithVision` and the dead `actHelper` | Two abandoned versions of the inner loop in the same 7295‑line file. The active path is `simpleActionHelper`; that's what we'd take patterns from. |
| Browserable's vector RAG | The retrieval call is commented out (`logic/vectors.js:102-110`). It returns nothing. |
| Magnitude's BAML | Vendoring a typed‑prompt DSL just to get zod→runtime‑schema piping is overkill. Anthropic SDK structured outputs cover the same ground in 1/10th the code. |
| Magnitude's `magnitude-test` worker pool + ANSI term UI | ~3 KLOC of orchestration we don't need; we have our own UI. Keep `agent.check` only. |
| Magnitude's `claude-code` OAuth spoof | Magnitude does this so users can use Claude Pro/Max instead of API keys. We're already running inside Claude Code; auth is solved upstream. |
| Alumnium's HTTP AI server (`serverApp.ts`) | `NativeClient` covers it. Don't ship an extra service. |
| Alumnium's Selenium / Appium drivers | Playwright‑only. |
| Alumnium's LangChain dependency | Heavy, opinionated, breaks across providers (cf. `BaseAgent.ts:226-254`). Anthropic SDK + zod is enough. |
| Alumnium's multi‑provider prompt fan‑out | We're Anthropic‑first. Pick one prompt variant and inline. |
| All three repos' CSS‑selector‑based primary action paths | We already have those (Playwright CSS engine + `:has-text`). The references are *adding* tree/coordinate paths because they don't have a stable selector engine. We're combining all three. |

---

## 4. Proposed phased roadmap

### Phase 1 — "DOM‑aware agent" (≈ 1 week)

- A1: a11y tree pipeline with `data-occ-id` locator injection.
- A2: batched actions + `waitForStability`.
- New `browser_act` action `tree`.
- Skill update: document the tree action and the new batching syntax.
- Tests: a11y tree on a saved fixtures page (Gmail‑style sign‑in, a SPA with dialogs, an iframe‑heavy page); batching across login/form‑fill flows.

After this phase, our agent stops being DOM‑blind.

### Phase 2 — "verb‑level agent" (≈ 1 week)

- A3: `act`/`extract`/`check`/`find`.
- B1: `task:done {evidence}` baked into the actor.
- B2: per‑action `render` lines surfaced in the dock.
- B3: `check` exposed independently.
- Skill update: the four new verbs, prompt patterns, when to use them vs. primitives.
- Tests: WebVoyager‑style task suite (five real sites, five tasks each).

After this phase, the agent can do `act("buy a 6mm yoga mat under $50 on Amazon")` end‑to‑end.

### Phase 3 — "polish and trust" (≈ 1 week)

- B4: tab auto‑switch.
- B5: iframe‑inline extract.
- C1: LLM call caps + cost meter.
- C3: per‑run artifact bundle (Playwright trace zip + summary GIF + screenshot PNGs).
- Settings UI for caps and the artifact directory.

After this phase, agents are observable, capped, and replayable.

### Phase 4 — "learning and secrets" (≈ 3 days)

- C2: variable substitution `<|VAR|>` + secrets vault.
- C4: `learn(goal, actions[])` chat‑scoped few‑shot.
- C5: optional ASCII‑canvas text extractor for the cheap path.

---

## 5. Where each repo plugs into the roadmap

| Phase | browserable | magnitude | alumnium |
|---|---|---|---|
| 1 — DOM aware | (xpath candidates pattern) | `waitForStability` (`stability.ts`) | **a11y tree + `data-alumnium-id`** (the foundation) |
| 2 — verbs | (planner→runner→verifier shape) | `act`/`check`/`extract`, `task:done {evidence}`, `render()` | `do`/`check`/`get`/`find` API, planner+actor prompts, `ChangesAnalyzerAgent` |
| 3 — polish | LLM call caps, GIF replay, multi‑model fallback | tab auto‑switch, iframe inline | per‑step PNG artifacts, Playwright trace |
| 4 — learning | variable substitution `<\|VAR\|>` | (prompt cache cycling — bonus) | `learn()` few‑shot, `ElementsCache` fuzzy match (skip the cache for now) |

---

## 6. Risk register

- **A11y tree quality varies.** Sites that build their own focusable `<div>`s with no ARIA are essentially invisible to the tree. Our fallback should be the existing CSS selector engine — `act`/`find` should retry with a screenshot+coordinate path when the tree returns no good candidates. Magnitude's pure‑pixel approach exists for exactly this reason.
- **Stale `data-occ-id` attributes.** Alumnium's open TODO. Mitigation: clear the attribute via `DOM.removeAttribute` after a click resolves successfully, and a sweep on every `navigate`.
- **Batched actions can fail mid‑sequence.** Decide: bail on first error vs. continue past errors. Default bail; expose `{ continueOnError: true }` per‑batch.
- **`act` is expensive when it could have been a single `click`.** Document the trade‑off in SKILL.md so the agent picks primitives when it already knows the selector and only reaches for `act` when the page is unfamiliar.
- **`check` reuses memory; long sessions inflate context.** Cap memory at last N observations (alumnium does this too).
- **License obligations.** All three are MIT/Apache 2.0. Update `ATTRIBUTIONS.md` whenever we vendor a >50 LOC chunk; quote the relevant source files. The current `ATTRIBUTIONS.md` already has entries for prior third‑party code — append at bottom.

---

## 7. What we should NOT change

Our profile‑mirroring + persistent‑context model is materially better than all three references. Don't be tempted by their "fresh sandbox per session" approach — it loses the ability to act as the user. Likewise our live JPEG dock with input forwarding has no equivalent in the references; keep it as the centerpiece.

The single‑tool‑with‑action‑enum design (`browser_act` + the markdown skill) is also the right choice. Magnitude's MCP exposes 3 tools (`open_browser`/`act`/`screenshot`) but their `act` takes a discriminated‑union `Action[]`; alumnium's MCP is 7 tools but each maps to one `Alumni` verb. Both end up at the same place we are. Don't fan out.

---

## 8. Files to read when starting Phase 1

- `reference/alumnium/packages/typescript/src/drivers/PlaywrightDriver.ts:139-271` — CDP frame walker.
- `reference/alumnium/packages/typescript/src/server/accessibility/ServerChromiumAccessibilityTree.ts` (entire file) — pruner.
- `reference/alumnium/packages/typescript/src/server/accessibility/BaseServerAccessibilityTree.ts` — id map.
- `reference/alumnium/packages/typescript/src/Xml.ts` — XML helpers (small).
- `reference/alumnium/packages/typescript/src/drivers/PlaywrightDriver.ts:391-409` — `data-alumnium-id` injection.
- `reference/magnitude-browser-agent/packages/magnitude-core/src/web/stability.ts` — wait‑for‑stability.
- `reference/magnitude-browser-agent/packages/magnitude-core/src/agent/index.ts:240-417` — batched action loop.

These eight files are the load‑bearing pieces; everything else in this report orbits around them.
