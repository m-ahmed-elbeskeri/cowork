// Onboarding + contextual prompt chips for the AI command bar.
//
// Two modes:
//   - onboarding: deck is brand new (one untouched title slide). Shows three
//     deck-archetype starters that fire concrete prompts when clicked.
//   - contextual: deck has content. Shows a smaller row of slide-aware
//     suggestions ("Add a closing slide", "Two-column compare", "Tighten copy").
//
// Chips are pure HTML — clicks are handled by the command-bar's delegated
// handler which reads data-prompt-chip and stuffs the value into the input.

import { state } from '../../state/store.js';
import { icons } from './icons.js';

const ONBOARDING = [
  {
    label: 'Pitch deck',
    glyph: 'sparkle',
    prompt: 'Draft a 6-slide pitch deck: title, problem, solution, market, traction, ask. Keep titles tight and use one chart on the traction slide.'
  },
  {
    label: 'Quarterly review',
    glyph: 'check',
    prompt: 'Build a 5-slide quarterly review: headline metric, three wins, three lessons, next-quarter plan, closing CTA. Use a comparison layout for wins vs lessons.'
  },
  {
    label: 'Workshop intro',
    glyph: 'open',
    prompt: 'Make a 4-slide workshop intro: hello + agenda, what we will build, how the day flows, ground rules. Friendly tone, plenty of whitespace.'
  }
];

function contextualSuggestions() {
  const deck = state.pptEditor.deck;
  if (!deck) return [];
  const idx = state.pptEditor.activeSlideIndex;
  const slideNum = idx + 1;
  return [
    { label: `Tighten slide ${slideNum}`, prompt: `Rewrite slide ${slideNum} with sharper, more concrete copy. Cut filler words. Keep the same intent and any data points.` },
    { label: 'Two-column compare', prompt: `Restructure slide ${slideNum} as a two-column comparison: left column "Today", right column "After". Three bullets each.` },
    { label: 'Add closing slide', prompt: 'Append a closing slide with a clear call-to-action and contact details. Keep it bold and brief.' },
    { label: 'Outline the deck', prompt: 'Give me a bullet outline of every slide title in order, with one sentence per slide describing what it covers.' }
  ];
}

export function renderPromptChips({ onboarding }) {
  if (onboarding) {
    return [
      `<div class="ppt-chips-onboard" role="region" aria-label="Get started">`,
      `<div class="ppt-chips-onboard-head">`,
      `<span class="ppt-chips-eyebrow">${icons.sparkle({ size: 14 })}<span>Start with a template</span></span>`,
      `<span class="ppt-chips-onboard-hint">Tap a card to load the prompt — edit before sending.</span>`,
      `</div>`,
      `<div class="ppt-chips-onboard-grid">`,
      ONBOARDING.map((c) => onboardingCard(c)).join(''),
      `</div>`,
      `</div>`
    ].join('');
  }
  const suggestions = contextualSuggestions();
  if (!suggestions.length) return '';
  return [
    `<div class="ppt-chips-row" role="region" aria-label="Quick prompts">`,
    suggestions.map((s) => contextualChip(s)).join(''),
    `</div>`
  ].join('');
}

function onboardingCard(c) {
  const glyph = icons[c.glyph] ? icons[c.glyph]({ size: 16 }) : '';
  return [
    `<button type="button" class="ppt-chip-card" data-prompt-chip="${escAttr(c.prompt)}">`,
    `<span class="ppt-chip-card-glyph">${glyph}</span>`,
    `<span class="ppt-chip-card-label">${escHtml(c.label)}</span>`,
    `<span class="ppt-chip-card-preview">${escHtml(truncate(c.prompt, 80))}</span>`,
    `</button>`
  ].join('');
}

function contextualChip(s) {
  return `<button type="button" class="ppt-chip" data-prompt-chip="${escAttr(s.prompt)}">${escHtml(s.label)}</button>`;
}

function truncate(s, n) { return s && s.length > n ? s.slice(0, n - 1) + '…' : s; }
function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escAttr(s) { return escHtml(s).replace(/"/g, '&quot;'); }

// Exposed for tests.
export { ONBOARDING, contextualSuggestions };
