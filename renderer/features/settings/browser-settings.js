// Browser-tab settings driver. Renders a card picker — one card per
// browser detected on the user's machine, plus the always-available
// built-in (bundled Chromium) card — and persists the chosen
// {engine, mode} pair via `pi.updateSettings`.
//
// The card picker UX replaced the older two-knob (engine select +
// profile mode radios) layout in 2026-04. The two-knob form forced the
// user to think about Playwright channels and DPAPI key compatibility
// to make sense of the choices; the cards collapse the same options
// into a familiar "pick a browser logo, optionally tick incognito"
// shape. The persistence layer is unchanged — we still write
// {engine, mode} so the agent-side launcher stays untouched.
//
// Card → {engine, mode} mapping:
//
//   Chrome card, incognito off  → engine: 'chrome',  mode: 'user'
//   Chrome card, incognito on   → engine: 'chrome',  mode: 'incognito'
//   Edge   card, incognito off  → engine: 'msedge',  mode: 'user'
//   Edge   card, incognito on   → engine: 'msedge',  mode: 'incognito'
//   Built-in card               → engine: 'bundled', mode: 'sandbox'
//
// The legacy `mode: 'direct'` and `engine: 'auto'` are no longer
// surface-able from this UI — `direct` was a power-user option that
// required the user to close their main browser, and `auto` collapsed
// to "first detected" anyway. Anything saved with those values is
// migrated to a sensible card on first render and re-saved next time
// the user touches a card.

import { dom } from '../../ui/dom.js';
import { state } from '../../state/store.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';

// Defaults match server/pi-driver.js's normalizeSettings() so a fresh
// install renders consistently before the first round-trip.
export const DEFAULT_BROWSER_SETTINGS = Object.freeze({
  engine: 'auto',
  mode: 'user'
});

const ENGINE_VALUES = new Set([
  'auto', 'bundled',
  'chrome', 'msedge',
  'brave', 'opera', 'vivaldi', 'arc'
]);
const MODE_VALUES = new Set(['user', 'incognito', 'sandbox', 'direct']);

// Card catalog — every card the picker can render. The renderer filters
// `external` cards down to what's actually installed; the built-in card
// is always rendered. Logos are local files (bundled from svgl.app at
// build time, not fetched at runtime) so the picker still works offline
// and there's no third-party CORS / rate-limit dependency.
//
// Order is the display order. Chrome / Edge first (most common), then
// the Chromium-based alternatives (Brave / Opera / Vivaldi / Arc),
// then the always-on built-in card last.
const CARD_DEFS = [
  { id: 'chrome',  channel: 'chrome',  label: 'Google Chrome',   logo: 'assets/browsers/chrome.svg',   kind: 'external', supportsIncognito: true  },
  { id: 'msedge',  channel: 'msedge',  label: 'Microsoft Edge',  logo: 'assets/browsers/edge.svg',     kind: 'external', supportsIncognito: true  },
  { id: 'brave',   channel: 'brave',   label: 'Brave',           logo: 'assets/browsers/brave.svg',    kind: 'external', supportsIncognito: true  },
  { id: 'opera',   channel: 'opera',   label: 'Opera',           logo: 'assets/browsers/opera.svg',    kind: 'external', supportsIncognito: true  },
  { id: 'vivaldi', channel: 'vivaldi', label: 'Vivaldi',         logo: 'assets/browsers/vivaldi.svg',  kind: 'external', supportsIncognito: true  },
  { id: 'arc',     channel: 'arc',     label: 'Arc',             logo: 'assets/browsers/arc.svg',      kind: 'external', supportsIncognito: true  },
  { id: 'builtin', channel: 'bundled', label: 'Cowork built-in', logo: 'assets/browsers/chromium.svg', kind: 'builtin',  supportsIncognito: false }
];

// Cache of the most recent /api/browser/installed probe result. We keep
// it in module scope so re-renders (after the user toggles incognito
// or switches cards) don't refetch — the probe only needs to run when
// the Browser tab opens or the panel mounts.
let lastProbe = { available: [], byChannel: new Map() };

