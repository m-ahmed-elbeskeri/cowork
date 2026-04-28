// AI chat side-panel for the presentation editor. Sits on the right edge
// of the editor stage and replaces the v1 bottom command bar.
//
// Design:
//   - Always-visible, full-height pane (~360 px wide)
//   - Header: title + collapse toggle + status pill
//   - Body: timeline of user prompts, AI text replies, and tool-call cards.
//     Reuses the existing tool-card.js renderer so the same activity model
//     works in either layout.
//   - Footer: model / thinking / agent-profile selects + slide-context chip
//     + prompt textarea + send. The selects forward through the bottom
//     composer's hidden <select>s so existing main.js handlers run unchanged.
//
// All chat traffic goes via the active session (`pi.sendMessage`) — the
// presentation_* tools mutate the deck server-side and the SSE fan-out in
// index.js pushes tool-call cards into state.pptEditor.toolCalls. We don't
// open a fresh EventSource here.

import { state, render } from '../../state/store.js';
import { pi } from '../../services/ipc.js';
import { dom } from '../../ui/dom.js';
import {
  activeModelKey,
  buildModelOptions,
  firstAvailableModelKey
} from '../../services/models.js';
import { humanizeToken } from '../../lib/format.js';
import { deriveSlideTitle } from './deck-view-model.js';
import { renderToolCallCard } from './tool-card.js';
import { renderPromptChips } from './prompt-chips.js';
import { icons } from './icons.js';

export function renderChatPane() {
  const collapsed = !!state.pptEditor.chatPaneCollapsed;
  const deck = state.pptEditor.deck;
  const calls = state.pptEditor.toolCalls || [];
  const onboarding = !calls.length && (!deck || !deck.slides || deck.slides.length <= 1);

  if (collapsed) {
    return [
      `<aside class="ppt-chat ppt-chat-collapsed" aria-label="AI assistant (collapsed)">`,
      `<button type="button" class="ppt-chat-expand" data-action="chat-toggle" title="Open AI chat">${icons.sparkle({ size: 16 })}</button>`,
      `</aside>`
    ].join('');
  }

  return [
    `<aside class="ppt-chat" aria-label="AI assistant">`,
    `<header class="ppt-chat-head">`,
    `<span class="ppt-chat-eyebrow">${icons.sparkle({ size: 14 })}<span>AI assistant</span></span>`,
    `<div class="ppt-chat-head-actions">`,
    `<button type="button" class="ppt-icon-btn ppt-chat-collapse-btn" data-action="chat-toggle" title="Collapse chat" aria-label="Collapse chat">${icons.close({ size: 14 })}</button>`,
    `</div>`,
    `</header>`,

    `<div class="ppt-chat-body" data-role="chat-body">`,
    onboarding ? renderOnboarding() : renderTimeline(calls),
    `</div>`,

    renderFooter(deck),
    `</aside>`
  ].join('');
}

function renderOnboarding() {
  return [
    `<div class="ppt-chat-onboarding">`,
    `<p class="ppt-chat-onboarding-hint">Ask the agent to draft, restructure, or polish slides. Use the chips to load a starter prompt — edit it before sending.</p>`,
    renderPromptChips({ onboarding: true }),
    `</div>`
  ].join('');
}

function renderTimeline(calls) {
  if (!calls.length) {
    return `<div class="ppt-chat-empty">No activity yet — send a prompt below.</div>`;
  }
  // Vertical timeline; reuse tool-card.js renderer. Outer wrapper switches
  // the cards to vertical-flex via CSS (.ppt-chat-timeline .ppt-tc).
  return `<div class="ppt-chat-timeline" role="log" aria-label="AI activity">${
    calls.map((c) => renderToolCallCard(c)).join('')
  }</div>`;
}

