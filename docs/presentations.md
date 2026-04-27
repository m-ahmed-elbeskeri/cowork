# Presentation editor

A composer-driven `.pptx` editor inside Open Claude Cowork. Users create,
open, and edit decks with both manual mouse / keyboard edits and
agent-driven AI tool calls — both routed through the same server-side
mutation pipeline so the canvas always reflects ground truth.

## High-level architecture

```
            ┌──────────────────────────────────────────┐
 user click │  renderer/features/ppt-editor (UI)       │  AI tool call
   ──────►  │  • picker / dialogs / canvas / cmdbar    │  ◄────────────
            │  • view-model is read-only data          │
            │  • inspector / thumb-rail are stateless  │
            └──────┬────────────────┬──────────────────┘
                   │ pi.deck.*      │ subscribed to SSE
                   ▼                │ (deck:patch / saved)
            ┌────────────────┬──────┴────────┐
            │ HTTP routes    │ SSE per session│
            │ /api/decks/*   │ /api/sessions/ │
            └──────┬─────────┴────────────────┘
                   │
                   ▼
            ┌─────────────────────────────────┐
            │ pi-driver.js                    │
            │  • this.decks = Map<id, rec>    │
            │  • withDeckLock per record      │ ← mutex
            │  • record.history.{undo,redo}   │ ← linear history
            │  • emits deck:patch event       │
            └──────┬──────────────────────────┘
                   │
                   ▼
            ┌─────────────────────────────────┐
            │ server/lib/pptx                 │
            │  zip-fs.js  ◄── passthrough     │
            │  parts.js   ◄── parsers/writers │
            │  operations.js ◄── mutation API │
            │     + restoreSlide / restore-   │
            │     Element for undo            │
            │  validate.js / clean.js / ...   │
            └─────────────────────────────────┘
```

## OOXML strategy: passthrough + targeted re-serialise

`server/lib/pptx/zip-fs.js` keeps every input part as its original byte
buffer. Only parts touched via `setXmlDom` / `setXmlString` / `setBinary`
are re-serialised. Untouched parts pass through verbatim, so `.pptx` files
opened, edited, and saved retain pixel-for-pixel original styling on slides
the editor didn't touch.

**Why not full DOM round-trip?** xmldom 0.9 normalises self-closing tags,
collapses redundant `xmlns` attributes, re-emits attribute quoting, and
PowerPoint occasionally writes BOMs / CRLFs. A naive round-trip drifts
silently. The byte-stable contract is enforced by
`server/tests/pptx-zip-fs.test.mjs` — the round-trip test asserts every
untouched part comes out byte-identical to the input.

## Per-deck mutex + linear history

Concurrent tool calls and HTTP route invocations both feed through
`#withDeckLock(deckId, fn)`:

```js
record.queue = (record.queue || Promise.resolve()).then(() => fn(record));
return record.queue;
```

Operations apply in submission order. After every successful op, the
driver pushes `{ op, inverse, label, ts }` onto `record.history.undo`
(capped at 200 entries) and clears `record.history.redo`. The renderer
sees history depth via `undoDepth` / `redoDepth` on the snapshot.

Two special ops route to history rather than the operation API:

- `{ op: 'undo' }` — pops the top of `record.history.undo`, applies its
  inverse, and pushes the new inverse onto `record.history.redo`.
- `{ op: 'redo' }` — symmetric.

For undo / redo to work on destructive ops, two ops capture pre-state:

- `deleteSlide` returns `{ inverse: { op: 'restoreSlide', snapshot } }`.
  The snapshot is a `{ partName, parts: { [partName]: xml }, slideId,
  rId, layoutPart, index }` bundle — every part `deleteSlideArtifacts`
  swept (slide xml, slide rels, notes slide, notes rels) is captured so
  the slide reappears byte-identical.
- `removeElement` returns `{ inverse: { op: 'restoreElement', snapshot } }`
  containing the serialised shape XML and its sibling index in spTree
  so z-order is preserved.

