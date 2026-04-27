// Tests for the renderer-side automation helpers (no DOM, no IPC).

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatScheduleSummary,
  formatIntervalLabel,
  formatDaysShort,
  formatTimeOfDay,
  formatEndCondition,
  monthGrid,
  projectFiresOntoGrid,
  dayKey,
  hueForId,
  pillColorsForId,
  estimateCostPerRunUsd,
  estimateRunsPerMonth,
  estimateMonthlyCostUsd,
  formatUsd,
  validateForm,
  computeNextRunAt,
  previewNextRuns,
  localDateTimeInputToIso,
  isoToLocalDateTimeInput,
  localDateInputToIso,
  isoToLocalDateInput,
  decideStageAction,
  planStageTransition,
  applyStageTransition
} from '../renderer/features/automations/automations-helpers.js';

// ─── formatters ─────────────────────────────────────────────────────────────

test('formatIntervalLabel — minutes / hours / days', () => {
  assert.equal(formatIntervalLabel(5), '5 min');
  assert.equal(formatIntervalLabel(60), '1 hour');
  assert.equal(formatIntervalLabel(120), '2 hours');
  assert.equal(formatIntervalLabel(60 * 24), '1 day');
  assert.equal(formatIntervalLabel(60 * 24 * 7), '7 days');
  assert.equal(formatIntervalLabel(90), '1h 30m');
  assert.equal(formatIntervalLabel(0), '');
});

test('formatScheduleSummary — interval', () => {
  const out = formatScheduleSummary({ scheduleKind: 'interval', intervalMinutes: 30 });
  assert.match(out, /every 30 min/i);
});

test('formatScheduleSummary — once', () => {
  const out = formatScheduleSummary({ scheduleKind: 'once', runAt: '2026-04-26T15:00:00Z' });
  assert.match(out, /^once/i);
});

test('formatScheduleSummary — weekly', () => {
  const out = formatScheduleSummary({ scheduleKind: 'weekly', daysOfWeek: [1, 2, 3, 4, 5], timeOfDay: '09:00' });
  assert.match(out, /weekdays/i);
  assert.match(out, /at/i);
});

test('formatDaysShort — recognises common presets', () => {
  assert.equal(formatDaysShort([1, 2, 3, 4, 5]), 'Weekdays');
  assert.equal(formatDaysShort([0, 6]), 'Weekend');
  assert.equal(formatDaysShort([0, 1, 2, 3, 4, 5, 6]), 'Every day');
  assert.equal(formatDaysShort([2, 4]), 'Tue, Thu');
  assert.equal(formatDaysShort([]), '');
});

test('formatTimeOfDay — formats valid HH:MM, blanks invalid', () => {
  assert.ok(formatTimeOfDay('09:30').length > 0);
  assert.equal(formatTimeOfDay('not-a-time'), '');
  assert.equal(formatTimeOfDay(''), '');
});

test('formatEndCondition — renders progress for afterRuns', () => {
  const a = { endCondition: 'afterRuns', endAfterRuns: 5, runsCount: 2 };
  assert.equal(formatEndCondition(a), '2/5 runs');
});

test('formatEndCondition — never', () => {
  assert.equal(formatEndCondition({ endCondition: 'never' }), 'No end');
  assert.equal(formatEndCondition({}), 'No end');
});

// ─── calendar grid ──────────────────────────────────────────────────────────

test('monthGrid — produces a 6×7 grid covering the month', () => {
  const grid = monthGrid(new Date('2026-04-26T00:00:00Z'));
  assert.equal(grid.cells.length, 42);
  assert.equal(grid.cells[0].getDay(), 0, 'starts on Sunday');
  const hasFirst = grid.cells.some((d) => d.getDate() === 1 && d.getMonth() === grid.monthStart.getMonth());
  assert.ok(hasFirst);
});

