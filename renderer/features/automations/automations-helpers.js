// Pure helpers used by the Schedules feature. Kept in their own module so
// the test suite can import them in isolation (no DOM, no IPC).

// Schedule shape used by these helpers (mirrors server/lib/automations.js):
//   { scheduleKind: 'interval' | 'weekly' | 'once',
//     intervalMinutes?: number, daysOfWeek?: number[], timeOfDay?: 'HH:MM',
//     runAt?: ISO, startAt?: ISO, lastRunAt?: ISO,
//     endCondition: 'never' | 'untilDate' | 'afterRuns',
//     endUntil?: ISO, endAfterRuns?: number, runsCount?: number,
//     enabled?: boolean }

// ─── stage-mode transition (pure decision) ──────────────────────────────────

// `active` is the new desired state of the schedules panel (true = open, false
// = closed). For each candidate id we return the action the caller should
// take on the matching element.
//
// `tracked` is `true` when we have a recorded prior `hadHidden` value (i.e.
// the panel was opened before this transition). `hadHidden` is that recorded
// value — only meaningful when `tracked` is true.
//
// Returns one of:
//   'add'      — add the `hidden` class
//   'remove'   — remove the `hidden` class
//   'noop'     — do nothing (but also clear any tracking)
//
// The fix this encodes: when closing without a tracked prior state, do
// NOTHING. The previous behaviour `if (!previouslyHidden.get(id)) remove()`
// returned `remove` for an untracked id (because `!undefined === true`),
// which yanked the `hidden` class off composer-row elements every render
// and exposed an empty Compact bar above the composer on a fresh chat.
export function decideStageAction({ active, tracked, hadHidden }) {
  if (active) return 'add';
  if (!tracked) return 'noop';
  return hadHidden ? 'noop' : 'remove';
}

// Pure transition planner for the stage-mode "suppress siblings" pattern
// shared by Schedules, the Doc editor, and the PPT editor.
//
// Each of those features takes over the chat-stage and needs to hide a set
// of sibling elements (composer, suggestions, pinned zone, …) while the
// panel is open, then restore them on close. The imperative driver in each
// feature mirrors the original `hidden` state of every element into a
// "tracker" Map so the close path can restore the right post-state.
//
// This function encapsulates the *bookkeeping* — given the current tracker,
// the current hidden state of each element, and whether we're opening or
// closing, it returns:
//
//   • the per-id action ('add' | 'remove' | 'noop')
//   • the next tracker Map state
//
// Two re-entrancy invariants are encoded here:
//
//   1. Opening is idempotent. setStageMode(true) is invoked twice in the
//      open path — once eagerly by openX(), once by the ensuing render()
//      pipeline. The SECOND call must NOT overwrite the tracker snapshot —
//      otherwise we'd record the freshly-imposed `hidden:true` state and
//      mis-restore on close. (Symptom: composer collapses to its 18px
//      padding-only height after Schedules closes, because composerForm
//      stays display:none.)
//
//   2. Closing without prior tracking is a no-op. Same shape as
//      decideStageAction: a render pass on an already-closed panel must
//      not flip the `hidden` class on elements it never tracked.
export function planStageTransition({ active, tracker, ids, isHidden }) {
  const actions = [];
  const next = new Map(tracker);
  for (const id of ids) {
    const tracked = next.has(id);
    const action = decideStageAction({
      active,
      tracked,
      hadHidden: tracked ? next.get(id) : false
    });
    actions.push({ id, action });
    if (action === 'add') {
      // Capture only on the FIRST add. See invariant (1) above.
      if (!tracked) next.set(id, Boolean(isHidden(id)));
    } else if (action === 'remove') {
      next.delete(id);
    } else if (tracked) {
      next.delete(id);
    }
  }
  return { actions, next };
}