See `server/tests/pptx-history.test.mjs` for the inverse contract and
`server/tests/decks-routes.test.mjs` for the HTTP-level undo / redo flow.

## Renderer module layout

`renderer/features/ppt-editor/` decomposes the editor into single-purpose
files. Each module has a focused contract; the orchestrator (`index.js`)
wires them together.

| File | Responsibility |
|---|---|
| `index.js` | Lifecycle, dispatcher, SSE fan-out, top-level binding |
| `canvas.js` | Pure SVG renderer for a `SlideView` (text/shape/image/table/chart, paragraph alignment, bullets, real-data bar charts, selection frame, named anchor handles) |
| `direct-manipulation.js` | Pointer-driven move / resize. Hit-tests `data-handle`, applies drag math, snaps to slide center / edges / peer guides (6 px tolerance), commits as `moveElement` ops |
| `inline-edit.js` | Positioned `<textarea>` overlay synced to a text element's bbox. Commits via `setText` on blur or Cmd+Enter |
| `thumb-rail.js` | Left rail with derived titles + drag-to-reorder. Reorder commits as `reorderSlide` |
| `inspector.js` | Floating right-side inspector. Tabs by element type. Geometry edits in inches |
| `command-bar.js` | Full-width AI prompt at the bottom. Slide-aware context chip, slash-style prompt entry, tool-call timeline |
| `tool-card.js` | Rich rendering of timeline entries (user / ai / tool / error). `humanise()` strips the `presentation_` prefix |
| `prompt-chips.js` | Onboarding cards for empty decks (Pitch / Quarterly / Workshop) + contextual quick prompts |
| `dialogs.js` | Save-as + discard-changes modals (replaces `window.prompt` / `window.confirm`) |
| `history.js` | Renderer-side coordinator — dispatches `{ op: 'undo' }` / `{ op: 'redo' }`, mirrors depth |
| `shortcuts.js` | Document-level keyboard registry while the editor is open |
| `picker.js` | Dialog for opening / uploading a `.pptx` |
| `services.js` | Thin wrapper over `pi.deck.*` IPC |
| `deck-view-model.js` | Pure helpers (EMU↔px, slide-dim lookup, `findSlide` / `findElement` / `deriveSlideTitle`) |
| `icons.js` | Centralised SVG icon registry |

The CSS for the entire editor lives in
`renderer/styles/components/ppt-editor.css` and is keyed off the `.ppt-*`
class prefix. The canvas pane uses a near-black plate (`#1a1814`) so the
white slide reads as a floating object against the host's cream / orange
chrome.

## Data model

| Layer | Type | Purpose |
|---|---|---|
| Server | `DeckSession` | Authoritative in-memory zip + slide entries + history stacks |
| Server | `SlideEntry` | `{ slideId, rId, partName, layoutPart, viewCache }` |
| Wire   | `DeckSnapshot` | What the renderer sees: `{ deckId, layout, slides:[{slideId, partName, view}], dirty, undoDepth, redoDepth, lastSavedAt }` |
| Wire   | `SlideView` | Renderer-facing slide projection (elements + bg) |
| Wire   | `ElementView` | `{ id, type, x, y, w, h, text\|shape\|image\|table\|chart }` |

EMU coordinates on the wire (1 inch = 914 400 EMU). The renderer converts
to pixels via `deck-view-model.js:emuToPx`.

## Streaming protocol

Synthetic events emitted on the active session's existing SSE channel
(no new transport):

| Event | When | Payload |
|---|---|---|
| `deck:patch` | After every server-side operation (including undo / redo) | `{ deckId, op, history?, undoDepth, redoDepth, result, deck: <fresh DeckSnapshot> }` |
| `deck:saved` | After `saveDeck` writes to disk | `{ deckId, relativePath }` |
| `workspace:updated` | After saveDeck upserts the catalog | `{ workspaceId, presentations }` |

The renderer's `handleDeckSseEvent` consumes these, rebinds the snapshot,
syncs history depths, and pushes a tool-call card so the user sees what
the agent did.

## Custom tools the agent calls

