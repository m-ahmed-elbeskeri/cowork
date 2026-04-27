---
name: presentation-editing
description: Author and edit .pptx decks inside Open Claude Cowork using the live presentation editor. Trigger when the user says "edit slide", "draft a deck", "make a presentation", "rewrite slide N", "two-column comparison", or works inside the open editor modal. The deck mutates server-side and the canvas updates in real time.
---

# Presentation editing

## When to use

Use this skill any time a `.pptx` is open in the editor or the user wants you to mutate the active deck. Typical phrasings:

- "Make slide 3 a two-column comparison: 'Today' vs 'After'."
- "Add three bullet points to the title slide."
- "Move the chart to the right and add a section divider."
- "Rewrite slide 5 with a bigger headline."

Do NOT use this skill for slide design / theming questions, image generation, or for converting external formats — those are different concerns.

## Tools available

All operations run server-side; the editor reflects each change in real time.

| Tool | Purpose |
|---|---|
| `presentation_list_decks` | List `.pptx` decks in the current workspace. |
| `presentation_open_deck` | Open a deck by relative path (e.g. `presentations/intro.pptx`). |
| `presentation_create_deck` | Create a fresh blank deck with one title slide. |
| `presentation_get_outline` | Return per-slide titles + element ids. **Always call this first** when you need to mutate text or remove elements — element ids are the only stable handle. |
| `presentation_add_slide` | Add a slide; optional `position` (0-based, omit to append), `title`, `body`. |
| `presentation_delete_slide` | Delete a slide by `slide_id`. |
| `presentation_duplicate_slide` | Duplicate a slide; copy lands immediately after the original. |
| `presentation_reorder_slides` | Move a slide to a new 0-based index. |
| `presentation_set_text` | Replace the text of an element on a slide. `paragraphs` is an array of strings, one paragraph per string. |
| `presentation_add_text_box` | Add a free-floating text box. EMU coordinates: 1 inch = 914400 EMU. |
| `presentation_add_shape` | Add a shape: `rect`, `oval`, `roundRect`, `line`, `arrow`. |
| `presentation_remove_element` | Remove an element from a slide. |
| `presentation_move_element` | Set EMU position / size / rotation of an element. |
| `presentation_set_title` | Set the document title (PowerPoint File → Info). |
| `presentation_save_deck` | Persist the deck to disk. First save accepts an optional `relative_path`; subsequent saves reuse the same path. |

## Recommended flow

1. **Check for an `[editor context]` block at the top of the user message.**
   The renderer prepends a structured context block whenever the editor
   is open:

   ```
   [editor context]
   deckId: <uuid>
   activeSlide: index=N slideId=<id>
   selectedElement: <id?>
   ```

   When this block is present you already know which slide and element
   the user is looking at — you do **not** need to call
   `presentation_get_outline` for ids in that scope. Only call it when
   you need the full deck structure (e.g. "rewrite the deck", "outline
   what's there").
2. Make changes via `presentation_set_text`, `presentation_add_*`,
   `presentation_remove_element`, `presentation_move_element`.
3. For structural rewrites prefer `presentation_delete_slide` +
   `presentation_add_slide` over many small element edits — the user sees
   a cleaner result.
4. `presentation_save_deck` when the user signals they're done. The
   editor exposes a Save button too; saving via the tool is just for
   convenience.

## Undo safety

Every op you run is undoable via `Cmd+Z` in the editor. Destructive ops
(`presentation_delete_slide`, `presentation_remove_element`) capture
pre-state on the server and restore byte-identically when undone. If the
user undoes one of your edits, the tool-call timeline at the bottom of
the editor shows it — don't re-issue the same op without confirmation.

## EMU coordinate cheat sheet (16:9, 13.33"×7.5")

- 1 inch = 914 400 EMU.
- Slide canvas at 16:9 wide layout: 12 192 000 × 6 858 000 EMU.
- Half-inch margin: 457 200 EMU.
- Default text-box: x=914400, y=914400, w=4572000, h=914400 (one-inch margin, 5"×1").
- Default shape: x=914400, y=914400, w=1828800, h=914400 (1"×2"×1").

## Things to avoid

- **Don't guess slide ids or element ids.** Read them from the
  `[editor context]` block at the top of the user message; if they
  aren't there or you need the full deck structure, call
  `presentation_get_outline` first.
- **Don't bulk-rewrite a slide by deleting every element.** That loses formatting. Prefer `presentation_set_text` for in-place text edits; use `presentation_add_slide` only when the structure must change.
- **Don't call `presentation_save_deck` on every edit.** The user can save themselves; the deck is held in memory until either save or close. Excessive saves spam the workspace catalog.
- **Don't fabricate `mediaPart` paths for images.** Images need to be uploaded via the editor's image-insert UI first; the agent shouldn't try to attach images via tool call (no `presentation_add_image` is exposed).

## Boundary with the editor UI

The user can edit manually while you're working. Both manual and AI edits go through the same per-deck mutex on the server, so you'll never see a partial state. When the user has selected an element, the inspector keeps focus on the same `id` even if you mutate it — your `presentation_set_text` won't yank their cursor.
