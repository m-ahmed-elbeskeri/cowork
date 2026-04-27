// Tests for the automations layer:
//   • normalizeAutomation / computeNextRunAt / pickDueAutomations / applyRunResult / previewNextRuns
//   • PiDriver CRUD + scheduler integration (round-trips through the catalog file)

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  normalizeAutomation,
  computeNextRunAt,
  pickDueAutomations,
  applyRunResult,
  previewNextRuns
} from '../lib/automations.js';
import { PiDriver } from '../pi-driver.js';

const NOW = new Date('2026-04-26T10:00:00Z');

// ─── pure helpers ───────────────────────────────────────────────────────────

test('normalizeAutomation requires name + prompt + valid kind', () => {
  assert.throws(() => normalizeAutomation({ prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5 }), /name is required/i);
  assert.throws(() => normalizeAutomation({ name: 'n', scheduleKind: 'interval', intervalMinutes: 5 }), /prompt is required/i);
  assert.throws(() => normalizeAutomation({ name: 'n', prompt: 'p' }), /interval.*weekly.*once/i);
});

test('normalizeAutomation clamps interval to >= 1 minute', () => {
  const a = normalizeAutomation({ name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 0.1 }, { now: NOW });
  assert.equal(a.intervalMinutes, 1);
});

test('normalizeAutomation rejects one-shots without a runAt', () => {
  assert.throws(
    () => normalizeAutomation({ name: 'n', prompt: 'p', scheduleKind: 'once' }),
    /runAt/i
  );
});

test('normalizeAutomation accepts a one-shot with a valid runAt', () => {
  const future = new Date(NOW.getTime() + 60_000).toISOString();
  const a = normalizeAutomation({ name: 'n', prompt: 'p', scheduleKind: 'once', runAt: future }, { now: NOW });
  assert.equal(a.scheduleKind, 'once');
  assert.equal(a.runAt, future);
  assert.equal(a.nextRunAt, future);
});

test('normalizeAutomation — weekly requires daysOfWeek + timeOfDay', () => {
  assert.throws(
    () => normalizeAutomation({ name: 'n', prompt: 'p', scheduleKind: 'weekly', timeOfDay: '09:00' }),
    /day-of-week/i
  );
  assert.throws(
    () => normalizeAutomation({ name: 'n', prompt: 'p', scheduleKind: 'weekly', daysOfWeek: [1] }),
    /time-of-day/i
  );
});

test('normalizeAutomation — weekly normalises days + time', () => {
  const a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'weekly',
    daysOfWeek: [3, 1, 5, 1, 7, -1], timeOfDay: '7:5'
  }, { now: NOW });
  assert.deepEqual(a.daysOfWeek, [1, 3, 5]);
  assert.equal(a.timeOfDay, '07:05');
});

test('normalizeAutomation — endCondition untilDate requires endUntil', () => {
  assert.throws(() => normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5,
    endCondition: 'untilDate'
  }), /endUntil/);
});

test('normalizeAutomation — endCondition afterRuns requires positive integer', () => {
  assert.throws(() => normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5,
    endCondition: 'afterRuns'
  }), /endAfterRuns/);
  assert.throws(() => normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5,
    endCondition: 'afterRuns', endAfterRuns: 0
  }), /endAfterRuns/);
});

test('computeNextRunAt — interval rolls forward past `now`', () => {
  const a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 30,
    startAt: new Date(NOW.getTime() - 90 * 60_000).toISOString()
  }, { now: NOW });
  assert.ok(new Date(a.nextRunAt).getTime() >= NOW.getTime() - 1);
});

test('computeNextRunAt — weekly picks the next configured weekday', () => {
  // 2026-04-26 is a Sunday (getDay → 0). With days=[1, 3] (Mon, Wed) and 09:00,
  // the next fire from a Sunday-morning probe should be Monday 09:00 local.
  const a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'weekly',
    daysOfWeek: [1, 3], timeOfDay: '09:00'
  }, { now: NOW });
  const next = new Date(a.nextRunAt);
  assert.equal(next.getDay(), 1, `expected Monday, got ${next.toString()}`);
  assert.equal(next.getHours(), 9);
});

test('computeNextRunAt — disabled automation returns null', () => {
  const a = normalizeAutomation({ name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5, enabled: false }, { now: NOW });
  assert.equal(a.nextRunAt, null);
  assert.equal(computeNextRunAt(a, { now: NOW }), null);
});

test('computeNextRunAt — once after lastRunAt returns null', () => {
  const past = new Date(NOW.getTime() - 60_000).toISOString();
  const a = normalizeAutomation({ name: 'n', prompt: 'p', scheduleKind: 'once', runAt: past }, { now: NOW });
  const after = applyRunResult(a, { status: 'ok', sessionId: 's1' }, { now: NOW });
  assert.equal(after.nextRunAt, null);
  assert.equal(after.enabled, false);
});

