import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyGauge, gaugeAdvice, gaugeFillWidth, GAUGE_LEVELS } from '../renderer/lib/token-gauge.js';

test('classifyGauge: four named levels, in order', () => {
  assert.deepEqual(GAUGE_LEVELS, ['cool', 'normal', 'warn', 'hot']);
});

test('classifyGauge: boundaries map to the lower level', () => {
  assert.equal(classifyGauge(0),    'cool');
  assert.equal(classifyGauge(29.9), 'cool');
  assert.equal(classifyGauge(30),   'normal');
  assert.equal(classifyGauge(59.9), 'normal');
  assert.equal(classifyGauge(60),   'warn');
  assert.equal(classifyGauge(79.9), 'warn');
  assert.equal(classifyGauge(80),   'hot');
  assert.equal(classifyGauge(100),  'hot');
  assert.equal(classifyGauge(200),  'hot');
});

test('classifyGauge: handles non-finite input', () => {
  assert.equal(classifyGauge(NaN),       'cool');
  assert.equal(classifyGauge(undefined), 'cool');
  assert.equal(classifyGauge(-5),        'cool');
});

test('gaugeAdvice: produces a non-empty string per level', () => {
  for (const level of GAUGE_LEVELS) {
    assert.ok(gaugeAdvice(level).length > 0, `advice for ${level}`);
  }
  assert.equal(gaugeAdvice('bogus'), '');
});

test('gaugeFillWidth: nudges tiny values to a visible minimum', () => {
  assert.equal(gaugeFillWidth(0),   0);
  assert.equal(gaugeFillWidth(0.5), 2);
  assert.equal(gaugeFillWidth(1.9), 2);
  assert.equal(gaugeFillWidth(2),   2);
  assert.equal(gaugeFillWidth(55),  55);
  assert.equal(gaugeFillWidth(150), 100);
  assert.equal(gaugeFillWidth(NaN), 0);
});