test('projectFiresOntoGrid — projects an interval schedule across the grid', () => {
  const automation = {
    id: 'a1',
    name: 'sweep',
    enabled: true,
    scheduleKind: 'interval',
    intervalMinutes: 60 * 8,
    nextRunAt: '2026-04-15T12:00:00Z'
  };
  const grid = monthGrid(new Date('2026-04-15T00:00:00Z'));
  const fires = projectFiresOntoGrid(
    [automation],
    grid.cells[0],
    grid.cells[grid.cells.length - 1]
  );
  let total = 0;
  for (const list of fires.values()) total += list.length;
  assert.ok(total > 5, `expected several fires, got ${total}`);
});

test('projectFiresOntoGrid — disabled automation still contributes past history', () => {
  const grid = monthGrid(new Date('2026-04-15T00:00:00Z'));
  const fires = projectFiresOntoGrid(
    [{
      id: 'a',
      enabled: false,
      scheduleKind: 'interval',
      intervalMinutes: 60,
      nextRunAt: null,
      history: [{ at: '2026-04-15T12:00:00Z', status: 'ok' }]
    }],
    grid.cells[0],
    grid.cells[grid.cells.length - 1]
  );
  let total = 0;
  for (const list of fires.values()) total += list.length;
  assert.equal(total, 1, 'history yields exactly one past pill');
});

test('projectFiresOntoGrid — once schedule lands on its day', () => {
  const grid = monthGrid(new Date('2026-04-15T00:00:00Z'));
  const fires = projectFiresOntoGrid(
    [{ id: 'a', enabled: true, scheduleKind: 'once', runAt: '2026-04-20T09:30:00Z' }],
    grid.cells[0],
    grid.cells[grid.cells.length - 1],
    { now: new Date('2026-04-15T00:00:00Z').getTime() }
  );
  const target = dayKey(new Date('2026-04-20T09:30:00Z'));
  const list = fires.get(target);
  assert.ok(list && list.length === 1);
});

test('projectFiresOntoGrid — weekly automation lands on every configured weekday in window', () => {
  // Build a weekly Mon/Wed schedule and project across April 2026.
  const automation = {
    id: 'w1',
    name: 'mon-wed',
    enabled: true,
    scheduleKind: 'weekly',
    daysOfWeek: [1, 3],
    timeOfDay: '09:00',
    nextRunAt: null,
    history: []
  };
  const grid = monthGrid(new Date('2026-04-15T00:00:00Z'));
  const fires = projectFiresOntoGrid([automation], grid.cells[0], grid.cells[grid.cells.length - 1], {
    now: new Date('2026-04-01T00:00:00Z').getTime(),
    lookaheadDays: 60
  });
  let mondays = 0, wednesdays = 0;
  for (const list of fires.values()) {
    for (const fire of list) {
      const d = new Date(fire.at).getDay();
      if (d === 1) mondays += 1;
      if (d === 3) wednesdays += 1;
    }
  }
  assert.ok(mondays >= 4, `expected several Mondays in the projection, got ${mondays}`);
  assert.ok(wednesdays >= 4, `expected several Wednesdays in the projection, got ${wednesdays}`);
});

// ─── color hashing ─────────────────────────────────────────────────────────

test('hueForId is deterministic and stable across calls', () => {
  const a = hueForId('automation-1');
  const b = hueForId('automation-1');
  assert.equal(a, b);
  assert.ok(a >= 0 && a < 360);
});

test('hueForId distributes distinct ids across the wheel', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
  const hues = new Set(ids.map(hueForId));
  // Not strictly required, but a 50% bucket-density floor catches a broken hash.
  assert.ok(hues.size >= ids.length / 2);
});

test('pillColorsForId returns the expected shape', () => {
  const c = pillColorsForId('a1');
  assert.equal(typeof c.hue, 'number');
  for (const key of ['border', 'bg', 'text']) {
    assert.match(c[key], /^hsl/);
  }
});

// ─── cost estimator ────────────────────────────────────────────────────────

