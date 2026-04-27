import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import JSZip from 'jszip';

import { ZipFs } from '../lib/pptx/zip-fs.js';
import { setText, parseXml, findFirst } from '../lib/pptx/xml-utils.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(here, 'fixtures', 'decks');
const fixtures = ['blank', 'single-slide', 'multi-slide', 'with-images', 'with-table', 'with-chart'];

function readFixture(name) {
  return readFileSync(resolve(fixtureDir, `${name}.pptx`));
}

async function partsOf(buf) {
  const zip = await JSZip.loadAsync(buf);
  const map = new Map();
  for (const [name, f] of Object.entries(zip.files)) {
    if (f.dir) continue;
    map.set(name, await f.async('nodebuffer'));
  }
  return map;
}

test('ZipFs.loadFromBuffer captures all parts', async () => {
  const buf = readFixture('multi-slide');
  const z = await ZipFs.loadFromBuffer(buf);
  const parts = z.listParts();
  assert.ok(parts.includes('[Content_Types].xml'));
  assert.ok(parts.includes('ppt/presentation.xml'));
  assert.ok(parts.some((p) => /ppt\/slides\/slide\d+\.xml$/.test(p)));
});

test('toBuffer round-trips untouched parts byte-identically', async () => {
  for (const name of fixtures) {
    const buf = readFixture(name);
    const z = await ZipFs.loadFromBuffer(buf);
    const out = await z.toBuffer();

    const orig = await partsOf(buf);
    const round = await partsOf(out);

    assert.equal(round.size, orig.size, `${name}: part count drift`);
    for (const [partName, origBuf] of orig) {
      const roundBuf = round.get(partName);
      assert.ok(roundBuf, `${name}: missing ${partName} after round-trip`);
      assert.ok(
        roundBuf.equals(origBuf),
        `${name}: ${partName} bytes drifted (orig=${origBuf.length} round=${roundBuf.length})`
      );
    }
  }
});

test('Touched parts re-serialise; untouched parts stay byte-identical', async () => {
  const buf = readFixture('single-slide');
  const z = await ZipFs.loadFromBuffer(buf);
  const slidePart = z.listParts().find((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p));
  assert.ok(slidePart, 'no slide part');
  const dom = z.getXmlDom(slidePart);
  const t = findFirst(dom.documentElement, 'cSld/spTree/sp/txBody/p/r/t');
  assert.ok(t, 'expected text run');
  setText(t, 'MUTATED');
  z.setXmlDom(slidePart, dom);

  const out = await z.toBuffer();
  const orig = await partsOf(buf);
  const round = await partsOf(out);
  for (const [partName, origBuf] of orig) {
    if (partName === slidePart) {
      assert.ok(
        round.get(partName).toString('utf8').includes('MUTATED'),
        `${slidePart}: mutation not present`
      );
      continue;
    }
    assert.ok(round.get(partName).equals(origBuf), `${partName}: drifted unexpectedly`);
  }
});

test('removePart drops part on serialisation', async () => {
  const buf = readFixture('blank');
  const z = await ZipFs.loadFromBuffer(buf);
  z.removePart('docProps/core.xml');
  const out = await z.toBuffer();
  const round = await partsOf(out);
  assert.equal(round.has('docProps/core.xml'), false);
});

test('setBinary writes non-XML parts and toBuffer emits them', async () => {
  const buf = readFixture('blank');
  const z = await ZipFs.loadFromBuffer(buf);
  const png = Buffer.from('89504E470D0A1A0A0000000D49484452', 'hex');
  z.setBinary('ppt/media/image999.png', png);
  const out = await z.toBuffer();
  const round = await partsOf(out);
  assert.ok(round.has('ppt/media/image999.png'));
  assert.ok(round.get('ppt/media/image999.png').slice(0, 8).equals(Buffer.from('89504E470D0A1A0A', 'hex')));
});

test('hasPart, listParts honour removed', async () => {
  const buf = readFixture('blank');
  const z = await ZipFs.loadFromBuffer(buf);
  assert.equal(z.hasPart('docProps/app.xml'), true);
  z.removePart('docProps/app.xml');
  assert.equal(z.hasPart('docProps/app.xml'), false);
  assert.equal(z.listParts().includes('docProps/app.xml'), false);
});

test('parseXml rejects malformed input', () => {
  assert.throws(() => parseXml('<a><b></a>'), /Malformed XML/);
});

test('parseXml accepts a real slide', () => {
  const xml = '<?xml version="1.0" encoding="UTF-8"?><root xmlns:a="urn:a"><a:t>hi</a:t></root>';
  const doc = parseXml(xml);
  assert.equal(doc.documentElement.tagName, 'root');
});
