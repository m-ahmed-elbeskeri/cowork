import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSettings } from '../pi-driver.js';

test('normalizeSettings defaults everything to true', () => {
  assert.deepEqual(normalizeSettings({}), {
    autoTitleEnabled: true,
    autoSuggestionsEnabled: true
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
  assert.deepEqual(Object.keys(out).sort(), ['autoSuggestionsEnabled', 'autoTitleEnabled']);
});
