// AI chat side-panel for the document editor. Mirrors features/ppt-editor/
// chat-pane.js but uses the doc command-bar's existing dispatch + tool-card
// renderer so we don't duplicate the message protocol.
//
// Layout: header / scrolling timeline body / sticky footer with chips and
// prompt textarea. Collapses to a thin rail (sparkle button) on demand.

import { state, render } from '../../state/store.js';
import { pi } from '../../services/ipc.js';
import { icons } from './icons.js';
import { humaniseToolName, pushToolCall } from './command-bar.js';

const ONBOARDING_CHIPS = [
  { label: 'Outline a brief',  prompt: 'Add an outline for a short brief: hook, key points, action items.' },
  { label: 'Status update',    prompt: 'Insert a weekly status update template: Highlights, Lowlights, Risks, Next.' },
  { label: 'Polish prose',     prompt: 'Tighten every paragraph in this document. Keep meaning, drop filler. Show edits inline.' }
];

const CONTEXT_CHIPS = [
  { label: 'Improve paragraph', prompt: 'Tighten this paragraph: clearer verbs, fewer adjectives, no meaning loss.' },
  { label: 'Continue from here', prompt: 'Add 2–3 more paragraphs continuing the same line of thought.' },
  { label: 'Make a heading',    prompt: 'Promote this paragraph to a Heading 2 and tighten it to one line.' },
  { label: 'Summarise',         prompt: 'Add a 3-bullet summary at the top of the document.' }
];

export function renderDocChatPane() {
  const collapsed = !!state.docEditor.chatPaneCollapsed;
  if (collapsed) {
    return [
      `<aside class="doc-chat doc-chat-collapsed" aria-label="AI assistant (collapsed)">`,
      `<button type="button" class="doc-chat-expand" data-action="doc-chat-toggle" title="Open AI chat">${icons.sparkle({ size: 16 })}</button>`,
      `</aside>`
    ].join('');
  }

  const doc = state.docEditor.doc;
  const empty = !doc || !Array.isArray(doc.paragraphs) || doc.paragraphs.length === 0
    || (doc.paragraphs.length === 1 && (!doc.paragraphs[0].runs || doc.paragraphs[0].runs.every((r) => !(r.text || '').trim())));
  const calls = state.docEditor.toolCalls || [];

  return [
    `<aside class="doc-chat" aria-label="AI assistant">`,
    `<header class="doc-chat-head">`,
    `<span class="doc-chat-eyebrow">${icons.sparkle({ size: 14 })}<span>AI assistant</span></span>`,
    `<div class="doc-chat-head-actions">`,
    `<button type="button" class="doc-topbar-btn doc-chat-collapse-btn" data-action="doc-chat-toggle" title="Collapse chat" aria-label="Collapse chat">${icons.close({ size: 14 })}</button>`,
    `</div>`,
    `</header>`,

    `<div class="doc-chat-body" data-role="doc-chat-body">`,
    calls.length ? renderTimeline(calls) : renderEmptyOrOnboarding(empty),
    `</div>`,

    renderFooter(empty),
    `</aside>`
  ].join('');
}

function renderEmptyOrOnboarding(empty) {
  if (!empty) {
    return `<div class="doc-chat-empty">No activity yet — ask the agent to draft, restructure, or polish content.</div>`;
  }
  return `<div class="doc-chat-onboarding">
    <p class="doc-chat-onboarding-hint">Ask the agent to draft, restructure, or polish your document. Use the chips to load a starter prompt.</p>
  </div>`;
}

function renderTimeline(calls) {
  return `<div class="doc-chat-timeline" role="log" aria-label="AI activity">${
    calls.map((c) => renderCard(c)).join('')
  }</div>`;
}

function renderCard(c) {
  const cls = `doc-tool-card kind-${c.kind || 'tool'}${c.status ? ` status-${c.status}` : ''}`;
  const glyph = c.kind === 'user' ? '›' :
                c.kind === 'ai' ? icons.sparkle({ size: 12 }) :
                c.status === 'running' ? icons.spinner() :
                c.kind === 'error' ? '!' :
                icons.check({ size: 12 });
  const label = c.label || humaniseToolName(c.toolName) || (c.op || '');
  return `<div class="${cls}"><span class="doc-tool-card-glyph">${glyph}</span><span class="doc-tool-card-label">${escHtml(label)}</span></div>`;
}