test('computeNextRunAt — endCondition untilDate caps interval automations', () => {
  const cutoff = new Date(NOW.getTime() + 10 * 60_000).toISOString();
  const a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5,
    endCondition: 'untilDate', endUntil: cutoff
  }, { now: NOW });
  // First run is within the cap; manually probe a later "now" past the cutoff.
  assert.ok(a.nextRunAt);
  const probed = computeNextRunAt(a, { now: new Date(NOW.getTime() + 11 * 60_000) });
  assert.equal(probed, null);
});

test('applyRunResult — bumps runsCount and disables on afterRuns cap', () => {
  let a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5,
    endCondition: 'afterRuns', endAfterRuns: 2
  }, { now: NOW });
  a = applyRunResult(a, { status: 'ok', sessionId: 's1' }, { now: NOW });
  assert.equal(a.runsCount, 1);
  assert.equal(a.enabled, true);
  a = applyRunResult(a, { status: 'ok', sessionId: 's2' }, { now: new Date(NOW.getTime() + 5 * 60_000) });
  assert.equal(a.runsCount, 2);
  assert.equal(a.enabled, false, 'should disable after hitting afterRuns cap');
  assert.equal(a.nextRunAt, null);
});

test('pickDueAutomations — returns only those with nextRunAt <= now and enabled', () => {
  const intervalSoon = normalizeAutomation({
    name: 'interval-soon', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5
  }, { now: NOW });
  const onceSoon = normalizeAutomation({
    name: 'once-soon', prompt: 'p', scheduleKind: 'once',
    runAt: new Date(NOW.getTime() + 30 * 60_000).toISOString()
  }, { now: NOW });
  const onceLater = normalizeAutomation({
    name: 'once-later', prompt: 'p', scheduleKind: 'once',
    runAt: new Date(NOW.getTime() + 120 * 60_000).toISOString()
  }, { now: NOW });
  const paused = normalizeAutomation({
    name: 'paused', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5,
    enabled: false
  }, { now: NOW });

  const probe = new Date(NOW.getTime() + 60 * 60_000);
  const due = pickDueAutomations([intervalSoon, onceSoon, onceLater, paused], { now: probe });
  const names = due.map((a) => a.name).sort();
  assert.deepEqual(names, ['interval-soon', 'once-soon']);
});

test('applyRunResult — interval bumps lastRunAt and recomputes nextRunAt', () => {
  const a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 30,
    startAt: new Date(NOW.getTime() - 60_000).toISOString()
  }, { now: NOW });
  const after = applyRunResult(a, { status: 'ok', sessionId: 's1' }, { now: NOW });
  assert.equal(after.lastRunStatus, 'ok');
  assert.equal(after.lastRunSessionId, 's1');
  assert.equal(after.history.length, 1);
  assert.equal(after.runsCount, 1);
  assert.equal(new Date(after.nextRunAt).getTime(), NOW.getTime() + 30 * 60_000);
});

test('applyRunResult — error captures the message', () => {
  const a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 30
  }, { now: NOW });
  const after = applyRunResult(a, { status: 'error', error: 'boom' }, { now: NOW });
  assert.equal(after.lastRunStatus, 'error');
  assert.equal(after.lastRunError, 'boom');
  assert.equal(after.history[0].status, 'error');
});

test('previewNextRuns — interval projects N runs forward', () => {
  const a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 60
  }, { now: NOW });
  const runs = previewNextRuns(a, 5, { now: NOW });
  assert.equal(runs.length, 5);
  for (let i = 1; i < runs.length; i++) {
    const diff = new Date(runs[i]) - new Date(runs[i - 1]);
    assert.equal(diff, 60 * 60_000, 'consecutive runs are exactly the interval apart');
  }
});

test('previewNextRuns — weekly returns one fire per configured weekday in cycle order', () => {
  const a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'weekly',
    daysOfWeek: [1, 3, 5], timeOfDay: '09:00'
  }, { now: NOW });
  const runs = previewNextRuns(a, 6, { now: NOW });
  assert.equal(runs.length, 6);
  const dows = runs.map((iso) => new Date(iso).getDay());
  // Each fire must land on one of the configured days.
  for (const dow of dows) {
    assert.ok([1, 3, 5].includes(dow), `unexpected weekday ${dow}`);
  }
  // Across 6 runs over [1,3,5] we hit each day exactly twice.
  const counts = dows.reduce((acc, d) => { acc[d] = (acc[d] || 0) + 1; return acc; }, {});
  assert.deepEqual(counts, { 1: 2, 3: 2, 5: 2 });
});

test('previewNextRuns — afterRuns cap stops the projection', () => {
  const a = normalizeAutomation({
    name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 60,
    endCondition: 'afterRuns', endAfterRuns: 3
  }, { now: NOW });
  const runs = previewNextRuns(a, 10, { now: NOW });
  assert.equal(runs.length, 3, 'projection should stop at the cap');
});

// ─── PiDriver CRUD ──────────────────────────────────────────────────────────

async function makeDriver() {
  const root = await mkdtemp(join(tmpdir(), 'cowork-automations-'));
  const driver = new PiDriver({
    agentDir: join(root, 'agent'),
    projectsRoot: join(root, 'projects'),
    chatsRoot: join(root, 'chats')
  });
  await driver.initialize();
  return { driver, root };
}

