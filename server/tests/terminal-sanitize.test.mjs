import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeChunk, capHistory } from '../lib/terminal/sanitize.js';

const ESC = '\x1b';

test('sanitize: passes through plain text untouched', () => {
  const out = sanitizeChunk('', 'hello world\n');
  assert.equal(out.visibleText, 'hello world\n');
  assert.equal(out.pendingControlSequence, '');
});

test('sanitize: preserves visible CSI sequences (colors, cursor moves)', () => {
  const sgrRed = `${ESC}[31m`;
  const sgrReset = `${ESC}[m`;
  const out = sanitizeChunk('', `${sgrRed}error${sgrReset}`);
  assert.equal(out.visibleText, `${sgrRed}error${sgrReset}`);
});

test('sanitize: strips device-status report (ESC[6n)', () => {
  const out = sanitizeChunk('', `before${ESC}[6nafter`);
  assert.equal(out.visibleText, 'beforeafter');
});

test('sanitize: strips DA attribute query (ESC[c)', () => {
  const out = sanitizeChunk('', `x${ESC}[cy`);
  assert.equal(out.visibleText, 'xy');
});

test('sanitize: strips OSC color query (ESC]11;? BEL)', () => {
  const out = sanitizeChunk('', `a${ESC}]11;?\x07b`);
  assert.equal(out.visibleText, 'ab');
});

test('sanitize: keeps non-color OSC like window title (ESC]0;title BEL)', () => {
  const seq = `${ESC}]0;hello\x07`;
  const out = sanitizeChunk('', `pre${seq}post`);
  assert.equal(out.visibleText, `pre${seq}post`);
});

test('sanitize: handles partial CSI across chunks', () => {
  const first = sanitizeChunk('', `a${ESC}[3`);
  // The "ESC[3" prefix has no final byte yet, hold it in pending.
  assert.equal(first.visibleText, 'a');
  assert.equal(first.pendingControlSequence, `${ESC}[3`);
  const second = sanitizeChunk(first.pendingControlSequence, '1mhello');
  assert.equal(second.visibleText, `${ESC}[31mhello`);
  assert.equal(second.pendingControlSequence, '');
});

test('sanitize: handles partial OSC across chunks (ESC \\ terminator)', () => {
  const first = sanitizeChunk('', `${ESC}]0;some-title`);
  assert.equal(first.visibleText, '');
  const second = sanitizeChunk(first.pendingControlSequence, `${ESC}\\done`);
  assert.equal(second.visibleText, `${ESC}]0;some-title${ESC}\\done`);
});

test('sanitize: 8-bit C1 CSI (0x9b) is also handled', () => {
  const C1_CSI = String.fromCharCode(0x9b);
  const out = sanitizeChunk('', `pre${C1_CSI}6npost`);
  assert.equal(out.visibleText, 'prepost');
});

test('capHistory: returns input unchanged when under the limit', () => {
  const text = 'a\nb\nc\n';
  assert.equal(capHistory(text, 10), text);
});

test('capHistory: trims oldest lines when over the limit, preserves trailing newline', () => {
  const text = '1\n2\n3\n4\n5\n';
  assert.equal(capHistory(text, 3), '3\n4\n5\n');
});

test('capHistory: handles input without trailing newline', () => {
  const text = '1\n2\n3\n4';
  assert.equal(capHistory(text, 2), '3\n4');
});

test('capHistory: zero or negative limit is a no-op', () => {
  assert.equal(capHistory('1\n2', 0), '1\n2');
  assert.equal(capHistory('1\n2', -1), '1\n2');
});
