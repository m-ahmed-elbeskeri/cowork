// Pure builders for the project modal's type-chip row and tri-state feature
// override controls. Kept side-effect-free (no DOM access, no state imports)
// so unit tests can assert the markup contract without spinning up a browser.
//
// The settings/composer modules consume these by writing the returned HTML
// into the modal containers and then reading the DOM back on submit.

import {
  PROJECT_TYPES,
  FEATURE_KEYS,
  PROJECT_TYPES_BY_ID
} from '../state/constants.js';
import { isFeatureEnabled } from './project-types.js';
import { isConsumerMode, CONSUMER_FORCE_OFF_FEATURES } from './consumer-mode.js';

// Project types the modal should render as chips. In consumer mode the
// `Code` chip is dropped so non-devs aren't asked "is this a code
// project?" — every legacy `code` workspace already gets remapped by
// the resolver (see lib/project-types.js).
function visibleProjectTypes() {
  return isConsumerMode()
    ? PROJECT_TYPES.filter((type) => type.id !== 'code')
    : PROJECT_TYPES;
}

// Feature override rows the modal should show. Consumer mode hides the
// rows for features it has already force-disabled (git, review,
// devScripts, terminal, minimap) — leaving an "Auto · off" row the user
// can't actually turn on would just be noise.
function visibleFeatureKeys() {
  return isConsumerMode()
    ? FEATURE_KEYS.filter((key) => !CONSUMER_FORCE_OFF_FEATURES.has(key))
    : FEATURE_KEYS;
}

// Minimal HTML escape — enough for the strings we control (type names,
// feature labels). Avoids pulling in renderer/lib/format.js which imports
// state-bound modules unfit for plain unit tests.
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Friendly labels for the gateable features. Centralised here so the same
// strings appear in the modal, palette filtering, and any future settings
// surface that lists per-feature switches.
export const FEATURE_LABELS = {
  git:        { name: 'Git toolbar',        hint: 'Commit, branch, push, PR controls in the chat header' },
  review:     { name: 'Workspace board',    hint: 'Kanban / changes / logs / preview / dev-server panel' },
  artifacts:  { name: 'Artifacts panel',    hint: 'Inline preview of HTML / SVG / Mermaid / drafts' },
  minimap:    { name: 'Conversation minimap', hint: 'Sticky scroll map of the active chat' },
  devScripts: { name: 'Dev / setup scripts', hint: 'Per-project setup, dev, and cleanup commands' },
  starters:   { name: 'Starter prompts',    hint: 'Welcome-screen one-click starter buttons' },
  terminal:   { name: 'Terminal panel',     hint: 'Inline shell tabs for the project workspace' },
  presentations: { name: 'Presentation editor', hint: 'Composer button to author / edit .pptx decks with AI' },
  browser:    { name: 'Browser dock',        hint: 'Right-side live Chromium pane the agent can drive' }
};

// ─── project type chips ──────────────────────────────────────────────────────

// Render a row of toggle-chips, one per known project type. `selected` is
// the array of currently-on type ids. Each chip carries data-type="<id>" so
// the click handler can flip it; aria-pressed reflects on/off state.
export function buildProjectTypeChips({ selected = [] } = {}) {
  const set = new Set((selected || []).map(String));
  return visibleProjectTypes().map((type) => {
    const on = set.has(type.id);
    return [
      `<button type="button"`,
      ` class="project-type-chip${on ? ' is-selected' : ''}"`,
      ` data-project-type="${esc(type.id)}"`,
      ` aria-pressed="${on ? 'true' : 'false'}"`,
      ` style="--chip-accent:${esc(type.accent)}"`,
      `>`,
      `<span class="project-type-chip-dot" aria-hidden="true"></span>`,
      `<span class="project-type-chip-copy">`,
      `<span class="project-type-chip-name">${esc(type.name)}</span>`,
      `<span class="project-type-chip-tagline">${esc(type.tagline)}</span>`,
      `</span>`,
      `</button>`
    ].join('');
  }).join('');
}

// Read the currently-pressed chips out of a rendered container (set by
// the click handler via aria-pressed). Returns the type ids in DOM order.
// Pulled into a helper so the composer's submit handler can reuse the
// same parsing logic the test exercises.
export function readSelectedTypesFromContainer(container) {
  if (!container) return [];
  const out = [];
  for (const btn of container.querySelectorAll('[data-project-type][aria-pressed="true"]')) {
    const id = btn.getAttribute('data-project-type');
    if (id) out.push(id);
  }
  return out;
}

