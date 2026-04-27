<p align="center">
  <h1 align="center">Open Claude Cowork</h1>
</p>

<p align="center">
  <a href="https://platform.composio.dev?utm_source=Github&utm_medium=Banner&utm_content=open-claude-cowork">
    <img src="assets/open_claude_cowork_banner.png" width="800">
  </a>
</p>

<p align="center">
  <a href="https://platform.composio.dev?utm_source=github&utm_medium=gif&utm_campaign=2101&utm_content=open-claude-cowork">
    <img src="open-claude-cowork.gif" alt="Secure Clawdbot Demo" width="800">
  </a>
</p>

<p align="center">
  <a href="https://docs.composio.dev/tool-router/overview">
    <img src="https://img.shields.io/badge/Composio-Tool%20Router-orange" alt="Composio">
  </a>
  <a href="https://platform.claude.com/docs/en/agent-sdk/overview">
    <img src="https://img.shields.io/badge/Claude-Agent%20SDK-blue" alt="Claude Agent SDK">
  </a>
  <a href="https://github.com/anthropics/claude-code">
    <img src="https://img.shields.io/badge/Powered%20by-Claude%20Code-purple" alt="Claude Code">
  </a>
  <a href="https://twitter.com/composio">
    <img src="https://img.shields.io/twitter/follow/composio?style=social" alt="Twitter">
  </a>
</p>

<p align="center">
  An open-source desktop chat application powered by Claude Agent SDK and Composio Tool Router. Automate your work end-to-end across desktop and all your work apps in one place.
  <br><br>
  <a href="https://platform.composio.dev?utm_source=github&utm_medium=description&utm_campaign=2101&utm_content=open-claude-cowork">
    <b>Get your free API key to get started →</b>
  </a>
</p>

<p align="center">
  <i>Pst. hey, you, join our stargazers :)</i>
  <br>
  <a href="https://github.com/ComposioHQ/open-claude-cowork">
    <img src="https://img.shields.io/github/stars/ComposioHQ/open-claude-cowork.svg?style=social&label=Star&maxAge=2592000" alt="GitHub stars">
  </a>
</p>

---

## What's Inside

This repo includes two powerful AI tools:

| | **Open Claude Cowork** | 🦑 **Secure Clawdbot** |
|---|---|---|
| **What** | Full-featured desktop chat interface for code, research, writing & presentations | Personal AI assistant on messaging |
| **Where** | macOS, Windows, Linux | WhatsApp, Telegram, Signal, iMessage |
| **Best for** | Work automation, multi-chat sessions, mode-aware project workflows | On-the-go AI access, reminders, memory |

Both include **500+ app integrations** via Composio (Gmail, Slack, GitHub, Google Drive, and more).

---

## Quick Start

### Open Claude Cowork

```bash
git clone https://github.com/ComposioHQ/open-claude-cowork.git
cd open-claude-cowork
npm install
cd server && npm install && cd ..
```

Then run in two terminals:
```bash
# Terminal 1
cd server && npm start

# Terminal 2
npm start
```

### 🦑 Secure Clawdbot

```bash
cd clawd
npm install
node cli.js
```

Select "Terminal chat" to test, or "Start gateway" to connect WhatsApp/Telegram/Signal/iMessage.

See [Secure Clawdbot Documentation](./clawd/README.md) for full setup.

---

## Features

### Open Claude Cowork
- **Multi-Provider Support** - Claude Agent SDK or Opencode for different models
- **Persistent Sessions** - Context maintained across messages
- **Real-time Streaming** - Token-by-token response display
- **Tool Visualization** - See tool inputs/outputs in the sidebar
- **Skills Support** - Extend Claude with custom capabilities
- **Auto-titled chats** - Haiku-tier model names every chat from its first exchange (toggle in Settings → Assistance)
- **Fork conversations** - Branch a new chat from any user or assistant message, preserving history
- **Edit & regenerate** - Click any user message, rewrite it, and the chat forks with the answer regenerated from that point
- **Artifacts pane** - When Claude emits `html` / `svg` / `mermaid` code, a side pane renders a live preview with Preview / Code tabs
- **Chat minimap** - Right-edge mini-scrollbar shows every message at a glance; click any tick to jump; thinking and tool calls are visually marked
- **Richer thinking blocks** - Collapsible reasoning with word count and rendered markdown inside
- **⌘K command palette** - Fuzzy-search every action: switch chats, fork, export, theme, artifacts, more
- **Keyboard-first** - `⌘/`  opens a live shortcut cheatsheet; all actions have bindings
- **Suggested follow-ups** - Auto-generated chips offer the next three prompts, one click away (toggle in Settings → Assistance)
- **Markdown export** - Save or copy the full transcript as clean Markdown
- **Modern UI** - Clean, themed interface with a noise-on-paper accent

