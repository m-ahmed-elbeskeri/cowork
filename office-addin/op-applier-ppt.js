// PowerPoint op applier — translates `office_ppt_*` tool requests from
// the Cowork backend into PowerPoint.run() Office.js calls. Each handler
// returns a JSON-serialisable result that the bridge forwards back as
// the tool's `result` payload.
//
// Office.js conventions:
//   · `PowerPoint.run(async (ctx) => { ... })` opens an isolated batch
//     context. Loaded properties are not available until ctx.sync().
//   · Slides have a stable string `id`. Index is positional and changes
//     on insert/delete — never use index as the agent's identity.
//   · Layouts and master slides come from the deck's slide-master XML;
//     for a brand-new slide we use the default layout from slideMaster1
//     unless the agent specifies a layout name.
//
// Reference: https://learn.microsoft.com/en-us/javascript/api/powerpoint
//
// What we DO NOT support yet (the agent will get a clean error if it
// tries): images, tables, shape geometry, animations. The agent's system
// prompt only advertises the tools below, so this is a non-issue in
// practice.

const PPT_BLANK_LAYOUT_HINTS = ['Blank', 'Title and Content', 'Title Slide'];

export const pptHandlers = {
  async office_ppt_get_outline() {
    return PowerPoint.run(async (ctx) => {
      const slides = ctx.presentation.slides;
      slides.load('items/id,items/index');
      await ctx.sync();

      // Walk each slide's shapes to grab title + body text. Office.js does
      // not expose a "title placeholder" abstraction directly — we use the
      // shape with `placeholderFormat.type === 'Title' | 'CenteredTitle'`,
      // and fall back to the first text-bearing shape if no title exists.
      const out = [];
      for (let i = 0; i < slides.items.length; i++) {
        const slide = slides.items[i];
        const shapes = slide.shapes;
        shapes.load('items/id,items/name,items/type,items/textFrame');
        await ctx.sync();

        const shapeData = [];
        for (const sh of shapes.items) {
          // textFrame is undefined for non-text shapes (images, charts).
          if (!sh.textFrame || !sh.textFrame.hasText) {
            shapeData.push({ id: sh.id, name: sh.name, kind: sh.type, text: '' });
            continue;
          }
          sh.textFrame.textRange.load('text');
        }
        await ctx.sync();
        for (const sh of shapes.items) {
          if (sh.textFrame && sh.textFrame.hasText) {
            shapeData.push({
              id: sh.id,
              name: sh.name,
              kind: sh.type,
              text: sh.textFrame.textRange.text || ''
            });
          }
        }

        // Title heuristic: a shape whose name starts with "Title" wins;
        // otherwise the first shape with text. This matches what the user
        // sees when they type into the title placeholder in PowerPoint.
        const titleShape = shapeData.find((s) => /^title/i.test(s.name)) || shapeData.find((s) => s.text);
        const bodyShapes = shapeData.filter((s) => s !== titleShape && s.text);

        out.push({
          slideId: slide.id,
          index: i,
          title: titleShape ? titleShape.text.trim() : '',
          body: bodyShapes
            .map((s) => s.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
            .flat(),
          shapeCount: shapeData.length,
        });
      }
      return { slideCount: out.length, slides: out };
    });
  },

  async office_ppt_add_slide({ position, title, body, layout }) {
    return PowerPoint.run(async (ctx) => {
      // Office.js insertSlidesFromBase64 / addSlide() varies across hosts.
      // The cross-host call is `slides.add()` which creates a slide using
      // the default layout. Specifying a custom layout requires looking it
      // up by name on the slide masters.
      const slides = ctx.presentation.slides;
      let layoutObj = null;
      if (layout) {
        const masters = ctx.presentation.slideMasters;
        masters.load('items/id,items/layouts/items/id,items/layouts/items/name');
        await ctx.sync();
        for (const master of masters.items) {
          for (const lyt of master.layouts.items) {
            if (lyt.name === layout || PPT_BLANK_LAYOUT_HINTS.includes(lyt.name)) {
              layoutObj = lyt;
              break;
            }
          }
          if (layoutObj) break;
        }
      }
      const opts = layoutObj ? { slideLayout: layoutObj } : undefined;
      const newSlide = slides.add(opts);
      newSlide.load('id');
      await ctx.sync();

      // Position: if explicit and not at the end, use moveTo(). Office.js
      // doesn't accept a position argument on add(); we always append then
      // optionally reorder.
      slides.load('items/id');
      await ctx.sync();
      if (typeof position === 'number' && position >= 0 && position < slides.items.length - 1) {
        // moveTo(targetIndex) is 0-based.
        newSlide.moveTo(position);
        await ctx.sync();
      }

      // Apply title / body via setSlideContent helpers reused by the
      // setter ops below.
      if (title) await applyTitle(ctx, newSlide.id, title);
      if (Array.isArray(body) && body.length) await applyBody(ctx, newSlide.id, body);

      return { slideId: newSlide.id };
    });
  },

  async office_ppt_delete_slide({ slideId }) {
    return PowerPoint.run(async (ctx) => {
      const slides = ctx.presentation.slides;
      slides.load('items/id');
      await ctx.sync();
      if (slides.items.length <= 1) {
        throw new Error('Cannot delete the only slide.');
      }
      const target = slides.items.find((s) => s.id === slideId);
      if (!target) throw new Error(`Slide ${slideId} not found`);
      target.delete();
      await ctx.sync();
      return { deleted: slideId };
    });
  },

  async office_ppt_set_slide_title({ slideId, title }) {
    return PowerPoint.run(async (ctx) => {
      await applyTitle(ctx, slideId, title);
      return { slideId, title };
    });
  },

  async office_ppt_set_slide_body({ slideId, body }) {
    if (!Array.isArray(body)) throw new Error('body must be an array of strings');
    return PowerPoint.run(async (ctx) => {
      await applyBody(ctx, slideId, body);
      return { slideId, lines: body.length };
    });
  },

  async office_ppt_add_bullet({ slideId, text }) {
    return PowerPoint.run(async (ctx) => {
      // Read the current body, append a line, write back.
      const slide = ctx.presentation.slides.getItem(slideId);
      const shapes = slide.shapes;
      shapes.load('items/id,items/name,items/textFrame');
      await ctx.sync();
      const body = pickBodyShape(shapes.items);
      if (!body) {
        // No body placeholder — fall back to creating one as a fresh text box.
        const tb = shapes.addTextBox(text, { left: 36, top: 144, width: 648, height: 360 });
        await ctx.sync();
        return { slideId, appendedAs: 'new-text-box', shapeId: tb.id };
      }
      body.textFrame.textRange.load('text');
      await ctx.sync();
      const existing = body.textFrame.textRange.text || '';
      const next = existing.trim() ? `${existing.replace(/\s+$/, '')}\n${text}` : text;
      body.textFrame.textRange.text = next;
      await ctx.sync();
      return { slideId, appendedAs: 'existing-body' };
    });
  },

  async office_ppt_select_slide({ slideId }) {
    return PowerPoint.run(async (ctx) => {
      const slide = ctx.presentation.slides.getItem(slideId);
      // setSelectedSlides takes an array of slide ids.
      ctx.presentation.setSelectedSlides([slide.id]);
      await ctx.sync();
      return { focused: slideId };
    });
  },
};

// ─── helpers ────────────────────────────────────────────────────────────

async function applyTitle(ctx, slideId, title) {
  const slide = ctx.presentation.slides.getItem(slideId);
  const shapes = slide.shapes;
  shapes.load('items/id,items/name,items/textFrame');
  await ctx.sync();

  let titleShape = pickTitleShape(shapes.items);
  if (!titleShape) {
    // Add a fresh title text box if the layout has no title placeholder.
    titleShape = shapes.addTextBox(title, { left: 36, top: 36, width: 648, height: 80 });
    await ctx.sync();
    return;
  }
  titleShape.textFrame.textRange.text = title;
  await ctx.sync();
}

async function applyBody(ctx, slideId, body) {
  const slide = ctx.presentation.slides.getItem(slideId);
  const shapes = slide.shapes;
  shapes.load('items/id,items/name,items/textFrame');
  await ctx.sync();

  let bodyShape = pickBodyShape(shapes.items);
  const text = body.join('\n');
  if (!bodyShape) {
    shapes.addTextBox(text, { left: 36, top: 144, width: 648, height: 360 });
    await ctx.sync();
    return;
  }
  bodyShape.textFrame.textRange.text = text;
  await ctx.sync();
}

// Title is the shape whose name begins with "Title". PowerPoint's default
// placeholders are named "Title 1", "Title 2", "Centered Title", etc.
function pickTitleShape(items) {
  return items.find((s) => /^title|^centered title/i.test(s.name) && s.textFrame);
}

// Body is the first non-title shape that has a textFrame. We don't care
// whether it's "Content Placeholder 2" or "Subtitle 1" — the agent thinks
// in body bullets, not in placeholder taxonomy.
function pickBodyShape(items) {
  return items.find((s) => s.textFrame && !/^title|^centered title/i.test(s.name));
}
