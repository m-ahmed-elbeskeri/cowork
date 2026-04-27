#!/usr/bin/env node
// Generate the .pptx fixtures used by server-side tests.
// Output: server/tests/fixtures/decks/{blank,single-slide,multi-slide,with-images,with-table,with-chart}.pptx
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import pptxgen from 'pptxgenjs';

const __filename = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(__filename), '..');
const outDir = resolve(repoRoot, 'server', 'tests', 'fixtures', 'decks');

async function writeDeck(name, build) {
  const pres = new pptxgen();
  pres.layout = 'LAYOUT_WIDE';
  build(pres);
  const buf = await pres.write({ outputType: 'nodebuffer' });
  const out = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  const path = resolve(outDir, `${name}.pptx`);
  await writeFile(path, out);
  console.log(`wrote ${name}.pptx (${out.length} bytes)`);
}

async function main() {
  await mkdir(outDir, { recursive: true });

  await writeDeck('blank', (p) => {
    p.addSlide();
  });

  await writeDeck('single-slide', (p) => {
    const s = p.addSlide();
    s.addText('Single Slide', { x: 0.5, y: 0.5, w: 12, h: 1.2, fontSize: 40, bold: true });
    s.addText('Hello world', { x: 0.5, y: 2, w: 12, h: 1, fontSize: 22 });
  });

  await writeDeck('multi-slide', (p) => {
    for (let i = 1; i <= 5; i++) {
      const s = p.addSlide();
      s.addText(`Slide ${i}`, { x: 0.5, y: 0.5, w: 12, h: 1.2, fontSize: 40, bold: true });
      s.addText(`This is the body of slide ${i}.`, { x: 0.5, y: 2, w: 12, h: 1, fontSize: 22 });
    }
  });

  // 1x1 red PNG
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  await writeDeck('with-images', (p) => {
    const s = p.addSlide();
    s.addText('With Image', { x: 0.5, y: 0.5, w: 12, h: 1.2, fontSize: 40, bold: true });
    s.addImage({ data: 'data:image/png;base64,' + PNG.toString('base64'), x: 1, y: 2, w: 2, h: 2 });
  });

  await writeDeck('with-table', (p) => {
    const s = p.addSlide();
    s.addText('With Table', { x: 0.5, y: 0.5, w: 12, h: 1.2, fontSize: 40, bold: true });
    const rows = [
      [{ text: 'A', options: { bold: true } }, { text: 'B', options: { bold: true } }],
      ['1', '2'],
      ['3', '4']
    ];
    s.addTable(rows, { x: 1, y: 2, w: 6, colW: [3, 3] });
  });

  await writeDeck('with-chart', (p) => {
    const s = p.addSlide();
    s.addText('With Chart', { x: 0.5, y: 0.5, w: 12, h: 1.2, fontSize: 40, bold: true });
    s.addChart(p.ChartType.bar, [
      {
        name: 'Series 1',
        labels: ['Q1', 'Q2', 'Q3', 'Q4'],
        values: [10, 20, 15, 25]
      }
    ], { x: 1, y: 2, w: 8, h: 4 });
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
