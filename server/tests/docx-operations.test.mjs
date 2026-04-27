import test from 'node:test';
import assert from 'node:assert/strict';

import { ZipFs } from '../lib/docx/zip-fs.js';
import { readParagraphs, paragraphPlainText, readDocTitle } from '../lib/docx/parts.js';
import { validateDocxZip } from '../lib/docx/validate.js';
import { buildBlankDocxBuffer } from '../lib/docx/blank-template.js';
import * as ops from '../lib/docx/operations.js';

async function loadRecord() {
  const buf = await buildBlankDocxBuffer();
  const zip = await ZipFs.loadFromBuffer(buf);
  return {
    zip,
    paragraphs: readParagraphs(zip),
    history: { undo: [], redo: [] },
    dirty: false
  };
}

async function roundtrip(record) {
  const out = await record.zip.toBuffer();
  const z2 = await ZipFs.loadFromBuffer(out);
  return { z2, v: validateDocxZip(z2) };
}

test('insertParagraph appends and exposes a stable id', async () => {
  const r = await loadRecord();
  const result = ops.insertParagraph(r, { afterParagraphId: null, style: 'Heading1', text: 'Section' });
  assert.equal(r.paragraphs.length, 2);
  assert.ok(result.inserted.paragraphId);
  assert.equal(result.inserted.index, 1);
  assert.equal(r.paragraphs[1].style, 'Heading1');
  const { v } = await roundtrip(r);
  assert.deepEqual(v.errors, [], v.errors.join('|'));
});

test('setParagraphText replaces runs and yields a restorable inverse', async () => {
  const r = await loadRecord();
  ops.insertParagraph(r, { afterParagraphId: null, text: 'before' });
  const target = r.paragraphs[r.paragraphs.length - 1];
  const result = ops.setParagraphText(r, {
    paragraphId: target.id,
    runs: [{ text: 'after', bold: true }]
  });
  assert.equal(paragraphPlainText(r.paragraphs.find((p) => p.id === target.id)), 'after');
  assert.ok(result.inverse);

  // Apply the inverse and verify the text is restored.
  ops.restoreParagraph(r, result.inverse);
  const restored = r.paragraphs[result.inverse.index];
  assert.equal(paragraphPlainText(restored), 'before');
});

test('setParagraphStyle changes style and is reversible', async () => {
  const r = await loadRecord();
  ops.insertParagraph(r, { afterParagraphId: null, text: 'body' });
  const target = r.paragraphs[r.paragraphs.length - 1];
  const result = ops.setParagraphStyle(r, { paragraphId: target.id, style: 'Heading2' });
  assert.equal(r.paragraphs.find((p) => p.id === target.id).style, 'Heading2');
  ops.restoreParagraph(r, result.inverse);
  assert.equal(r.paragraphs[result.inverse.index].style, 'Normal');
});

test('deleteParagraph removes one and inverse re-inserts it', async () => {
  const r = await loadRecord();
  ops.insertParagraph(r, { afterParagraphId: null, text: 'one' });
  ops.insertParagraph(r, { afterParagraphId: null, text: 'two' });
  ops.insertParagraph(r, { afterParagraphId: null, text: 'three' });
  // Doc is now [blank, 'one', 'two', 'three']. Delete index 1 ('one'), then
  // re-insert via the inverse — paragraphs[1] should be 'one' again.
  const before = r.paragraphs.length;
  const target = r.paragraphs[1];
  assert.equal(paragraphPlainText(target), 'one');
  const result = ops.deleteParagraph(r, { paragraphId: target.id });
  assert.equal(r.paragraphs.length, before - 1);
  assert.equal(paragraphPlainText(r.paragraphs[1]), 'two');
  ops.insertParagraphAt(r, result.inverse);
  assert.equal(r.paragraphs.length, before);
  assert.equal(paragraphPlainText(r.paragraphs[1]), 'one');
});

test('deleteParagraph on the only paragraph empties it instead of removing', async () => {
  const r = await loadRecord();
  // The blank template has exactly one paragraph; emptying it must keep
  // <w:body> non-empty (Word requires at least one <w:p>).
  const only = r.paragraphs[0];
  const result = ops.deleteParagraph(r, { paragraphId: only.id });
  assert.equal(result.removed.lastEmptied, true);
  assert.equal(r.paragraphs.length, 1);
  assert.equal(paragraphPlainText(r.paragraphs[0]), '');
  const { v } = await roundtrip(r);
  assert.deepEqual(v.errors, []);
});

test('moveParagraph reorders and is reversible', async () => {
  const r = await loadRecord();
  ops.insertParagraph(r, { afterParagraphId: null, text: 'a' });
  ops.insertParagraph(r, { afterParagraphId: null, text: 'b' });
  ops.insertParagraph(r, { afterParagraphId: null, text: 'c' });
  const target = r.paragraphs[r.paragraphs.length - 1]; // 'c'
  const before = r.paragraphs.map((p) => paragraphPlainText(p));
  const result = ops.moveParagraph(r, { paragraphId: target.id, toIndex: 0 });
  assert.equal(paragraphPlainText(r.paragraphs[0]), 'c');
  ops.moveParagraph(r, result.inverse);
  assert.deepEqual(r.paragraphs.map((p) => paragraphPlainText(p)), before);
});

test('setTitle updates and reverses cleanly', async () => {
  const r = await loadRecord();
  const result = ops.setTitle(r, 'New Title');
  assert.equal(readDocTitle(r.zip), 'New Title');
  ops.applyDocOperationInternal(r, result.inverse);
  assert.equal(readDocTitle(r.zip), '');
});

test('every mutating op returns an applicable inverse', async () => {
  const r = await loadRecord();
  ops.insertParagraph(r, { afterParagraphId: null, text: 'seed' });
  const target = r.paragraphs[r.paragraphs.length - 1];
  const cases = [
    () => ops.setParagraphText(r, { paragraphId: target.id, runs: [{ text: 'edited' }] }),
    () => ops.setParagraphStyle(r, { paragraphId: target.id, style: 'Heading3' }),
    () => ops.insertParagraph(r, { afterParagraphId: target.id, text: 'inserted' }),
    () => ops.setTitle(r, 'X')
  ];
  for (const fn of cases) {
    const result = fn();
    assert.ok(result, 'op returned undefined');
    assert.ok(result.inverse, 'op returned no inverse');
    // Inverse must be a dispatchable op.
    const inverse = result.inverse;
    assert.ok(typeof inverse.op === 'string', 'inverse missing op string');
    assert.doesNotThrow(() => ops.applyDocOperationInternal(r, inverse));
  }
});
