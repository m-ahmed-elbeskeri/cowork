import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { ZipFs } from '../lib/pptx/zip-fs.js';
import { validateDeckZip, resolveRelTarget } from '../lib/pptx/validate.js';
import { removeOverride, removeRel, appendSlideId } from '../lib/pptx/parts.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(here, 'fixtures', 'decks');

async function load(name) {
  const buf = readFileSync(resolve(fixtureDir, `${name}.pptx`));
  return ZipFs.loadFromBuffer(buf);
}

test('every fixture validates clean', async () => {
  for (const name of ['blank', 'single-slide', 'multi-slide', 'with-images', 'with-table', 'with-chart']) {
    const z = await load(name);
    const v = validateDeckZip(z);
    assert.deepEqual(v.errors, [], `${name}: ${v.errors.join('; ')}`);
  }
});

test('catches missing Content-Types Override', async () => {
  const z = await load('multi-slide');
  const ctDom = z.getXmlDom('[Content_Types].xml');
  removeOverride(ctDom, '/ppt/slides/slide1.xml');
  z.setXmlDom('[Content_Types].xml', ctDom);
  const v = validateDeckZip(z);
  assert.ok(v.errors.some((e) => /Missing Content-Types Override/.test(e)), v.errors.join('|'));
});

test('catches dangling rId in presentation.xml.rels', async () => {
  const z = await load('multi-slide');
  const presDom = z.getXmlDom('ppt/presentation.xml');
  appendSlideId(presDom, { slideId: 999, rId: 'rIdMissing' });
  z.setXmlDom('ppt/presentation.xml', presDom);
  const v = validateDeckZip(z);
  assert.ok(v.errors.some((e) => /dangling rId rIdMissing/.test(e)));
});

test('catches duplicate slide IDs', async () => {
  const z = await load('multi-slide');
  const presDom = z.getXmlDom('ppt/presentation.xml');
  // Append a duplicate slideId
  appendSlideId(presDom, { slideId: 256, rId: 'rId500' });
  z.setXmlDom('ppt/presentation.xml', presDom);
  const v = validateDeckZip(z);
  assert.ok(v.errors.some((e) => /Duplicate slideId 256/.test(e)));
});

test('warns about orphan media', async () => {
  const z = await load('with-images');
  // Drop the rel that references the image (find it first)
  const slideRels = z.listParts().find((p) => /ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(p));
  if (slideRels) {
    const dom = z.getXmlDom(slideRels);
    const rels = Array.from(dom.documentElement.childNodes).filter((n) => n.nodeType === 1);
    for (const r of rels) {
      const t = r.getAttribute && r.getAttribute('Type');
      if (t && t.endsWith('/relationships/image')) {
        const id = r.getAttribute('Id');
        removeRel(dom, id);
        z.setXmlDom(slideRels, dom);
        break;
      }
    }
  }
  const v = validateDeckZip(z);
  assert.ok(v.warnings.some((w) => /Orphan media/.test(w)), 'expected orphan media warning');
});

test('resolveRelTarget handles relative paths', () => {
  assert.equal(resolveRelTarget('ppt/presentation.xml', 'slides/slide1.xml'), 'ppt/slides/slide1.xml');
  assert.equal(resolveRelTarget('ppt/slides/slide1.xml', '../media/image1.png'), 'ppt/media/image1.png');
  assert.equal(resolveRelTarget('ppt/slides/slide1.xml', '/ppt/media/image1.png'), 'ppt/media/image1.png');
  assert.equal(resolveRelTarget('ppt/slides/slide1.xml', './notes.xml'), 'ppt/slides/notes.xml');
});