test('estimateCostPerRunUsd — uses Opus pricing for opus-family ids', () => {
  const r = estimateCostPerRunUsd({ provider: 'anthropic', id: 'claude-opus-4-7' });
  assert.equal(r.family, 'opus');
  // 8K input @ $15/Mtok + 2K output @ $75/Mtok = $0.27/run
  assert.ok(Math.abs(r.usd - 0.27) < 0.001, `unexpected cost ${r.usd}`);
});

test('estimateCostPerRunUsd — sonnet / haiku / generic fallback', () => {
  assert.equal(estimateCostPerRunUsd({ provider: 'anthropic', id: 'claude-sonnet-4-6' }).family, 'sonnet');
  assert.equal(estimateCostPerRunUsd({ provider: 'anthropic', id: 'claude-haiku-4-5' }).family, 'haiku');
  assert.equal(estimateCostPerRunUsd({ provider: 'openai', id: 'gpt-9000' }).family, 'generic');
});

test('estimateRunsPerMonth — interval = roughly 30.44 days × 24h × 60m / interval', () => {
  const monthly = estimateRunsPerMonth({ scheduleKind: 'interval', intervalMinutes: 60 });
  // 24 h × 30.44 days = 730.56 runs/month at 1/h.
  assert.ok(Math.abs(monthly - 730.56) < 0.5);
});

test('estimateRunsPerMonth — weekly = days × ~4.345 weeks/month', () => {
  const monthly = estimateRunsPerMonth({ scheduleKind: 'weekly', daysOfWeek: [1, 3, 5] });
  // 3 days/week × 30.44/7 weeks = ~13.04
  assert.ok(Math.abs(monthly - 13.05) < 0.1);
});

test('estimateRunsPerMonth — once = 1', () => {
  assert.equal(estimateRunsPerMonth({ scheduleKind: 'once' }), 1);
});

test('estimateMonthlyCostUsd — composes per-run and per-month', () => {
  const monthly = estimateMonthlyCostUsd(
    { scheduleKind: 'interval', intervalMinutes: 60 },
    { provider: 'anthropic', id: 'claude-haiku-4-5' }
  );
  // ~730.56 × $0.0144 ≈ $10.52
  assert.ok(monthly > 9 && monthly < 12, `unexpected monthly cost ${monthly}`);
});

test('formatUsd handles tiny / small / large values', () => {
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatUsd(0.0001), '<$0.01');
  assert.match(formatUsd(0.05), /^\$0\.05/);
  assert.match(formatUsd(2.5), /^\$2\.50/);
  assert.equal(formatUsd(123.4), '$123');
});

// ─── validation ────────────────────────────────────────────────────────────

test('validateForm — empty name + prompt + no schedule → all flagged', () => {
  const errors = validateForm({});
  assert.ok(errors.name);
  assert.ok(errors.prompt);
  // scheduleKind '' isn't 'interval'/'weekly'/'once' so we flag scheduleKind.
  assert.ok(errors.scheduleKind);
});

test('validateForm — interval needs a positive minute count', () => {
  assert.ok(validateForm({ name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 0 }).intervalMinutes);
  assert.equal(validateForm({ name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5 }).intervalMinutes, undefined);
});

test('validateForm — weekly needs at least one day + a time', () => {
  let e = validateForm({ name: 'n', prompt: 'p', scheduleKind: 'weekly', daysOfWeek: [], timeOfDay: '09:00' });
  assert.ok(e.daysOfWeek);
  e = validateForm({ name: 'n', prompt: 'p', scheduleKind: 'weekly', daysOfWeek: [1], timeOfDay: '' });
  assert.ok(e.timeOfDay);
  e = validateForm({ name: 'n', prompt: 'p', scheduleKind: 'weekly', daysOfWeek: [1], timeOfDay: '09:00' });
  assert.equal(e.daysOfWeek, undefined);
  assert.equal(e.timeOfDay, undefined);
});