// Imperative wrapper around planStageTransition for the three callers
// (Schedules, Doc editor, PPT editor). Mutates `tracker` in place to match
// the planner's `next` and runs the per-id action against the resolved
// element via the supplied `resolve(id)` callback. Returns the array of
// actions for testability / logging.
//
// Caller contract:
//   - `tracker` is a Map<id, boolean> owned by the caller — same Map across
//     open/close cycles. Pass the same instance every time.
//   - `resolve(id)` returns the DOM element (or null/undefined when missing).
//     Missing elements are skipped silently.
export function applyStageTransition({ active, tracker, ids, resolve }) {
  const isHidden = (id) => {
    const el = resolve(id);
    return el ? el.classList.contains('hidden') : false;
  };
  const { actions, next } = planStageTransition({ active, tracker, ids, isHidden });
  // Reconcile the caller's Map to match `next`.
  for (const id of ids) {
    if (next.has(id)) tracker.set(id, next.get(id));
    else tracker.delete(id);
  }
  for (const { id, action } of actions) {
    const el = resolve(id);
    if (!el) continue;
    if (action === 'add') el.classList.add('hidden');
    else if (action === 'remove') el.classList.remove('hidden');
  }
  return actions;
}

const DAY_LABELS_LONG  = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY_LABELS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LABELS_MICRO = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export const DAY_OPTIONS = DAY_LABELS_MICRO.map((label, idx) => ({
  value: idx,
  label,
  fullLabel: DAY_LABELS_LONG[idx]
}));

export const DAY_PRESETS = [
  { id: 'weekdays', label: 'Weekdays',     days: [1, 2, 3, 4, 5] },
  { id: 'weekend',  label: 'Weekend',      days: [0, 6] },
  { id: 'every',    label: 'Every day',    days: [0, 1, 2, 3, 4, 5, 6] }
];

// ─── schedule summaries ─────────────────────────────────────────────────────

export function formatScheduleSummary(automation) {
  if (!automation) return '';
  if (automation.scheduleKind === 'once') {
    if (!automation.runAt) return 'Once · (no time set)';
    return `Once · ${formatDateTime(automation.runAt)}`;
  }
  if (automation.scheduleKind === 'weekly') {
    const days = formatDaysShort(automation.daysOfWeek || []);
    const time = formatTimeOfDay(automation.timeOfDay);
    if (!days || !time) return 'Weekly · (incomplete)';
    return `${days} at ${time}`;
  }
  const minutes = Number(automation.intervalMinutes) || 0;
  if (minutes <= 0) return 'Interval · (not set)';
  return `Every ${formatIntervalLabel(minutes)}`;
}

