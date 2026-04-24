import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const minimap = require('../renderer/minimap.js');

test('deriveMarkers returns empty for an empty transcript', () => {
  assert.deepEqual(minimap.deriveMarkers([]), []);
  assert.deepEqual(minimap.deriveMarkers(null), []);
});

test('deriveMarkers classifies roles and assigns an index to each', () => {
  const markers = minimap.deriveMarkers([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello' },
    { role: 'toolResult', content: 'output' },
    { role: 'system', content: 'sys' }
  ]);
  assert.deepEqual(markers.map((m) => m.role), ['user', 'assistant', 'tool', 'system']);
  assert.deepEqual(markers.map((m) => m.index), [0, 1, 2, 3]);
});

test('deriveMarkers scales weight with message size', () => {
  const transcript = [
    { role: 'user', content: 'x' },
    { role: 'assistant', content: 'a'.repeat(150) },
    { role: 'assistant', content: 'a'.repeat(500) },
    { role: 'assistant', content: 'a'.repeat(1500) }
  ];
  const [a, b, c, d] = minimap.deriveMarkers(transcript);
  assert.equal(a.weight, 1);
  assert.equal(b.weight, 2);
  assert.equal(c.weight, 3);
  assert.equal(d.weight, 4);
});

test('deriveMarkers flags thinking and tool-call blocks', () => {
  const markers = minimap.deriveMarkers([
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'reasoning here' },
        { type: 'text', text: 'answer' }
      ]
    },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'plain answer' },
        { type: 'toolCall', name: 'bash', input: { command: 'ls' } }
      ]
    },
    { role: 'assistant', content: 'no flags' }
  ]);
  assert.equal(markers[0].thinking, true);
  assert.equal(markers[0].toolCall, false);
  assert.equal(markers[1].thinking, false);
  assert.equal(markers[1].toolCall, true);
  assert.equal(markers[2].thinking, false);
  assert.equal(markers[2].toolCall, false);
});

test('deriveMarkers handles string and array content shapes uniformly', () => {
  const stringForm = minimap.deriveMarkers([{ role: 'user', content: 'abc' }]);
  const arrayForm = minimap.deriveMarkers([{ role: 'user', content: [{ type: 'text', text: 'abc' }] }]);
  assert.deepEqual(stringForm[0], arrayForm[0]);
});
