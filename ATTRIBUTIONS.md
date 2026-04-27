# Third-party attributions

This file lists every direct third-party dependency added by the presentation
and document editors and their license. All deps are MIT-licensed; full license
text is available from each project's repository.

## Runtime dependencies

### `jszip` (MIT)
- npm: https://www.npmjs.com/package/jszip
- Repo: https://github.com/Stuk/jszip
- Used by: `server/lib/pptx/zip-fs.js` and `server/lib/docx/zip-fs.js` to
  read/write the OOXML zip envelope for `.pptx` and `.docx` respectively.

### `@xmldom/xmldom` (MIT)
- npm: https://www.npmjs.com/package/@xmldom/xmldom
- Repo: https://github.com/xmldom/xmldom
- Used by: `server/lib/pptx/xml-utils.js` (shared by `server/lib/docx/`) to
  parse XML parts we mutate.

## Bundled assets

### Browser brand SVGs (svgl.app — MIT)
- Source:
  - https://svgl.app/library/chrome.svg
  - https://svgl.app/library/edge.svg
  - https://svgl.app/library/chromium.svg
  - https://svgl.app/library/brave.svg
  - https://svgl.app/library/opera.svg
  - https://svgl.app/library/vivaldi.svg
  - https://svgl.app/library/arc.svg
- Repo: https://github.com/pheralb/svgl (MIT)
- Bundled at: `renderer/assets/browsers/{chrome,edge,chromium,brave,opera,vivaldi,arc}.svg`
- Used by: `renderer/features/settings/browser-settings.js` (Browser
  settings tab) to render brand marks on the browser-selection cards
  for every Chromium-family browser the app can launch — Chrome, Edge,
  Brave, Opera, Vivaldi, Arc, and Cowork's bundled Chromium.
- The SVGs themselves are the trademarks of their respective owners
  (Google LLC for Chrome, Microsoft Corp. for Edge, The Chromium
  Authors for Chromium, Brave Software Inc. for Brave, Opera Norway AS
  for Opera, Vivaldi Technologies for Vivaldi, The Browser Company of
  New York for Arc). svgl.app distributes their faithful vector
  reproductions under MIT; we use them only to identify the browser
  the user has installed, in line with nominative-fair-use practice.

## Build-time dependencies (devDependencies)

### `pptxgenjs` (MIT)
- npm: https://www.npmjs.com/package/pptxgenjs
- Repo: https://github.com/gitbrent/PptxGenJS
- Used by: `scripts/build-blank-template.mjs` and `scripts/build-deck-fixtures.mjs`
  to generate the seed `blank-template.pptx` (committed under `server/lib/pptx/`)
  and the test fixtures (committed under `server/tests/fixtures/decks/`).
- **NOT shipped at runtime.** The renderer never imports it; the runtime
  server never imports it. It exists only as a code-generation tool.

## Browser-agent design lifts

The browser-agent module (`server/lib/browser/`, `.claude/skills/browser/`)
borrows architectural ideas from three open-source browser-automation projects.
None of their source files are vendored, copied, or shipped — every file in
`server/lib/browser/` was written from scratch for this project. The lifts are
**design-level**, not code-level:

### `alumnium-hq/alumnium` (MIT)
- Repo: https://github.com/alumnium-hq/alumnium
- Lifted designs:
  - **Pruned accessibility-tree representation** with simplified integer ids — see
    `ServerChromiumAccessibilityTree.ts` in their tree. We re-implemented the
    drop / hoist / flatten / redundant-name-strip pipeline in
    `server/lib/browser/accessibility.js`.
  - **`data-occ-id` locator-resolution trick** (renamed from their
    `data-alumnium-id`) — inject the attribute via CDP `DOM.setAttributeValue`,
    then resolve to a Playwright `Locator` via `page.locator('[data-occ-id="…"]')`.
    See `accessibility.js` `locatorForId` and the navigate-time cleanup sweep
    `cleanupAccessibilityIds` (closes their open TODO).
  - **`do/check/get/find` verb shape** — exposed as `act/check/extract_verb/find`
    in `server/lib/browser/agent-verbs.js`.
  - **Planner→actor agent split** with NL steps from the planner and id-keyed
    tool calls from the actor — same shape as their `PlannerAgent` + `ActorAgent`.

### `magnitudedev/browser-agent` (Apache 2.0)
- Repo: https://github.com/magnitudedev/browser-agent
- Lifted designs:
  - **Batched actions per LLM turn + auto-wait-for-stability** — see their
    `Agent._act` loop and `PageStabilityAnalyzer`. Our equivalents are
    `BrowserManager.runActions` and `BrowserManager.waitForStability`.
  - **`task:done {evidence: string, "Do NOT predict this evidence"}`** schema
    pattern — used verbatim in the actor's tool union (`agent-verbs.js`,
    `task_done` action).
  - **Per-action `render(input)` for live narration** — every action now has a
    one-line summary line for the dock activity log
    (`browser-tools.js` `RENDER` table, `agent-verbs.js` `renderActorAction`).
  - **`agent.check(statement)` visual assertion** — implemented as the
    `check` verb.
  - **Tab-activity tracking with auto-switch** (their `tabs.ts`) — implemented
    as `BrowserManager.#installTabActivityTracker` (200ms poll, listens for
    mousedown/keydown/scroll/visibilitychange/click/input).
  - **Iframe-inlining for `extract`** (their `getFullPageContent`) —
    implemented as `getFullPageContent` in `browser-manager.js`.

### `browserable/browserable` (MIT)
- Repo: https://github.com/browserable/browserable
- Lifted designs:
  - **Numbered-index DOM stringification with a `selectorMap` keyed by id** —
    inspired our id-map design (the actual a11y-tree path comes from alumnium;
    browserable's pattern reinforced the "small int → element" abstraction).
  - **Per-element xpath candidate fallback** — informed our decision to use
    `data-occ-id` (one stable resolver) instead of multiple speculative xpaths.
    No code copied.

These lifts are documented in `docs/research/browser-agent-references.md`,
which records the file:line citations used during design.

## License-clean reimplementation

The presentation and document editors' *workflow* (unzip → mutate XML → zip) was
inspired by public materials about OOXML editing. The Anthropic skills repository at
`anthropics/skills/skills/pptx` ships under a custom proprietary license that
specifically excludes the `pptx`, `pdf`, `docx`, and `xlsx` skills from the
Apache-2.0 grant. **No file from that directory is vendored, copied, or
referenced at build time.** Every file under `server/lib/pptx/`,
`server/lib/docx/`, `renderer/features/ppt-editor/`, and
`renderer/features/doc-editor/` was written from scratch for this project and
is governed by this repository's ISC license.

The document editor's blank `.docx` template is generated at runtime by
`server/lib/docx/blank-template.js` via `jszip` — no binary template is
committed to the repo and no third-party docx generator is shipped at runtime.

If you redistribute this project, the obligations under MIT (preserve copyright
+ license notice) carry through for the deps above. ISC for everything else.
