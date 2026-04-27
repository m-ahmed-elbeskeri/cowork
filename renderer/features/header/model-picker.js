// Custom model picker. Replaces the native <select id="modelSelect"> UI with a
// polished trigger + popover that only lists authenticated (available) models.
//
// The native <select> remains in the DOM as the authoritative state source so
// existing code paths (main.js change handler, `dom.modelSelect.value = …`,
// renderHeader's `buildModelOptions`) keep working. The picker reads the
// current value from the select, and on selection updates the select's value
// and fires a bubbling `change` event for the existing handler to catch.

import { state } from '../../state/store.js';
import { escapeHtml, humanizeToken, formatContextSize } from '../../lib/format.js';
import {
  availableModelsByProvider,
  findModel,
  joinModelKey,
  splitModelKey
} from '../../services/models.js';

// ─── provider presentation ──────────────────────────────────────────────────
// Pure — produces initials + a deterministic colour for a given provider.
// Used for the little circular badge on each model row.
const PROVIDER_COLORS = {
  anthropic:  { bg: '#f0d8c4', fg: '#7a3f14' },
  openai:     { bg: '#d1e7dc', fg: '#0f5132' },
  google:     { bg: '#d7e3fc', fg: '#1e3a8a' },
  'google-gemini': { bg: '#d7e3fc', fg: '#1e3a8a' },
  mistral:    { bg: '#f9e2c2', fg: '#92400e' },
  groq:       { bg: '#fde2e2', fg: '#991b1b' },
  xai:        { bg: '#e5e5e5', fg: '#262626' },
  deepseek:   { bg: '#dde8ff', fg: '#1d4ed8' },
  openrouter: { bg: '#e0f2fe', fg: '#075985' },
  opencode:   { bg: '#efe0ff', fg: '#6b21a8' },
  bedrock:    { bg: '#fef3c7', fg: '#92400e' },
  vertex:     { bg: '#d7e3fc', fg: '#1e3a8a' },
  cohere:     { bg: '#f7d6d6', fg: '#9f1239' }
};

function providerStyle(provider) {
  const key = String(provider || '').toLowerCase();
  return PROVIDER_COLORS[key] || { bg: 'color-mix(in srgb, var(--accent) 16%, var(--surface-muted))', fg: 'var(--accent-strong)' };
}

function providerInitials(provider) {
  const raw = String(provider || '').replace(/[^a-z0-9]/gi, '');
  if (!raw) return '•';
  return raw.slice(0, 2).toUpperCase();
}

function providerLabel(provider) {
  const known = {
    anthropic: 'Anthropic',
    openai: 'OpenAI',
    xai: 'xAI',
    'google-gemini': 'Google',
    google: 'Google',
    deepseek: 'DeepSeek',
    openrouter: 'OpenRouter',
    opencode: 'opencode',
    bedrock: 'AWS Bedrock',
    vertex: 'Google Vertex'
  };
  return known[String(provider || '').toLowerCase()] || humanizeToken(provider);
}

// ─── svg snippets ───────────────────────────────────────────────────────────

