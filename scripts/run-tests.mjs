#!/usr/bin/env node
// Cross-platform test discovery. Walks ./tests for *.test.mjs / *.test.js files and
// hands them to Node's built-in test runner with a human-friendly reporter.

import { readdir } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const testDir = join(here, '..', 'tests');

async function collect(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collect(full)));
      continue;
    }
    if (!entry.isFile()) continue;
    if (!entry.name.includes('.test.')) continue;
    const ext = extname(entry.name);
    if (ext !== '.mjs' && ext !== '.js' && ext !== '.cjs') continue;
    files.push(full);
  }
  return files;
}

const files = await collect(testDir);
if (!files.length) {
  console.log('No tests found under ./tests');
  process.exit(0);
}

const args = ['--test', '--test-reporter=spec', ...files];
const child = spawn(process.execPath, args, { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
child.on('error', (err) => {
  console.error(err);
  process.exit(1);
});
