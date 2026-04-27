// Built-in agent-profile id list must match the server. The renderer hides
// the delete button for built-ins as a UX nicety; if the server adds new
// built-ins later, both sides need updating in lockstep — this test keeps
// them aligned.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

test('renderer and server agree on the built-in profile id set', async () => {
  const renderer = await readFile(
    join(repoRoot, 'renderer', 'features', 'profiles', 'profiles.js'),
    'utf8'
  );
  const server = await readFile(join(repoRoot, 'server', 'pi-driver.js'), 'utf8');

  // Renderer side: const BUILTIN_PROFILE_IDS = new Set([...])
  const rendererMatch = renderer.match(/BUILTIN_PROFILE_IDS\s*=\s*new Set\(\[([^\]]+)\]\)/);
  assert.ok(rendererMatch, 'renderer must declare a BUILTIN_PROFILE_IDS set');
  const rendererIds = rendererMatch[1]
    .split(',')
    .map((entry) => entry.trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean)
    .sort();

  // Server side: DEFAULT_AGENT_PROFILES = [{ id: '…' }, ...]
  const serverMatch = server.match(/DEFAULT_AGENT_PROFILES\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(serverMatch, 'server must declare DEFAULT_AGENT_PROFILES');
  const serverIds = Array.from(serverMatch[1].matchAll(/\bid:\s*['"]([^'"]+)['"]/g))
    .map((m) => m[1])
    .sort();

  assert.deepEqual(rendererIds, serverIds);
});

test('Profiles overlay markup carries the load-bearing controls', async () => {
  const html = await readFile(join(repoRoot, 'renderer', 'index.html'), 'utf8');
  const required = [
    'profilesBtn',
    'profilesOverlay',
    'profilesCloseBtn',
    'profilesGrid',
    'profileForm',
    'profileNameInput',
    'profileDescriptionInput',
    'profileThinkingSelect',
    'profileSystemPromptInput',
    'profileSubmitBtn',
    'profileDeleteBtn',
    'profileFormResetBtn',
    'profileFormTitle',
    'profileIdInput'
  ];
  for (const id of required) {
    assert.ok(
      html.includes(`id="${id}"`),
      `index.html must contain element with id="${id}"`
    );
  }
});

test('Profiles button renders above the Settings button in the sidebar', async () => {
  const html = await readFile(join(repoRoot, 'renderer', 'index.html'), 'utf8');
  const profilesIdx = html.indexOf('id="profilesBtn"');
  const settingsIdx = html.indexOf('id="settingsBtn"');
  assert.ok(profilesIdx > 0, 'profilesBtn must exist');
  assert.ok(settingsIdx > 0, 'settingsBtn must exist');
  assert.ok(
    profilesIdx < settingsIdx,
    'profilesBtn must come before settingsBtn in source order so it appears above'
  );
});