### Consumer mode (default build)

The shipped build hides every coding-related surface so non-developers see a clean chat / research / writing / presentation app. Hidden:

- Git toolbar, commit / branch / push modals, branch picker, breadcrumb pills
- Workspace board (kanban / changes / logs / preview / processes)
- Embedded terminal tabs and the entire xterm.js stack
- Conversation minimap, dev / setup scripts
- "Code" project type chip in the create / edit modal
- Coding starter prompts on the welcome screen (replaced with research / writing / presentation starters)
- `/init`, `/review`, `/security-review` typeahead commands

Consumer mode is a **build-time** flag in [`vite.config.js`](vite.config.js):

```bash
npm run build                          # default — consumer build, ~434 kB JS
VITE_CONSUMER_MODE=false npm run build # full developer build, ~804 kB JS
VITE_CONSUMER_MODE=false npm run dev   # dev server with the developer UI
```

When the flag is on, three things happen:

1. The `__CONSUMER_MODE__` global is inlined as `true`. Code paths guarded by `if (!__CONSUMER_MODE__)` constant-fold away.
2. `git-actions.js`, `workspace-review.js`, and `terminal-panel.js` are swapped for one-line stubs by the `cowork-consumer-mode` plugin in `vite.config.js`. Their transitive deps (xterm, kanban, diff view, git poller) never reach Rollup's module graph.
3. A guard in the same plugin hard-fails the build if anything still imports `@xterm/*` directly — preventing accidental re-introduction.

Architecture detail and migration semantics for legacy `projectTypes: ['code']` workspaces (auto-remapped to `research` for accent / welcome copy / starters): [`renderer/lib/consumer-mode.js`](renderer/lib/consumer-mode.js).

### Schedules (scheduled prompts)

Click **Schedules** in the sidebar (next to *Profiles*) to take over the chat area with a full-width Schedules panel. A schedule runs a fixed prompt unattended — every X, weekly, or once at a specific date/time — against a chosen workspace + agent profile + model.

- **Three schedule kinds** — `Repeat every X` (interval), `Weekly` (day-of-week chips + time-of-day picker, e.g. *Mon–Fri at 09:00*), and `Once` at a specific datetime.
- **End conditions** — `Never · Until date · After N runs`. Capped automations self-disable once they've fired enough times or once the cutoff date passes.
- **Live "Next 5 runs" preview** — the editor shows the next five projected fires as you edit, plus an estimated cost-per-run and per-month based on the chosen model (Opus / Sonnet / Haiku / generic price tables).
- **Headline summary** — a natural-language sentence above the form reads back the schedule (*"Weekdays at 9:00 AM, in `web-app`, using `Reviewer`."*) so you understand what you're scheduling before you scroll the rest of the form.
- **List + Calendar views** — table sorted by next-run with `Run · Pause · Duplicate · Delete` row actions, or a month grid where each automation gets a deterministic colour. Past fires render dashed with a ✓ check; errors render red. Click any pill to jump to its row.
- **Today agenda strip** — answers the question *"what's running today?"* without opening the calendar.
- **Filter + search** — by name/prompt text, plus *All / Enabled / Paused / Errors* status chips.
- **Run now → opens the resulting session** — clicking *Run* on a row fires the automation, closes the panel, and drops you straight into the running agent.
- **Click the error badge** on a row to open the session that errored and read the actual output.
- **Inline validation** — required fields surface field-level errors instead of toasts; the first-invalid input gets focus on submit.
- **Keyboard-first** — `⌘N` new, `⌘D` duplicate the row you're editing, `⌘↵` save, `Esc` close, `J/K` walk rows.
- **Catalogued + persistent** — schedules live in `~/.cowork/cowork-catalog.json` next to projects/profiles. The scheduler runs server-side on a 60-second tick; restart-safe (rolls forward instead of backfilling).

