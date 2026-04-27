// localStorage helpers with JSON safety. Never throws on parse errors —
// returns the fallback value so callers don't need try/catch at call sites.
// All entry points also tolerate environments without a localStorage
// (Node test runner, SSR-style boot) so importing this module is safe
// outside the browser.

function getStore() {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {}
  return null;
}

export function loadJson(key, fallback) {
  const store = getStore();
  if (!store) return fallback;
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function saveJson(key, value) {
  const store = getStore();
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn(`[storage] saveJson(${key}) failed`, err);
    return false;
  }
}

export function remove(key) {
  const store = getStore();
  if (!store) return;
  try { store.removeItem(key); } catch { /* ignore */ }
}

// Plain-string accessor with the same fallback semantics as loadJson —
// useful for things like a single preferred-model key that doesn't need
// JSON encoding.
export function loadString(key, fallback = '') {
  const store = getStore();
  if (!store) return fallback;
  try {
    const raw = store.getItem(key);
    return raw == null ? fallback : raw;
  } catch {
    return fallback;
  }
}