const ICON_CHEVRON = `<svg class="mp-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>`;
const ICON_SEARCH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.5" y2="16.5"/></svg>`;
const ICON_CHECK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
const ICON_SPARK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/></svg>`;

// ─── factory ────────────────────────────────────────────────────────────────

export function createModelPicker({ nativeSelect }) {
  if (!nativeSelect) throw new Error('createModelPicker: nativeSelect is required');

  // 1. Hide the native select but keep it in the DOM (as state authority).
  const originalLabel = nativeSelect.closest('label.composer-select');
  if (originalLabel) originalLabel.classList.add('composer-select-hidden');

  // 2. Build the visible trigger button, inserted right before the hidden label.
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'model-picker-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-label', 'Select model');
  trigger.innerHTML = `
    <span class="mp-trigger-dot" data-role="trigger-dot" aria-hidden="true"></span>
    <span class="mp-trigger-copy">
      <span class="mp-trigger-label" data-role="trigger-label">Model</span>
      <span class="mp-trigger-sub" data-role="trigger-sub"></span>
    </span>
    ${ICON_CHEVRON}
  `;

  if (originalLabel && originalLabel.parentElement) {
    originalLabel.parentElement.insertBefore(trigger, originalLabel);
  }

  const triggerDot = trigger.querySelector('[data-role="trigger-dot"]');
  const triggerLabel = trigger.querySelector('[data-role="trigger-label"]');
  const triggerSub = trigger.querySelector('[data-role="trigger-sub"]');

  // 3. Build the popover, mounted on body so it escapes any overflow:hidden
  //    ancestor (the composer has its own padding/overflow rules).
  const popover = document.createElement('div');
  popover.className = 'model-picker-popover hidden';
  popover.setAttribute('role', 'listbox');
  popover.setAttribute('aria-label', 'Model');
  popover.innerHTML = `
    <div class="mp-search-row">
      <span class="mp-search-icon" aria-hidden="true">${ICON_SEARCH}</span>
      <input
        type="text"
        class="mp-search"
        data-role="mp-search"
        placeholder="Search models…"
        autocomplete="off"
        spellcheck="false"
        aria-label="Search models"
      >
      <kbd class="mp-kbd">esc</kbd>
    </div>
    <div class="mp-list" data-role="mp-list" tabindex="-1"></div>
    <div class="mp-footer">
      <span><kbd class="mp-kbd">↑</kbd><kbd class="mp-kbd">↓</kbd> navigate</span>
      <span><kbd class="mp-kbd">↵</kbd> select</span>
      <span data-role="mp-count"></span>
    </div>
  `;
  document.body.appendChild(popover);

  const searchInput = popover.querySelector('[data-role="mp-search"]');
  const listEl = popover.querySelector('[data-role="mp-list"]');
  const countEl = popover.querySelector('[data-role="mp-count"]');

  // ── local state ──────────────────────────────────────────────────────────
  let visible = false;
  let query = '';
  let activeIndex = 0;
  // flat list of model items (provider rows are rendered inline but are not in
  // this array — arrow keys only move between selectable models)
  let flat = [];

  // ─── rendering ──────────────────────────────────────────────────────────

  function currentKey() {
    return nativeSelect.value || '';
  }

  function renderTrigger() {
    const key = currentKey();
    const selected = key ? findModel(key) : null;
    if (!selected) {
      if (triggerLabel) triggerLabel.textContent = 'Select a model';
      if (triggerSub) triggerSub.textContent = '';
      if (triggerDot) {
        triggerDot.textContent = '•';
        triggerDot.style.background = 'var(--surface-muted)';
        triggerDot.style.color = 'var(--ink-faint)';
      }
      trigger.disabled = !nativeSelect.options.length;
      return;
    }
    trigger.disabled = false;
    if (triggerLabel) triggerLabel.textContent = selected.label || selected.id;
    if (triggerSub) triggerSub.textContent = providerLabel(selected.provider);
    if (triggerDot) {
      const st = providerStyle(selected.provider);
      triggerDot.textContent = providerInitials(selected.provider);
      triggerDot.style.background = st.bg;
      triggerDot.style.color = st.fg;
    }
  }

  function matchesQuery(model, q) {
    if (!q) return true;
    const needle = q.toLowerCase();
    const haystack = [
      model.label || '',
      model.id || '',
      model.provider || '',
      providerLabel(model.provider)
    ].join(' ').toLowerCase();
    return haystack.includes(needle);
  }

  function renderList() {
    const groups = availableModelsByProvider();
    const q = query.trim();
    const rows = [];
    flat = [];

    const providerNames = Object.keys(groups).sort((a, b) => a.localeCompare(b));

    for (const provider of providerNames) {
      const models = (groups[provider] || []).filter((m) => matchesQuery(m, q));
      if (!models.length) continue;

      rows.push(`<div class="mp-group-head" role="presentation">${escapeHtml(providerLabel(provider))}</div>`);

      for (const model of models) {
        const key = joinModelKey(model.provider, model.id);
        const idxInFlat = flat.length;
        flat.push({ key, model });
        const isActive = key === currentKey();
        const st = providerStyle(model.provider);
        const ctx = model.contextWindow ? formatContextSize(model.contextWindow) : '';
        const reasoningBadge = model.reasoning
          ? `<span class="mp-badge mp-badge-reason" title="Supports extended reasoning">${ICON_SPARK}<span>Reasoning</span></span>`
          : '';
        const ctxBadge = ctx
          ? `<span class="mp-badge mp-badge-ctx" title="Context window">${escapeHtml(ctx)}</span>`
          : '';
        const check = isActive ? `<span class="mp-check" aria-hidden="true">${ICON_CHECK}</span>` : '';

        rows.push(`
          <button
            type="button"
            class="mp-item${isActive ? ' selected' : ''}"
            role="option"
            aria-selected="${isActive ? 'true' : 'false'}"
            data-index="${idxInFlat}"
            data-key="${escapeHtml(key)}"
          >
            <span class="mp-dot" aria-hidden="true" style="background:${st.bg};color:${st.fg}">${providerInitials(model.provider)}</span>
            <span class="mp-item-copy">
              <span class="mp-item-label">${escapeHtml(model.label || model.id)}</span>
              <span class="mp-item-sub">
                <span class="mp-item-provider">${escapeHtml(providerLabel(model.provider))}</span>
                ${ctxBadge}
                ${reasoningBadge}
              </span>
            </span>
            ${check}
          </button>
        `);
      }
    }

    if (!flat.length) {
      const msg = q
        ? 'No models match that search.'
        : (state.models.length
          ? 'No available models — sign in to a provider to enable one.'
          : 'No models loaded yet.');
      listEl.innerHTML = `<div class="mp-empty">${escapeHtml(msg)}</div>`;
      countEl.textContent = '';
      return;
    }

    listEl.innerHTML = rows.join('');
    countEl.textContent = `${flat.length} model${flat.length === 1 ? '' : 's'}`;

    // Clamp activeIndex; prefer the currently-selected row if visible.
    const selectedIdx = flat.findIndex((entry) => entry.key === currentKey());
    if (selectedIdx >= 0 && !q) activeIndex = selectedIdx;
    if (activeIndex >= flat.length) activeIndex = 0;
    applyActiveHighlight();
  }

  function applyActiveHighlight() {
    const items = listEl.querySelectorAll('.mp-item');
    items.forEach((el) => {
      const idx = Number(el.dataset.index);
      const isActive = idx === activeIndex;
      el.classList.toggle('active', isActive);
      if (isActive) el.setAttribute('aria-current', 'true');
      else el.removeAttribute('aria-current');
    });
    const activeEl = listEl.querySelector(`.mp-item.active`);
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }

  // ─── positioning ─────────────────────────────────────────────────────────

  function positionPopover() {
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(380, Math.max(300, rect.width * 1.4));

    // Preferred placement is above the trigger (composer sits at the bottom).
    const gap = 8;
    const estHeight = Math.min(440, vh - 80);
    const openUp = rect.top > estHeight + gap;

    let left = rect.left;
    if (left + width > vw - 12) left = Math.max(12, vw - 12 - width);
    if (left < 12) left = 12;

    popover.style.width = `${width}px`;
    popover.style.left = `${Math.round(left)}px`;
    if (openUp) {
      popover.style.top = 'auto';
      popover.style.bottom = `${Math.round(vh - rect.top + gap)}px`;
      popover.classList.add('mp-open-up');
      popover.classList.remove('mp-open-down');
    } else {
      popover.style.bottom = 'auto';
      popover.style.top = `${Math.round(rect.bottom + gap)}px`;
      popover.classList.add('mp-open-down');
      popover.classList.remove('mp-open-up');
    }
  }

  // ─── public behaviour ────────────────────────────────────────────────────

  function open() {
    if (visible) return;
    visible = true;
    trigger.setAttribute('aria-expanded', 'true');
    trigger.classList.add('open');
    popover.classList.remove('hidden');
    query = '';
    searchInput.value = '';
    renderList();
    positionPopover();
    requestAnimationFrame(() => searchInput.focus());
  }

  function close() {
    if (!visible) return;
    visible = false;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.classList.remove('open');
    popover.classList.add('hidden');
  }

  function toggle() {
    if (visible) close();
    else open();
  }

  function selectKey(key) {
    if (!key) return;
    // If it's not a recognised option, bail silently (menu was stale).
    const optionExists = Array.from(nativeSelect.options).some((o) => o.value === key);
    if (!optionExists) return;
    if (nativeSelect.value === key) {
      close();
      return;
    }
    nativeSelect.value = key;
    nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    renderTrigger();
    close();
  }

  // Called by renderHeader after it repopulates the hidden select.
  function sync() {
    renderTrigger();
    if (visible) renderList();
  }

  // ─── event wiring ────────────────────────────────────────────────────────

  trigger.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    toggle();
  });

  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!visible) open();
    }
  });

  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    activeIndex = 0;
    renderList();
  });

  searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      trigger.focus();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!flat.length) return;
      activeIndex = (activeIndex + 1) % flat.length;
      applyActiveHighlight();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!flat.length) return;
      activeIndex = (activeIndex - 1 + flat.length) % flat.length;
      applyActiveHighlight();
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      if (!flat.length) return;
      activeIndex = 0;
      applyActiveHighlight();
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      if (!flat.length) return;
      activeIndex = flat.length - 1;
      applyActiveHighlight();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const entry = flat[activeIndex];
      if (entry) selectKey(entry.key);
    }
  });

  listEl.addEventListener('mousemove', (event) => {
    const target = event.target.closest('.mp-item');
    if (!target) return;
    const next = Number(target.dataset.index);
    if (Number.isInteger(next) && next !== activeIndex) {
      activeIndex = next;
      applyActiveHighlight();
    }
  });

  listEl.addEventListener('click', (event) => {
    const target = event.target.closest('.mp-item');
    if (!target) return;
    const key = target.dataset.key;
    if (key) selectKey(key);
  });

  // Dismiss on outside click.
  document.addEventListener('mousedown', (event) => {
    if (!visible) return;
    if (popover.contains(event.target) || trigger.contains(event.target)) return;
    close();
  });

  // Global Escape when focus is outside the search input.
  document.addEventListener('keydown', (event) => {
    if (!visible) return;
    if (event.key === 'Escape' && !popover.contains(document.activeElement)) {
      close();
    }
  });

  // Reposition on viewport change if open (layout shifts from toasts, etc.).
  window.addEventListener('resize', () => { if (visible) positionPopover(); });
  window.addEventListener('scroll', () => { if (visible) positionPopover(); }, true);

  // ── initial paint ───────────────────────────────────────────────────────
  renderTrigger();

  return { open, close, toggle, sync, element: trigger, popover };
}