function renderFooter(deck) {
  const slide = deck && deck.slides[state.pptEditor.activeSlideIndex];
  const idx = state.pptEditor.activeSlideIndex;
  const sel = state.pptEditor.selectedElementId;
  const showChips = !!deck && deck.slides && deck.slides.length > 0;

  let contextLabel = '';
  if (slide) {
    const title = deriveSlideTitle(slide.view) || `Slide ${idx + 1}`;
    contextLabel = sel
      ? `Slide ${idx + 1} · selected element`
      : `Slide ${idx + 1} · ${truncate(title, 28)}`;
  }

  return [
    // is-focused styling now driven by CSS :focus-within (see ppt-editor.css)
    // so we don't have to render() on focus/blur — that loop used to steal
    // focus from the textarea on click.
    `<footer class="ppt-chat-footer">`,
    showChips ? `<div class="ppt-chat-chips">${renderPromptChips({ onboarding: false })}</div>` : '',
    renderControls(),
    `<form class="ppt-chat-form" data-role="chat-form">`,
    contextLabel
      ? `<span class="ppt-chat-context" title="The agent will use this slide as context">${icons.sparkle({ size: 12 })}<span>${escHtml(contextLabel)}</span></span>`
      : '',
    `<textarea class="ppt-chat-input" data-role="chat-input" rows="1"`,
    `  placeholder="${escAttr(placeholder())}"`,
    `  aria-label="Ask the AI to edit this deck"></textarea>`,
    `<button type="submit" class="ppt-chat-send" data-role="chat-send" title="Send (Enter)">${icons.send({ size: 14 })}<span>Send</span></button>`,
    `</form>`,
    `</footer>`
  ].join('');
}

// Renders the model / thinking / agent-profile select row. Same approach as
// the doc-editor: change events forward into the bottom composer's hidden
// selects so existing handlers in main.js do all the actual work.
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
    `<label class="ppt-chat-select" title="Model">`,
    `  <span class="ppt-chat-select-icon" aria-hidden="true">${icons.cpu({ size: 12 })}</span>`,
    `  <select data-role="ppt-chat-model" aria-label="Model">${modelOpts}</select>`,
    `</label>`
  ];
  if (showThinking) {
    parts.push(
      `<label class="ppt-chat-select" title="Thinking">`,
      `  <span class="ppt-chat-select-icon" aria-hidden="true">${icons.brain({ size: 12 })}</span>`,
      `  <select data-role="ppt-chat-thinking" aria-label="Thinking">`,
      thinkingLevels.map((lv) => `<option value="${escAttr(lv)}">${escHtml(humanizeToken(lv))}</option>`).join(''),
      `  </select>`,
      `</label>`
    );
  }
  if (showProfile) {
    parts.push(
      `<label class="ppt-chat-select" title="Agent profile">`,
      `  <span class="ppt-chat-select-icon" aria-hidden="true">${icons.shield({ size: 12 })}</span>`,
      `  <select data-role="ppt-chat-profile" aria-label="Agent profile">`,
      profiles.map((p) => `<option value="${escAttr(p.id)}">${escHtml(p.name || p.id)}</option>`).join(''),
      `  </select>`,
      `</label>`
    );
  }

  return `<div class="ppt-chat-controls" data-role="ppt-chat-controls"
    data-selected-model="${escAttr(selectedModel)}"
    data-selected-thinking="${escAttr(currentThinking)}"
    data-selected-profile="${escAttr(selectedProfile)}">${parts.join('')}</div>`;
}

function placeholder() {
  const sel = state.pptEditor.selectedElementId;
  const deck = state.pptEditor.deck;
  const slide = deck && deck.slides[state.pptEditor.activeSlideIndex];
  if (sel) return 'Ask AI to change the selected element…';
  if (slide) return `Ask AI about slide ${state.pptEditor.activeSlideIndex + 1}…`;
  return 'Ask AI to build something…';
}