Registered via `customTools` in `pi-driver.js#buildCustomTools`. Each tool
ends in `presentation_*` so the renderer can filter SSE traffic. Tools
are documented in `.claude/skills/presentation-editing/SKILL.md`.

## File-on-disk layout

Saved decks land at `<workspace.dataDir>/presentations/<slug>.pptx`. The
workspace catalog tracks them via:

```js
ws.presentations = [
  {
    id: '<uuid>',
    relativePath: 'presentations/intro.pptx',
    title: 'Intro deck',
    sessionId: '<creator session>',
    createdAt: '2026-04-25T...',
    lastModifiedAt: '2026-04-25T...',
    slideCount: 5
  }
]
```

(Schema-additive: existing catalogs default to `[]`. No catalog version
bump.)

## UX surfaces

### Layout

```
┌────────────────────────────────────────────────────────────────────┐
│ Topbar: deck title (click to rename) · status · undo · redo · save │
├────────────┬───────────────────────────────────────┬───────────────┤
│            │                                       │               │
│ Thumb rail │  Dark canvas plate                    │ Inspector     │
│  • titles  │  • slide floats with shadow           │  (floating)   │
│  • drag-   │  • thin solid selection stroke        │  • text /     │
│    reorder│   • 8 named anchor handles             │    shape /    │
│  • + new   │  • drag-move + drag-resize + snap     │    image tabs │
│            │  • dbl-click text → inline editor     │  • inches     │
│            │  • toolbar: Text · Shape · Dup · Del  │  • pin/unpin  │
├────────────┴───────────────────────────────────────┴───────────────┤
│ AI command bar:                                                     │
│   Context chip  ▸  prompt input  ▸  Send                            │
│   Onboarding: 3 starter cards  OR  contextual chips + tool timeline │
└────────────────────────────────────────────────────────────────────┘
```

### Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `⌘ Z` / `Ctrl Z` | Undo |
| `⌘ ⇧ Z` / `Ctrl ⇧ Z` / `Ctrl Y` | Redo |
| `⌘ S` / `Ctrl S` | Save (opens save-as dialog on first save) |
| `⌘ D` / `Ctrl D` | Duplicate active slide |
| `Backspace` / `Delete` | Remove selected element |
| `Arrow keys` | Nudge selected element by 1 px |
| `Shift + Arrow` | Nudge by 10 px |
| `Tab` / `Shift + Tab` | Cycle through elements on the current slide |
| `Enter` | Begin inline edit on the selected text element |
| `Esc` | Cancel inline edit → deselect → close editor |
| `⌘ Enter` / `Ctrl Enter` | Apply text in the inline editor |

### Direct manipulation

Pointer events are owned by `direct-manipulation.js`. The drag math:

- A click on `[data-element-id]` selects.
- A click on `[data-handle="<dir>"]` of the selected element starts a
  resize gesture in that direction.
- `pointermove` updates the in-memory view via `applyDrag()` and snaps to
  the slide center / edges + peer-element edges with a 6 px tolerance.
- On `pointerup` we issue a `moveElement` op so the change is undoable.

### Inline text editing

A double-click on a text element mounts a positioned `<textarea>`
overlay. `canvas.js` hides the underlying SVG `<text>` (via
`opts.editingElementId`) so the user only sees the textarea. Commit on
blur or `Cmd+Enter` issues `setText`; `Esc` cancels.

### Save flow

1. The first save opens `dialogs.openSaveDialog()` — a `<dialog>` modal
   with a path input, conflict warning, and slide-count summary.
2. `sanitisePath()` normalises slashes, appends `.pptx`, and rejects
   path traversal.
3. After save succeeds, the topbar status flips from "Unsaved" to
   "Saved · Xs ago" — refreshed by a 15 s ticker.
4. Subsequent saves reuse the path silently.

### AI surface

The command bar is the headline surface. A structured context block is
prepended to every user message:

```
[editor context]
deckId: <uuid>
activeSlide: index=N slideId=<id>
selectedElement: <id?>
```

The selected slide / element therefore travels with every prompt — the
agent doesn't need to call `presentation_get_outline` first.

