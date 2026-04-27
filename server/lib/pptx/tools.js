// Custom tools the agent can call to drive deck mutations.
//
// Every tool routes through driver methods (which themselves go through
// withDeckLock for serialised application). The agent never edits the
// in-memory zip directly — it always asks the driver via its public API.

import { Type } from '@mariozechner/pi-ai';
import { defineTool } from '@mariozechner/pi-coding-agent';

function ok(text, payload) {
  return {
    content: [
      { type: 'text', text: payload ? `${text}\n${JSON.stringify(payload, null, 2)}` : text }
    ]
  };
}

function err(text) {
  return { content: [{ type: 'text', text: `Error: ${text}` }], isError: true };
}

function getActiveDeck(driver, sessionRef) {
  const sid = sessionRef.current;
  if (!sid) return null;
  return driver.getActiveDeckForSession(sid);
}

export function createPresentationTools({ driver, sessionRef }) {
  return [
    defineTool({
      name: 'presentation_list_decks',
      label: 'List presentations',
      description: 'List every .pptx deck in the active workspace, with id, filename, and last-modified time.',
      parameters: Type.Object({}),
      async execute() {
        const sid = sessionRef.current;
        if (!sid) return err('No active session.');
        const record = driver.getSessionRecord(sid);
        const decks = await driver.listWorkspaceDecks(record.workspaceId);
        return ok(`Found ${decks.length} deck(s).`, decks);
      }
    }),

    defineTool({
      name: 'presentation_open_deck',
      label: 'Open presentation',
      description: 'Open a deck by relative path (e.g. "presentations/intro.pptx") so subsequent presentation_* tools edit it.',
      parameters: Type.Object({
        relative_path: Type.String({ description: 'Path inside the workspace, e.g. "presentations/intro.pptx".' })
      }),
      async execute(_id, params) {
        const sid = sessionRef.current;
        if (!sid) return err('No active session.');
        const record = driver.getSessionRecord(sid);
        const deck = await driver.openDeck({
          workspaceId: record.workspaceId,
          ownerSessionId: sid,
          relPath: params.relative_path
        });
        return ok(`Opened deck ${params.relative_path}.`, { deckId: deck.deckId, slideCount: deck.slides.length });
      }
    }),

    defineTool({
      name: 'presentation_create_deck',
      label: 'Create presentation',
      description: 'Create a new blank deck in the workspace and make it the active deck.',
      parameters: Type.Object({
        title: Type.Optional(Type.String({ description: 'Optional deck title.' }))
      }),
      async execute(_id, params) {
        const sid = sessionRef.current;
        if (!sid) return err('No active session.');
        const record = driver.getSessionRecord(sid);
        const deck = await driver.createDeck({
          workspaceId: record.workspaceId,
          ownerSessionId: sid,
          title: params.title || 'Untitled deck'
        });
        return ok(`Created new deck.`, { deckId: deck.deckId, slideCount: deck.slides.length });
      }
    }),

    defineTool({
      name: 'presentation_get_outline',
      label: 'Get outline',
      description: 'Return a per-slide outline (slide id, title, snippet of body, hidden flag, element ids) for the active deck.',
      parameters: Type.Object({}),
      async execute() {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck. Call presentation_open_deck or presentation_create_deck first.');
        const outline = await driver.getDeckOutline(deckId);
        return ok(`Outline for ${outline.slides.length} slide(s).`, outline);
      }
    }),

    defineTool({
      name: 'presentation_add_slide',
      label: 'Add slide',
      description: 'Insert a new slide. Default position is end. Optional title and body lines.',
      parameters: Type.Object({
        position: Type.Optional(Type.Number({ description: '0-based insertion index. Omit to append.' })),
        title: Type.Optional(Type.String()),
        body: Type.Optional(Type.Array(Type.String(), { description: 'Bullet lines.' }))
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, {
          op: 'addSlide',
          position: typeof params.position === 'number' ? params.position : -1,
          title: params.title || '',
          body: Array.isArray(params.body) ? params.body : []
        });
        return ok('Slide added.', result);
      }
    }),

    defineTool({
      name: 'presentation_delete_slide',
      label: 'Delete slide',
      description: 'Delete a slide by slide id (use presentation_get_outline to find ids).',
      parameters: Type.Object({
        slide_id: Type.String()
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, { op: 'deleteSlide', slideId: params.slide_id });
        return ok('Slide deleted.', result);
      }
    }),

    defineTool({
      name: 'presentation_duplicate_slide',
      label: 'Duplicate slide',
      description: 'Duplicate a slide and place the copy immediately after the original.',
      parameters: Type.Object({
        slide_id: Type.String()
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, { op: 'duplicateSlide', slideId: params.slide_id });
        return ok('Slide duplicated.', result);
      }
    }),

    defineTool({
      name: 'presentation_reorder_slides',
      label: 'Reorder slide',
      description: 'Move a slide to a new 0-based index.',
      parameters: Type.Object({
        slide_id: Type.String(),
        to_index: Type.Number()
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, {
          op: 'reorderSlide', slideId: params.slide_id, toIndex: params.to_index
        });
        return ok('Slide moved.', result);
      }
    }),

    defineTool({
      name: 'presentation_set_text',
      label: 'Set element text',
      description: 'Replace the text of an element on a slide. Provide each paragraph as one string.',
      parameters: Type.Object({
        slide_id: Type.String(),
        element_id: Type.String(),
        paragraphs: Type.Array(Type.String())
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, {
          op: 'setText', slideId: params.slide_id, elementId: params.element_id, paragraphs: params.paragraphs
        });
        return ok('Text updated.', result);
      }
    }),

    defineTool({
      name: 'presentation_add_text_box',
      label: 'Add text box',
      description: 'Add a free-floating text box at the given EMU position (1 inch = 914400 EMU).',
      parameters: Type.Object({
        slide_id: Type.String(),
        x: Type.Optional(Type.Number()),
        y: Type.Optional(Type.Number()),
        w: Type.Optional(Type.Number()),
        h: Type.Optional(Type.Number()),
        text: Type.Optional(Type.String())
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, {
          op: 'addTextBox', slideId: params.slide_id,
          x: params.x, y: params.y, w: params.w, h: params.h, text: params.text || ''
        });
        return ok('Text box added.', result);
      }
    }),

    defineTool({
      name: 'presentation_add_shape',
      label: 'Add shape',
      description: 'Add a basic shape: rect, oval, roundRect, line, arrow.',
      parameters: Type.Object({
        slide_id: Type.String(),
        kind: Type.String({ description: 'rect | oval | roundRect | line | arrow' }),
        x: Type.Optional(Type.Number()),
        y: Type.Optional(Type.Number()),
        w: Type.Optional(Type.Number()),
        h: Type.Optional(Type.Number())
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, {
          op: 'addShape', slideId: params.slide_id, kind: params.kind,
          x: params.x, y: params.y, w: params.w, h: params.h
        });
        return ok('Shape added.', result);
      }
    }),

    defineTool({
      name: 'presentation_remove_element',
      label: 'Remove element',
      description: 'Remove an element from a slide.',
      parameters: Type.Object({
        slide_id: Type.String(),
        element_id: Type.String()
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, {
          op: 'removeElement', slideId: params.slide_id, elementId: params.element_id
        });
        return ok('Element removed.', result);
      }
    }),

    defineTool({
      name: 'presentation_move_element',
      label: 'Move/resize element',
      description: 'Set the EMU position and/or size of an element on a slide.',
      parameters: Type.Object({
        slide_id: Type.String(),
        element_id: Type.String(),
        x: Type.Optional(Type.Number()),
        y: Type.Optional(Type.Number()),
        w: Type.Optional(Type.Number()),
        h: Type.Optional(Type.Number()),
        rotation: Type.Optional(Type.Number({ description: 'Rotation in 60000ths of a degree (OOXML).' }))
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, {
          op: 'moveElement', slideId: params.slide_id, elementId: params.element_id,
          x: params.x, y: params.y, w: params.w, h: params.h, rot: params.rotation
        });
        return ok('Element moved.', result);
      }
    }),

    defineTool({
      name: 'presentation_set_title',
      label: 'Set deck title',
      description: 'Set the document title (shown in PowerPoint File → Info).',
      parameters: Type.Object({
        title: Type.String()
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.applyDeckOperation(deckId, { op: 'setTitle', title: params.title });
        return ok('Title set.', result);
      }
    }),

    defineTool({
      name: 'presentation_save_deck',
      label: 'Save presentation',
      description: 'Persist the deck to disk. On first save, optionally pass a relative path; otherwise reuses the current path.',
      parameters: Type.Object({
        relative_path: Type.Optional(Type.String({ description: 'Relative to workspace dataDir; defaults to presentations/<slug>.pptx.' }))
      }),
      async execute(_id, params) {
        const deckId = getActiveDeck(driver, sessionRef);
        if (!deckId) return err('No active deck.');
        const result = await driver.saveDeck(deckId, { relativePath: params.relative_path });
        return ok('Deck saved.', result);
      }
    })
  ];
}
