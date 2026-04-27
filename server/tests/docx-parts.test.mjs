import test from 'node:test';
import assert from 'node:assert/strict';

import { ZipFs } from '../lib/docx/zip-fs.js';
import {
  readParagraphs,
  writeParagraphs,
  buildDocView,
  paragraphPlainText,
  readDocTitle,
  setDocTitle
} from '../lib/docx/parts.js';
import { validateDocxZip } from '../lib/docx/validate.js';
import { buildBlankDocxBuffer } from '../lib/docx/blank-template.js';

async function freshZip(title = '') {
  const buf = await buildBlankDocxBuffer(title);
  return ZipFs.loadFromBuffer(buf);
}

test('blank template builds a valid .docx', async () => {
  const zip = await freshZip('Hello');
  const v = validateDocxZip(zip);
  assert.deepEqual(v.errors, [], v.errors.join('|'));
});

test('readParagraphs returns one empty paragraph for blank template', async () => {
  const zip = await freshZip();
  const ps = readParagraphs(zip);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].id, 'p1');
  assert.equal(ps[0].style, 'Normal');
  assert.equal(paragraphPlainText(ps[0]), '');
});

test('writeParagraphs round-trips a multi-paragraph document', async () => {
  const zip = await freshZip();
  writeParagraphs(zip, [
    { id: 'p1', style: 'Title', alignment: null, listLevel: null, runs: [{ text: 'Doc Title', bold: true }] },
    { id: 'p2', style: 'Heading1', alignment: null, listLevel: null, runs: [{ text: 'Section' }] },
    { id: 'p3', style: 'Normal', alignment: null, listLevel: null, runs: [{ text: 'Body line.' }] },
    { id: 'p4', style: 'ListParagraph', alignment: null, listLevel: 0, runs: [{ text: 'Bullet 1' }] }
  ]);

  const out = await zip.toBuffer();
  const reopened = await ZipFs.loadFromBuffer(out);
  const v = validateDocxZip(reopened);
  assert.deepEqual(v.errors, [], v.errors.join('|'));

  const ps = readParagraphs(reopened);
  assert.equal(ps.length, 4);
  assert.equal(ps[0].style, 'Title');
  assert.equal(paragraphPlainText(ps[0]), 'Doc Title');
  assert.equal(ps[0].runs[0].bold, true);
  assert.equal(ps[1].style, 'Heading1');
  assert.equal(ps[2].style, 'Normal');
  assert.equal(ps[3].style, 'ListParagraph');
  assert.equal(ps[3].listLevel, 0);
});

test('runs preserve bold / italic / underline / strike marks across save', async () => {
  const zip = await freshZip();
  writeParagraphs(zip, [{
    id: 'p1', style: 'Normal', alignment: null, listLevel: null,
    runs: [
      { text: 'plain ' },
      { text: 'bold', bold: true },
      { text: ' ' },
      { text: 'italic', italic: true },
      { text: ' ' },
      { text: 'underline', underline: true },
      { text: ' ' },
      { text: 'strike', strike: true }
    ]
  }]);
  const reopened = await ZipFs.loadFromBuffer(await zip.toBuffer());
  const ps = readParagraphs(reopened);
  assert.equal(ps.length, 1);
  const runs = ps[0].runs;
  assert.equal(runs.find((r) => r.text === 'bold').bold, true);
  assert.equal(runs.find((r) => r.text === 'italic').italic, true);
  assert.equal(runs.find((r) => r.text === 'underline').underline, true);
  assert.equal(runs.find((r) => r.text === 'strike').strike, true);
});

test('alignment and listLevel survive round-trip', async () => {
  const zip = await freshZip();
  writeParagraphs(zip, [
    { id: 'p1', style: 'Normal', alignment: 'center', listLevel: null, runs: [{ text: 'centered' }] },
    { id: 'p2', style: 'ListParagraph', alignment: null, listLevel: 1, runs: [{ text: 'nested bullet' }] }
  ]);
  const reopened = await ZipFs.loadFromBuffer(await zip.toBuffer());
  const ps = readParagraphs(reopened);
  assert.equal(ps[0].alignment, 'center');
  assert.equal(ps[1].listLevel, 1);
});

test('newlines inside a run produce <w:br/> and survive read', async () => {
  const zip = await freshZip();
  writeParagraphs(zip, [{
    id: 'p1', style: 'Normal', alignment: null, listLevel: null,
    runs: [{ text: 'line one\nline two' }]
  }]);
  const reopened = await ZipFs.loadFromBuffer(await zip.toBuffer());
  const ps = readParagraphs(reopened);
  assert.equal(paragraphPlainText(ps[0]), 'line one\nline two');
});

test('setDocTitle updates docProps/core.xml', async () => {
  const zip = await freshZip('Initial');
  assert.equal(readDocTitle(zip), 'Initial');
  setDocTitle(zip, 'Updated');
  assert.equal(readDocTitle(zip), 'Updated');
  // Round-trip the title through save/reopen.
  const reopened = await ZipFs.loadFromBuffer(await zip.toBuffer());
  assert.equal(readDocTitle(reopened), 'Updated');
});

test('buildDocView returns paragraphs with stable ids', async () => {
  const zip = await freshZip();
  writeParagraphs(zip, [
    { id: 'p1', style: 'Normal', alignment: null, listLevel: null, runs: [{ text: 'one' }] },
    { id: 'p2', style: 'Normal', alignment: null, listLevel: null, runs: [{ text: 'two' }] }
  ]);
  const view = buildDocView(zip);
  assert.equal(view.paragraphs.length, 2);
  assert.equal(view.paragraphs[0].id, 'p1');
  assert.equal(view.paragraphs[1].id, 'p2');
});

test('untouched parts pass through byte-identically', async () => {
  // Open the blank template, edit ONLY document.xml, save, and verify
  // that styles.xml / [Content_Types].xml / docProps come out byte-identical.
  const buf = await buildBlankDocxBuffer();
  const zip = await ZipFs.loadFromBuffer(buf);

  const before = {
    styles: zip.getXmlString('word/styles.xml'),
    contentTypes: zip.getXmlString('[Content_Types].xml'),
    rootRels: zip.getXmlString('_rels/.rels')
  };

  // Touch only document.xml.
  writeParagraphs(zip, [
    { id: 'p1', style: 'Normal', alignment: null, listLevel: null, runs: [{ text: 'edited' }] }
  ]);

  const out = await zip.toBuffer();
  const reopened = await ZipFs.loadFromBuffer(out);
  assert.equal(reopened.getXmlString('word/styles.xml'), before.styles, 'styles.xml drifted');
  assert.equal(reopened.getXmlString('[Content_Types].xml'), before.contentTypes, 'content types drifted');
  assert.equal(reopened.getXmlString('_rels/.rels'), before.rootRels, 'root rels drifted');
});