test('PiDriver — saveAutomation creates and round-trips through the catalog', async () => {
  const { driver, root } = await makeDriver();
  try {
    const saved = await driver.saveAutomation({
      name: 'Daily standup',
      prompt: 'Summarise the changes from yesterday.',
      scheduleKind: 'interval',
      intervalMinutes: 60 * 24,
      agentProfileId: 'default'
    });
    assert.ok(saved.id);
    assert.equal(saved.name, 'Daily standup');
    assert.equal(saved.intervalMinutes, 60 * 24);

    const reloaded = new PiDriver({
      agentDir: driver.agentDir,
      projectsRoot: driver.projectsRoot,
      chatsRoot: driver.chatsRoot
    });
    await reloaded.initialize();
    const list = reloaded.listAutomations();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, saved.id);
    assert.equal(list[0].prompt, 'Summarise the changes from yesterday.');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PiDriver — saveAutomation persists weekly schedule + end condition', async () => {
  const { driver, root } = await makeDriver();
  try {
    const saved = await driver.saveAutomation({
      name: 'Weekly review',
      prompt: 'Summarise the week.',
      scheduleKind: 'weekly',
      daysOfWeek: [5],
      timeOfDay: '17:00',
      endCondition: 'afterRuns',
      endAfterRuns: 4
    });
    assert.deepEqual(saved.daysOfWeek, [5]);
    assert.equal(saved.timeOfDay, '17:00');
    assert.equal(saved.endCondition, 'afterRuns');
    assert.equal(saved.endAfterRuns, 4);
    assert.ok(saved.nextRunAt);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PiDriver — saveAutomation rejects unknown agent profile', async () => {
  const { driver, root } = await makeDriver();
  try {
    await assert.rejects(
      () => driver.saveAutomation({
        name: 'x',
        prompt: 'y',
        scheduleKind: 'interval',
        intervalMinutes: 60,
        agentProfileId: 'does-not-exist'
      }),
      /unknown agent profile/i
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PiDriver — saveAutomation rejects unknown workspace', async () => {
  const { driver, root } = await makeDriver();
  try {
    await assert.rejects(
      () => driver.saveAutomation({
        name: 'x',
        prompt: 'y',
        scheduleKind: 'interval',
        intervalMinutes: 60,
        workspaceId: 'no-such-workspace'
      }),
      /unknown workspace/i
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PiDriver — setAutomationEnabled toggles enabled and recomputes nextRunAt', async () => {
  const { driver, root } = await makeDriver();
  try {
    const saved = await driver.saveAutomation({
      name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 60
    });
    assert.ok(saved.nextRunAt, 'enabled automation has nextRunAt');
    const paused = await driver.setAutomationEnabled(saved.id, false);
    assert.equal(paused.enabled, false);
    assert.equal(paused.nextRunAt, null);
    const resumed = await driver.setAutomationEnabled(saved.id, true);
    assert.equal(resumed.enabled, true);
    assert.ok(resumed.nextRunAt);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PiDriver — deleteAutomation removes and persists', async () => {
  const { driver, root } = await makeDriver();
  try {
    const saved = await driver.saveAutomation({
      name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5
    });
    const ok = await driver.deleteAutomation(saved.id);
    assert.equal(ok, true);
    assert.equal(driver.listAutomations().length, 0);

    const reloaded = new PiDriver({
      agentDir: driver.agentDir,
      projectsRoot: driver.projectsRoot,
      chatsRoot: driver.chatsRoot
    });
    await reloaded.initialize();
    assert.equal(reloaded.listAutomations().length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PiDriver — saveAutomation patch via id preserves runtime fields', async () => {
  const { driver, root } = await makeDriver();
  try {
    const saved = await driver.saveAutomation({
      name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 60
    });
    const internal = driver.automations.get(saved.id);
    driver.automations.set(saved.id, applyRunResult(internal, { status: 'ok', sessionId: 's1' }));
    const after = driver.listAutomations()[0];
    assert.equal(after.lastRunStatus, 'ok');
    assert.equal(after.runsCount, 1);

    const edited = await driver.saveAutomation({ id: saved.id, name: saved.name, prompt: 'new', scheduleKind: 'interval', intervalMinutes: 60 });
    assert.equal(edited.prompt, 'new');
    assert.equal(edited.lastRunStatus, 'ok', 'editing must preserve last-run metadata');
    assert.equal(edited.lastRunSessionId, 's1');
    assert.equal(edited.runsCount, 1, 'runsCount must survive the edit');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PiDriver — previewAutomationFromInput throws on a malformed schedule', async () => {
  const { driver, root } = await makeDriver();
  try {
    assert.throws(
      () => driver.previewAutomationFromInput({ name: 'n', prompt: 'p', scheduleKind: 'weekly', daysOfWeek: [], timeOfDay: '' }, 5),
      /day-of-week/i
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PiDriver — previewAutomationFromInput projects valid weekly schedule', async () => {
  const { driver, root } = await makeDriver();
  try {
    const runs = driver.previewAutomationFromInput({
      name: 'n', prompt: 'p', scheduleKind: 'weekly',
      daysOfWeek: [1, 3], timeOfDay: '09:00'
    }, 4);
    assert.equal(runs.length, 4);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
