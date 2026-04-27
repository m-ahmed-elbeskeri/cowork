# Stylesheet Split Manifest

Source: `renderer/style.css` (4,958 lines) split into focused partials under `renderer/styles/`.
Entry point: `renderer/styles/index.css` — imports every partial in cascade order.

## File line counts (total: 4,932 lines)

| File                                   | Lines | Source ranges |
| -------------------------------------- | ----: | ------------- |
| tokens.css                             |   109 | 1–109 |
| base.css                               |   101 | 110–163, 280–298, 308–313, 3682–3701 |
| layout.css                             |   191 | 164–181, 300–306, 915–1027, 3714–3757, 1596–1600 |
| themes.css                             |   531 | 3127–3244, 3246–3643, 4133–4145 |
| components/approval.css                |   542 | 1602–1644, 1645–2115, 4854–4880 |
| components/artifacts.css               |   183 | 4393–4575 |
| components/attachments.css             |    23 | 4734–4756 |
| components/composer.css                |   477 | 2117–2445, 2979–3125 |
| components/context-warning.css         |    30 | 4758–4787 |
| components/conversation-search.css     |    39 | 4789–4827 |
| components/edit-regenerate.css         |    54 | 4196–4249 |
| components/inspector.css               |    98 | 2447–2544 |
| components/live-tool-bar.css           |    76 | 1486–1561 |
| components/message-actions.css         |    58 | 4082–4131, 4251–4254, 4882–4883 |
| components/messages.css                |   394 | 1099–1485, 1562–1568 |
| components/minimap.css                 |    83 | 4309–4391 |
| components/modal.css                   |    63 | 2546–2577, 2675–2704 |
| components/palette.css                 |   197 | 3759–3955 |
| components/pinned.css                  |    24 | 4829–4852 |
| components/project-types.css           |   ~270 | n/a (added for project-types feature) |
| components/settings.css                |   245 | 2725–2920, 4147–4194 |
| components/shortcuts.css               |    67 | 3957–4023 |
| components/sidebar.css                 |   772 | 182–278, 315–323, 326–913, 2706–2723, 2922–2977 |
| components/streaming.css               |    25 | 1570–1594 |
| components/subagents.css               |   156 | 4577–4732 |
| components/suggestions.css             |    56 | 4025–4080 |
| components/thinking.css                |    52 | 4256–4307 |
| components/toast.css                   |    47 | 3645–3680, 3703–3712 |
| components/tools-modal.css             |    95 | 2579–2673 |
| components/welcome.css                 |   144 | 1029–1097, 4885–4958 |

## Import order (cascade)

`index.css` loads partials in this order:

1. `tokens.css` — CSS custom properties + universal scrollbar base
2. `base.css` — html/body resets, utility classes, cross-cutting surface rules
3. `layout.css` — app-shell grid, chat-stage, chat-header, conversation-stage, responsive breakpoints
4. `themes.css` — per-theme variable overrides; `body[data-theme=…] …` selectors have higher specificity than plain class selectors in components, so later component imports do NOT override themed rules
5. `components/*` — feature-scoped partials in alphabetical order

## Cross-cutting rules placed in `base.css`

Some rules weren't scoped to a single feature and had to live in `base.css`:

- **Lines 280–298** (original): the shared surface/shadow rule listing `.app-sidebar, .inspector-card, .composer-shell, .project-card, .search-card, .sidebar-tip, .welcome-view .hero-card, .welcome-view .command-card, .pending-card, .tool-block, .slash-command-hint, .queue-card, .modal-card, .message-system .message-body, .message-user .message-body` — this single rule assigns `background: var(--surface); border: 0; box-shadow: var(--shadow-minimal);` to **thirteen distinct components**, so it must ship before every one of them loads.
- **Lines 308–313** (original): the `box-shadow: var(--shadow-middle)` override for `.welcome-view .hero-card, .composer-shell, .modal-card, .settings-panel` — four separate components share it.
- **Lines 3682–3701** (original): `.empty-block`, `.empty-block.compact`, `.empty-block p` — a generic empty-state pattern used in multiple panels (inspector rows, project list, recent chats, etc.), not tied to a single feature.

