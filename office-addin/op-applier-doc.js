// Word op applier — translates `office_doc_*` tool requests into
// Word.run() Office.js calls. Mirrors op-applier-ppt.js in shape so the
// task-pane dispatcher can pick a handler from one combined registry.
//
// Word.js conventions:
//   · Body paragraphs live on `ctx.document.body.paragraphs`. They have
//     no exposed numeric `id` like PowerPoint — but the API does expose a
//     stable `uniqueLocalId` (string GUID) that the agent can use.
//   · Style assignment is by name: 'Heading 1', 'Heading 2', 'Title',
//     'Subtitle', 'Normal'. Custom styles work too if the document
//     defines them.
//   · `paragraph.insertParagraph(text, location)` returns the new para.
//
// Reference: https://learn.microsoft.com/en-us/javascript/api/word

const VALID_STYLES = new Set([
  'Normal', 'Title', 'Subtitle',
  'Heading 1', 'Heading 2', 'Heading 3',
  'Heading 4', 'Heading 5', 'Heading 6',
  'Quote', 'Intense Quote', 'List Paragraph'
]);

export const docHandlers = {
  async office_doc_get_outline() {
    return Word.run(async (ctx) => {
      const paragraphs = ctx.document.body.paragraphs;
      paragraphs.load('items/text,items/style,items/uniqueLocalId');
      await ctx.sync();

      const out = paragraphs.items.map((p, idx) => ({
        paragraphId: p.uniqueLocalId,
        index: idx,
        style: p.style || 'Normal',
        text: p.text || ''
      }));
      return { paragraphCount: out.length, paragraphs: out };
    });
  },

  async office_doc_insert_paragraph({ text, after, style }) {
    if (typeof text !== 'string') throw new Error('text required');
    if (style && !VALID_STYLES.has(style)) {
      throw new Error(`Unknown style: "${style}". Valid: ${[...VALID_STYLES].join(', ')}`);
    }
    return Word.run(async (ctx) => {
      let inserted;
      if (after) {
        const target = await findParagraph(ctx, after);
        // Word.InsertLocation.after places the new para right below the target.
        inserted = target.insertParagraph(text, Word.InsertLocation.after);
      } else {
        // Append to the document end.
        inserted = ctx.document.body.insertParagraph(text, Word.InsertLocation.end);
      }
      if (style) inserted.style = style;
      inserted.load('uniqueLocalId,text,style');
      await ctx.sync();
      return {
        paragraphId: inserted.uniqueLocalId,
        text: inserted.text,
        style: inserted.style
      };
    });
  },

  async office_doc_set_paragraph_text({ paragraphId, text }) {
    if (typeof text !== 'string') throw new Error('text required');
    return Word.run(async (ctx) => {
      const target = await findParagraph(ctx, paragraphId);
      // Replace the entire text. `insertText` with InsertLocation.replace
      // is the documented idiom — clear() + insertText would lose style.
      target.insertText(text, Word.InsertLocation.replace);
      target.load('text');
      await ctx.sync();
      return { paragraphId, text: target.text };
    });
  },

  async office_doc_apply_heading({ paragraphId, style }) {
    if (!VALID_STYLES.has(style)) {
      throw new Error(`Unknown style: "${style}". Valid: ${[...VALID_STYLES].join(', ')}`);
    }
    return Word.run(async (ctx) => {
      const target = await findParagraph(ctx, paragraphId);
      target.style = style;
      await ctx.sync();
      return { paragraphId, style };
    });
  },

  async office_doc_delete_paragraph({ paragraphId }) {
    return Word.run(async (ctx) => {
      const paragraphs = ctx.document.body.paragraphs;
      paragraphs.load('items/uniqueLocalId');
      await ctx.sync();
      if (paragraphs.items.length <= 1) {
        throw new Error('Cannot delete the only paragraph.');
      }
      const target = paragraphs.items.find((p) => p.uniqueLocalId === paragraphId);
      if (!target) throw new Error(`Paragraph ${paragraphId} not found`);
      target.delete();
      await ctx.sync();
      return { deleted: paragraphId };
    });
  },

  async office_doc_replace_all({ find, replace, matchCase }) {
    if (typeof find !== 'string' || !find) throw new Error('find required');
    if (typeof replace !== 'string') throw new Error('replace required');
    return Word.run(async (ctx) => {
      // Word.Body.search returns a RangeCollection. We walk it and replace
      // each range — Word doesn't have a built-in replaceAll; that's what
      // the UI's Find & Replace dialog wraps for us.
      const body = ctx.document.body;
      const matches = body.search(find, { matchCase: !!matchCase });
      matches.load('items/text');
      await ctx.sync();
      const count = matches.items.length;
      for (const range of matches.items) {
        range.insertText(replace, Word.InsertLocation.replace);
      }
      await ctx.sync();
      return { replaced: count };
    });
  },
};

// ─── helpers ────────────────────────────────────────────────────────────

// Find a paragraph by uniqueLocalId. Word does NOT expose
// getByUniqueLocalId, so we load all paragraphs and scan. For documents
// with thousands of paragraphs this is O(n); acceptable because the agent
// is bandwidth-bound (one tool call ≈ one human keystroke), not CPU-bound.
async function findParagraph(ctx, paragraphId) {
  const paragraphs = ctx.document.body.paragraphs;
  paragraphs.load('items/uniqueLocalId');
  await ctx.sync();
  const target = paragraphs.items.find((p) => p.uniqueLocalId === paragraphId);
  if (!target) throw new Error(`Paragraph ${paragraphId} not found`);
  return target;
}
