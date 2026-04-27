import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { ZipFs } from '../lib/pptx/zip-fs.js';
import { cleanDeck, deleteSlideArtifacts } from '../lib/pptx/clean.js';
import { readContentTypes, readSlideOrder } from '../lib/pptx/parts.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(here, 'fixtures', 'decks');

async function load(name) {
  const buf = readFileSync(resolve(fixtureDir, `${name}.pptx`));
  return ZipFs.loadFromBuffer(buf);
}

test('cleanDeck only removes legitimately orphan entries on healthy fixtures', async () => {
  // pptxgenjs adds speculative <Override PartName="/ppt/slideMasters/slideMasterN.xml"/>
  // for N>1 even though only slideMaster1.xml is shipped — these are real orphan
  // overrides and cleanDeck removes them. Anything beyond that is unexpected.
  for (const name of ['blank', 'single-slide', 'multi-slide']) {
    const z = await load(name);
    const r = cleanDeck(z);
    for (const entry of r.removed) {
      assert.match(
        entry,
        /^Override \/ppt\/slideMasters\/slideMaster\d+\.xml$/,
        `${name}: unexpected removal ${entry}`
      );
    }
  }
});

test('cleanDeck is idempotent on a cleaned deck', async () => {
  const z = await load('multi-slide');
  cleanDeck(z); // first pass
  const second = cleanDeck(z); // second pass
  assert.equal(second.removed.length, 0);
});

test('cleanDeck removes orphan media after rels lose the reference', async () => {
  const z = await load('with-images');
  // Find slide rels that reference an image
  const slideRels = z.listParts().find((p) => /ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(p));
  const dom = z.getXmlDom(slideRels);
  const rels = dom.documentElement.getElementsByTagName('Relationship');
  for (let i = rels.length - 1; i >= 0; i--) {
    const t = rels[i].getAttribute('Type');
    if (t && t.endsWith('/relationships/image')) {
      dom.documentElement.removeChild(rels[i]);
    }
  }
  z.setXmlDom(slideRels, dom);
  const result = cleanDeck(z);
  assert.ok(result.removed.some((p) => p.startsWith('ppt/media/')), 'expected media removal');
  // Content-Types Override for that media is not relevant (media uses Default extension)
});

test('deleteSlideArtifacts drops slide xml + rels + content-type', async () => {
  const z = await load('multi-slide');
  const presDom = z.getXmlDom('ppt/presentation.xml');
  const slides = readSlideOrder(presDom);
  const slidePart = 'ppt/slides/slide3.xml';
  assert.ok(z.hasPart(slidePart), 'fixture must contain slide3.xml');
  const removed = deleteSlideArtifacts(z, slidePart);
  assert.ok(removed.includes(slidePart));
  assert.equal(z.hasPart(slidePart), false);
  const ct = readContentTypes(z.getXmlDom('[Content_Types].xml'));
  assert.equal(ct.overrides.some((o) => o.partName === '/' + slidePart), false);
});