## Notable placement decisions / minor deviations from the guide

- **`.toggle-switch` and `.toggle-thumb`** (original lines 2642–2673) were kept in `tools-modal.css` rather than moved to `settings.css`. They sit immediately after the `.tool-toggle-row` block they first serve, and cutting them out would fracture a contiguous component. The settings panel uses the same selectors, which is fine: both files load before any settings-tab is interactive.
- **Chat header.** The section-marker hint suggested a dedicated `components/header.css` for original lines 299–325, but those 27 lines are all structural layout of the chat-stage frame. They're placed in `layout.css` next to `.chat-stage` and `.conversation-stage` where they belong semantically. No `header.css` is produced.
- **`.floating-panels`** (original 1596–1600) is a layout container and went into `layout.css` rather than being orphaned between the streaming and approval sections.
- **`.welcome-view, .messages-container` shared shell** (original 1029–1035) sets height/overflow/scrollbar for both. It's placed in `welcome.css` alongside the welcome-specific rules; `.messages-container` in `messages.css` only sets flex/gap/padding, so no property conflicts.
- **`.messages-container { position: relative; }`** at original line 4311 is inside the minimap block because the minimap depends on that positioning context. Per rule 5, keeping keyframes/dependencies with their consumer, it stays in `minimap.css`.
- **`.message-action.artifact`** (original 4251–4254) sits between the edit-regenerate keyframe and the thinking block in source. It's a message-action rule so it's consolidated into `message-actions.css` rather than splitting edit-regenerate.
- **`.section-toggle` + `.collapsible.*`** (original 2922–2977) is appended to `sidebar.css` per the guide's sidebar targets. The rule `.inspector-card.collapsible.collapsed` in that block affects inspector cards too; because `inspector.css` is imported before `sidebar.css` (alphabetical), this override lands correctly.
- **Palette + shortcuts share a selector block** (`.palette-overlay, .shortcuts-overlay` at original 3765–3806 plus the `overlay-in`/`palette-in` keyframes). These shared rules live in `palette.css` (the dominant feature). `shortcuts.css` contains only shortcut-specific rules and relies on the shared ones being loaded first; cascade order is `palette.css` → `shortcuts.css`.
- **Responsive `@media` queries** follow their dominant component: the two top-level breakpoints at 3714–3757 are in `layout.css`; the artifacts+minimap breakpoint at 4565–4575 stays in `artifacts.css`; the welcome breakpoint at 4956–4958 stays in `welcome.css`.

## Uncategorized

No `components/_uncategorized.css` was needed — every rule in the source was classified into a feature-scoped or shared partial.

## Additions after the original split

- **`components/project-types.css`** was added to support the per-workspace `projectTypes` + `featureOverrides` system. It provides three things:
  1. Body-class feature gating (`body.feat-off-<key>` rules) consumed by `renderer/main.js` reconciling `bodyFeatureClasses(workspace)` from `renderer/lib/project-types.js`. Add a `data-feature="<key>"` attribute on any element you want to hide when that feature is off.
  2. The project modal's type-chip row + tri-state Auto/On/Off override controls (markup produced by `renderer/lib/project-modal-controls.js`).
  3. A small accent-colour bridge so non-`code` project types tint the welcome-view starter icons.

  No other partial needs to know about the project-types layer — the feature gating is purely additive on top of existing rules.

## Verification

- Opening/closing brace counts match source (748 / 748 in both).
- Selector-opening line counts match source (861 / 861).
- Rule ordering within each partial is preserved exactly; only inter-partial blank separators differ from the original. Whitespace between rules does not affect cascade resolution.
- The original `renderer/style.css` is left in place and should be removed once the new index.css is wired into `index.html`.
