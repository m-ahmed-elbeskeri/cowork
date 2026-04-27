// Model key parsing + provider grouping + <select> option builder. Reads from
// store (for the active model list) and formats for the composer model picker.

import { state } from '../state/store.js';
import { escapeHtml, humanizeToken } from '../lib/format.js';

export function joinModelKey(provider, id) {
  if (!provider || !id) return '';
  return `${provider}/${id}`;
}

export function splitModelKey(key) {
  const [provider, ...rest] = String(key || '').split('/');
  const id = rest.join('/');
  if (!provider || !id) return null;
  return { provider, id };
}

export function activeModelKey() {
  if (!state.activeSession?.model) return '';
  return joinModelKey(state.activeSession.model.provider, state.activeSession.model.id);
}

export function firstAvailableModelKey() {
  const first = state.models.find((model) => model.available) || state.models[0];
  return first ? joinModelKey(first.provider, first.id) : '';
}

export function groupModelsByProvider(models) {
  return models.reduce((accumulator, model) => {
    const key = model.provider || 'other';
    (accumulator[key] ||= []).push(model);
    return accumulator;
  }, {});
}

// Returns only models the user can actually select (i.e. the provider is
// authenticated). The native <select> is hidden and used as a source of truth
// for the custom picker, which also consumes `availableModelsByProvider()`.
export function availableModels() {
  return state.models.filter((model) => model.available);
}

export function availableModelsByProvider() {
  return groupModelsByProvider(availableModels());
}

export function findModel(key) {
  const ref = splitModelKey(key);
  if (!ref) return null;
  return state.models.find((m) => m.provider === ref.provider && m.id === ref.id) || null;
}

export function buildModelOptions(selectedKey) {
  const available = availableModels();
  if (!available.length) {
    return '<option value="">No models available</option>';
  }

  const groups = groupModelsByProvider(available);
  const keys = new Set();
  const html = Object.entries(groups)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([provider, models]) => {
      const options = models
        .map((model) => {
          const key = joinModelKey(model.provider, model.id);
          keys.add(key);
          return `<option value="${escapeHtml(key)}">${escapeHtml(model.label || model.id)}</option>`;
        })
        .join('');
      return `<optgroup label="${escapeHtml(humanizeToken(provider))}">${options}</optgroup>`;
    })
    .join('');

  // If the session's current model is no longer available (e.g. auth was
  // revoked on the server), keep it in the list so the select can still show
  // its current value — otherwise the native select would silently snap to
  // whatever the first option is.
  if (selectedKey && !keys.has(selectedKey)) {
    return `<option value="${escapeHtml(selectedKey)}">${escapeHtml(selectedKey)} (unavailable)</option>${html}`;
  }
  return html;
}

export function buildRemoteOptions() {
  const localLabel = state.health?.environment?.label || 'Local';
  return [
    { url: state.defaultServerUrl, label: localLabel },
    ...state.remotes.filter((remote) => remote.url !== state.defaultServerUrl)
  ];
}