test('validateForm — once needs a runAt', () => {
  assert.ok(validateForm({ name: 'n', prompt: 'p', scheduleKind: 'once' }).runAt);
});

test('validateForm — endCondition fields validate together', () => {
  let e = validateForm({ name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5, endCondition: 'untilDate' });
  assert.ok(e.endUntil);
  e = validateForm({ name: 'n', prompt: 'p', scheduleKind: 'interval', intervalMinutes: 5, endCondition: 'afterRuns', endAfterRuns: 0 });
  assert.ok(e.endAfterRuns);
});

// ─── client-side computeNextRunAt mirrors server ───────────────────────────

test('computeNextRunAt (client) — interval rolls forward', () => {
  const a = {
    scheduleKind: 'interval',
    intervalMinutes: 30,
    enabled: true,
    startAt: new Date(Date.now() - 90 * 60_000).toISOString()
  };
  const next = computeNextRunAt(a);
  assert.ok(new Date(next).getTime() >= Date.now() - 1);
});

test('previewNextRuns (client) — weekly cycles configured days', () => {
  const a = { scheduleKind: 'weekly', enabled: true, daysOfWeek: [1, 5], timeOfDay: '09:00' };
  const runs = previewNextRuns(a, 4);
  assert.equal(runs.length, 4);
  for (const iso of runs) {
    const dow = new Date(iso).getDay();
    assert.ok([1, 5].includes(dow));
  }
});

// ─── date input round-trips ────────────────────────────────────────────────

test('localDateTimeInputToIso ↔ isoToLocalDateTimeInput round-trip', () => {
  const local = '2026-04-26T15:30';
  const iso = localDateTimeInputToIso(local);
  assert.ok(iso);
  const back = isoToLocalDateTimeInput(iso);
  assert.equal(back, local);
});

test('localDateInputToIso ↔ isoToLocalDateInput round-trip', () => {
  const local = '2026-05-15';
  const iso = localDateInputToIso(local);
  assert.ok(iso);
  // The ISO encodes the local-time end-of-day to keep "until 2026-05-15"
  // inclusive; the round-trip back to a local date input string preserves
  // the calendar day.
  const back = isoToLocalDateInput(iso);
  assert.equal(back, local);
});

test('localDateTimeInputToIso — empty / invalid returns null', () => {
  assert.equal(localDateTimeInputToIso(''), null);
  assert.equal(localDateTimeInputToIso('not-a-date'), null);
});

// ─── decideStageAction (schedules-panel suppression) ────────────────────────
//
// Regression test: prior to the fix, every renderAutomationsOverlay() pass on
// a closed schedules panel re-ran setStageMode(false) and called
// `el.classList.remove('hidden')` on every id in SUPPRESSED_WHEN_OPEN —
// because `if (!previouslyHidden.get(id))` evaluates `!undefined === true`
// for ids that were never tracked. The visible symptom: an empty Compact
// warning bar (and other empty rows) appeared above the composer on a
// completely fresh chat. decideStageAction encodes the corrected decision.

test('decideStageAction — opening always hides (regardless of prior state)', () => {
  assert.equal(decideStageAction({ active: true, tracked: false, hadHidden: false }), 'add');
  assert.equal(decideStageAction({ active: true, tracked: false, hadHidden: true  }), 'add');
  assert.equal(decideStageAction({ active: true, tracked: true,  hadHidden: false }), 'add');
  assert.equal(decideStageAction({ active: true, tracked: true,  hadHidden: true  }), 'add');
});

test('decideStageAction — closing without prior tracking is a no-op (the bug)', () => {
  // This is the regression: a closed-panel render must NOT remove `hidden`
  // from elements it never hid. Before the fix this returned 'remove'
  // because `!undefined === true`.
  assert.equal(
    decideStageAction({ active: false, tracked: false, hadHidden: false }),
    'noop'
  );
  // hadHidden is meaningless when tracked=false; both inputs must produce
  // the same noop so a stray default doesn't reintroduce the bug.
  assert.equal(
    decideStageAction({ active: false, tracked: false, hadHidden: true }),
    'noop'
  );
});