// Render the panel from current state. Idempotent — call this whenever
// the settings overlay opens or the server pushes an updated settings
// object back.
export function renderBrowserSettings() {
  if (!dom.settingsBrowserCards) return;
  const cfg = readBrowserConfig();
  const selected = resolveSelection(cfg, lastProbe);
  drawCards({ probe: lastProbe, selected });
}

// Wire input handlers once. Re-binding is cheap (the listeners live on
// stable elements), but doing it once at boot avoids surprises.
export function bindBrowserSettings() {
  if (!dom.settingsBrowserCards) return;

  // Delegated change handler — fires for the card radios. The
  // incognito spy-button uses `click` instead (it's a real <button>,
  // not an <input>, so it doesn't fire 'change') — handled below.
  dom.settingsBrowserCards.addEventListener('change', async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (target.name === 'settingsBrowser') {
      await onCardSelected(target.value);
    }
  });

  // Click handler for the incognito spy-toggle button. We capture the
  // click before the surrounding label can turn it into a card-radio
  // change (clicking the button must not change which card is selected
  // — only flip the incognito state on the card it lives in).
  dom.settingsBrowserCards.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-role="incognito-toggle"]');
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    if (btn.disabled) return;
    const cardId = btn.dataset.cardId;
    const nextChecked = btn.getAttribute('aria-pressed') !== 'true';
    await onIncognitoToggled(cardId, nextChecked);
  });

  // Clear-data button — same wipe semantics as before (close every
  // session, then drop each profile dir). Coarse hammer on purpose:
  // per-chat clears live elsewhere.
  if (dom.settingsBrowserClearBtn) {
    dom.settingsBrowserClearBtn.addEventListener('click', async () => {
      const ok = window.confirm(
        'Clear all in-editor browser data? Cookies and saved logins for every chat will be removed.'
      );
      if (!ok) return;
      try {
        const list = (await pi.browser.listSessions())?.sessions || [];
        for (const session of list) {
          try { await pi.browser.close(session.chatSessionId); } catch { /* ignore */ }
          try { await pi.browser.clearProfile(session.chatSessionId); } catch { /* ignore */ }
        }
        showToast('Browser data cleared.');
      } catch (err) {
        showToast(err.message || 'Could not clear browser data.', 'error');
      }
    });
  }

  // Initial paint — show the "probing" placeholder, then re-render
  // after the install probe lands.
  drawCards({ probe: lastProbe, selected: null });
}

// Probe the server for which Chrome / Edge installs were found, then
// re-render. Called when the settings overlay is opened or the Browser
// tab is activated, so the cards reflect current reality (e.g. user
// just installed Chrome and re-opened settings).
export async function refreshDetectedBrowser() {
  if (!dom.settingsBrowserCards) return;
  setStatus('Probing for installed browsers…');
  try {
    const result = await pi.browser.detectInstalled();
    const available = Array.isArray(result?.available)
      ? result.available
      : (result?.installed ? [result.installed] : []);
    lastProbe = {
      available,
      byChannel: new Map(available.map((b) => [b.channel, b]))
    };
    renderBrowserSettings();
  } catch (err) {
    setStatus(`Could not probe: ${err.message || 'unknown error'}`);
  }
}

// ─── card rendering ─────────────────────────────────────────────────────────

function drawCards({ probe, selected }) {
  const grid = dom.settingsBrowserCards;
  if (!grid) return;

  // Decide which cards to render — every detected external + the
  // always-on built-in. Order matches CARD_DEFS so Chrome lands left of
  // Edge when both are installed, and Built-in is last.
  const rendered = CARD_DEFS.filter((def) => {
    if (def.kind === 'builtin') return true;
    return probe.byChannel.has(def.channel);
  });

  if (rendered.length === 1 && rendered[0].kind === 'builtin' && probe.available.length === 0) {
    grid.dataset.state = 'builtin-only';
  } else {
    grid.dataset.state = 'ready';
  }

  // Build the new HTML in one shot — each card is small enough that
  // string templating is cheaper than DOM diffing here.
  const html = rendered.map((def) => renderCard(def, probe, selected)).join('');
  grid.innerHTML = html;
}