### Workspace workflow (developer build only)
- **Token-usage gauge** - Four-stage (cool → normal → warn → hot) context-window meter in the composer. Hover for advice, click to compact.
- **`@`-file typeahead** - Fuzzy-match any file in the current workspace while composing (`@src/` → picks). Cached per-workspace, skips `node_modules`, `dist`, `.git`.
- **`/`-command typeahead** - Same popup surfaces `/compact`, `/review`, `/security-review`, `/init`, `/remote`, `/local`, plus every discovered skill.
- **Inline diff review** - Hover any line in the Changes tab, leave a comment; click **Send review** and the batched comments drop into the composer as a structured block.
- **Side-by-side / unified diff** - Toggle per session; `Wrap`, `Ignore WS`, `Expand all`, `Collapse all`. Preferences persist in localStorage.
- **Workspace notes** - Per-workspace rich-text scratchpad with debounced auto-save.
- **Git worktrees (default for repos)** - Creating a project on a git repo automatically runs `git worktree add -b cowork/<slug>` under `~/.cowork/worktrees/<id>/` so parallel task attempts never touch your main checkout. Plain folders fall through as direct workspaces. Worktree branches are pruned when you remove the project.
- **AI-drafted PR descriptions** - **Create PR…** dialog offers **Draft with AI** — a cheap-model call turns the diff + stat into `TITLE:` + `## Summary` / `## Changes` / `## Test plan` sections. Draft-PR, custom title/body, and auto-describe toggle all supported.
- **Rebase with conflict list** - **Rebase…** dialog runs `git fetch origin <target> && git rebase <target>` and, on conflict, surfaces the conflicted file list with an **Abort rebase** button.
- **Auto-cleanup script** - Workspaces have a `cleanupScript` (lint/format) that runs fire-and-forget after every agent turn, streamed back as `cleanup_script_start` / `cleanup_script_end` events.
- **Preview browser** - Dev-server iframe with viewport modes (Desktop / Tablet / Mobile), **DevTools** (Eruda-injected), and **Inspect** mode — click any element in the preview to paste its outer HTML into the composer.
- **Sidebar status pills** - Project cards show Running / Compacting / Error / Idle at a glance; worktree-backed projects wear a ⎇ glyph.
- **Processes tab** - One pane listing the dev server + every session in the workspace with status dots, models, and jump-to buttons.
- **Embedded terminal (Code projects only)** - A real PTY-backed shell ships inside the workspace drawer. Uses `node-pty` (PowerShell on Windows, `$SHELL` → zsh/bash on POSIX) spawned in the project's cwd or worktree, streamed over a per-session WebSocket. Multiple tabs per workspace, persistent history per session, copy-on-select / Ctrl-Shift-V paste, ANSI colour, smart-resize, link auto-detection. Hidden on Research / Writing / Presentation projects unless you explicitly enable the **terminal** feature override.

### Project types

Open Claude Cowork is no longer code-only. Every project is tagged with one or more **project types** that drive which UI panels show, which starter prompts appear on the welcome screen, and what accent colour the chrome takes. Types are picked at creation in the project modal and editable any time via *Project settings…* in the sidebar context menu.

| Type | What it's for | Defaults |
| --- | --- | --- |
| **Code** | Build & ship software | Git toolbar, workspace board (kanban / changes / logs / preview / processes), artifacts panel, conversation minimap, dev/setup scripts, and four code-flavoured starter prompts |
| **Research** | Read, summarize, synthesize | Hides git, board, dev scripts, minimap. Keeps artifacts (markdown excerpts) and shows research starters: summarize a paper, map the literature, compare claims, annotate sources |
| **Writing** | Long-form drafts & docs | Same hides as research; writing starters: outline a piece, draft from notes, tighten a paragraph, critique a section |
| **Presentation** | Slides & speaker notes | Same hides as research; presentation starters: outline a deck, draft speaker notes, red-team my slides, tighten the arc |

**Multi-select with union semantics.** A project tagged `[research, writing]` shows the union of both types' enabled features and a deduped union of their starter prompts (capped at six). The first selected type sets the accent colour, so you can pick the visual key by ordering.

