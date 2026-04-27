// The icon registry must produce stable SVG markup so the rest of the
// editor can rely on it as a single source of truth. We assert that every
// glyph is a self-contained <svg> element, sized by the optional `size`
// argument, and that adding a new icon requires only this file.

import test from 'node:test';
import assert from 'node:assert/strict';
import { icons } from '../renderer/features/ppt-editor/icons.js';

test('every icon is callable and emits an <svg> element', () => {
  for (const [name, fn] of Object.entries(icons)) {
    assert.equal(typeof fn, 'function', `icon ${name} must be a function`);
    const svg = fn();
    assert.match(svg, /^<svg /, `icon ${name} must start with <svg`);
    assert.match(svg, /<\/svg>$/, `icon ${name} must end with </svg>`);
  }
});

test('size is honoured by stroked icons', () => {
  const out = icons.plus({ size: 22 });
  assert.match(out, /width="22"/);
  assert.match(out, /height="22"/);
});

test('class is honoured', () => {
  const out = icons.deck({ class: 'custom-icon' });
  assert.match(out, /class="custom-icon"/);
});

test('all icons share the canonical 24-unit viewBox', () => {
  for (const [name, fn] of Object.entries(icons)) {
    if (name === 'spinner') continue; // spinner has its own viewBox
    const svg = fn();
    assert.match(svg, /viewBox="0 0 24 24"/, `icon ${name} should use the standard viewBox`);
  }
});

test('the registry contains the icons the editor relies on', () => {
  // Names referenced in topbar / inspector / chat. If any of these go
  // missing the editor renders broken icon slots — easier to catch it here
  // than via Playwright.
  const required = [
    'deck', 'plus', 'save', 'close', 'undo', 'redo',
    'text', 'shape', 'duplicate', 'trash', 'pin', 'unpin',
    'send', 'sparkle', 'check', 'upload', 'open', 'spinner', 'dot'
  ];
  for (const k of required) {
    assert.equal(typeof icons[k], 'function', `icons.${k} is required`);
  }
});
