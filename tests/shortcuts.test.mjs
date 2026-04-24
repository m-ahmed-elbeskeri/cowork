import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const shortcuts = require('../renderer/shortcuts.js');

test('parseBinding translates mod→meta on mac and ctrl elsewhere', () => {
  const mac = shortcuts.parseBinding('mod+k', 'mac');
  const win = shortcuts.parseBinding('mod+k', 'other');
  assert.deepEqual(Array.from(mac.mods).sort(), ['meta']);
  assert.deepEqual(Array.from(win.mods).sort(), ['ctrl']);
  assert.equal(mac.key, 'k');
});

test('matchesEvent requires exact modifier parity', () => {
  const parsed = shortcuts.parseBinding('mod+shift+e', 'other');
  const ok = { key: 'E', ctrlKey: true, shiftKey: true, metaKey: false, altKey: false };
  const missingShift = { key: 'E', ctrlKey: true, shiftKey: false, metaKey: false, altKey: false };
  const wrongKey = { key: 'X', ctrlKey: true, shiftKey: true, metaKey: false, altKey: false };
  const extraAlt = { key: 'E', ctrlKey: true, shiftKey: true, metaKey: false, altKey: true };

  assert.equal(shortcuts.matchesEvent(ok, parsed), true);
  assert.equal(shortcuts.matchesEvent(missingShift, parsed), false);
  assert.equal(shortcuts.matchesEvent(wrongKey, parsed), false);
  assert.equal(shortcuts.matchesEvent(extraAlt, parsed), false);
});

test('displayBinding renders mac glyphs vs Ctrl/Shift text', () => {
  assert.equal(shortcuts.displayBinding('mod+shift+k', 'mac'), '⌘⇧K');
  assert.equal(shortcuts.displayBinding('mod+shift+k', 'other'), 'Ctrl+Shift+K');
  assert.equal(shortcuts.displayBinding('escape', 'other'), 'Esc');
  assert.equal(shortcuts.displayBinding('arrowdown', 'mac'), '↓');
});

test('createRegistry rejects missing handlers', () => {
  const registry = shortcuts.createRegistry({ platform: 'other' });
  assert.throws(() => registry.register('bad', { binding: 'mod+x' }), /handler/);
});

test('createRegistry dispatches to the first matching binding and prevents default', () => {
  const registry = shortcuts.createRegistry({ platform: 'other' });
  const calls = [];
  registry.register('first', { label: 'First', binding: 'mod+k', handler: () => calls.push('first') });
  registry.register('second', { label: 'Second', binding: 'mod+k', handler: () => calls.push('second') });

  const event = fakeEvent({ key: 'k', ctrlKey: true });
  const handled = registry.handleKeydown(event);

  assert.equal(handled, true);
  assert.equal(event.prevented, true);
  assert.deepEqual(calls, ['first']);
});

test('createRegistry respects the when() guard', () => {
  const registry = shortcuts.createRegistry({ platform: 'other' });
  let fired = false;
  registry.register('guarded', {
    label: 'Guarded',
    binding: 'mod+k',
    when: () => false,
    handler: () => { fired = true; }
  });
  registry.handleKeydown(fakeEvent({ key: 'k', ctrlKey: true }));
  assert.equal(fired, false);
});

test('createRegistry.groups() returns visible shortcuts grouped', () => {
  const registry = shortcuts.createRegistry({ platform: 'other' });
  registry.register('a', { label: 'A', binding: 'mod+a', group: 'Chats', handler: () => {} });
  registry.register('b', { label: 'B', binding: 'mod+b', group: 'Chats', handler: () => {} });
  registry.register('c', { label: 'C', binding: 'mod+c', group: 'Navigation', handler: () => {} });
  registry.register('hidden', {
    label: 'Hidden',
    binding: 'mod+h',
    group: 'Chats',
    hidden: true,
    handler: () => {}
  });

  const grouped = registry.groups();
  const chats = grouped.find((g) => g.group === 'Chats');
  assert.ok(chats);
  assert.equal(chats.items.length, 2);
  assert.equal(grouped.find((g) => g.group === 'Navigation').items.length, 1);
});

function fakeEvent({ key, ctrlKey = false, shiftKey = false, metaKey = false, altKey = false }) {
  return {
    key,
    ctrlKey,
    shiftKey,
    metaKey,
    altKey,
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; }
  };
}
