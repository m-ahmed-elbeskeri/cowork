// Smoke test: every id in renderer/ui/dom.js's IDS list must exist in the
// shipped renderer/index.html. Catches "I added a getElementById lookup but
// forgot to add the matching element" at test time, instead of a silent
// `undefined` at runtime.
//
// Implementation is a deliberately dumb regex over the HTML — adopting a
// proper parser for one validation isn't worth the dependency.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

test('every id in dom.js IDS appears in index.html', async () => {
  const domSrc = await readFile(join(repoRoot, 'renderer', 'ui', 'dom.js'), 'utf8');
  const html = await readFile(join(repoRoot, 'renderer', 'index.html'), 'utf8');

  // Pull the IDS array literal — `const IDS = [ ... ];`
  const arrayMatch = domSrc.match(/const IDS = \[([\s\S]*?)\];/);
  assert.ok(arrayMatch, 'IDS array not found in dom.js');
  const ids = arrayMatch[1]
    .split(',')
    .map((entry) => entry.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);

  assert.ok(ids.length > 50, `IDS array looks too short: ${ids.length}`);

  const presentIds = new Set();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) presentIds.add(m[1]);

  const missing = ids.filter((id) => !presentIds.has(id));
  assert.deepEqual(missing, [], `IDs missing from index.html: ${missing.join(', ')}`);
});

test('every git-toolbar control has a corresponding dom.js entry', async () => {
  const domSrc = await readFile(join(repoRoot, 'renderer', 'ui', 'dom.js'), 'utf8');
  const expected = [
    'gitToolbar',
    'branchPicker',
    'branchPickerBtn',
    'branchPickerName',
    'branchPickerMenu',
    'gitCommitBtn',
    'gitPushBtn',
    'gitPrBtn',
    'gitDiffToggleBtn',
    'commitModal',
    'commitMessageInput',
    'commitAddAllInput',
    'commitFilesList',
    'branchModal',
    'branchNameInput',
    'branchBaseSelect',
    'branchCheckoutInput',
    'pushModal',
    'pushSetUpstreamInput',
    'pushForceInput'
  ];
  for (const id of expected) {
    assert.ok(domSrc.includes(`'${id}'`), `dom.js missing '${id}'`);
  }
});
