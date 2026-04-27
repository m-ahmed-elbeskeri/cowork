#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import pptxgen from 'pptxgenjs';

const __filename = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(__filename), '..');
const outDir = resolve(repoRoot, 'server', 'lib', 'pptx');
const outFile = resolve(outDir, 'blank-template.pptx');

async function main() {
  await mkdir(outDir, { recursive: true });

  const pres = new pptxgen();
  pres.layout = 'LAYOUT_WIDE';
  pres.title = 'Untitled deck';
  pres.author = 'open-claude-cowork';
  pres.company = 'open-claude-cowork';

  pres.defineSlideMaster({
    title: 'BASE_MASTER',
    background: { color: 'FFFFFF' },
    objects: []
  });

  const slide = pres.addSlide({ masterName: 'BASE_MASTER' });
  slide.addText('Click to add a title', {
    x: 0.5, y: 1.5, w: 12, h: 1.5,
    fontFace: 'Arial', fontSize: 44, color: '1F2937', bold: true
  });
  slide.addText('Click to add subtitle or content', {
    x: 0.5, y: 3.2, w: 12, h: 1,
    fontFace: 'Arial', fontSize: 22, color: '4B5563'
  });

  const buf = await pres.write({ outputType: 'nodebuffer' });
  const out = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  await writeFile(outFile, out);
  console.log(`wrote ${outFile} (${out.length} bytes)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
