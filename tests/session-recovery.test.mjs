import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isUnknownSessionError,
  buildMessagePayload
} from '../renderer/lib/session-recovery.js';

// ─── isUnknownSessionError ────────────────────────────────────────────────

test('isUnknownSessionError matches the server\'s exact wording', () => {
  const err = new Error('Unknown session: 019dc8c0-ab78-727e-8fc9-00e0393df3ed');
  assert.equal(isUnknownSessionError(err), true);
});

test('isUnknownSessionError matches the wording mid-string (preload may decorate)', () => {
  const err = new Error('HTTP 400: Unknown session: abc — please retry');
  assert.equal(isUnknownSessionError(err), true);
});

test('isUnknownSessionError ignores other errors so the retry path stays narrow', () => {
  assert.equal(isUnknownSessionError(new Error('Network error')), false);
  assert.equal(isUnknownSessionError(new Error('Request timed out after 30s: /api/sessions/x/message')), false);
  assert.equal(isUnknownSessionError(new Error('No model is available')), false);
});

test('isUnknownSessionError tolerates missing / null / non-Error values', () => {
  assert.equal(isUnknownSessionError(null), false);
  assert.equal(isUnknownSessionError(undefined), false);
  assert.equal(isUnknownSessionError({}), false);
  assert.equal(isUnknownSessionError({ message: null }), false);
  assert.equal(isUnknownSessionError({ message: 42 }), false);
  assert.equal(isUnknownSessionError('Unknown session'), false); // raw string is not an Error
});

// ─── buildMessagePayload — text only ──────────────────────────────────────

test('buildMessagePayload emits a plain text body for a fresh session', () => {
  const out = buildMessagePayload({ isStreaming: false }, 'hello world');
  assert.deepEqual(out, { text: 'hello world', deliverAs: undefined });
});

test('buildMessagePayload tags the message as followUp on a streaming session', () => {
  const out = buildMessagePayload({ isStreaming: true }, 'mid-turn nudge');
  assert.deepEqual(out, { text: 'mid-turn nudge', deliverAs: 'followUp' });
});

test('buildMessagePayload includes disallowedTools only when non-empty', () => {
  const empty = buildMessagePayload({ isStreaming: false }, 'x', [], []);
  assert.equal('disallowedTools' in empty, false);
  const withTools = buildMessagePayload({ isStreaming: false }, 'x', [], ['Bash', 'Edit']);
  assert.deepEqual(withTools.disallowedTools, ['Bash', 'Edit']);
});

test('buildMessagePayload defensively copies disallowedTools so callers can\'t mutate the payload', () => {
  const tools = ['Bash'];
  const out = buildMessagePayload({ isStreaming: false }, 'x', [], tools);
  tools.push('Edit');
  assert.deepEqual(out.disallowedTools, ['Bash']);
});

// ─── buildMessagePayload — attachments ────────────────────────────────────

test('buildMessagePayload routes images into image_url blocks and appends the prompt last', () => {
  const out = buildMessagePayload(
    { isStreaming: false },
    'describe these',
    [
      { type: 'image/png', dataUrl: 'data:image/png;base64,AAA', name: 'a.png' },
      { type: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,BBB', name: 'b.jpg' }
    ]
  );
  assert.equal('text' in out, false);
  assert.equal(out.content.length, 3);
  assert.deepEqual(out.content[0], { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } });
  assert.deepEqual(out.content[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,BBB' } });
  assert.deepEqual(out.content[2], { type: 'text', text: 'describe these' });
});

test('buildMessagePayload renders non-image attachments as a [File: name]\\n<body> text block', () => {
  const out = buildMessagePayload(
    { isStreaming: false },
    'review this',
    [{ type: 'text/plain', name: 'notes.txt', textContent: 'line1\nline2' }]
  );
  assert.equal(out.content[0].type, 'text');
  assert.equal(out.content[0].text, '[File: notes.txt]\nline1\nline2');
  assert.deepEqual(out.content[1], { type: 'text', text: 'review this' });
});

test('buildMessagePayload falls back to dataUrl when textContent is missing on a non-image', () => {
  const out = buildMessagePayload(
    { isStreaming: false },
    'and this',
    [{ type: 'application/pdf', name: 'spec.pdf', dataUrl: 'data:application/pdf;base64,ZZZ' }]
  );
  assert.equal(out.content[0].text, '[File: spec.pdf]\ndata:application/pdf;base64,ZZZ');
});

test('buildMessagePayload tolerates an attachment with no name without throwing', () => {
  const out = buildMessagePayload(
    { isStreaming: false },
    'msg',
    [{ type: 'text/plain', textContent: 'body' }]
  );
  assert.equal(out.content[0].text, '[File: attachment]\nbody');
});

// ─── retry-shape contract ─────────────────────────────────────────────────
// These two cases mirror the actual self-heal flow in handleComposerSubmit:
// the *same* user inputs feed into buildMessagePayload twice — once against
// the lost session, once against the freshly-created one. The freshly-
// created session always reports `isStreaming: false`, so deliverAs must
// drop on the retry. The text and attachments are identical between calls.

test('buildMessagePayload produces an identical content body across retry against a fresh session', () => {
  const attachments = [{ type: 'image/png', dataUrl: 'data:image/png;base64,XYZ', name: 'p.png' }];
  const first = buildMessagePayload({ isStreaming: true }, 'q', attachments);
  const retry = buildMessagePayload({ isStreaming: false }, 'q', attachments);

  // followUp flag must change
  assert.equal(first.deliverAs, 'followUp');
  assert.equal(retry.deliverAs, undefined);
  // content blocks must be byte-equal
  assert.deepEqual(first.content, retry.content);
});

test('buildMessagePayload retry preserves the same text body for plain-text messages', () => {
  const first = buildMessagePayload({ isStreaming: true }, 'pong please');
  const retry = buildMessagePayload({ isStreaming: false }, 'pong please');
  assert.equal(first.text, retry.text);
  assert.equal(retry.deliverAs, undefined);
});
