// AI command bar — lives at the bottom of the editor pane.
//
// Sends a structured prompt to the active session that includes the docId,
// the current paragraph id (if any), and the user's typed instruction. The
// agent uses the document_* tools to apply edits which round-trip via
// doc:patch SSE events back to renderer.
//
// Mirrors the ppt-editor command-bar shape but focuses on document-flavoured
// onboarding chips ("Tighten this paragraph", "Outline this draft", etc.).

import { state, render } from '../../state/store.js';
import { pi } from '../../services/ipc.js';
import { icons } from './icons.js';

let unbind = null;

const ONBOARDING_CHIPS = [
  { label: 'Outline a brief', prompt: 'Add an outline for a short brief: hook, key points, action items.' },
  { label: 'Status update', prompt: 'Insert a weekly status update template: Highlights, Lowlights, Risks, Next.' },
  { label: 'Polish prose', prompt: 'Tighten every paragraph in this document. Keep meaning, drop filler. Show edits inline.' }
];

const CONTEXT_CHIPS = [
  { label: 'Improve this paragraph', kind: 'paragraph', prompt: 'Tighten this paragraph: clearer verbs, fewer adjectives, no meaning loss.' },
  { label: 'Continue from here', kind: 'paragraph', prompt: 'Add 2–3 more paragraphs continuing the same line of thought.' },
  { label: 'Make this a heading', kind: 'paragraph', prompt: 'Promote this paragraph to a Heading 2 and tighten it to one line.' },
  { label: 'Summarise the document', kind: 'doc', prompt: 'Add a 3-bullet summary at the top of the document.' }
];

export function bindCommandBar(mount) {
  const formEl = mount.querySelector('[data-role="doc-cmdbar"]');
  if (!formEl) return () => {};
  const inputEl = formEl.querySelector('[data-role="doc-cmd-input"]');
  const sendEl = formEl.querySelector('[data-role="doc-cmd-send"]');

  const onSubmit = async (e) => {
    e.preventDefault();
    const text = (inputEl.value || '').trim();
    if (!text) return;
    inputEl.value = '';
    await dispatch(text);
  };
  const onKeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      formEl.dispatchEvent(new Event('submit', { cancelable: true }));
    }
  };
  formEl.addEventListener('submit', onSubmit);
  inputEl.addEventListener('keydown', onKeydown);

  for (const btn of mount.querySelectorAll('[data-role="doc-prompt-chip"]')) {
    btn.addEventListener('click', async () => {
      const prompt = btn.getAttribute('data-prompt') || '';
      if (prompt) await dispatch(prompt);
    });
  }

  unbind = () => {
    formEl.removeEventListener('submit', onSubmit);
    inputEl.removeEventListener('keydown', onKeydown);
  };
  return unbind;
}

async function dispatch(prompt) {
  const docId = state.docEditor.docId;
  if (!docId) return;
  const sid = state.activeSessionId || (state.activeSession && state.activeSession.sessionId);
  if (!sid) {
    pushToolCall({ kind: 'error', label: 'No active session.', ts: Date.now() });
    render();
    return;
  }
  const ctx = buildContext();
  const message = `${ctx}\n\n${prompt}`;
  pushToolCall({ kind: 'user', label: prompt, ts: Date.now() });
  render();
  try {
    await pi.sendMessage(sid, { text: message });
  } catch (err) {
    pushToolCall({ kind: 'error', label: err.message || String(err), ts: Date.now() });
    render();
  }
}

function buildContext() {
  const doc = state.docEditor.doc;
  const docId = state.docEditor.docId;
  const sel = state.docEditor.selectedParagraphId;
  const lines = ['[document context]', `docId: ${docId || '(none)'}`];
  if (doc && doc.title) lines.push(`title: ${doc.title}`);
  if (doc && Array.isArray(doc.paragraphs)) lines.push(`paragraphCount: ${doc.paragraphs.length}`);
  if (sel) lines.push(`selectedParagraph: ${sel}`);
  return lines.join('\n');
}

export function pushToolCall(card) {
  const list = state.docEditor.toolCalls || (state.docEditor.toolCalls = []);
  list.push(card);
  if (list.length > 50) list.splice(0, list.length - 50);
}

export function commandBarHtml() {
  const doc = state.docEditor.doc;
  const calls = state.docEditor.toolCalls || [];
  const empty = !doc || !Array.isArray(doc.paragraphs) || doc.paragraphs.length === 0
    || (doc.paragraphs.length === 1 && (!doc.paragraphs[0].runs || doc.paragraphs[0].runs.every((r) => !(r.text || '').trim())));

  const chips = empty ? ONBOARDING_CHIPS : CONTEXT_CHIPS;
  const chipsHtml = chips.map((c) => `
    <button type="button" class="doc-prompt-chip" data-role="doc-prompt-chip" data-prompt="${escAttr(c.prompt)}">
      <span class="doc-prompt-chip-glyph">${icons.sparkle({ size: 14 })}</span>
      <span class="doc-prompt-chip-label">${escHtml(c.label)}</span>
    </button>
  `).join('');

  const timeline = calls.length ? `<div class="doc-cmdbar-timeline">${calls.map(toolCardHtml).join('')}</div>` : '';

  return `
    <div class="doc-cmdbar-wrap">
      ${timeline}
      <div class="doc-cmdbar-chips">${chipsHtml}</div>
      <form class="doc-cmdbar" data-role="doc-cmdbar" autocomplete="off">
        <span class="doc-cmdbar-glyph" aria-hidden="true">${icons.sparkle({ size: 16 })}</span>
        <input type="text" class="doc-cmdbar-input" data-role="doc-cmd-input"
               placeholder="Ask the agent to draft, rewrite, or restructure…"
               aria-label="Document AI command">
        <button type="submit" class="doc-cmdbar-send" data-role="doc-cmd-send">${icons.send({ size: 16 })}</button>
      </form>
    </div>
  `;
}

function toolCardHtml(c) {
  const cls = `doc-tool-card kind-${c.kind || 'tool'}${c.status ? ` status-${c.status}` : ''}`;
  const glyph = c.kind === 'user' ? '›' :
                c.kind === 'ai' ? icons.sparkle({ size: 12 }) :
                c.status === 'running' ? icons.spinner() :
                c.kind === 'error' ? '!' :
                icons.check({ size: 12 });
  const label = c.label || humaniseToolName(c.toolName) || (c.op || '');
  return `<div class="${cls}"><span class="doc-tool-card-glyph">${glyph}</span><span class="doc-tool-card-label">${escHtml(label)}</span></div>`;
}

export function humaniseToolName(name) {
  if (!name) return '';
  return String(name).replace(/^document_/, '').replace(/_/g, ' ');
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function escAttr(s) {
  return escHtml(s).replace(/"/g, '&quot;');
}
