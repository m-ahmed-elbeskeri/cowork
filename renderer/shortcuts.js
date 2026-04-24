(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CoworkShortcuts = api;
  }
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MOD_KEYS = ['meta', 'ctrl', 'alt', 'shift'];
  const KEY_DISPLAY = {
    ' ': 'Space',
    arrowup: '↑',
    arrowdown: '↓',
    arrowleft: '←',
    arrowright: '→',
    escape: 'Esc',
    enter: 'Enter',
    '/': '/',
    '?': '?',
    ',': ','
  };

  function detectPlatform() {
    if (typeof navigator === 'undefined') return 'other';
    const platform = String(navigator.platform || '').toLowerCase();
    const ua = String(navigator.userAgent || '').toLowerCase();
    if (platform.includes('mac') || ua.includes('mac os')) return 'mac';
    return 'other';
  }

  function parseBinding(binding, platform) {
    const parts = String(binding).toLowerCase().split('+').map((part) => part.trim()).filter(Boolean);
    const mods = new Set();
    let key = '';
    for (const part of parts) {
      if (part === 'mod') {
        mods.add(platform === 'mac' ? 'meta' : 'ctrl');
        continue;
      }
      if (MOD_KEYS.includes(part)) {
        mods.add(part);
        continue;
      }
      key = part;
    }
    return { mods, key };
  }

  function matchesEvent(event, parsed) {
    if (!event || !parsed?.key) return false;
    const eventKey = String(event.key || '').toLowerCase();
    if (eventKey !== parsed.key) return false;
    for (const mod of MOD_KEYS) {
      const needed = parsed.mods.has(mod);
      const pressed = Boolean(event[`${mod}Key`]);
      if (needed !== pressed) return false;
    }
    return true;
  }

  function displayBinding(binding, platform) {
    const parts = String(binding).toLowerCase().split('+').map((p) => p.trim()).filter(Boolean);
    const out = [];
    for (const part of parts) {
      if (part === 'mod') out.push(platform === 'mac' ? '⌘' : 'Ctrl');
      else if (part === 'meta') out.push('⌘');
      else if (part === 'ctrl') out.push('Ctrl');
      else if (part === 'alt') out.push(platform === 'mac' ? '⌥' : 'Alt');
      else if (part === 'shift') out.push(platform === 'mac' ? '⇧' : 'Shift');
      else out.push(KEY_DISPLAY[part] || part.toUpperCase());
    }
    return out.join(platform === 'mac' ? '' : '+');
  }

  function createRegistry({ platform } = {}) {
    const detectedPlatform = platform || detectPlatform();
    const entries = new Map();

    function register(id, { label, binding, when, handler, hidden = false, group = 'General' }) {
      if (!id) throw new Error('Shortcut id is required.');
      if (!handler) throw new Error(`Shortcut "${id}" needs a handler.`);
      const parsed = binding ? parseBinding(binding, detectedPlatform) : null;
      entries.set(id, {
        id,
        label,
        binding: binding || null,
        parsed,
        when,
        handler,
        hidden,
        group
      });
    }

    function handleKeydown(event) {
      if (!event) return false;
      for (const entry of entries.values()) {
        if (!entry.parsed) continue;
        if (entry.when && !entry.when(event)) continue;
        if (!matchesEvent(event, entry.parsed)) continue;
        event.preventDefault();
        event.stopPropagation();
        try {
          entry.handler(event);
        } catch (err) {
          console.error(`[shortcuts] handler for "${entry.id}" failed`, err);
        }
        return true;
      }
      return false;
    }

    function list() {
      return Array.from(entries.values())
        .filter((entry) => !entry.hidden && entry.binding)
        .map((entry) => ({
          id: entry.id,
          label: entry.label,
          binding: entry.binding,
          display: displayBinding(entry.binding, detectedPlatform),
          group: entry.group
        }));
    }

    function groups() {
      const out = new Map();
      for (const entry of list()) {
        const bucket = out.get(entry.group) || [];
        bucket.push(entry);
        out.set(entry.group, bucket);
      }
      return Array.from(out.entries()).map(([group, items]) => ({ group, items }));
    }

    function get(id) {
      return entries.get(id) || null;
    }

    function remove(id) {
      return entries.delete(id);
    }

    return {
      register,
      handleKeydown,
      list,
      groups,
      get,
      remove,
      platform: detectedPlatform,
      display: (binding) => displayBinding(binding, detectedPlatform)
    };
  }

  return {
    createRegistry,
    parseBinding,
    matchesEvent,
    displayBinding,
    detectPlatform
  };
}));