// Inline SVG for the incognito spy mark — fedora hat over a pair of
// sunglasses, the universal "private browsing" glyph. Inlined (not
// loaded from an asset file) so it tints with currentColor and
// participates in the glow filter without needing a second HTTP /
// file:// fetch per card.
const SPY_ICON_SVG = `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
  <path d="M5.6 11.4 7.7 4.8a1.7 1.7 0 0 1 1.6-1.2h5.4c.74 0 1.4.48 1.6 1.2l2.1 6.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M3 11.4h18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
  <circle cx="8.2" cy="16.4" r="3.1" fill="currentColor"/>
  <circle cx="15.8" cy="16.4" r="3.1" fill="currentColor"/>
  <path d="M11.3 16.4a1 1 0 0 1 1.4 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
</svg>`;

function renderCard(def, probe, selected) {
  const isSelected = selected && selected.cardId === def.id;
  const installInfo = probe.byChannel.get(def.channel) || null;
  const status = describeStatus(def, installInfo);

  const incognitoOn = !!(isSelected && selected.incognito);
  const incognitoBtn = def.supportsIncognito
    ? `<button
         type="button"
         class="browser-card-spy${incognitoOn ? ' is-on' : ''}"
         data-role="incognito-toggle"
         data-card-id="${escapeAttr(def.id)}"
         aria-pressed="${incognitoOn ? 'true' : 'false'}"
         aria-label="${incognitoOn ? 'Disable incognito mode' : 'Enable incognito mode'}"
         title="${incognitoOn
           ? 'Incognito ON — fresh session every launch, no cookies kept'
           : 'Click to open this browser in incognito (no cookies kept)'}"
         ${isSelected ? '' : 'disabled tabindex="-1"'}
       >${SPY_ICON_SVG}<span class="browser-card-spy-glow" aria-hidden="true"></span></button>`
    : '';

  return `<label class="browser-card${isSelected ? ' is-selected' : ''}${incognitoOn ? ' is-incognito' : ''}" data-channel="${escapeAttr(def.id)}">
    <input
      type="radio"
      name="settingsBrowser"
      value="${escapeAttr(def.id)}"
      ${isSelected ? 'checked' : ''}
    >
    <div class="browser-card-header">
      <img class="browser-card-logo" src="${escapeAttr(def.logo)}" alt="" aria-hidden="true">
      ${incognitoBtn}
    </div>
    <div class="browser-card-body">
      <strong class="browser-card-title">${escapeText(def.label)}</strong>
      <span class="browser-card-status">${escapeText(status)}</span>
    </div>
  </label>`;
}

function describeStatus(def, installInfo) {
  if (def.kind === 'builtin') {
    return 'Bundled Chromium · isolated profile inside Cowork. No cookies leak in or out.';
  }
  if (!installInfo) {
    // Defensive — drawCards filters non-installed external cards out
    // already, but keep a graceful fallback in case the probe lags.
    return 'Not detected on this machine.';
  }
  if (installInfo.hasUserData) {
    return 'Detected · agent inherits your logins on first launch (profile is mirrored, your real browser is untouched).';
  }
  return 'Detected · no existing profile to mirror, so first launch starts fresh.';
}

function setStatus(text) {
  const grid = dom.settingsBrowserCards;
  if (!grid) return;
  grid.dataset.state = 'probing';
  grid.innerHTML = `<p class="browser-card-empty">${escapeText(text)}</p>`;
}

// ─── selection state machine ────────────────────────────────────────────────

