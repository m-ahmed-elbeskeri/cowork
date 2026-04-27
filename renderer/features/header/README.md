# Chat header

The strip across the top of the chat-stage. Designed to be **tight, T3-chat-clean, and quietly informative** — never the loudest thing on the screen, but always answering "what is this thread, where am I, and what's it doing right now?"

## Anatomy

```
┌─────────────────────────────────────────────────────────────────────────────┐
│ 📁 acme-frontend  ›  feat/checkout  ·  3 files                               │  ← micro breadcrumb (project threads only)
│ Refactoring checkout flow  ● RUNNING · 2 turns · $0.04   [3]Commit  main ▾ ⋯ │  ← title row
└─────────────────────────────────────────────────────────────────────────────┘
```

Two stacked rows, both inside a single `<header class="chat-header">`:

| Row | Class | Content | Visible when |
|-----|-------|---------|--------------|
| 1 | `.chat-header-context` | Folder breadcrumb · branch · change count | Project thread only (hidden for standalone) |
| 2 | `.chat-header-row`     | Editable title + inline status pill, then the git toolbar on the right | Always |

Heights:

- Standalone, expanded:   ~36px
- Project, expanded:      ~52px (16px breadcrumb + 36px title)
- Stuck (compact mode):   ~30px (breadcrumb hidden, padding tightens, title shrinks to 14px)

## Behaviours

### Compact (`is-stuck`) mode
Triggered by `features/header/sticky.js` when the messages container scrolls past 8px.
- Adds `.is-stuck` to `.chat-header` and writes `state.headerStuck = true`.
- Hides the breadcrumb (`max-height: 0`, `opacity: 0`).
- Drops the title from 16 → 14px and trims vertical padding by ~4px.
- Collapses the inline status pill to just the coloured dot (the label hides).
- Drops a hairline bottom border + soft shadow so the header anchors visually against the scrolled content.
- Reverses the moment scroll comes back below 2px (deadband prevents flicker).

### Inline title editing
Click the title (`#sessionTitle`) → `contenteditable` flips on, the field gains an accent ring + surface-fill background. Enter commits, Esc cancels. There is **no pencil button and no kebab menu** — the title itself is the affordance.

### Live status indicator
`.header-status-inline` shows a coloured dot + tiny label whenever the thread has something useful to say:

| Level | Dot | Label colour | Pulses |
|-------|-----|--------------|--------|
| `running`    | accent (warm tan) | accent-strong | yes |
| `compacting` | success (green)   | success       | yes |
| `error`      | danger (red)      | danger        | no  |
| `idle` *with cost or other meta* | sage | ink-soft | no  |
| `idle` (nothing to report) | — | — | hidden |
| `draft` | — | — | hidden |

Render logic lives in `features/header/header.js → renderHeaderStatusLine`. The status text is built by the pure formatter `lib/header-status.js → buildStatusLine` — no DOM, no globals, fully unit-testable.

The pulse is a 1.4s `box-shadow`-only keyframe (no `transform`, so the dot stays sharp at any DPR). Disabled under `prefers-reduced-motion`.

### Breadcrumb
Three pill-shaped segments separated by `›`:

1. **Folder** — workspace title, with the resolved last-two path segments as a tooltip.
2. **Branch** — clickable, opens the branch picker. Has a tiny accent dot when the working tree is dirty.
3. **Changes** — only present when there are changes. Shows `N file(s)`, clickable to open the diff side-panel.

Built by `lib/header-status.js → buildBreadcrumb`.

### Git toolbar
Right-side rail rendered into `#gitToolbar` by `features/header/git-actions.js`. Three states:

| State | UI |
|-------|----|
| Standalone thread / no workspace | Hidden entirely |
| Workspace folder isn't a git repo | Single "Init repo" button |
| Repo present | **Commit** (filled-accent when dirty, with a count badge; ghost-disabled when clean) + **Branch picker** (capsule with mono name and SVG chevron) + **⋯ overflow** (Push / Pull request / Diff panel / New branch) |

The previous toolbar — four sibling ghost buttons all at the same weight — was ranked: Commit is the only loud action, everything else is one click away in the overflow.

## File map

| File | Responsibility |
|------|----------------|
| `header.js`        | `renderHeader()` orchestrator, breadcrumb + status-line renderers, model/thinking selects, inline title editing, stats popover, context warning |
| `git-actions.js`   | Toolbar render + click router; commit / push / branch / PR modal handlers; `state.git` reads + writes |
| `model-picker.js`  | Custom model dropdown styling/layout |
| `sticky.js`        | Scroll listener + `.is-stuck` toggle (rAF-throttled, deadbanded) |

| Pure helper | Responsibility |
|-------------|----------------|
| `lib/header-status.js` | `classifyStatus`, `levelLabel`, `countUserTurns`, `buildStatusLine`, `buildBreadcrumb` — DOM-free, fully unit-tested |
| `lib/git-status.js`    | `parseGitStatusCount`, `formatChangeCount`, `formatChangeBadge` — porcelain v1 parsing |

## Tests

| File | Covers |
|------|--------|
| `tests/header-status.test.mjs` | All status formatters + breadcrumb builder edge cases (draft, running, idle, compacting, error, dirty, detached HEAD, standalone, etc.) |
| `tests/git-status.test.mjs`    | Status-text parsing for modified / untracked / renamed / merge-conflicted / CRLF / blank inputs |
| `tests/dom-ids.test.mjs`       | Smoke test that every id referenced by `dom.js` exists in `index.html` (catches forgotten elements at test time) |

Run with `npm run test:renderer`.

## Theme integration

Themes hook in by overriding `.chat-title-row h1` (preserved from the original markup so noir's italic Playfair, tokyo's gradient text, and carbon's uppercase mono all still apply). Per-theme tweaks live at the bottom of `styles/components/header.css`:

- **Noir** — keeps the cinematic shadow soft when stuck; status-level letter-spacing widens to 0.18em.
- **Carbon** — disables the dot pulse (brutalist look prefers static), squares the dot, swaps the stuck border for a 2px accent rule.
- **Tokyo** — adds a synthwave glow on the running dot.
- **Terminal** — phosphor-green glow on the running dot.

## What this redesign replaced

The previous header was a single transparent flexbox row with: 20px serif title, two 10px UPPERCASE pills (status-draft, workspace), and a four-button git toolbar (Commit / Push / PR / Diff) all at the same ghost-button weight. No breadcrumb, no live status, no compact mode, no scroll-aware behaviour.

The redesign:

1. Adds the breadcrumb so the user always knows *where* they are.
2. Adds an inline live-status indicator with a pulsing dot for running threads.
3. Promotes Commit to a primary action with a file-count badge when dirty; demotes Push/PR/Diff into an overflow menu.
4. Replaces the Unicode `▾` triangle with an SVG chevron and rebuilds the branch / PR icons at stroke-width 1.6, 16×16.
5. Shrinks the typography (16px title, 10.5px breadcrumb, 10.5px status) to T3-chat density while keeping the warm-paper palette (`#bf7743` on `#fbfbf9`).
6. Adds scroll-aware compact mode that collapses smoothly when the user scrolls deep into a long thread.
