// Full-width AI command bar at the bottom of the editor. Replaces the v1
// 360px chat side-rail. The new layout treats the AI as the primary
// modality: a centered prompt input with a slash-command menu, slide-aware
// auto-context, and a horizontally-scrolling timeline of tool calls and
// AI replies.
//
// Submission flow: user types a prompt → we compose a session message with
// (a) selected slide / element id as a structured context block and (b) the
// raw user text. The active session is in presentation mode (registered
// system prompt), so we don't prepend an instruction in the user message.

import { state, render } from '../../state/store.js';
import { pi } from '../../services/ipc.js';
import { deriveSlideTitle } from './deck-view-model.js';
import { renderToolCallCard } from './tool-card.js';
import { renderPromptChips } from './prompt-chips.js';
import { icons } from './icons.js';

export function renderCommandBar() {
  const deck = state.pptEditor.deck;
  const focused = state.pptEditor.commandBarFocused;
  const calls = state.pptEditor.toolCalls || [];
  const showOnboarding = !calls.length && (!deck || !deck.slides || deck.slides.length <= 1);
  return [
    `<section class="ppt-cmdbar${focused ? ' is-focused' : ''}" aria-label="AI command bar">`,
    showOnboarding ? renderPromptChips({ onboarding: true }) : renderTimeline(calls),
    `<form class="ppt-cmdbar-form" data-role="cmdbar-form">`,
    contextChip(deck),
    `<textarea class="ppt-cmdbar-input"
                data-role="cmdbar-input"
                rows="1"
                placeholder="${escAttr(placeholder())}"
                aria-label="Ask the AI to edit this deck"></textarea>`,
    `<button type="submit" class="ppt-cmdbar-send" data-role="cmdbar-send" title="Send (Enter)">${icons.send({ size: 16 })}<span>Send</span></button>`,
    `</form>`,
    !showOnboarding ? renderPromptChips({ onboarding: false }) : '',
    `</section>`
  ].join('');
}

function placeholder() {
  const sel = state.pptEditor.selectedElementId;
  const deck = state.pptEditor.deck;
  const slide = deck && deck.slides[state.pptEditor.activeSlideIndex];
  if (sel) return 'Tell the AI how to edit the selected element…';
  if (slide) return `Tell the AI how to edit slide ${state.pptEditor.activeSlideIndex + 1}…`;
  return 'Tell the AI what you want to build…';
}

function contextChip(deck) {
  if (!deck) return '';
  const idx = state.pptEditor.activeSlideIndex;
  const slide = deck.slides[idx];
  if (!slide) return '';
  const title = deriveSlideTitle(slide.view) || `Slide ${idx + 1}`;
  const sel = state.pptEditor.selectedElementId;
  const label = sel
    ? `Slide ${idx + 1} · element ${truncate(String(sel), 6)}`
    : `Slide ${idx + 1} · ${truncate(title, 28)}`;
  return `<span class="ppt-cmdbar-context" title="${escAttr('AI will use this slide as context')}">${icons.sparkle({ size: 13 })}<span>${escHtml(label)}</span></span>`;
}

function renderTimeline(calls) {
  if (!calls.length) return '';
  return [
    `<div class="ppt-cmdbar-timeline" role="log" aria-label="AI activity">`,
    calls.slice(-12).map((c) => renderToolCallCard(c)).join(''),
    `</div>`
  ].join('');
}

export function bindCommandBar(root, { runOperation }) {
  if (!root) return () => {};
  const form = root.querySelector('[data-role="cmdbar-form"]');
  const input = root.querySelector('[data-role="cmdbar-input"]');
  if (!form || !input) return () => {};

  function autosize() {
    input.style.height = 'auto';
    const h = Math.min(input.scrollHeight, 200);
    input.style.height = h + 'px';
  }

  function onInput() { autosize(); }
  function onFocus() {
    state.pptEditor.commandBarFocused = true;
    render();
  }
  function onBlur() {
    state.pptEditor.commandBarFocused = false;
    render();
  }

  async function submit() {
    const text = input.value.trim();
    if (!text) return;
    const sid = state.activeSessionId || (state.activeSession && state.activeSession.sessionId);
    if (!sid) return;
    input.value = '';
    autosize();
    const slideContext = describeContext();
    const composed = slideContext ? `${slideContext}\n\n${text}` : text;
    pushToolCall({
      kind: 'user',
      label: text,
      slideIndex: state.pptEditor.activeSlideIndex,
      ts: Date.now()
    });
    render();
    try {
      await pi.sendMessage(sid, { text: composed });
    } catch (err) {
      pushToolCall({ kind: 'error', label: `Send failed: ${err.message || err}`, ts: Date.now() });
      render();
    }
  }

  function onSubmit(e) {
    e.preventDefault();
    void submit();
  }
  function onKeydown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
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

  form.addEventListener('submit', onSubmit);
  input.addEventListener('input', onInput);
  input.addEventListener('focus', onFocus);
  input.addEventListener('blur', onBlur);
  input.addEventListener('keydown', onKeydown);
  root.addEventListener('click', onChipClick);
  autosize();

  return () => {
    form.removeEventListener('submit', onSubmit);
    input.removeEventListener('input', onInput);
    input.removeEventListener('focus', onFocus);
    input.removeEventListener('blur', onBlur);
    input.removeEventListener('keydown', onKeydown);
    root.removeEventListener('click', onChipClick);
  };
}

// Inject a structured context line so the AI knows what the user is looking
// at without having to call presentation_get_outline. Shows up at the top
// of every user message when there's a selected slide / element.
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

// Push an entry onto the tool-call timeline, capped at 200 entries.
export function pushToolCall(entry) {
  const cur = state.pptEditor.toolCalls || [];
  cur.push({ id: cryptoRandomId(), ...entry });
  if (cur.length > 200) cur.splice(0, cur.length - 200);
  state.pptEditor.toolCalls = cur;
}

function cryptoRandomId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'tc-' + Math.random().toString(36).slice(2, 10);
}

function truncate(s, n) { return s && s.length > n ? s.slice(0, n - 1) + '…' : s; }
function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escAttr(s) { return escHtml(s).replace(/"/g, '&quot;'); }