// Card definitions are keyed both by id and channel — they're the same
// string for external cards, but the built-in card uses 'builtin' as
// its UI id while persisting as `engine: 'bundled'`. These maps make
// the lookups in resolveSelection / cardToConfig O(1) instead of
// re-scanning CARD_DEFS for every selection change.
const CARD_BY_ID = new Map(CARD_DEFS.map((d) => [d.id, d]));
const CARD_BY_CHANNEL = new Map(CARD_DEFS.map((d) => [d.channel, d]));

// Map saved `{engine, mode}` to a card+toggle selection. Migrates the
// legacy 'auto' / 'direct' values to a sensible card so users coming
// from the old UI land on something that matches what they had.
function resolveSelection(cfg, probe) {
  const incognito = cfg.mode === 'incognito';

  if (cfg.engine === 'bundled' || cfg.mode === 'sandbox') {
    return { cardId: 'builtin', incognito: false };
  }
  // Specific engine pinned by the user — honor it iff that browser is
  // actually still installed. Otherwise fall through to auto-pick.
  const pinned = CARD_BY_CHANNEL.get(cfg.engine);
  if (pinned && pinned.kind === 'external' && probe.byChannel.has(pinned.channel)) {
    return { cardId: pinned.id, incognito };
  }
  // engine === 'auto' OR engine names a binary that isn't installed →
  // pick the first available external in CARD_DEFS order; fall through
  // to built-in if no external browser was detected.
  for (const def of CARD_DEFS) {
    if (def.kind === 'external' && probe.byChannel.has(def.channel)) {
      return { cardId: def.id, incognito };
    }
  }
  return { cardId: 'builtin', incognito: false };
}

function cardToConfig(cardId, incognito) {
  const def = CARD_BY_ID.get(cardId);
  if (!def) return DEFAULT_BROWSER_SETTINGS;
  if (def.kind === 'builtin') return { engine: 'bundled', mode: 'sandbox' };
  return { engine: def.channel, mode: incognito ? 'incognito' : 'user' };
}

async function onCardSelected(cardId) {
  // Preserve the user's incognito intent when they switch between
  // external cards (so toggling Chrome → Edge with incognito on stays
  // incognito). Built-in clears it.
  const wasIncognito = readBrowserConfig().mode === 'incognito';
  const def = CARD_DEFS.find((d) => d.id === cardId);
  const carryIncognito = def && def.supportsIncognito && wasIncognito;
  const next = cardToConfig(cardId, carryIncognito);
  await persist(next);
}

async function onIncognitoToggled(cardId, checked) {
  const next = cardToConfig(cardId, checked);
  await persist(next);
}

// ─── helpers ────────────────────────────────────────────────────────────────

function readBrowserConfig() {
  const raw = (state.settings && state.settings.browser) || {};
  return {
    engine: ENGINE_VALUES.has(raw.engine) ? raw.engine : DEFAULT_BROWSER_SETTINGS.engine,
    mode: MODE_VALUES.has(raw.mode) ? raw.mode : DEFAULT_BROWSER_SETTINGS.mode
  };
}

async function persist(patch) {
  const before = readBrowserConfig();
  const next = { ...before, ...patch };
  state.settings = {
    ...state.settings,
    browser: next
  };
  renderBrowserSettings();
  try {
    const result = await pi.updateSettings({ browser: next });
    if (result?.settings) {
      state.settings = { ...state.settings, ...result.settings };
      renderBrowserSettings();
    }
    showToast(`Browser set to ${describeChoice(next)}.`);
  } catch (err) {
    state.settings = { ...state.settings, browser: before };
    renderBrowserSettings();
    showToast(err.message || 'Could not save browser setting.', 'error');
  }
}

function describeChoice(cfg) {
  if (cfg.engine === 'bundled' || cfg.mode === 'sandbox') return 'Cowork built-in';
  const def = CARD_BY_CHANNEL.get(cfg.engine);
  const name = def ? def.label : 'Auto';
  return cfg.mode === 'incognito' ? `${name} (incognito)` : name;
}

function escapeText(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
