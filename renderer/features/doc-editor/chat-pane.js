// AI chat side-panel for the document editor. Mirrors features/ppt-editor/
// chat-pane.js but uses the doc command-bar's existing dispatch + tool-card
// renderer so we don't duplicate the message protocol.
//
// Layout: header / scrolling timeline body / sticky footer with chips, model
// + thinking + agent-profile selects, and the prompt textarea.
// Collapses to a thin rail (sparkle button) on demand.
//
// Model / thinking / agent-profile selects are sourced from the same state
// the bottom composer uses (state.models, state.activeSession, etc.). On
// change they forward the value through `dom.modelSelect` /
// `dom.thinkingSelect` / `dom.agentProfileSelect` so the existing handlers
// in main.js do the actual work — no duplicate API logic, and the bottom
// composer's selection stays in sync for when the editor is closed.

import { state, render } from '../../state/store.js';
import { pi } from '../../services/ipc.js';
import { dom } from '../../ui/dom.js';
import {
  activeModelKey,
  buildModelOptions,
  firstAvailableModelKey
} from '../../services/models.js';
import { humanizeToken } from '../../lib/format.js';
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
    // is-focused is now driven by CSS :focus-within so we don't need a JS
    // class toggle (which used to trigger a render loop and steal focus from
    // the textarea on click).
    `<footer class="doc-chat-footer">`,
    `<div class="doc-chat-chips">${chipsHtml}</div>`,
    renderControls(),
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

// Renders the model / thinking / agent-profile select row. Values are sourced
// from the same state the bottom composer reads; change events forward into
// dom.modelSelect / dom.thinkingSelect / dom.agentProfileSelect so the
// existing main.js handlers run unchanged.
function renderControls() {
  const selectedModel = activeModelKey() || state.preferredModelKey || firstAvailableModelKey() || '';
  const modelOpts = buildModelOptions(selectedModel);

  const session = state.activeSession;
  const thinkingLevels = (session && session.availableThinkingLevels) || [];
  const showThinking = !!(session && session.supportsThinking) && thinkingLevels.length > 0;
  const currentThinking = (session && session.thinkingLevel) || (thinkingLevels[0] || '');

  const profiles = Array.isArray(state.agentProfiles) ? state.agentProfiles : [];
  const showProfile = profiles.length > 1;
  const selectedProfile = state.selectedAgentProfileId
    || (profiles[0] && profiles[0].id)
    || 'default';

  const parts = [
    `<label class="doc-chat-select" title="Model">`,
    `  <span class="doc-chat-select-icon" aria-hidden="true">${icons.cpu({ size: 12 })}</span>`,
    `  <select data-role="doc-chat-model" aria-label="Model">${modelOpts}</select>`,
    `</label>`
  ];
  if (showThinking) {
    parts.push(
      `<label class="doc-chat-select" title="Thinking">`,
      `  <span class="doc-chat-select-icon" aria-hidden="true">${icons.brain({ size: 12 })}</span>`,
      `  <select data-role="doc-chat-thinking" aria-label="Thinking">`,
      thinkingLevels.map((lv) => `<option value="${escAttr(lv)}">${escHtml(humanizeToken(lv))}</option>`).join(''),
      `  </select>`,
      `</label>`
    );
  }
  if (showProfile) {
    parts.push(
      `<label class="doc-chat-select" title="Agent profile">`,
      `  <span class="doc-chat-select-icon" aria-hidden="true">${icons.shield({ size: 12 })}</span>`,
      `  <select data-role="doc-chat-profile" aria-label="Agent profile">`,
      profiles.map((p) => `<option value="${escAttr(p.id)}">${escHtml(p.name || p.id)}</option>`).join(''),
      `  </select>`,
      `</label>`
    );
  }

  // The selected values are wired up after mount in `bindControls` (native
  // select.value) so we don't have to render a `selected` attribute on each
  // <option> — simpler and avoids escaping subtleties.
  return `<div class="doc-chat-controls" data-role="doc-chat-controls"
    data-selected-model="${escAttr(selectedModel)}"
    data-selected-thinking="${escAttr(currentThinking)}"
    data-selected-profile="${escAttr(selectedProfile)}">${parts.join('')}</div>`;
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

  // Wire up the model / thinking / agent-profile selects. Their change events
  // are forwarded to the bottom composer's hidden selects so the existing
  // session-update logic in main.js fires.
  const unbindControls = bindControls(root);

  form.addEventListener('submit', onSubmit);
  input.addEventListener('input', onInput);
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
    input.removeEventListener('keydown', onKeydown);
    root.removeEventListener('click', onChipClick);
    if (unbindControls) unbindControls();
  };
}

// Wire up the model / thinking / profile selects. Each forwards its value to
// the existing bottom-composer select and dispatches a 'change' event so the
// main.js handler runs (state update, API call, refresh, toast).
function bindControls(root) {
  const wrap = root.querySelector('[data-role="doc-chat-controls"]');
  if (!wrap) return () => {};

  const modelSel    = wrap.querySelector('[data-role="doc-chat-model"]');
  const thinkingSel = wrap.querySelector('[data-role="doc-chat-thinking"]');
  const profileSel  = wrap.querySelector('[data-role="doc-chat-profile"]');

  // Set initial values from the data-* attributes set during render.
  if (modelSel) {
    const v = wrap.getAttribute('data-selected-model') || '';
    if (v && hasOption(modelSel, v)) modelSel.value = v;
  }
  if (thinkingSel) {
    const v = wrap.getAttribute('data-selected-thinking') || '';
    if (v && hasOption(thinkingSel, v)) thinkingSel.value = v;
  }
  if (profileSel) {
    const v = wrap.getAttribute('data-selected-profile') || '';
    if (v && hasOption(profileSel, v)) profileSel.value = v;
  }

  function forward(srcSel, hiddenSel) {
    if (!srcSel || !hiddenSel) return null;
    function onChange() {
      try {
        hiddenSel.value = srcSel.value;
        hiddenSel.dispatchEvent(new Event('change', { bubbles: true }));
      } catch (err) {
        console.error('[doc-editor] select forward failed', err);
      }
    }
    srcSel.addEventListener('change', onChange);
    return () => srcSel.removeEventListener('change', onChange);
  }

  const unbinders = [
    forward(modelSel,    dom.modelSelect),
    forward(thinkingSel, dom.thinkingSelect),
    forward(profileSel,  dom.agentProfileSelect)
  ].filter(Boolean);

  return () => unbinders.forEach((u) => u());
}

function hasOption(select, value) {
  for (let i = 0; i < select.options.length; i++) {
    if (select.options[i].value === value) return true;
  }
  return false;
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
