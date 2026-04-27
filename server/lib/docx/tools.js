// Custom tools the agent can call to drive document mutations.
//
// Mirrors server/lib/pptx/tools.js. Every tool routes through driver methods
// (which themselves go through withDocLock for serialised application). The
// agent never edits the in-memory zip directly — it always asks the driver
// via its public API.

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

function getActiveDoc(driver, sessionRef) {
  const sid = sessionRef.current;
  if (!sid) return null;
  return driver.getActiveDocForSession(sid);
}

export function createDocumentTools({ driver, sessionRef }) {
  return [
    defineTool({
      name: 'document_list_documents',
      label: 'List documents',
      description: 'List every .docx document in the active workspace, with id, filename, paragraph count, and last-modified time.',
      parameters: Type.Object({}),
      async execute() {
        const sid = sessionRef.current;
        if (!sid) return err('No active session.');
        const record = driver.getSessionRecord(sid);
        const docs = await driver.listWorkspaceDocs(record.workspaceId);
        return ok(`Found ${docs.length} document(s).`, docs);
      }
    }),

    defineTool({
      name: 'document_open_document',
      label: 'Open document',
      description: 'Open a .docx by relative path (e.g. "documents/notes.docx") so subsequent document_* tools edit it.',
      parameters: Type.Object({
        relative_path: Type.String({ description: 'Path inside the workspace, e.g. "documents/notes.docx".' })
      }),
      async execute(_id, params) {
        const sid = sessionRef.current;
        if (!sid) return err('No active session.');
        const record = driver.getSessionRecord(sid);
        const doc = await driver.openDoc({
          workspaceId: record.workspaceId,
          ownerSessionId: sid,
          relPath: params.relative_path
        });
        return ok(`Opened document ${params.relative_path}.`, {
          docId: doc.docId,
          paragraphCount: doc.paragraphs.length
        });
      }
    }),

    defineTool({
      name: 'document_create_document',
      label: 'Create document',
      description: 'Create a new blank .docx in the workspace and make it the active document.',
      parameters: Type.Object({
        title: Type.Optional(Type.String({ description: 'Optional document title.' }))
      }),
      async execute(_id, params) {
        const sid = sessionRef.current;
        if (!sid) return err('No active session.');
        const record = driver.getSessionRecord(sid);
        const doc = await driver.createDoc({
          workspaceId: record.workspaceId,
          ownerSessionId: sid,
          title: params.title || 'Untitled document'
        });
        return ok('Created new document.', {
          docId: doc.docId,
          paragraphCount: doc.paragraphs.length
        });
      }
    }),

    defineTool({
      name: 'document_get_outline',
      label: 'Get outline',
      description: 'Return a per-paragraph outline (id, style, plain-text snippet) for the active document. Use this before issuing document_set_text or document_set_paragraph_style so you have stable paragraph ids.',
      parameters: Type.Object({}),
      async execute() {
        const docId = getActiveDoc(driver, sessionRef);
        if (!docId) return err('No active document. Call document_open_document or document_create_document first.');
        const outline = await driver.getDocOutline(docId);
        return ok(`Outline for ${outline.paragraphs.length} paragraph(s).`, outline);
      }
    }),

    defineTool({
      name: 'document_set_text',
      label: 'Set paragraph text',
      description: 'Replace the text of a paragraph. Pass `text` for a single plain-text run, or `runs` for fine-grained styling. Newlines inside `text` become soft line breaks; for new paragraphs use document_insert_paragraph.',
      parameters: Type.Object({
        paragraph_id: Type.String(),
        text: Type.Optional(Type.String()),
        runs: Type.Optional(Type.Array(Type.Object({
          text: Type.String(),
          bold: Type.Optional(Type.Boolean()),
          italic: Type.Optional(Type.Boolean()),
          underline: Type.Optional(Type.Boolean()),
          strike: Type.Optional(Type.Boolean())
        })))
      }),
      async execute(_id, params) {
        const docId = getActiveDoc(driver, sessionRef);
        if (!docId) return err('No active document.');
        const result = await driver.applyDocOperation(docId, {
          op: 'setParagraphText',
          paragraphId: params.paragraph_id,
          paragraphs: params.text != null ? [params.text] : undefined,
          runs: Array.isArray(params.runs) ? params.runs : undefined
        });
        return ok('Text updated.', result);
      }
    }),

    defineTool({
      name: 'document_set_paragraph_style',
      label: 'Set paragraph style',
      description: 'Set a paragraph\'s style. Known styles: Normal, Title, Heading1, Heading2, Heading3, ListParagraph. Optional alignment (left|center|right|both) and listLevel (0..3).',
      parameters: Type.Object({
        paragraph_id: Type.String(),
        style: Type.Optional(Type.String()),
        alignment: Type.Optional(Type.String()),
        list_level: Type.Optional(Type.Number())
      }),
      async execute(_id, params) {
        const docId = getActiveDoc(driver, sessionRef);
        if (!docId) return err('No active document.');
        const result = await driver.applyDocOperation(docId, {
          op: 'setParagraphStyle',
          paragraphId: params.paragraph_id,
          style: params.style,
          alignment: params.alignment,
          listLevel: params.list_level
        });
        return ok('Style updated.', result);
      }
    }),

    defineTool({
      name: 'document_insert_paragraph',
      label: 'Insert paragraph',
      description: 'Insert a new paragraph after the given paragraph_id (omit to append). Optional style, alignment, listLevel.',
      parameters: Type.Object({
        after_paragraph_id: Type.Optional(Type.String()),
        at_index: Type.Optional(Type.Number()),
        style: Type.Optional(Type.String()),
        text: Type.Optional(Type.String()),
        alignment: Type.Optional(Type.String()),
        list_level: Type.Optional(Type.Number())
      }),
      async execute(_id, params) {
        const docId = getActiveDoc(driver, sessionRef);
        if (!docId) return err('No active document.');
        const result = await driver.applyDocOperation(docId, {
          op: 'insertParagraph',
          afterParagraphId: params.after_paragraph_id,
          atIndex: params.at_index,
          style: params.style || 'Normal',
          text: params.text || '',
          alignment: params.alignment,
          listLevel: params.list_level
        });
        return ok('Paragraph inserted.', result);
      }
    }),

    defineTool({
      name: 'document_delete_paragraph',
      label: 'Delete paragraph',
      description: 'Delete a paragraph by id. If it is the last paragraph in the document, the paragraph is emptied (Word requires at least one).',
      parameters: Type.Object({
        paragraph_id: Type.String()
      }),
      async execute(_id, params) {
        const docId = getActiveDoc(driver, sessionRef);
        if (!docId) return err('No active document.');
        const result = await driver.applyDocOperation(docId, {
          op: 'deleteParagraph',
          paragraphId: params.paragraph_id
        });
        return ok('Paragraph deleted.', result);
      }
    }),

    defineTool({
      name: 'document_move_paragraph',
      label: 'Move paragraph',
      description: 'Move a paragraph to a new 0-based index in the document.',
      parameters: Type.Object({
        paragraph_id: Type.String(),
        to_index: Type.Number()
      }),
      async execute(_id, params) {
        const docId = getActiveDoc(driver, sessionRef);
        if (!docId) return err('No active document.');
        const result = await driver.applyDocOperation(docId, {
          op: 'moveParagraph',
          paragraphId: params.paragraph_id,
          toIndex: params.to_index
        });
        return ok('Paragraph moved.', result);
      }
    }),

    defineTool({
      name: 'document_set_title',
      label: 'Set document title',
      description: 'Set the document title (shown in Word File → Info / docProps/core.xml dc:title).',
      parameters: Type.Object({
        title: Type.String()
      }),
      async execute(_id, params) {
        const docId = getActiveDoc(driver, sessionRef);
        if (!docId) return err('No active document.');
        const result = await driver.applyDocOperation(docId, { op: 'setTitle', title: params.title });
        return ok('Title set.', result);
      }
    }),

    defineTool({
      name: 'document_save_document',
      label: 'Save document',
      description: 'Persist the document to disk. On first save, optionally pass a relative path; otherwise reuses the current path.',
      parameters: Type.Object({
        relative_path: Type.Optional(Type.String({ description: 'Relative to workspace dataDir; defaults to documents/<slug>.docx.' }))
      }),
      async execute(_id, params) {
        const docId = getActiveDoc(driver, sessionRef);
        if (!docId) return err('No active document.');
        const result = await driver.saveDoc(docId, { relativePath: params.relative_path });
        return ok('Document saved.', result);
      }
    })
  ];
}