**Per-feature overrides.** Each project's *Advanced — feature toggles* panel exposes a tri-state Auto / On / Off control for every gateable feature (git toolbar, workspace board, artifacts panel, minimap, dev scripts, starter prompts). *Auto* shows the resolver-effective state ("Auto · on" / "Auto · off") so you can see what you're overriding. Overrides win regardless of selected type — turn the git toolbar back on for a research project that happens to be in a repo, or off for a code project that doesn't want it.

**Backward compatibility.** Existing projects load with `projectTypes: ['code']` and behave exactly as before — no migration prompt, no behavioural change.

### Browser dock (per-chat headful Chromium)

Click **Browser** in the top-right of the chat header to open a right-side dock that streams a live Chromium browser, scoped to the active chat. The agent drives it via the `browser_act` tool; the user can take over with mouse/keyboard at any time.

- **Each chat gets its own browser** — Chat A's tabs and cookies are invisible to Chat B. Closing the chat tears down the browser and wipes its working profile.
- **Reuses your installed Chrome / Edge cookies** — by default (`mode: "user"`), the user's Chrome (or Edge if Chrome isn't installed) profile is mirrored to a working dir on first launch. The agent inherits LinkedIn / Gmail / GitHub / etc. logins without you typing a password. Subsequent launches reuse the working dir, so cookies accumulate across sessions.
- **Live screencast in the dock** — frames stream over WebSocket using CDP `Page.startScreencast`; clicks/keys you make in the canvas are forwarded back as CDP `Input.dispatchMouseEvent` / `dispatchKeyEvent`. The agent and the user share the same live page.
- **Multi-tab** — `tab.new` / `tab.switch` / `tab.close`; the screencast follows the active tab.
- **One agent tool, one skill** — instead of 10 `browser_*` tools cluttering the tool list, the agent sees a single `browser_act` tool plus the `browser` skill at `.claude/skills/browser/SKILL.md` that documents the action grammar and patterns.

Modes (configurable in **Settings → Browser**, also overridable per-tool-call by the agent):

- `user` (default) — mirror the user's Chrome/Edge profile to a working dir. Safe to use while your main browser is open.
- `incognito` — non-persistent context. Cookies, localStorage, IndexedDB are wiped on close. For one-off flows you don't want associated with your account.
- `sandbox` — isolated dir, persistent within this app only. Cookies survive between launches but never touch your real browser.
- `direct` — launch against the user's actual profile dir. Faster, but you have to close all Chrome/Edge windows first.

Engines:

- `auto` (default) — detect Chrome, fall back to Edge, fall back to Playwright's bundled Chromium.
- `chrome` / `msedge` — force a specific binary. Errors cleanly if not installed.
- `bundled` — Playwright's own Chromium. Useful when you don't have Chrome/Edge or don't want to use them.

The Settings → Browser tab also surfaces a **"Detected on this machine"** label (so you know what `Auto` will pick) and a **Clear browser data** button that wipes every chat's working profile dir.

Example chat starters that use the dock automatically:

> *Find five oil suppliers in the UK and draft a short outreach email to each.*
>
> *Log into my LinkedIn and message my last five connections about the new role.*
>
> *Compare the price of this product on Amazon, eBay, and Walmart.*

The architecture (BrowserManager + CDP screencast + WebSocket transport + `browser_act` tool) lives under `server/lib/browser/` and `renderer/features/browser/`. The skill is at `.claude/skills/browser/SKILL.md`.

### Presentations

Click **Presentation** in the composer (next to *Tools* / *Skills*) to author or edit a `.pptx` deck inline:

- **New presentation** — opens a fullscreen editor over a blank deck (one title slide, neutral theme).
- **Edit existing presentation** — picker lists every `.pptx` already in the workspace, with a one-click *Upload from disk* to drop in a deck from your computer (it's copied into `presentations/` and opened).

Inside the editor:

- **Direct manipulation** — click to select, drag to move, drag the eight anchor handles to resize, double-click text to edit inline. Snaps to slide center and to other elements' edges as you drag.
- **Slide thumb rail** — derived titles, drag-to-reorder, "+ New slide" affordance.
- **Floating inspector** — appears when you select something. Tabs by element type (text / shape / image / table / chart) with position + size in inches, plus shape-kind and fill swatches.
- **Full-width AI command bar** — the headline surface. Onboarding cards for empty decks (*Pitch deck*, *Quarterly review*, *Workshop intro*), contextual quick prompts as the deck fills, and a horizontal tool-call timeline that shows every `presentation_*` op the agent ran. The selected slide / element travels as structured context with every prompt — the agent doesn't need to call `presentation_get_outline` first.
- **Real undo / redo** — `⌘Z` / `⌘⇧Z` work on every op, including destructive ones. The server captures pre-state for `deleteSlide` and `removeElement` so undo restores byte-identical bytes.
- **Proper modals** — save-as has a path input, conflict warning, and slide-count summary. Closing with unsaved changes routes through a confirm sheet (Cancel / Save & close / Discard) instead of a `window.confirm`.
- **Keyboard-first** — `⌘S` save, `⌘D` duplicate slide, arrow-keys nudge, `Tab` cycles elements, `Backspace` removes, `Enter` opens inline edit.

Every change — manual or AI — runs through the same per-deck mutex on the server, so the canvas always reflects ground truth and the timeline shows exactly what's executing.

Saved decks live at `<workspace.dataDir>/presentations/<slug>.pptx`. They survive across chats inside the same workspace; a chip in the chat header drops you back into the editor.

The OOXML pipeline preserves animations / transitions / SmartArt / themes on parts of the deck the editor didn't touch — only mutated XML sub-trees re-serialise. Architecture detail: [`docs/presentations.md`](docs/presentations.md). Deps + license: [`ATTRIBUTIONS.md`](ATTRIBUTIONS.md).

### Live editing in real PowerPoint / Word (Office add-in)

The in-app editor is one path. The headline path is **Cowork as a sidebar inside the user's actual PowerPoint or Word window** — Claude edits the open file live via Office.js, and the chat lives in Office's task pane right next to the document.

How it works:

1. The user opens a `.pptx` or `.docx` in PowerPoint / Word.
2. The Cowork add-in's task pane (sideloaded once — see below) auto-loads. It opens a WebSocket to the running Cowork backend at `ws://localhost:3001/api/office/socket`, registers itself, and shows the chat sidebar.
3. The user types prompts in the sidebar. The backend hosts the Claude agent. When the agent calls `office_ppt_*` or `office_doc_*` tools, those round-trip over the WebSocket to the add-in, which applies them via Office.js. The user sees every change live.
4. The Cowork desktop app's header gets a **green "Live in PowerPoint · my-deck.pptx"** pill listing every Office window currently attached to the bridge. Click any row to jump into that chat from the desktop app.

Two ways to launch:

- From the **composer's PowerPoint / Document menu** — the new *"Edit in real PowerPoint"* / *"Edit in real Word"* item picks a workspace file and shells out to `shell.openPath` so the OS opens it in the user's native app.
- From the OS — open any `.pptx` / `.docx` directly in PowerPoint / Word. If the add-in is sideloaded, click **Home → Open Cowork** to bring up the sidebar.

Tools available to the agent inside Office mode (announced via the bridge's system prompt so it doesn't reach for the in-app `presentation_*` family):

- **PowerPoint:** `office_ppt_get_outline`, `office_ppt_add_slide`, `office_ppt_delete_slide`, `office_ppt_set_slide_title`, `office_ppt_set_slide_body`, `office_ppt_add_bullet`, `office_ppt_select_slide`
- **Word:** `office_doc_get_outline`, `office_doc_insert_paragraph`, `office_doc_set_paragraph_text`, `office_doc_apply_heading`, `office_doc_delete_paragraph`, `office_doc_replace_all`

#### Sideload (one-time setup)

The add-in is a standalone webapp (`office-addin/`) that the Cowork backend serves over HTTP. To register it with Office on your machine:

**Windows** (PowerShell, no admin needed — writes to `HKCU`):

```powershell
.\scripts\install-addin.ps1                                     # default — http://localhost:3001
.\scripts\install-addin.ps1 -ServerUrl http://192.168.1.50:3001 # remote backend
.\scripts\install-addin.ps1 -Uninstall                          # remove
```

**macOS** (drops the manifest into Office's per-app shared catalog):

```bash
./scripts/install-addin.sh                              # default localhost:3001
COWORK_SERVER_URL=http://192.168.1.50:3001 ./scripts/install-addin.sh
./scripts/install-addin.sh --uninstall                  # remove
```

Both scripts probe `<backend>/office-addin/manifest.xml` first, so an unreachable backend fails loudly instead of silently registering a dead add-in.

After sideloading, restart any open Word/PowerPoint windows. The button shows up under **Home → Open Cowork**.

#### Architecture

```
┌─ Microsoft PowerPoint / Word ─────────────────────────────┐
│                                                           │
│  ┌──────────────────────┐    ┌────────────────────────┐   │
│  │ Document / Slides    │    │ Cowork sidebar         │   │
│  │ (live edits appear)  │    │ (Office task pane)     │   │
│  │                      │    │                        │   │
│  │  Office.js ←─────────┤    │ Chat input             │   │
│  │  applies ops here    │    │ Streaming AI replies   │   │
│  │                      │    │ Tool-call timeline     │   │
│  └──────────────────────┘    └──────────┬─────────────┘   │
│                                         │ WebSocket       │
└─────────────────────────────────────────┼─────────────────┘
                                          ▼
        ┌──────────────────────────────────────────────────┐
        │ Cowork backend (Express)                         │
        │ ┌──────────────────────────────────────────────┐ │
        │ │ /api/office/socket   (ws-server.js)          │ │
        │ │ /office-addin/*      (static.js — manifest,  │ │
        │ │                       taskpane.html, …)      │ │
        │ │ /api/office/connections (debug snapshot)     │ │
        │ └──────────────────────────────────────────────┘ │
        │ ┌──────────────────────────────────────────────┐ │
        │ │ Claude agent (Agent SDK)                     │ │
        │ │ + office_ppt_* / office_doc_* tools          │ │
        │ │   route ops over the bridge to the add-in    │ │
        │ └──────────────────────────────────────────────┘ │
        └──────────────────────────────────────────────────┘
```

Source layout:

- [`office-addin/`](office-addin/) — the add-in. `manifest.xml`, `taskpane.{html,css,js}`, `op-applier-{ppt,doc}.js`, `op-protocol.js` (browser mirror of the wire format), generated PNG icons in `assets/`.
- [`server/lib/office-bridge/`](server/lib/office-bridge/) — `op-protocol.js` (envelope shapes), `registry.js` (sessionId ↔ connection pairing + pending-tool tracking), `ws-server.js` (WS upgrade handler), `static.js` (Express routes for the manifest + add-in HTML/JS), `office-tools.js` (`office_*` tools for the agent).
- [`renderer/features/office-handoff/handoff.js`](renderer/features/office-handoff/handoff.js) — the launcher in the desktop app + the "Live in Office" header pill.
- [`scripts/install-addin.{ps1,sh}`](scripts/) — one-command sideloaders.
- [`scripts/build-addin-icons.mjs`](scripts/build-addin-icons.mjs) — regenerates the 16 / 32 / 80 px PNGs from a parameterised renderer (no external deps; PNG bytes hand-encoded with `node:zlib`).

#### Troubleshooting

- **"No Office host attached to session"** in the chat — the agent tried an `office_*` tool, but no add-in is connected. Open the file in PowerPoint / Word and confirm the **Open Cowork** button shows up on the Home tab. Check the Cowork desktop app's header for the green pill.
- **The Open Cowork button is missing** — re-run the sideload script with `-Uninstall` (Win) or `--uninstall` (Mac), then re-run without the flag. Restart Office. On Windows, also check `HKCU:\Software\Microsoft\Office\16.0\WEF\Developer` for the `7b9e2c11-…-0a91` value.
- **Sidebar shows "Offline" forever** — the add-in can't reach the backend. Visit <http://localhost:3001/office-addin/> in a regular browser; the status page should load. If not, the backend isn't running. If the backend is on a different host/port, re-run the sideloader with the right URL.
- **PowerPoint shows "couldn't load add-in"** — the manifest was unreachable when Office tried to fetch it. This happens if the backend started after Office did. Quit Office and reopen.

### 🦑 Secure Clawdbot
- **Multi-Platform** - WhatsApp, Telegram, Signal, iMessage
- **Persistent Memory** - Remembers facts, preferences, daily notes
- **Browser Automation** - Navigate, click, fill forms, screenshot
- **Scheduling** - Natural language reminders and cron jobs
- **500+ Integrations** - Gmail, Slack, GitHub, Calendar via Composio

---

## Tech Stack

| Component | Technology |
|-----------|------------|
| Desktop | Electron.js |
| Backend | Node.js + Express |
| AI | Claude Agent SDK + Opencode SDK |
| Tools | Composio Tool Router + MCP |
| Streaming | Server-Sent Events (SSE) |

---

## Configuration

### API Keys

You need:
- **Anthropic API key** from [console.anthropic.com](https://console.anthropic.com)
- **Composio API key** from [app.composio.dev](https://app.composio.dev)
- **Opencode API key** (optional) from [opencode.dev](https://opencode.dev)

```bash
cp .env.example .env
# Edit .env with your keys
```

### Skills

Extend Claude with custom skills by adding `SKILL.md` files to `.claude/skills/`:

```markdown
---
description: Use this skill when the user asks about [topic]
---

# My Skill

Instructions for Claude...
```

See [Agent Skills documentation](https://platform.claude.com/docs/en/agent-sdk/skills) for details.

---

## Keyboard shortcuts

Open the live list in-app with `⌘/` (Mac) or `Ctrl+/` (Windows/Linux). Highlights:

| Action | Shortcut |
|---|---|
| Command palette | `⌘K` / `Ctrl+K` |
| New chat | `⌘⇧O` / `Ctrl+Shift+O` |
| Rename chat | `⌘⇧R` / `Ctrl+Shift+R` |
| Regenerate title | `⌘⇧T` / `Ctrl+Shift+T` |
| Fork from last reply | `⌘⇧F` / `Ctrl+Shift+F` |
| Toggle artifacts pane | `⌘⇧A` / `Ctrl+Shift+A` |
| Export as Markdown | `⌘⇧E` / `Ctrl+Shift+E` |
| Focus composer | `⌘L` / `Ctrl+L` |
| Search chats | `⌘⇧K` / `Ctrl+Shift+K` |
| Toggle sidebar | `⌘B` / `Ctrl+B` |
| Show this cheatsheet | `⌘/` / `Ctrl+/` |
| Close overlay | `Esc` |

---

## Tests

Zero-dep tests using Node's built-in runner. 269 assertions across pure generators, renderer helpers, and HTTP-layer server routes — no Electron or live API needed.

```bash
npm test              # runs renderer tests + server tests
npm run test:renderer # just the renderer helpers
npm run test:server   # just the server modules
```

Covered: title generation (prompt shape, normalisation, guards), suggestion parsing (JSON, prose, bullets, de-dup, truncation), cheap-model selection (word-boundary matching, provider preference, fallbacks), assistance settings (defaults, explicit false, unknown-key stripping), fuzzy command matching, keyboard shortcut parsing (mod→meta/ctrl, modifier parity), Markdown export (role sections, tool calls, tool results, thinking blocks, slug generation), artifact detection (fence parsing, kind mapping, assistant-only collection, title attributes, Mermaid source escaping), minimap markers (role classification, weight scaling, thinking/tool flags), edit-regenerate planning (user-only target, mid-thread vs first-turn, array-content extraction), HTTP session routes (PATCH empty-title validation → 400, GET unknown-session-id → 404, DELETE session success path → 200), **token-gauge classification and fill-clamping**, **unified-diff parsing (added/deleted/renamed/binary, rename detection, `\ No newline at end of file` tolerance, line-number tracking)**, **side-by-side pairing of del/add runs**, **ignore-whitespace collapsing**, **review-batch comment normalisation (path/side/line validation, markdown serialisation, grouping, stable sort)**, **typeahead trigger detection (word-boundary `@`, start-of-line `/`, newline cancellation, caret-aware splicing)**, **workspace aggregate status (running/compacting/error/idle with worktree fallback)**, **worktree branch slugification**, **recursive workspace tree walker (ignored dirs, depth cap, limit + truncation flag)**.

---

## Project Structure

```
open-claude-cowork/
├── main.js                      # Electron main process
├── preload.js                   # Electron preload → window.pi IPC bridge
├── renderer/                    # Frontend UI
│   ├── index.html
│   ├── renderer.js              # Main application logic
│   ├── fuzzy.js                 # Pure fuzzy matcher (UMD, tested)
│   ├── markdown-export.js       # Transcript → Markdown (UMD, tested)
│   ├── shortcuts.js             # Keyboard shortcut registry (UMD, tested)
│   ├── artifacts.js             # Code-fence → artifact detector (UMD, tested)
│   ├── minimap.js               # Transcript → minimap markers (UMD, tested)
│   ├── edit-regenerate.js       # Edit-a-user-message planner (UMD, tested)
│   ├── palette.js               # ⌘K command palette controller
│   ├── shortcuts-panel.js       # Shortcut cheatsheet overlay
│   └── artifacts-panel.js       # Right-side artifact preview pane
├── server/                      # Backend
│   ├── server.js                # Express + SSE routes
│   ├── pi-driver.js             # Session / workspace lifecycle
│   ├── session-enhancers.js     # Approval gating + request_user_input tool
│   ├── title-generator.js       # Auto-titles (tested)
│   ├── suggestions-generator.js # Follow-up chips (tested)
│   ├── cheap-model.js           # Picks a Haiku-tier model for aux tasks
│   └── tests/                   # node:test suites
├── tests/                       # Renderer helper tests (node:test)
├── scripts/run-tests.mjs        # Cross-platform test discovery
├── clawd/                       # Secure Clawdbot (messaging bot)
└── .claude/skills/              # Custom agent skills
```

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Can't connect to backend | Ensure server is running on port 3001 |
| API key error | Check `.env` - Anthropic keys start with `sk-ant-` |
| Session not persisting | Check server logs for session ID |
| Streaming slow | Check firewall/network for SSE connections |

**Backend not starting**
Check that `ANTHROPIC_API_KEY` is set in your `.env` file (copied from `.env.example`). Also ensure port 3001 is free — another process may be using it. Change the port via `PORT=3002 npm start` in the `server/` directory.

**"Port 3001 is already in use"**
A previous server (often a stale `node --watch` child on Windows) is still bound to the port. The new server now exits with a clear `✗ Port 3001 is already in use…` message and exit code 1 instead of becoming a useless ghost. Kill the orphan: on Windows, find the PID with `netstat -ano | findstr :3001` then `taskkill /F /PID <id>`; on macOS/Linux, `lsof -nP -i :3001` then `kill <pid>`. Or set `PORT=3002` to use a different port.

**"Previous chat was lost — starting a new one." toast**
The renderer holds a session ID that the server no longer knows about (server restarted, the session was closed elsewhere, or the in-memory map was wiped). The chat composer now self-heals: it transparently creates a fresh session and resends the message you just typed, so you don't lose your text. The toast is informational. If a second toast follows ("Chat session was lost and a new one could not be opened"), the backend itself is unreachable — see "Backend not starting" above.

**SSE stream drops mid-message**
Restart both the Electron app and the backend server (`cd server && npm start`). Check the server terminal for error output — network proxies and firewalls sometimes buffer SSE connections.

**No models listed in the UI**
At least one provider API key must be present in `.env`: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `MISTRAL_API_KEY`, or `AZURE_INFERENCE_API_KEY`. The model picker is empty until the backend can reach at least one provider.

**"Request timed out" shown in the UI**
The Electron frontend could not reach the backend within its timeout window. Confirm the server process is running, check server logs for crash output, and verify no firewall rule blocks `localhost:3001`.

---

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

---

## Resources

- [Claude Agent SDK](https://docs.anthropic.com/en/docs/claude-agent-sdk)
- [Composio Tool Router](https://docs.composio.dev/tool-router)
- [Composio Dashboard](https://app.composio.dev)
- [Electron Docs](https://www.electronjs.org/docs)

---

## Community

- [Discord](https://discord.com/invite/composio) - Chat with developers
- [Twitter/X](https://x.com/composio) - Updates and features
- [support@composio.dev](mailto:support@composio.dev) - Questions

---

<p align="center">
  <b>Join 200,000+ developers building agents in production</b>
</p>

<p align="center">
  <a href="https://platform.composio.dev/?utm_source=github&utm_medium=community&utm_campaign=2101&utm_content=open claude cowork">
    <img src="https://img.shields.io/badge/Get_Started_For_Free-4F46E5?style=for-the-badge" alt="Get Started For Free"/>
  </a>
</p>

<p align="center">
  Built with Claude Code and Composio
</p>
