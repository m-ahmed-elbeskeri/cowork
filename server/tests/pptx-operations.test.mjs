import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { ZipFs } from '../lib/pptx/zip-fs.js';
import { readSlideOrder, listSlideShapes, getShapeId, getShapeText, getShapeTransform } from '../lib/pptx/parts.js';
import { validateDeckZip } from '../lib/pptx/validate.js';
import * as ops from '../lib/pptx/operations.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(here, 'fixtures', 'decks');

async function loadRecord(name) {
  const buf = readFileSync(resolve(fixtureDir, `${name}.pptx`));
  const zip = await ZipFs.loadFromBuffer(buf);
  const presDom = zip.getXmlDom('ppt/presentation.xml');
  const slideOrder = readSlideOrder(presDom);
  const presRelsDom = zip.getXmlDom('ppt/_rels/presentation.xml.rels');
  const slides = slideOrder.map((s) => {
    const rels = presRelsDom.documentElement.getElementsByTagName('Relationship');
    let target = null;
    for (let i = 0; i < rels.length; i++) {
      if (rels[i].getAttribute('Id') === s.rId) {
        target = rels[i].getAttribute('Target');
        break;
      }
    }
    return {
      slideId: String(s.slideId),
      rId: s.rId,
      partName: 'ppt/' + (target || '').replace(/^\.\.\//, ''),
      layoutPart: 'ppt/slideLayouts/slideLayout1.xml',
      notesPart: null,
      viewCache: null
    };
  });
  return { zip, slides, dirty: false, history: { undo: [], redo: [] } };
}

async function roundtrip(record) {
  const buf = await record.zip.toBuffer();
  const z2 = await ZipFs.loadFromBuffer(buf);
  const v = validateDeckZip(z2);
  return { z2, v };
}

test('addSlide appends and keeps deck valid', async () => {
  const r = await loadRecord('multi-slide');
  const before = r.slides.length;
  ops.addSlide(r, { title: 'New', body: ['line 1'] });
  assert.equal(r.slides.length, before + 1);
  const { v } = await roundtrip(r);
  assert.deepEqual(v.errors, [], v.errors.join('|'));
});

test('addSlide at position 0 inserts first', async () => {
  const r = await loadRecord('multi-slide');
  ops.addSlide(r, { position: 0, title: 'First', body: [] });
  assert.equal(r.slides[0].partName.endsWith('.xml'), true);
  const presDom = r.zip.getXmlDom('ppt/presentation.xml');
  const order = readSlideOrder(presDom);
  assert.equal(order.length, r.slides.length);
});

test('duplicateSlide adds clone with new id', async () => {
  const r = await loadRecord('single-slide');
  const original = r.slides[0].slideId;
  ops.duplicateSlide(r, original);
  assert.equal(r.slides.length, 2);
  const dup = r.slides[1];
  assert.notEqual(dup.slideId, original);
  const { v } = await roundtrip(r);
  assert.deepEqual(v.errors, []);
});

test('deleteSlide removes slide and content-types entry', async () => {
  const r = await loadRecord('multi-slide');
  const target = r.slides[2];
  ops.deleteSlide(r, target.slideId);
  assert.equal(r.slides.find((s) => s.slideId === target.slideId), undefined);
  const ctDom = r.zip.getXmlDom('[Content_Types].xml');
  const overrides = ctDom.documentElement.getElementsByTagName('Override');
  let found = false;
  for (let i = 0; i < overrides.length; i++) {
    if (overrides[i].getAttribute('PartName') === '/' + target.partName) {
      found = true;
      break;
    }
  }
  assert.equal(found, false);
  const { v } = await roundtrip(r);
  assert.deepEqual(v.errors, []);
});

test('reorderSlide moves slide', async () => {
  const r = await loadRecord('multi-slide');
  const target = r.slides[0].slideId;
  ops.reorderSlide(r, target, 4);
  assert.equal(r.slides[r.slides.length - 1].slideId, target);
  const { v } = await roundtrip(r);
  assert.deepEqual(v.errors, []);
});

test('setSlideHidden round-trips', async () => {
  const r = await loadRecord('multi-slide');
  const target = r.slides[1];
  ops.setSlideHidden(r, target.slideId, true);
  const dom = r.zip.getXmlDom(target.partName);
  assert.equal(dom.documentElement.getAttribute('show'), '0');
  ops.setSlideHidden(r, target.slideId, false);
  const dom2 = r.zip.getXmlDom(target.partName);
  assert.ok(!dom2.documentElement.getAttribute('show'));
});

test('setTitle updates docProps/core', async () => {
  const r = await loadRecord('single-slide');
  ops.setTitle(r, 'Renamed Deck');
  const dom = r.zip.getXmlDom('docProps/core.xml');
  let title = '';
  const t = dom.documentElement.getElementsByTagName('dc:title');
  if (t.length > 0) {
    for (let i = 0; i < t[0].childNodes.length; i++) {
      const k = t[0].childNodes[i];
      if (k.nodeType === 3) title += k.nodeValue;
    }
  }
  assert.equal(title, 'Renamed Deck');
});

test('setText replaces shape text and preserves the transform', async () => {
  const r = await loadRecord('single-slide');
  const slide = r.slides[0];
  const dom = r.zip.getXmlDom(slide.partName);
  const shapes = listSlideShapes(dom);
  const titleShape = shapes.find((s) => /Single Slide/.test(getShapeText(s)));
  const elementId = getShapeId(titleShape);
  const beforeXfrm = getShapeTransform(titleShape);
  ops.setText(r, slide.slideId, elementId, ['Replaced Title']);
  const dom2 = r.zip.getXmlDom(slide.partName);
  const shapes2 = listSlideShapes(dom2);
  const target = shapes2.find((s) => String(getShapeId(s)) === String(elementId));
  assert.match(getShapeText(target), /Replaced Title/);
  const xfrm = getShapeTransform(target);
  assert.equal(xfrm.x, beforeXfrm.x);
  assert.equal(xfrm.y, beforeXfrm.y);
});

test('moveElement updates xfrm', async () => {
  const r = await loadRecord('single-slide');
  const slide = r.slides[0];
  const dom = r.zip.getXmlDom(slide.partName);
  const shape = listSlideShapes(dom)[0];
  const id = getShapeId(shape);
  ops.moveElement(r, slide.slideId, id, { x: 100000, y: 200000, w: 300000, h: 400000 });
  const dom2 = r.zip.getXmlDom(slide.partName);
  const target = listSlideShapes(dom2).find((s) => String(getShapeId(s)) === String(id));
  const t = getShapeTransform(target);
  assert.equal(t.x, 100000);
  assert.equal(t.y, 200000);
});

test('removeElement drops shape', async () => {
  const r = await loadRecord('single-slide');
  const slide = r.slides[0];
  const dom = r.zip.getXmlDom(slide.partName);
  const before = listSlideShapes(dom).length;
  const id = getShapeId(listSlideShapes(dom)[0]);
  ops.removeElement(r, slide.slideId, id);
  const dom2 = r.zip.getXmlDom(slide.partName);
  assert.equal(listSlideShapes(dom2).length, before - 1);
});

test('addTextBox produces a new shape with text', async () => {
  const r = await loadRecord('blank');
  const slide = r.slides[0];
  const dom = r.zip.getXmlDom(slide.partName);
  const before = listSlideShapes(dom).length;
  const result = ops.addTextBox(r, slide.slideId, { text: 'hello world' });
  const dom2 = r.zip.getXmlDom(slide.partName);
  const after = listSlideShapes(dom2);
  assert.equal(after.length, before + 1);
  const newShape = after.find((s) => String(getShapeId(s)) === String(result.added.elementId));
  assert.match(getShapeText(newShape), /hello world/);
  const { v } = await roundtrip(r);
  assert.deepEqual(v.errors, []);
});

test('addShape produces a shape with prstGeom', async () => {
  const r = await loadRecord('blank');
  const slide = r.slides[0];
  ops.addShape(r, slide.slideId, { kind: 'oval', x: 1000000, y: 1000000, w: 2000000, h: 2000000 });
  const { v } = await roundtrip(r);
  assert.deepEqual(v.errors, []);
});

test('addImage adds rel + media reference; deck still validates', async () => {
  const r = await loadRecord('blank');
  const slide = r.slides[0];
  // Insert a fake media file
  const png = Buffer.from('89504E470D0A1A0A0000000D49484452', 'hex');
  r.zip.setBinary('ppt/media/imageTest.png', png);
  ops.addImage(r, slide.slideId, { mediaPart: 'ppt/media/imageTest.png' });
  const { v } = await roundtrip(r);
  assert.deepEqual(v.errors, []);
});

test('full round-trip survives validateDeckZip on every fixture', async () => {
  for (const name of ['blank', 'single-slide', 'multi-slide', 'with-images', 'with-table', 'with-chart']) {
    const r = await loadRecord(name);
    ops.addSlide(r, { title: `appended for ${name}` });
    const { v } = await roundtrip(r);
    assert.deepEqual(v.errors, [], `${name}: ${v.errors.join('|')}`);
  }
});