export function bindChatPane(root, { runOperation }) {
  if (!root) return () => {};
  const collapsed = root.classList.contains('ppt-chat-collapsed');

  // Toggle collapse / expand. The collapse target is a tiny rail; it carries
  // the same data-action as the close button inside the expanded pane.
  function onToggle(e) {
    const btn = e.target.closest('[data-action="chat-toggle"]');
    if (!btn) return;
    state.pptEditor.chatPaneCollapsed = !state.pptEditor.chatPaneCollapsed;
    render();
  }
  root.addEventListener('click', onToggle);

  if (collapsed) {
    return () => root.removeEventListener('click', onToggle);
  }

  const form = root.querySelector('[data-role="chat-form"]');
  const input = root.querySelector('[data-role="chat-input"]');
  if (!form || !input) {
    return () => root.removeEventListener('click', onToggle);
  }

  function autosize() {
    if (!input) return;
    input.style.height = 'auto';
    const h = Math.min(input.scrollHeight, 200);
    input.style.height = h + 'px';
  }

  function onInput() { autosize(); }

  async function submit() {
    const text = (input.value || '').trim();
    if (!text) return;
    const sid = state.activeSessionId || (state.activeSession && state.activeSession.sessionId);
    if (!sid) return;
    input.value = '';
    autosize();
    const ctx = describeContext();
    const composed = ctx ? `${ctx}\n\n${text}` : text;
    pushUserCard(text);
    render();
    try {
      await pi.sendMessage(sid, { text: composed });
    } catch (err) {
      pushErrorCard(`Send failed: ${err.message || err}`);
      render();
    }
  }

  function onSubmit(e) { e.preventDefault(); void submit(); }
  function onKeydown(e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(); }
  }
  function onChipClick(e) {
    const chip = e.target.closest('[data-prompt-chip]');
    if (!chip) return;
    const prompt = chip.getAttribute('data-prompt-chip');
    if (!prompt) return;
    input.value = prompt;
    autosize();
    input.focus();
  }

  // Wire up the model / thinking / agent-profile selects.
  const unbindControls = bindControls(root);

  form.addEventListener('submit', onSubmit);
  input.addEventListener('input', onInput);
  input.addEventListener('keydown', onKeydown);
  root.addEventListener('click', onChipClick);
  autosize();

  // Auto-scroll the timeline to the bottom on every render. Defer so the
  // re-render is committed before we scroll.
  requestAnimationFrame(() => {
    const body = root.querySelector('[data-role="chat-body"]');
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

function bindControls(root) {
  const wrap = root.querySelector('[data-role="ppt-chat-controls"]');
  if (!wrap) return () => {};

  const modelSel    = wrap.querySelector('[data-role="ppt-chat-model"]');
  const thinkingSel = wrap.querySelector('[data-role="ppt-chat-thinking"]');
  const profileSel  = wrap.querySelector('[data-role="ppt-chat-profile"]');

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
        console.error('[ppt-editor] select forward failed', err);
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

// Push helpers — re-used by the editor index so SSE fan-out can land cards
// here without requiring a circular import.
export function pushUserCard(text) {
  const cur = state.pptEditor.toolCalls || (state.pptEditor.toolCalls = []);
  cur.push({
    id: cryptoRandomId(),
    kind: 'user',
    label: text,
    slideIndex: state.pptEditor.activeSlideIndex,
    ts: Date.now()
  });
  capTimeline();
}

export function pushErrorCard(msg) {
  const cur = state.pptEditor.toolCalls || (state.pptEditor.toolCalls = []);
  cur.push({
    id: cryptoRandomId(),
    kind: 'error',
    label: msg,
    ts: Date.now()
  });
  capTimeline();
}

function capTimeline() {
  const cur = state.pptEditor.toolCalls || [];
  if (cur.length > 200) cur.splice(0, cur.length - 200);
}

function describeContext() {
  const deck = state.pptEditor.deck;
  if (!deck) return '';
  const idx = state.pptEditor.activeSlideIndex;
  const slide = deck.slides[idx];
  if (!slide) return '';
  const sel = state.pptEditor.selectedElementId;
  const lines = [
    `[editor context]`,
    `deckId: ${deck.deckId}`,
    `activeSlide: index=${idx} slideId=${slide.slideId}`
  ];
  if (sel) lines.push(`selectedElement: ${sel}`);
  return lines.join('\n');
}

function cryptoRandomId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'tc-' + Math.random().toString(36).slice(2, 10);
}

function truncate(s, n) { return s && s.length > n ? s.slice(0, n - 1) + '…' : s; }
function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escAttr(s) { return escHtml(s).replace(/"/g, '&quot;'); }