The system prompt is registered once on the session (presentation
mode), not concatenated to every user turn.

Tool calls render as cards on a horizontal timeline: running cards show
a spinner, done cards a check, failed cards an `x`. `humanise()` maps
`presentation_set_text` → "Set text" so users never see raw tool names.

## Known limits

- Animations / transitions: **preserved** on edited decks (we don't touch
  `<p:transition>`/`<p:timing>`). Authoring UI not exposed.
- SmartArt: preserved only.
- Chart authoring: server-side `addImage`-style helper exists; the
  renderer-side data-grid for editing chart series is not in this drop.
- Inspector colour swatches set fill optimistically on the local view
  but no `setShapeFill` op exists yet — colour changes don't persist
  until that op lands. Geometry / position / size edits *do* persist
  (via `moveElement`).
- Inline image editing (replace / re-crop) is out of scope — images go
  in via the picker upload or `addImage` tool.
- Headless rasterised export (export to PNG): would need LibreOffice.
  Out of scope.

## Verification

| Suite | Where | Coverage |
|---|---|---|
| `server/tests/pptx-zip-fs.test.mjs` | foundation | Byte-stable passthrough; touched-part re-serialisation |
| `server/tests/pptx-xml-utils.test.mjs` | foundation | Parse/serialise; attribute order; `*:t` whitespace |
| `server/tests/pptx-parts.test.mjs` | foundation | Slide list, content-types, rels, shape transforms |
| `server/tests/pptx-validate.test.mjs` | foundation | Catches missing Override / dangling rId / dup slideId / orphan media |
| `server/tests/pptx-operations.test.mjs` | mutation API | Each op + validator round-trip |
| `server/tests/pptx-history.test.mjs` | undo/redo | Inverse format, `restoreSlide` / `restoreElement` round-trip, every-op-has-dispatchable-inverse contract |
| `server/tests/pptx-clean.test.mjs` | cleanup | Orphan-only removal; idempotent |
| `server/tests/pptx-concurrency.test.mjs` | mutex | Race two patches, assert serial order |
| `server/tests/decks-routes.test.mjs` | HTTP integration | create / open / op / save / list / delete + undo/redo + redo-clear |
| `server/tests/file-binary.test.mjs` | HTTP integration | binary IO + traversal guard |
| `server/tests/pptx-tools.test.mjs` | tool dispatch | Each `presentation_*` tool |
| `tests/ppt-editor-deck-view-model.test.mjs` | renderer | Pure helpers |
| `tests/ppt-editor-canvas-render.test.mjs` | renderer | SVG output for every element type, selection handles, paragraph alignment, bullets, chart bars |
| `tests/ppt-editor-direct-manipulation.test.mjs` | renderer | applyDrag (move + 8 resize dirs + clamp), snap (center/edge/peer guides) |
| `tests/ppt-editor-dialogs.test.mjs` | renderer | sanitisePath + slug |
| `tests/ppt-editor-history-client.test.mjs` | renderer | canUndo / canRedo / syncDepths |
| `tests/ppt-editor-thumb-rail.test.mjs` | renderer | Slide titles, active state, drag attrs |
| `tests/ppt-editor-prompt-chips.test.mjs` | renderer | Onboarding cards + contextual suggestions |
| `tests/ppt-editor-tool-card.test.mjs` | renderer | Card variants + `humanise()` |
| `tests/ppt-editor-icons.test.mjs` | renderer | Icon registry contract |
| `tests/ppt-editor-services.test.mjs` | renderer | slug + base64 helpers |

Run all of it with `npm test`.

## License compliance

The Anthropic skills repository at `anthropics/skills/skills/pptx` ships
under a custom proprietary license that excludes its `pptx`/`docx`/`pdf`/
`xlsx` directories from the Apache-2.0 grant. **No file from that
directory is vendored, copied, or referenced at runtime or build time.**
The OOXML edit pipeline is reimplemented from scratch in pure Node with
MIT deps — see `ATTRIBUTIONS.md`.
