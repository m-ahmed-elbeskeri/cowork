// Tools the Claude agent calls when it's editing the user's open Word /
// PowerPoint window. Each tool short-circuits the in-memory zip pipeline
// used by the in-app editor (server/lib/{pptx,docx}/tools.js) and instead
// sends a `tool_request` envelope over the Office bridge to the connected
// add-in, which applies it via Office.js and returns the result.
//
// The agent never knows whether it's editing an in-memory zip or a live
// Office document — both surfaces look like normal `defineTool()` results.
// We expose the office_* family ALONGSIDE the existing presentation_* /
// document_* tools so a single chat session can switch hosts on the fly:
//   · if a deck/doc is open in the in-app editor, the agent reaches for
//     presentation_* / document_* (the in-app system prompt biases it);
//   · if an Office add-in is paired with the session, the bridge's system
//     prompt (see ws-server.js → officeSystemPrompt) biases the agent
//     toward office_* tools.
//
// All tools follow the same shape:
//   1. Look up the bridge connection for this session.
//   2. Call registry.callTool(sessionId, toolName, params) — returns when
//      the add-in's Office.js handler resolves.
//   3. Wrap the result in the `defineTool` text-content shape.
//
// Errors propagate cleanly: a missing connection becomes a tool error
// ("No Office host attached") rather than a thrown exception, so the agent
// can recover (e.g. fall back to telling the user to open Office).

import { Type } from '@mariozechner/pi-ai';
import { defineTool } from '@mariozechner/pi-coding-agent';
import { officeBridge } from './registry.js';

function ok(text, payload) {
  return {
    content: [
      { type: 'text', text: payload != null ? `${text}\n${JSON.stringify(payload, null, 2)}` : text }
    ]
  };
}

function err(text) {
  return { content: [{ type: 'text', text: `Error: ${text}` }], isError: true };
}

// Wrap registry.callTool so every tool body is one line; on rejection we
// turn the error into the tool-result shape the agent expects.
async function callTool(sessionRef, toolName, params, okMessage) {
  const sid = sessionRef.current;
  if (!sid) return err('No active session.');
  try {
    const result = await officeBridge.callTool(sid, toolName, params);
    return ok(okMessage, result);
  } catch (e) {
    return err(e.message || String(e));
  }
}