export function formatIntervalLabel(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return '';
  if (m < 60) return `${m} min`;
  if (m % (60 * 24) === 0) {
    const days = m / (60 * 24);
    return `${days} day${days === 1 ? '' : 's'}`;
  }
  if (m % 60 === 0) {
    const hours = m / 60;
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  const hours = Math.floor(m / 60);
  const rem = m % 60;
  return `${hours}h ${rem}m`;
}

export function formatDaysShort(days) {
  const list = Array.isArray(days) ? days.slice().sort((a, b) => a - b) : [];
  if (!list.length) return '';
  if (list.length === 7) return 'Every day';
  if (list.length === 5 && list.every((d, i) => d === i + 1)) return 'Weekdays';
  if (list.length === 2 && list[0] === 0 && list[1] === 6) return 'Weekend';
  return list.map((d) => DAY_LABELS_SHORT[d] || '?').join(', ');
}

export function formatTimeOfDay(hhmm) {
  const m = typeof hhmm === 'string' && hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return '';
  const h = Math.max(0, Math.min(23, Number(m[1])));
  const mm = Math.max(0, Math.min(59, Number(m[2])));
  const probe = new Date();
  probe.setHours(h, mm, 0, 0);
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(probe);
}

export function formatDateTime(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (!d || Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(d);
}

export function formatRelativeFuture(value, now = Date.now()) {
  const d = value instanceof Date ? value : value ? new Date(value) : null;
  if (!d || Number.isNaN(d.getTime())) return '—';
  const delta = d.getTime() - now;
  if (delta <= 0) return 'due now';
  const minutes = Math.round(delta / 60_000);
  if (minutes < 1) return 'in <1m';
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 7) return `in ${days}d`;
  return formatDateTime(d);
}

export function formatEndCondition(automation) {
  if (!automation || !automation.endCondition || automation.endCondition === 'never') return 'No end';
  if (automation.endCondition === 'untilDate') {
    return automation.endUntil ? `Until ${formatDateTime(automation.endUntil)}` : 'Until …';
  }
  if (automation.endCondition === 'afterRuns') {
    const ran = Number(automation.runsCount) || 0;
    const cap = Number(automation.endAfterRuns) || 0;
    return cap > 0 ? `${ran}/${cap} runs` : 'After …';
  }
  return '';
}

// ─── calendar grid ──────────────────────────────────────────────────────────

export function monthGrid(anchor) {
  const a = anchor instanceof Date ? new Date(anchor) : new Date();
  a.setHours(0, 0, 0, 0);
  const first = new Date(a.getFullYear(), a.getMonth(), 1);
  const startWeekday = first.getDay();
  const cells = [];
  const start = new Date(first);
  start.setDate(first.getDate() - startWeekday);
  for (let i = 0; i < 42; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    cells.push(d);
  }
  return {
    monthStart: first,
    monthEnd: new Date(a.getFullYear(), a.getMonth() + 1, 0),
    cells
  };
}

export function dayKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

// Map upcoming automation fires onto a calendar grid. Past fires are sourced
// from `automation.history`; future fires are projected via `previewNextRuns`.
// `lookaheadDays` caps interval projection so a sub-minute schedule can't
// blow up the calendar.
export function projectFiresOntoGrid(automations, gridStart, gridEnd, { lookaheadDays = 60, now = Date.now() } = {}) {
  if (!Array.isArray(automations)) return new Map();
  const startMs = (gridStart instanceof Date ? gridStart : new Date(gridStart)).getTime();
  const endMs   = (gridEnd   instanceof Date ? gridEnd   : new Date(gridEnd)).getTime() + 24 * 60 * 60 * 1000 - 1;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return new Map();

  const horizonMs = Math.min(endMs, now + lookaheadDays * 24 * 60 * 60 * 1000);
  const out = new Map();

  for (const a of automations) {
    if (!a) continue;

    // Past fires: anything in history that lands inside the grid.
    if (Array.isArray(a.history)) {
      for (const entry of a.history) {
        const t = entry?.at ? new Date(entry.at).getTime() : NaN;
        if (Number.isFinite(t) && t >= startMs && t <= endMs) {
          addFire(out, t, a, { past: true, status: entry.status });
        }
      }
    }

    if (a.enabled === false) continue;

    if (a.scheduleKind === 'once') {
      const t = a.runAt ? new Date(a.runAt).getTime() : NaN;
      if (Number.isFinite(t) && t >= Math.max(startMs, now) && t <= endMs) {
        addFire(out, t, a, { past: false });
      }
      continue;
    }

    const projection = previewNextRuns(a, 200, { now });
    for (const iso of projection) {
      const t = new Date(iso).getTime();
      if (!Number.isFinite(t)) continue;
      if (t < startMs || t > horizonMs) continue;
      addFire(out, t, a, { past: false });
    }
  }
  return out;
}

function addFire(map, timeMs, automation, meta = {}) {
  const d = new Date(timeMs);
  const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const list = map.get(key) || [];
  list.push({
    at: d.toISOString(),
    automation,
    past: !!meta.past,
    status: meta.status || null
  });
  map.set(key, list);
}

// ─── date-time input helpers ────────────────────────────────────────────────

export function localDateTimeInputToIso(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function isoToLocalDateTimeInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function localDateInputToIso(value) {
  if (!value) return null;
  // <input type="date"> emits "YYYY-MM-DD"; treat midnight local time.
  const d = new Date(`${value}T23:59:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function isoToLocalDateInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ─── color hashing for calendar pills ───────────────────────────────────────
//
// Hash a stable id → HSL hue so each automation's calendar pills can carry a
// distinct tint. djb2-style — fine for ~20 buckets, and deterministic so the
// same automation always lands in the same colour band.

export function hueForId(id) {
  const s = String(id || '');
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h) % 360;
}

export function pillColorsForId(id) {
  const hue = hueForId(id);
  return {
    hue,
    border: `hsl(${hue} 60% 50% / 0.60)`,
    bg:     `hsl(${hue} 60% 50% / 0.14)`,
    text:   `hsl(${hue} 50% 25%)`
  };
}

// ─── cost estimator ─────────────────────────────────────────────────────────
//
// Per-automation cost is wildly approximate — it depends on prompt size,
// output size, thinking tokens, tool-loop length, etc. We surface a *budget
// heads-up*, not an invoice. The prices below are list-price input/output
// rates per 1M tokens for the Anthropic-family models the app targets, plus a
// generic fallback. The "median run" assumption (8K in, 2K out) is a
// reasonable starting point for unattended digest-style automations.

const PRICE_TABLE_USD_PER_MTOK = {
  // family-key → { input, output }
  opus:     { input: 15, output: 75 },
  sonnet:   { input: 3,  output: 15 },
  haiku:    { input: 0.80, output: 4 },
  generic:  { input: 5,  output: 15 }
};

function priceFamilyForModelId(id) {
  const s = String(id || '').toLowerCase();
  if (s.includes('opus'))   return 'opus';
  if (s.includes('sonnet')) return 'sonnet';
  if (s.includes('haiku'))  return 'haiku';
  return 'generic';
}

const DEFAULT_COST_PROFILE = { inputTokens: 8_000, outputTokens: 2_000 };

export function estimateCostPerRunUsd(model, profile = DEFAULT_COST_PROFILE) {
  const id = model && typeof model === 'object' ? model.id : '';
  const family = priceFamilyForModelId(id);
  const rates = PRICE_TABLE_USD_PER_MTOK[family];
  const inT  = Number(profile.inputTokens)  || DEFAULT_COST_PROFILE.inputTokens;
  const outT = Number(profile.outputTokens) || DEFAULT_COST_PROFILE.outputTokens;
  const usd = (inT * rates.input + outT * rates.output) / 1_000_000;
  return { usd, family, rates, profile: { inputTokens: inT, outputTokens: outT } };
}

// Estimate runs/month for a given schedule. Returns a non-negative number; for
// one-shots this is at most 1, for weekly schedules this is days × 4.345
// (the average month is 30.44 days, and we land an integer count of weeks
// × selected days). For interval, runs/month = (60×24×30.44) / intervalMinutes.
export function estimateRunsPerMonth(automation) {
  if (!automation) return 0;
  if (automation.scheduleKind === 'once') return 1;
  if (automation.scheduleKind === 'interval') {
    const m = Number(automation.intervalMinutes) || 0;
    if (m <= 0) return 0;
    return (60 * 24 * 30.44) / m;
  }
  if (automation.scheduleKind === 'weekly') {
    const days = Array.isArray(automation.daysOfWeek) ? automation.daysOfWeek.length : 0;
    return days * (30.44 / 7);
  }
  return 0;
}

export function estimateMonthlyCostUsd(automation, model) {
  const runs = estimateRunsPerMonth(automation);
  const { usd } = estimateCostPerRunUsd(model);
  return runs * usd;
}

export function formatUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '$0.00';
  if (n < 0.01) return '<$0.01';
  if (n < 1)    return `$${n.toFixed(3)}`;
  if (n < 10)   return `$${n.toFixed(2)}`;
  return `$${Math.round(n)}`;
}

// ─── pure validation ────────────────────────────────────────────────────────
//
// Returns a map of `fieldName → message` for any field that fails. The form
// renders the message under the matching control. Keep messages short; the
// labels they appear under provide most of the context.

export function validateForm(form) {
  const errors = {};
  const f = form || {};

  if (!String(f.name || '').trim()) errors.name = 'Required.';
  else if (String(f.name).length > 200) errors.name = 'Max 200 characters.';

  if (!String(f.prompt || '').trim()) errors.prompt = 'What should the agent run?';
  else if (String(f.prompt).length > 20_000) errors.prompt = 'Prompt is too long.';

  if (f.scheduleKind === 'interval') {
    const m = Number(f.intervalMinutes);
    if (!Number.isFinite(m) || m < 1) errors.intervalMinutes = 'Must be ≥ 1 minute.';
  } else if (f.scheduleKind === 'weekly') {
    if (!Array.isArray(f.daysOfWeek) || !f.daysOfWeek.length) errors.daysOfWeek = 'Pick at least one day.';
    if (!String(f.timeOfDay || '').match(/^\d{1,2}:\d{2}$/)) errors.timeOfDay = 'Set a time of day.';
  } else if (f.scheduleKind === 'once') {
    if (!String(f.runAt || '').trim()) errors.runAt = 'Pick a date and time.';
  } else {
    errors.scheduleKind = 'Choose a schedule type.';
  }

  if (f.endCondition === 'untilDate') {
    if (!String(f.endUntil || '').trim()) errors.endUntil = 'Pick a stop date.';
  } else if (f.endCondition === 'afterRuns') {
    const n = Number(f.endAfterRuns);
    if (!Number.isFinite(n) || n < 1) errors.endAfterRuns = 'Must be ≥ 1.';
  }

  return errors;
}

// ─── client-side previewNextRuns (mirrors server) ───────────────────────────
//
// Used for the live preview in the editor. We could round-trip to the server
// for every keystroke, but that's an unnecessary network request — the math
// is pure. The server-side helper remains the canonical implementation and
// the test suite verifies they agree on shared cases.

export function previewNextRuns(automation, count = 5, { now = new Date() } = {}) {
  if (!automation || count <= 0) return [];
  const out = [];
  let virtualLast = automation.lastRunAt || null;
  let virtualRunsCount = Number(automation.runsCount) || 0;

  for (let i = 0; i < count; i++) {
    const probe = { ...automation, lastRunAt: virtualLast, runsCount: virtualRunsCount };
    const next = computeNextRunAt(probe, { now: virtualLast ? new Date(virtualLast) : new Date(now) });
    if (!next) break;
    out.push(next);
    virtualLast = next;
    virtualRunsCount += 1;
  }
  return out;
}

// Mirror of server/lib/automations.js#computeNextRunAt. Kept in lockstep via
// the shared test suite; if the two ever drift, treat the server's answer as
// canonical (the scheduler runs there).
export function computeNextRunAt(automation, { now = new Date() } = {}) {
  if (!automation || automation.enabled === false) return null;
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  if (!Number.isFinite(nowMs)) return null;

  if (automation.endCondition === 'untilDate') {
    const cutoff = automation.endUntil ? new Date(automation.endUntil).getTime() : NaN;
    if (Number.isFinite(cutoff) && nowMs >= cutoff) return null;
  }
  if (automation.endCondition === 'afterRuns') {
    const cap = Number(automation.endAfterRuns) || 0;
    const ran = Number(automation.runsCount) || 0;
    if (cap > 0 && ran >= cap) return null;
  }

  if (automation.scheduleKind === 'once') {
    const target = automation.runAt ? new Date(automation.runAt).getTime() : NaN;
    if (!Number.isFinite(target)) return null;
    if (automation.lastRunAt) {
      const fired = new Date(automation.lastRunAt).getTime();
      if (Number.isFinite(fired) && fired >= target) return null;
    }
    return new Date(target).toISOString();
  }

  if (automation.scheduleKind === 'interval') {
    const intervalMs = (automation.intervalMinutes || 0) * 60_000;
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return null;

    let base;
    if (automation.lastRunAt) {
      const last = new Date(automation.lastRunAt).getTime();
      base = Number.isFinite(last) ? last + intervalMs : nowMs;
    } else {
      const start = automation.startAt ? new Date(automation.startAt).getTime()
                  : automation.createdAt ? new Date(automation.createdAt).getTime()
                  : nowMs;
      base = Number.isFinite(start) ? start : nowMs;
    }

    if (base < nowMs) {
      const ahead = nowMs - base;
      const skips = Math.ceil(ahead / intervalMs);
      base = base + skips * intervalMs;
    }
    return applyUntilCap(automation, base);
  }

  if (automation.scheduleKind === 'weekly') {
    if (!Array.isArray(automation.daysOfWeek) || !automation.daysOfWeek.length) return null;
    if (!automation.timeOfDay) return null;
    const [hStr, mStr] = automation.timeOfDay.split(':');
    const h = Number(hStr), m = Number(mStr);
    const probeStart = Math.max(nowMs, automation.lastRunAt ? new Date(automation.lastRunAt).getTime() + 1 : 0);
    const start = new Date(probeStart);
    for (let i = 0; i < 14; i++) {
      const candidate = new Date(start);
      candidate.setDate(start.getDate() + i);
      candidate.setHours(h, m, 0, 0);
      if (!automation.daysOfWeek.includes(candidate.getDay())) continue;
      if (candidate.getTime() <= probeStart) continue;
      return applyUntilCap(automation, candidate.getTime());
    }
    return null;
  }
  return null;
}

function applyUntilCap(automation, candidateMs) {
  if (automation.endCondition !== 'untilDate') return new Date(candidateMs).toISOString();
  const cutoff = automation.endUntil ? new Date(automation.endUntil).getTime() : NaN;
  if (!Number.isFinite(cutoff)) return new Date(candidateMs).toISOString();
  return candidateMs <= cutoff ? new Date(candidateMs).toISOString() : null;
}
