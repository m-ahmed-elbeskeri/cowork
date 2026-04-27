// Document-editor keyboard shortcuts. Bound by index.js when the editor
// opens; unbound when it closes. Mirrors features/ppt-editor/shortcuts.js
// API so the rest of the codebase has a uniform shortcut binding contract.

const handlers = new Map();

export function bindShortcuts(map) {
  const onKey = (e) => {
    const key = comboKey(e);
    const fn = map[key];
    if (!fn) return;
    e.preventDefault();
    fn(e);
  };
  document.addEventListener('keydown', onKey, true);
  handlers.set(map, onKey);
  return () => {
    const off = handlers.get(map);
    if (off) document.removeEventListener('keydown', off, true);
    handlers.delete(map);
  };
}

function comboKey(e) {
  const parts = [];
  if (e.metaKey || e.ctrlKey) parts.push('Mod');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  let k = e.key;
  if (k === ' ') k = 'Space';
  if (k.length === 1) k = k.toLowerCase();
  parts.push(k);
  return parts.join('+');
}