export function createOfficeBridgeTools({ sessionRef }) {
  if (!sessionRef || typeof sessionRef !== 'object') {
    throw new Error('createOfficeBridgeTools: sessionRef required');
  }

  return [
    // ─── PowerPoint ────────────────────────────────────────────────────

    defineTool({
      name: 'office_ppt_get_outline',
      label: 'PPT (live): get outline',
      description: 'Return the full outline of the open PowerPoint deck (slide index, slide id, title, body text, hidden flag) by walking Office.js. Call this BEFORE any other office_ppt_* tool so you have stable slide ids.',
      parameters: Type.Object({}),
      async execute() {
        return callTool(sessionRef, 'office_ppt_get_outline', {}, 'Outline fetched.');
      }
    }),

    defineTool({
      name: 'office_ppt_add_slide',
      label: 'PPT (live): add slide',
      description: 'Insert a new slide in the open PowerPoint deck. Default position is the end. Optional title and bullet body. Returns the new slide id.',
      parameters: Type.Object({
        position: Type.Optional(Type.Number({ description: '0-based insertion index. Omit to append.' })),
        title:    Type.Optional(Type.String()),
        body:     Type.Optional(Type.Array(Type.String(), { description: 'Bullet lines for the body placeholder.' })),
        layout:   Type.Optional(Type.String({ description: 'Layout name (e.g. "Title and Content"). Defaults to the host\'s blank layout.' })),
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_ppt_add_slide', params || {}, 'Slide added.');
      }
    }),

    defineTool({
      name: 'office_ppt_delete_slide',
      label: 'PPT (live): delete slide',
      description: 'Delete a slide by slide id (use office_ppt_get_outline first to find ids). The deck cannot be empty — deleting the last slide will fail.',
      parameters: Type.Object({
        slide_id: Type.String()
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_ppt_delete_slide', { slideId: params.slide_id }, 'Slide deleted.');
      }
    }),

    defineTool({
      name: 'office_ppt_set_slide_title',
      label: 'PPT (live): set slide title',
      description: 'Replace the title placeholder text on a slide. If the slide has no title placeholder, one is added.',
      parameters: Type.Object({
        slide_id: Type.String(),
        title: Type.String()
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_ppt_set_slide_title',
          { slideId: params.slide_id, title: params.title }, 'Title set.');
      }
    }),

    defineTool({
      name: 'office_ppt_set_slide_body',
      label: 'PPT (live): set slide body',
      description: 'Replace the body placeholder bullets on a slide. Provide each bullet as one string in the array.',
      parameters: Type.Object({
        slide_id: Type.String(),
        body: Type.Array(Type.String())
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_ppt_set_slide_body',
          { slideId: params.slide_id, body: params.body }, 'Body updated.');
      }
    }),

    defineTool({
      name: 'office_ppt_add_bullet',
      label: 'PPT (live): append bullet',
      description: 'Append a single bullet line to a slide\'s body placeholder.',
      parameters: Type.Object({
        slide_id: Type.String(),
        text: Type.String()
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_ppt_add_bullet',
          { slideId: params.slide_id, text: params.text }, 'Bullet appended.');
      }
    }),

    defineTool({
      name: 'office_ppt_select_slide',
      label: 'PPT (live): focus slide',
      description: 'Scroll the open PowerPoint window so the given slide is visible to the user. Useful before describing what you just edited.',
      parameters: Type.Object({
        slide_id: Type.String()
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_ppt_select_slide', { slideId: params.slide_id }, 'Slide focused.');
      }
    }),

    // ─── Word ──────────────────────────────────────────────────────────

    defineTool({
      name: 'office_doc_get_outline',
      label: 'DOC (live): get outline',
      description: 'Return the paragraph outline (paragraph id, style, text snippet) of the open Word document. Call this BEFORE other office_doc_* tools so you have stable paragraph ids.',
      parameters: Type.Object({}),
      async execute() {
        return callTool(sessionRef, 'office_doc_get_outline', {}, 'Outline fetched.');
      }
    }),

    defineTool({
      name: 'office_doc_insert_paragraph',
      label: 'DOC (live): insert paragraph',
      description: 'Insert a paragraph into the open Word document. `after` is the paragraph id to place the new one after; omit to append at the end. `style` is the Word style name (Normal, Heading 1, Heading 2, Title, etc.).',
      parameters: Type.Object({
        text: Type.String(),
        after: Type.Optional(Type.String()),
        style: Type.Optional(Type.String())
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_doc_insert_paragraph', params || {}, 'Paragraph inserted.');
      }
    }),

    defineTool({
      name: 'office_doc_set_paragraph_text',
      label: 'DOC (live): replace paragraph text',
      description: 'Replace the entire text of an existing paragraph (use office_doc_get_outline first to find the paragraph id).',
      parameters: Type.Object({
        paragraph_id: Type.String(),
        text: Type.String()
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_doc_set_paragraph_text',
          { paragraphId: params.paragraph_id, text: params.text }, 'Paragraph text updated.');
      }
    }),

    defineTool({
      name: 'office_doc_apply_heading',
      label: 'DOC (live): apply heading style',
      description: 'Apply a Word style (Heading 1, Heading 2, Heading 3, Title, Subtitle, Normal) to a paragraph by id.',
      parameters: Type.Object({
        paragraph_id: Type.String(),
        style: Type.String({ description: 'Heading 1 | Heading 2 | Heading 3 | Title | Subtitle | Normal' })
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_doc_apply_heading',
          { paragraphId: params.paragraph_id, style: params.style }, 'Style applied.');
      }
    }),

    defineTool({
      name: 'office_doc_delete_paragraph',
      label: 'DOC (live): delete paragraph',
      description: 'Delete a paragraph by id from the open Word document. The document cannot be left empty — deleting the only paragraph will fail.',
      parameters: Type.Object({
        paragraph_id: Type.String()
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_doc_delete_paragraph',
          { paragraphId: params.paragraph_id }, 'Paragraph deleted.');
      }
    }),

    defineTool({
      name: 'office_doc_replace_all',
      label: 'DOC (live): find/replace',
      description: 'Find every occurrence of `find` in the open Word document and replace it with `replace`. Returns the count of replacements made.',
      parameters: Type.Object({
        find: Type.String(),
        replace: Type.String(),
        match_case: Type.Optional(Type.Boolean())
      }),
      async execute(_id, params) {
        return callTool(sessionRef, 'office_doc_replace_all', {
          find: params.find,
          replace: params.replace,
          matchCase: !!params.match_case
        }, 'Replace complete.');
      }
    }),
  ];
}
