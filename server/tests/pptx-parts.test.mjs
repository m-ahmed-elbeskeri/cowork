import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { ZipFs } from '../lib/pptx/zip-fs.js';
import {
  readSlideOrder,
  appendSlideId,
  insertSlideIdAt,
  removeSlideId,
  reorderSlideIds,
  nextSlideId,
  readContentTypes,
  ensureOverride,
  ensureDefault,
  removeOverride,
  readRels,
  nextRelId,
  addRel,
  removeRel,
  findRelById,
  listSlideShapes,
  getShapeId,
  getShapeText,
  getShapeTransform,
  setShapeTransform,
  setShapeText,
  buildBlankSlideXml
} from '../lib/pptx/parts.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(here, 'fixtures', 'decks');

async function load(name) {
  const buf = readFileSync(resolve(fixtureDir, `${name}.pptx`));
  return ZipFs.loadFromBuffer(buf);
}

test('readSlideOrder returns slides in document order', async () => {
  const z = await load('multi-slide');
  const presDom = z.getXmlDom('ppt/presentation.xml');
  const order = readSlideOrder(presDom);
  assert.equal(order.length, 5);
  for (const s of order) {
    assert.ok(s.slideId);
    assert.match(s.rId, /^rId\d+$/);
  }
});

test('appendSlideId adds to end, removeSlideId drops by rId', async () => {
  const z = await load('single-slide');
  const presDom = z.getXmlDom('ppt/presentation.xml');
  const before = readSlideOrder(presDom);
  appendSlideId(presDom, { slideId: 999, rId: 'rId99' });
  let after = readSlideOrder(presDom);
  assert.equal(after.length, before.length + 1);
  assert.equal(after[after.length - 1].rId, 'rId99');
  assert.ok(removeSlideId(presDom, 'rId99'));
  after = readSlideOrder(presDom);
  assert.equal(after.length, before.length);
});

test('insertSlideIdAt inserts at index', async () => {
  const z = await load('multi-slide');
  const presDom = z.getXmlDom('ppt/presentation.xml');
  const before = readSlideOrder(presDom);
  insertSlideIdAt(presDom, 2, { slideId: 12345, rId: 'rId500' });
  const after = readSlideOrder(presDom);
  assert.equal(after.length, before.length + 1);
  assert.equal(after[2].rId, 'rId500');
});

test('reorderSlideIds moves slide between positions', async () => {
  const z = await load('multi-slide');
  const presDom = z.getXmlDom('ppt/presentation.xml');
  const before = readSlideOrder(presDom);
  const movedRId = before[0].rId;
  reorderSlideIds(presDom, 0, 4);
  const after = readSlideOrder(presDom);
  assert.equal(after[after.length - 1].rId, movedRId);
});

test('nextSlideId returns max + 1, never below 256', async () => {
  const z = await load('multi-slide');
  const presDom = z.getXmlDom('ppt/presentation.xml');
  const id = nextSlideId(presDom);
  assert.ok(id >= 256);
  const ids = readSlideOrder(presDom).map((s) => Number(s.slideId));
  assert.ok(id > Math.max(...ids));
});

test('readContentTypes parses defaults and overrides', async () => {
  const z = await load('blank');
  const ctDom = z.getXmlDom('[Content_Types].xml');
  const { defaults, overrides } = readContentTypes(ctDom);
  assert.ok(defaults.length > 0);
  assert.ok(overrides.some((o) => o.partName.startsWith('/ppt/slides/')));
});

test('ensureOverride upserts entry', async () => {
  const z = await load('blank');
  const ctDom = z.getXmlDom('[Content_Types].xml');
  ensureOverride(ctDom, '/ppt/slides/slide99.xml', 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml');
  const { overrides } = readContentTypes(ctDom);
  assert.ok(overrides.some((o) => o.partName === '/ppt/slides/slide99.xml'));
  // upsert: same partName, no duplicate
  ensureOverride(ctDom, '/ppt/slides/slide99.xml', 'application/x-changed');
  const { overrides: again } = readContentTypes(ctDom);
  const matches = again.filter((o) => o.partName === '/ppt/slides/slide99.xml');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].contentType, 'application/x-changed');
});

