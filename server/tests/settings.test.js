import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings } from '../pi-driver.js';

test('normalizeSettings defaults everything to safe values', () => {
  assert.deepEqual(normalizeSettings({}), {
    autoTitleEnabled: true,
    autoSuggestionsEnabled: true,
    artifactsMode: 'off',
    browser: { engine: 'auto', mode: 'user' }
  });
});

test('normalizeSettings respects explicit false values', () => {
  const out = normalizeSettings({ autoTitleEnabled: false });
  assert.equal(out.autoTitleEnabled, false);
  assert.equal(out.autoSuggestionsEnabled, true);
});

test('normalizeSettings treats truthy/omitted values as true', () => {
  assert.equal(normalizeSettings({ autoTitleEnabled: 1 }).autoTitleEnabled, true);
  assert.equal(normalizeSettings({ autoTitleEnabled: 'yes' }).autoTitleEnabled, true);
  assert.equal(normalizeSettings(null).autoTitleEnabled, true);
  assert.equal(normalizeSettings(undefined).autoTitleEnabled, true);
});

test('normalizeSettings strips unknown keys', () => {
  const out = normalizeSettings({ autoTitleEnabled: false, random: 'x', another: 9 });
  assert.deepEqual(
    Object.keys(out).sort(),
    ['artifactsMode', 'autoSuggestionsEnabled', 'autoTitleEnabled', 'browser']
  );
});

test('normalizeSettings accepts the markers artifacts mode', () => {
  assert.equal(normalizeSettings({ artifactsMode: 'markers' }).artifactsMode, 'markers');
});

test('normalizeSettings rejects unknown artifacts modes', () => {
  assert.equal(normalizeSettings({ artifactsMode: 'tool-call' }).artifactsMode, 'off');
  assert.equal(normalizeSettings({ artifactsMode: 42 }).artifactsMode, 'off');
});

// ─── browser sub-settings ────────────────────────────────────────────────

test('normalizeSettings.browser defaults to {engine:"auto", mode:"user"}', () => {
  assert.deepEqual(normalizeSettings({}).browser, { engine: 'auto', mode: 'user' });
});

test('normalizeSettings.browser accepts every supported engine', () => {
  for (const engine of ['auto', 'chrome', 'msedge', 'bundled']) {
    assert.equal(normalizeSettings({ browser: { engine } }).browser.engine, engine);
  }
});

test('normalizeSettings.browser accepts every supported mode', () => {
  for (const mode of ['user', 'incognito', 'sandbox', 'direct']) {
    assert.equal(normalizeSettings({ browser: { mode } }).browser.mode, mode);
  }
});

test('normalizeSettings.browser falls back to safe defaults on garbage input', () => {
  // Unknown / mistyped values must not crash and must not propagate.
  assert.equal(normalizeSettings({ browser: { engine: 'firefox' } }).browser.engine, 'auto');
  assert.equal(normalizeSettings({ browser: { mode: 'wat' } }).browser.mode, 'user');
  assert.equal(normalizeSettings({ browser: 42 }).browser.engine, 'auto');
  assert.equal(normalizeSettings({ browser: null }).browser.mode, 'user');
});

test('normalizeSettings.browser strips unknown keys inside the nested block', () => {
  const out = normalizeSettings({ browser: { engine: 'chrome', random: 'x', mode: 'incognito' } });
  assert.deepEqual(Object.keys(out.browser).sort(), ['engine', 'mode']);
  assert.equal(out.browser.engine, 'chrome');
  assert.equal(out.browser.mode, 'incognito');
});