test('decideStageAction — closing with tracked prior hidden=true keeps it hidden', () => {
  // The element was already hidden when we opened. On close, leave it
  // hidden — do not remove the class.
  assert.equal(
    decideStageAction({ active: false, tracked: true, hadHidden: true }),
    'noop'
  );
});

test('decideStageAction — closing with tracked prior hidden=false restores visibility', () => {
  // The element was visible when we opened, so on close we restore it.
  assert.equal(
    decideStageAction({ active: false, tracked: true, hadHidden: false }),
    'remove'
  );
});

// ─── planStageTransition / applyStageTransition (re-entrancy invariants) ────
//
// Regression test for a bug where opening Schedules then closing it left the
// composer collapsed to its 18 px padding-only height. Root cause:
// setStageMode(true) was invoked twice in the open path — once eagerly by
// openAutomationsOverlay(), once by the ensuing render() pipeline. The
// second invocation overwrote `previouslyHidden` with the freshly-imposed
// `hidden:true` state, so on close decideStageAction returned 'noop' instead
// of 'remove' for every suppressed sibling — composerForm, suggestionsRow,
// slashCommandHint, composerQueue. Symptom: composerForm stays display:none
// after Schedules closes; the composer-shell's padding shows but the
// textarea is gone.
//
// planStageTransition is the pure planner that encapsulates the fix:
// capture the prior hidden state ONLY on the first add, never on the second.

test('planStageTransition — opening captures the original hidden state', () => {
  const tracker = new Map();
  const ids = ['composerForm', 'messagesContainer'];
  // composerForm starts visible (hidden=false), messagesContainer starts hidden.
  const isHidden = (id) => id === 'messagesContainer';

  const { actions, next } = planStageTransition({ active: true, tracker, ids, isHidden });

  assert.deepEqual(actions, [
    { id: 'composerForm', action: 'add' },
    { id: 'messagesContainer', action: 'add' }
  ]);
  assert.equal(next.get('composerForm'), false, 'composerForm was visible — capture false');
  assert.equal(next.get('messagesContainer'), true, 'messagesContainer was hidden — capture true');
});

test('planStageTransition — re-entrant open does NOT overwrite the snapshot (the bug)', () => {
  // First open captures composerForm as visible (false).
  let tracker = new Map();
  const ids = ['composerForm'];
  // After the first add, composerForm is hidden — but the tracker should
  // still remember the ORIGINAL state (visible).
  const isHidden = (id) => tracker.has(id);

  let result = planStageTransition({ active: true, tracker, ids, isHidden });
  tracker = result.next;
  assert.equal(tracker.get('composerForm'), false, 'first add: capture original visible=false');

  // Second open call (the re-entrant render pass). isHidden now reports
  // true because the element WAS hidden by the first call. The buggy code
  // would `set(id, true)` here and lose the original visible:false.
  result = planStageTransition({ active: true, tracker, ids, isHidden });
  tracker = result.next;
  assert.equal(
    tracker.get('composerForm'),
    false,
    'second add must NOT overwrite — original visible=false survives'
  );
  assert.deepEqual(result.actions, [{ id: 'composerForm', action: 'add' }]);

  // Third — closing now correctly restores composerForm.
  result = planStageTransition({ active: false, tracker, ids, isHidden: () => true });
  tracker = result.next;
  assert.deepEqual(result.actions, [{ id: 'composerForm', action: 'remove' }]);
  assert.equal(tracker.has('composerForm'), false, 'tracker is cleared on remove');
});

test('planStageTransition — closing with tracked hidden:true keeps element hidden', () => {
  const tracker = new Map([['messagesContainer', true]]);
  const ids = ['messagesContainer'];
  const { actions, next } = planStageTransition({
    active: false,
    tracker,
    ids,
    isHidden: () => true
  });
  assert.deepEqual(actions, [{ id: 'messagesContainer', action: 'noop' }]);
  assert.equal(next.has('messagesContainer'), false, 'tracker cleared on noop');
});