test('ensureDefault is idempotent', async () => {
  const z = await load('blank');
  const ctDom = z.getXmlDom('[Content_Types].xml');
  const before = readContentTypes(ctDom).defaults.length;
  ensureDefault(ctDom, 'png', 'image/png');
  ensureDefault(ctDom, 'png', 'image/png');
  const after = readContentTypes(ctDom).defaults.length;
  assert.ok(after - before <= 1);
});

test('removeOverride removes entry', async () => {
  const z = await load('blank');
  const ctDom = z.getXmlDom('[Content_Types].xml');
  ensureOverride(ctDom, '/ppt/slides/slide99.xml', 'application/x-test');
  assert.ok(removeOverride(ctDom, '/ppt/slides/slide99.xml'));
  const { overrides } = readContentTypes(ctDom);
  assert.equal(overrides.some((o) => o.partName === '/ppt/slides/slide99.xml'), false);
});

test('rels: read/add/remove/findById', async () => {
  const z = await load('blank');
  const dom = z.getXmlDom('ppt/_rels/presentation.xml.rels');
  const before = readRels(dom);
  const id = nextRelId(dom);
  addRel(dom, { id, type: 'urn:test', target: 'foo.xml' });
  const after = readRels(dom);
  assert.equal(after.length, before.length + 1);
  const r = findRelById(dom, id);
  assert.ok(r);
  assert.equal(r.target, 'foo.xml');
  assert.ok(removeRel(dom, id));
  assert.equal(readRels(dom).length, before.length);
});

test('listSlideShapes returns shapes', async () => {
  const z = await load('single-slide');
  const slidePart = z.listParts().find((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
  const dom = z.getXmlDom(slidePart);
  const shapes = listSlideShapes(dom);
  assert.ok(shapes.length >= 2);
});

test('getShapeText reads text body', async () => {
  const z = await load('single-slide');
  const slidePart = z.listParts().find((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
  const dom = z.getXmlDom(slidePart);
  const shapes = listSlideShapes(dom);
  const titleShape = shapes.find((s) => /Single Slide/.test(getShapeText(s)));
  assert.ok(titleShape);
});

test('setShapeTransform updates xfrm', async () => {
  const z = await load('single-slide');
  const slidePart = z.listParts().find((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
  const dom = z.getXmlDom(slidePart);
  const shape = listSlideShapes(dom)[0];
  setShapeTransform(dom, shape, { x: 100000, y: 200000, w: 300000, h: 400000 });
  const t = getShapeTransform(shape);
  assert.equal(t.x, 100000);
  assert.equal(t.y, 200000);
  assert.equal(t.w, 300000);
  assert.equal(t.h, 400000);
});

test('setShapeText replaces paragraphs', async () => {
  const z = await load('single-slide');
  const slidePart = z.listParts().find((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
  const dom = z.getXmlDom(slidePart);
  const shape = listSlideShapes(dom).find((s) => /Single Slide/.test(getShapeText(s)));
  setShapeText(dom, shape, ['Replaced Title', 'subtitle line']);
  const out = getShapeText(shape);
  assert.match(out, /Replaced Title/);
  assert.match(out, /subtitle line/);
});

test('buildBlankSlideXml produces a valid slide DOM', () => {
  const dom = buildBlankSlideXml({ title: 'Hi', body: ['line 1', 'line 2'] });
  const shapes = listSlideShapes(dom);
  assert.ok(shapes.length >= 2);
  const titleShape = shapes.find((s) => /Hi/.test(getShapeText(s)));
  const bodyShape = shapes.find((s) => /line 1/.test(getShapeText(s)));
  assert.ok(titleShape);
  assert.ok(bodyShape);
});