// ─── tri-state feature override controls ─────────────────────────────────────
//
// Each feature gets three radio-style buttons: Auto / On / Off. "Auto" is
// the absence of an override (resolver falls through to the type union);
// "On" / "Off" are explicit overrides that win regardless of selected type.
//
// To keep the user oriented, the Auto label shows what the resolver would
// pick *right now* given the currently-selected types — e.g. "Auto · on"
// or "Auto · off". That preview is computed from a pseudo-workspace built
// from the current `selectedTypes`.

const STATES = ['auto', 'on', 'off'];

function readOverrideState(overrides, key) {
  if (!overrides || typeof overrides !== 'object') return 'auto';
  if (!(key in overrides)) return 'auto';
  const value = overrides[key];
  if (value === null || value === undefined) return 'auto';
  return value ? 'on' : 'off';
}

// Resolve "what would Auto give me right now?" — used to render the
// "Auto · on" / "Auto · off" hint so the user can tell the difference
// between the two flavours of Auto.
function autoEffective(selectedTypes, key) {
  // Build a pseudo-workspace with only the selected types (no overrides).
  return isFeatureEnabled({ projectTypes: selectedTypes }, key);
}

export function buildFeatureOverrideControls({ selectedTypes = [], overrides = {} } = {}) {
  return visibleFeatureKeys().map((key) => {
    const state = readOverrideState(overrides, key);
    const labelInfo = FEATURE_LABELS[key] || { name: key, hint: '' };
    const autoOn = autoEffective(selectedTypes, key);
    const autoSuffix = autoOn ? 'on' : 'off';
    const segments = STATES.map((value) => {
      const active = value === state;
      const label = value === 'auto'
        ? `Auto · ${autoSuffix}`
        : value === 'on' ? 'On' : 'Off';
      return [
        `<button type="button"`,
        ` class="feature-override-segment${active ? ' is-active' : ''}"`,
        ` data-feature-override="${esc(key)}"`,
        ` data-feature-state="${esc(value)}"`,
        ` aria-pressed="${active ? 'true' : 'false'}"`,
        `>${esc(label)}</button>`
      ].join('');
    }).join('');
    return [
      `<div class="feature-override-row" data-feature-row="${esc(key)}">`,
      `<div class="feature-override-copy">`,
      `<span class="feature-override-name">${esc(labelInfo.name)}</span>`,
      `<span class="feature-override-hint">${esc(labelInfo.hint)}</span>`,
      `</div>`,
      `<div class="feature-override-segments" role="group" aria-label="${esc(labelInfo.name)} override">`,
      segments,
      `</div>`,
      `</div>`
    ].join('');
  }).join('');
}

// Read the current override map back out of a rendered container. Inverse
// of buildFeatureOverrideControls — only emits keys where the user picked
// On or Off; "auto" rows are absent (sparse map semantics). Hidden rows
// (e.g. consumer-mode force-off keys) are skipped because their controls
// were never rendered, so there is nothing to read.
export function readOverridesFromContainer(container) {
  if (!container) return {};
  const out = {};
  for (const key of visibleFeatureKeys()) {
    const active = container.querySelector(
      `[data-feature-override="${cssEscape(key)}"][aria-pressed="true"]`
    );
    if (!active) continue;
    const state = active.getAttribute('data-feature-state');
    if (state === 'on') out[key] = true;
    else if (state === 'off') out[key] = false;
    // 'auto' → omit (falls through to type default in the resolver)
  }
  return out;
}

// CSS.escape isn't always available outside browsers; provide a tiny
// fallback for the ASCII-only feature keys we actually use. Real browsers
// will use the native CSS.escape when the function is invoked there.
function cssEscape(value) {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return String(value).replace(/[^\w-]/g, (ch) => `\\${ch}`);
}

// Compute a patch suitable for `pi.updateWorkspace(id, patch)` that
// transitions an existing override map to the user's new picks. Keys the
// user moved to "Auto" are sent as `null` so the server deletes them
// (matching the server's null-deletes-key contract on featureOverrides).
export function diffOverridesForPatch(previousOverrides = {}, nextOverrides = {}) {
  const patch = {};
  const previousKeys = new Set(Object.keys(previousOverrides || {}));
  for (const key of FEATURE_KEYS) {
    const had = previousKeys.has(key);
    const has = key in (nextOverrides || {});
    if (has) {
      patch[key] = Boolean(nextOverrides[key]);
    } else if (had) {
      patch[key] = null;   // explicit clear
    }
  }
  return patch;
}

// Convenience for tests + callers — returns the registry entry for a type
// id, or the code default. Mirrors PROJECT_TYPES_BY_ID lookup with a
// hardcoded fallback so callers don't need to handle null.
export function projectTypeOrDefault(typeId) {
  return PROJECT_TYPES_BY_ID[typeId] || PROJECT_TYPES_BY_ID.code;
}
