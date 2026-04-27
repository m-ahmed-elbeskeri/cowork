// End-to-end tests for the PiDriver agent-profile CRUD surface. We build a
// real driver against a temp agent dir so we cover both the in-memory map and
// the catalog persistence path that backs every renderer round-trip.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PiDriver } from '../pi-driver.js';

async function makeDriver() {
  const root = await mkdtemp(join(tmpdir(), 'cowork-profiles-'));
  const driver = new PiDriver({
    agentDir: join(root, 'agent'),
    projectsRoot: join(root, 'projects'),
    chatsRoot: join(root, 'chats')
  });
  await driver.initialize();
  return { driver, root };
}

test('listAgentProfiles returns the four built-in profiles by default', async () => {
  const { driver, root } = await makeDriver();
  try {
    const profiles = driver.listAgentProfiles();
    const ids = profiles.map((profile) => profile.id).sort();
    assert.deepEqual(ids, ['default', 'fast-fix', 'planner', 'reviewer']);
    for (const profile of profiles) {
      assert.equal(typeof profile.name, 'string');
      assert.ok(profile.name.length > 0);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('saveAgentProfile creates a custom profile and round-trips through the catalog', async () => {
  const { driver, root } = await makeDriver();
  try {
    const saved = await driver.saveAgentProfile({
      name: 'Architect',
      description: 'Long-horizon planning',
      thinkingLevel: 'high',
      systemPrompt: 'Plan first, then code.'
    });
    assert.ok(saved.id, 'saved profile must have an id');
    assert.equal(saved.name, 'Architect');
    assert.equal(saved.thinkingLevel, 'high');

    const reloaded = new PiDriver({
      agentDir: driver.agentDir,
      projectsRoot: driver.projectsRoot,
      chatsRoot: driver.chatsRoot
    });
    await reloaded.initialize();
    const found = reloaded.getAgentProfile(saved.id);
    assert.ok(found, 'profile should survive a driver reload');
    assert.equal(found.name, 'Architect');
    assert.equal(found.systemPrompt, 'Plan first, then code.');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('saveAgentProfile updates an existing profile when an id is supplied', async () => {
  const { driver, root } = await makeDriver();
  try {
    const created = await driver.saveAgentProfile({ name: 'Architect' });
    const updated = await driver.saveAgentProfile({
      id: created.id,
      name: 'Architect v2',
      description: 'Now with extra rigor.'
    });
    assert.equal(updated.id, created.id);
    assert.equal(updated.name, 'Architect v2');

    const list = driver.listAgentProfiles().filter((profile) => profile.id === created.id);
    assert.equal(list.length, 1, 'editing must not duplicate the profile');
    assert.equal(list[0].description, 'Now with extra rigor.');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('saveAgentProfile rejects empty names', async () => {
  const { driver, root } = await makeDriver();
  try {
    await assert.rejects(
      () => driver.saveAgentProfile({ name: '   ' }),
      /name is required/i
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('deleteAgentProfile removes a custom profile and persists the deletion', async () => {
  const { driver, root } = await makeDriver();
  try {
    const created = await driver.saveAgentProfile({ name: 'Throwaway' });
    const ok = await driver.deleteAgentProfile(created.id);
    assert.equal(ok, true);
    assert.equal(driver.getAgentProfile(created.id), null);

    const reloaded = new PiDriver({
      agentDir: driver.agentDir,
      projectsRoot: driver.projectsRoot,
      chatsRoot: driver.chatsRoot
    });
    await reloaded.initialize();
    assert.equal(reloaded.getAgentProfile(created.id), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('deleteAgentProfile refuses to delete built-in profiles', async () => {
  const { driver, root } = await makeDriver();
  try {
    for (const builtin of ['default', 'planner', 'reviewer', 'fast-fix']) {
      await assert.rejects(
        () => driver.deleteAgentProfile(builtin),
        /built-in/i,
        `built-in '${builtin}' should be protected`
      );
    }
    const ids = driver.listAgentProfiles().map((profile) => profile.id);
    for (const builtin of ['default', 'planner', 'reviewer', 'fast-fix']) {
      assert.ok(ids.includes(builtin), `built-in '${builtin}' must remain after rejected delete`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('deleteAgentProfile returns false for unknown ids', async () => {
  const { driver, root } = await makeDriver();
  try {
    const ok = await driver.deleteAgentProfile('does-not-exist');
    assert.equal(ok, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('deleteAgentProfile rejects empty ids', async () => {
  const { driver, root } = await makeDriver();
  try {
    await assert.rejects(
      () => driver.deleteAgentProfile(''),
      /id is required/i
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