// ─── applyStageTransition (the imperative wrapper) ────────────────────────
//
// applyStageTransition mutates a tracker Map and a fake "DOM" via the
// supplied resolver. We simulate elements with classList shims so the test
// stays DOM-free.

function fakeElement(initialHidden = false) {
  const classes = new Set(initialHidden ? ['hidden'] : []);
  return {
    classList: {
      contains: (cls) => classes.has(cls),
      add: (cls) => classes.add(cls),
      remove: (cls) => classes.delete(cls)
    },
    isHidden: () => classes.has('hidden')
  };
}

test('applyStageTransition — open/close cycle restores composer (regression)', () => {
  // This mirrors the actual schedules flow: composerForm visible, others hidden.
  const elements = {
    composerForm:        fakeElement(false),
    messagesContainer:   fakeElement(true),
    welcomeView:         fakeElement(false),
    pinnedZone:          fakeElement(true),
    contextWarning:      fakeElement(true),
    suggestionsRow:      fakeElement(true),
    composerQueue:       fakeElement(true),
    slashCommandHint:    fakeElement(true)
  };
  const ids = Object.keys(elements);
  const tracker = new Map();
  const resolve = (id) => elements[id];

  // Open call 1 — eager, from openAutomationsOverlay.
  applyStageTransition({ active: true, tracker, ids, resolve });
  for (const id of ids) {
    assert.equal(elements[id].isHidden(), true, `${id} hidden after open call 1`);
  }
  // Tracker captured the original visible/hidden split.
  assert.equal(tracker.get('composerForm'), false);
  assert.equal(tracker.get('welcomeView'), false);
  assert.equal(tracker.get('messagesContainer'), true);
  assert.equal(tracker.get('pinnedZone'), true);

  // Open call 2 — re-entrant, from the ensuing render() pass.
  applyStageTransition({ active: true, tracker, ids, resolve });
  // The bug would have overwritten composerForm/welcomeView to true here.
  assert.equal(tracker.get('composerForm'), false, 'composerForm snapshot survives re-entrant open');
  assert.equal(tracker.get('welcomeView'), false, 'welcomeView snapshot survives re-entrant open');

  // Close — composerForm and welcomeView should be restored to visible.
  applyStageTransition({ active: false, tracker, ids, resolve });
  assert.equal(elements.composerForm.isHidden(), false, 'composerForm restored on close');
  assert.equal(elements.welcomeView.isHidden(), false, 'welcomeView restored on close');
  // Originally-hidden elements stay hidden.
  assert.equal(elements.messagesContainer.isHidden(), true, 'messagesContainer stays hidden');
  assert.equal(elements.pinnedZone.isHidden(), true, 'pinnedZone stays hidden');
  assert.equal(elements.contextWarning.isHidden(), true, 'contextWarning stays hidden');
  // Tracker is fully cleared.
  assert.equal(tracker.size, 0, 'tracker is empty after close');
});

test('applyStageTransition — close on a never-opened panel is a no-op', () => {
  // A render pass on a closed panel must not flip any hidden classes.
  const composerForm = fakeElement(false);
  const tracker = new Map();
  applyStageTransition({
    active: false,
    tracker,
    ids: ['composerForm'],
    resolve: () => composerForm
  });
  assert.equal(composerForm.isHidden(), false, 'composerForm untouched');
  assert.equal(tracker.size, 0);
});

test('applyStageTransition — missing elements are skipped silently', () => {
  const tracker = new Map();
  const actions = applyStageTransition({
    active: true,
    tracker,
    ids: ['ghost', 'phantom'],
    resolve: () => null
  });
  // Every id still produces an action plan — the resolver returning null
  // just means we skip the DOM write. The planner still tracks intent.
  assert.equal(actions.length, 2);
});