function renderFooter(empty) {
  const focused = state.docEditor.commandBarFocused;
  const chips = empty ? ONBOARDING_CHIPS : CONTEXT_CHIPS;
  const chipsHtml = chips.map((c) => `
    <button type="button" class="doc-prompt-chip" data-role="doc-prompt-chip" data-prompt="${escAttr(c.prompt)}">
      <span class="doc-prompt-chip-glyph">${icons.sparkle({ size: 12 })}</span>
      <span class="doc-prompt-chip-label">${escHtml(c.label)}</span>
    </button>
  `).join('');

  const sel = state.docEditor.selectedParagraphId;
  const ctxLabel = sel ? `Cursor in paragraph` : 'Whole document';

  return [
    `<footer class="doc-chat-footer${focused ? ' is-focused' : ''}">`,
    `<div class="doc-chat-chips">${chipsHtml}</div>`,
    `<form class="doc-chat-form" data-role="doc-chat-form">`,
    `<span class="doc-chat-context">${icons.sparkle({ size: 12 })}<span>${escHtml(ctxLabel)}</span></span>`,
    `<textarea class="doc-chat-input" data-role="doc-chat-input" rows="1"`,
    `  placeholder="Ask the agent to draft, rewrite, or restructure…"`,
    `  aria-label="Document AI command"></textarea>`,
    `<button type="submit" class="doc-chat-send" data-role="doc-chat-send" title="Send (Enter)">${icons.send({ size: 14 })}<span>Send</span></button>`,
    `</form>`,
    `</footer>`
  ].join('');
}

export function bindDocChatPane(root) {
  if (!root) return () => {};

  function onToggle(e) {
    const btn = e.target.closest('[data-action="doc-chat-toggle"]');
    if (!btn) return;
    state.docEditor.chatPaneCollapsed = !state.docEditor.chatPaneCollapsed;
    render();
  }
  root.addEventListener('click', onToggle);

  if (root.classList.contains('doc-chat-collapsed')) {
    return () => root.removeEventListener('click', onToggle);
  }

  const form = root.querySelector('[data-role="doc-chat-form"]');
  const input = root.querySelector('[data-role="doc-chat-input"]');
  if (!form || !input) return () => root.removeEventListener('click', onToggle);

  function autosize() {
    input.style.height = 'auto';
    const h = Math.min(input.scrollHeight, 200);
    input.style.height = h + 'px';
  }
  function onInput() { autosize(); }
  function onFocus() { state.docEditor.commandBarFocused = true; render(); }
  function onBlur()  { state.docEditor.commandBarFocused = false; render(); }

  async function dispatch(text) {
    const docId = state.docEditor.docId;
    const sid = state.activeSessionId || (state.activeSession && state.activeSession.sessionId);
    if (!docId || !sid) {
      pushToolCall({ kind: 'error', label: 'No active session.', ts: Date.now() });
      render();
      return;
    }
    const ctx = describeContext();
    const composed = ctx ? `${ctx}\n\n${text}` : text;
    pushToolCall({ kind: 'user', label: text, ts: Date.now() });
    render();
    try {
      await pi.sendMessage(sid, { text: composed });
    } catch (err) {
      pushToolCall({ kind: 'error', label: err.message || String(err), ts: Date.now() });
      render();
    }
  }

  async function submit() {
    const text = (input.value || '').trim();
    if (!text) return;
    input.value = '';
    autosize();
    await dispatch(text);
  }

  function onSubmit(e) { e.preventDefault(); void submit(); }
  function onKeydown(e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(); }
  }

  function onChipClick(e) {
    const btn = e.target.closest('[data-role="doc-prompt-chip"]');
    if (!btn) return;
    const prompt = btn.getAttribute('data-prompt') || '';
    if (!prompt) return;
    input.value = prompt;
    autosize();
    input.focus();
  }

  form.addEventListener('submit', onSubmit);
  input.addEventListener('input', onInput);
  input.addEventListener('focus', onFocus);
  input.addEventListener('blur', onBlur);
  input.addEventListener('keydown', onKeydown);
  root.addEventListener('click', onChipClick);
  autosize();

  // Auto-scroll the timeline to bottom after every render.
  requestAnimationFrame(() => {
    const body = root.querySelector('[data-role="doc-chat-body"]');
    if (body) body.scrollTop = body.scrollHeight;
  });

  return () => {
    root.removeEventListener('click', onToggle);
    form.removeEventListener('submit', onSubmit);
    input.removeEventListener('input', onInput);
    input.removeEventListener('focus', onFocus);
    input.removeEventListener('blur', onBlur);
    input.removeEventListener('keydown', onKeydown);
    root.removeEventListener('click', onChipClick);
  };
}

function describeContext() {
  const doc = state.docEditor.doc;
  const docId = state.docEditor.docId;
  const sel = state.docEditor.selectedParagraphId;
  const lines = ['[document context]', `docId: ${docId || '(none)'}`];
  if (doc && doc.title) lines.push(`title: ${doc.title}`);
  if (doc && Array.isArray(doc.paragraphs)) lines.push(`paragraphCount: ${doc.paragraphs.length}`);
  if (sel) lines.push(`selectedParagraph: ${sel}`);
  return lines.join('\n');
}

function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escAttr(s) { return escHtml(s).replace(/"/g, '&quot;'); }
