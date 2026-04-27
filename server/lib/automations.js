// Automations — scheduled prompts that run unattended.
//
// Three schedule kinds are supported:
//
//   • interval — run every N minutes, rolling forward from `startAt` (or
//                createdAt) past `now` so a long-dormant automation doesn't
//                stampede when the app comes back online.
//   • weekly   — run on selected weekdays at a fixed time-of-day. Days are
//                stored as numbers (0=Sun..6=Sat) and the time is "HH:MM"
//                interpreted in the local timezone of the host.
//   • once     — fire exactly once at `runAt`. nextRunAt is `runAt` until the
//                run completes; afterwards it is null and the automation
//                self-disables.
//
// End conditions cap recurring automations:
//
//   • never      — runs forever (default for interval/weekly).
//   • untilDate  — stop firing once `endUntil` has passed.
//   • afterRuns  — stop firing once `runsCount` reaches `endAfterRuns`.
//
// Persistence lives on the catalog (one entry under `automations`). The
// scheduler in pi-driver loops these and fires due rows.
//
// Pure helpers (no I/O, no driver references) so the test suite can verify
// scheduling math without spinning up a session.
import { randomUUID } from 'node:crypto';

export const AUTOMATION_HISTORY_LIMIT = 20;

const SCHEDULE_KINDS = new Set(['interval', 'weekly', 'once']);
const END_CONDITIONS = new Set(['never', 'untilDate', 'afterRuns']);
const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 60 * 24 * 365; // one year, plenty of headroom
const MAX_PROJECTION_FIRES = 1000; // hard cap so sub-minute intervals can't run wild

function toIsoOrNull(value) {
  if (value == null) return null;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  const s = String(value).trim();
  if (!s) return null;
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function clampInterval(value) {
  const n = toFiniteNumberOrNull(value);
  if (n === null) return null;
  const i = Math.round(n);
  if (i < MIN_INTERVAL_MINUTES) return MIN_INTERVAL_MINUTES;
  if (i > MAX_INTERVAL_MINUTES) return MAX_INTERVAL_MINUTES;
  return i;
}

function normalizeDaysOfWeek(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const v of raw) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 6) continue;
    if (seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out.sort((a, b) => a - b);
}

function normalizeTimeOfDay(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return '';
  // Lenient regex: HTML <input type="time"> emits "HH:MM", but human-typed
  // values like "7:5" or "9:0" should still parse — we pad to two digits
  // before storing, so consumers always see canonical "HH:MM".
  const m = s.match(/^(\d{1,2}):(\d{1,2})$/);
  if (!m) return '';
  const h = Math.max(0, Math.min(23, Number(m[1])));
  const mm = Math.max(0, Math.min(59, Number(m[2])));
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

// Validate + normalize a single automation. Throws on hard validation
// failures (no prompt, missing schedule fields). Returns a fully-shaped
// object ready to persist.
//
// `now` is injectable so tests can pin nextRunAt without freezing Date.
export function normalizeAutomation(input, { now = new Date() } = {}) {
  if (!input || typeof input !== 'object') {
    throw new Error('Automation payload is required.');
  }

  const id = String(input.id || '').trim() || randomUUID();
  const name = String(input.name || '').trim();
  if (!name) throw new Error('Automation name is required.');
  if (name.length > 200) throw new Error('Automation name is too long (max 200 chars).');

  const prompt = String(input.prompt || '').trim();
  if (!prompt) throw new Error('Automation prompt is required.');
  if (prompt.length > 20_000) throw new Error('Automation prompt is too long (max 20,000 chars).');

  const scheduleKind = String(input.scheduleKind || '').trim();
  if (!SCHEDULE_KINDS.has(scheduleKind)) {
    throw new Error('Schedule kind must be "interval", "weekly", or "once".');
  }

  let intervalMinutes = null;
  let runAt = null;
  let daysOfWeek = [];
  let timeOfDay = '';
  let startAt = toIsoOrNull(input.startAt);

  if (scheduleKind === 'interval') {
    intervalMinutes = clampInterval(input.intervalMinutes);
    if (intervalMinutes === null) {
      throw new Error('Interval automations need intervalMinutes ≥ 1.');
    }
  } else if (scheduleKind === 'weekly') {
    daysOfWeek = normalizeDaysOfWeek(input.daysOfWeek);
    timeOfDay = normalizeTimeOfDay(input.timeOfDay);
    if (!daysOfWeek.length) throw new Error('Weekly automations need at least one day-of-week.');
    if (!timeOfDay) throw new Error('Weekly automations need a time-of-day in HH:MM format.');
  } else {
    runAt = toIsoOrNull(input.runAt);
    if (!runAt) {
      throw new Error('One-shot automations need a valid runAt timestamp.');
    }
  }

  const endCondition = END_CONDITIONS.has(input.endCondition) ? input.endCondition : 'never';
  let endUntil = null;
  let endAfterRuns = null;
  if (endCondition === 'untilDate') {
    endUntil = toIsoOrNull(input.endUntil);
    if (!endUntil) throw new Error('"Until date" needs a valid endUntil timestamp.');
  } else if (endCondition === 'afterRuns') {
    const n = toFiniteNumberOrNull(input.endAfterRuns);
    if (n === null || n < 1) throw new Error('"After N runs" needs a positive integer endAfterRuns.');
    endAfterRuns = Math.round(n);
  }

  const agentProfileId = (input.agentProfileId && String(input.agentProfileId).trim()) || 'default';
  const workspaceId = input.workspaceId ? String(input.workspaceId).trim() : null;

  let model = null;
  if (input.model && typeof input.model === 'object') {
    const provider = String(input.model.provider || '').trim();
    const modelId  = String(input.model.id || '').trim();
    if (provider && modelId) model = { provider, id: modelId };
  }

  const enabled = input.enabled !== false;
  const createdAt = toIsoOrNull(input.createdAt) || new Date(now).toISOString();
  const updatedAt = new Date(now).toISOString();

  const history = Array.isArray(input.history)
    ? input.history
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry) => ({
          at: toIsoOrNull(entry.at) || new Date(now).toISOString(),
          status: entry.status === 'error' ? 'error' : entry.status === 'ok' ? 'ok' : 'ok',
          sessionId: entry.sessionId ? String(entry.sessionId) : null,
          error: entry.error ? String(entry.error).slice(0, 1000) : null
        }))
        .slice(-AUTOMATION_HISTORY_LIMIT)
    : [];

  const lastRunAt = toIsoOrNull(input.lastRunAt);
  const lastRunStatus = input.lastRunStatus === 'error' ? 'error' :
                        input.lastRunStatus === 'ok'    ? 'ok'    : null;
  const lastRunSessionId = input.lastRunSessionId ? String(input.lastRunSessionId) : null;
  const lastRunError = input.lastRunError ? String(input.lastRunError).slice(0, 1000) : null;
  const runsCount = Math.max(0, Math.round(toFiniteNumberOrNull(input.runsCount) ?? 0));

  const automation = {
    id,
    name,
    prompt,
    workspaceId,
    agentProfileId,
    model,
    scheduleKind,
    intervalMinutes,
    runAt,
    daysOfWeek,
    timeOfDay,
    startAt,
    endCondition,
    endUntil,
    endAfterRuns,
    runsCount,
    enabled,
    createdAt,
    updatedAt,
    lastRunAt,
    lastRunStatus,
    lastRunSessionId,
    lastRunError,
    history,
    nextRunAt: null
  };

  automation.nextRunAt = computeNextRunAt(automation, { now });
  return automation;
}

// Compute the next run time. Pure — depends only on the schedule + lastRunAt.
//
//   • disabled              → null
//   • once: not-yet-fired   → runAt
//   • once: already-fired   → null
//   • interval (no last)    → max(startAt or createdAt, now)
//   • interval (with last)  → lastRunAt + intervalMinutes, rolled forward
//   • weekly                → next configured weekday-at-time strictly after lastRunAt (or now)
//
// End conditions short-circuit nextRunAt to null:
//   • untilDate  — once nowMs > endUntil
//   • afterRuns  — once runsCount >= endAfterRuns
//
// Rolling forward (rather than returning a date in the past) means a long-
// dormant automation doesn't stampede with a backlog of catch-up runs the
// moment the app comes back online.
export function computeNextRunAt(automation, { now = new Date() } = {}) {
  if (!automation || automation.enabled === false) return null;
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  if (!Number.isFinite(nowMs)) return null;

  // End conditions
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
    const candidate = applyUntilCap(automation, base);
    return candidate ? new Date(candidate).toISOString() : null;
  }

  if (automation.scheduleKind === 'weekly') {
    const candidate = nextWeeklyFireAfter(automation, Math.max(nowMs, automation.lastRunAt ? new Date(automation.lastRunAt).getTime() + 1 : 0));
    if (!candidate) return null;
    const capped = applyUntilCap(automation, candidate);
    return capped ? new Date(capped).toISOString() : null;
  }

  return null;
}

// Walk forward day-by-day until we hit a configured weekday whose time-of-day
// is strictly after `afterMs`. Bounded to 14 days so a malformed schedule
// can't loop forever; in practice we always find a match within 7 days.
function nextWeeklyFireAfter(automation, afterMs) {
  if (!Array.isArray(automation.daysOfWeek) || !automation.daysOfWeek.length) return null;
  if (!automation.timeOfDay) return null;
  const [hStr, mStr] = automation.timeOfDay.split(':');
  const h = Number(hStr), m = Number(mStr);
  const start = new Date(afterMs);
  for (let i = 0; i < 14; i++) {
    const candidate = new Date(start);
    candidate.setDate(start.getDate() + i);
    candidate.setHours(h, m, 0, 0);
    if (!automation.daysOfWeek.includes(candidate.getDay())) continue;
    if (candidate.getTime() <= afterMs) continue;
    return candidate.getTime();
  }
  return null;
}

function applyUntilCap(automation, candidateMs) {
  if (automation.endCondition !== 'untilDate') return candidateMs;
  const cutoff = automation.endUntil ? new Date(automation.endUntil).getTime() : NaN;
  if (!Number.isFinite(cutoff)) return candidateMs;
  return candidateMs <= cutoff ? candidateMs : null;
}

// Project the next `count` fires after `now`. Used by the renderer's
// "Next 5 runs" preview block. Pure; mirrors the scheduler's logic without
// mutating the automation.
export function previewNextRuns(automation, count = 5, { now = new Date() } = {}) {
  if (!automation || count <= 0) return [];
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  if (!Number.isFinite(nowMs)) return [];

  const out = [];
  // Synthesize a virtual `lastRunAt` that walks forward as we project, so
  // the same logic that computes "the next" run can compute "the one after that".
  let virtualLast = automation.lastRunAt || null;
  let virtualRunsCount = Number(automation.runsCount) || 0;

  for (let i = 0; i < count; i++) {
    const probe = {
      ...automation,
      lastRunAt: virtualLast,
      runsCount: virtualRunsCount
    };
    const next = computeNextRunAt(probe, { now: virtualLast ? new Date(virtualLast) : new Date(nowMs) });
    if (!next) break;
    const t = new Date(next).getTime();
    if (!Number.isFinite(t)) break;
    out.push(next);
    virtualLast = next;
    virtualRunsCount += 1;
    if (out.length >= MAX_PROJECTION_FIRES) break;
  }
  return out;
}

// Pick automations that should fire now (nextRunAt <= now and enabled).
// Sorted oldest-first so the executor handles the most overdue first.
export function pickDueAutomations(list, { now = new Date() } = {}) {
  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  if (!Array.isArray(list) || !Number.isFinite(nowMs)) return [];
  return list
    .filter((a) => a && a.enabled !== false && a.nextRunAt)
    .filter((a) => {
      const t = new Date(a.nextRunAt).getTime();
      return Number.isFinite(t) && t <= nowMs;
    })
    .sort((a, b) => new Date(a.nextRunAt) - new Date(b.nextRunAt));
}

// Apply the result of a run to an automation: bump lastRun*, append history,
// recompute nextRunAt, and disable one-shots after they've fired. Also bumps
// runsCount and disables the automation if endAfterRuns has been reached.
export function applyRunResult(automation, result, { now = new Date() } = {}) {
  if (!automation) return automation;
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
  const status = result?.status === 'error' ? 'error' : 'ok';
  const sessionId = result?.sessionId ? String(result.sessionId) : null;
  const error = result?.error ? String(result.error).slice(0, 1000) : null;

  const entry = { at: nowIso, status, sessionId, error };
  const history = Array.isArray(automation.history)
    ? automation.history.concat([entry]).slice(-AUTOMATION_HISTORY_LIMIT)
    : [entry];

  const nextRunsCount = (Number(automation.runsCount) || 0) + 1;
  const next = {
    ...automation,
    history,
    runsCount: nextRunsCount,
    lastRunAt: nowIso,
    lastRunStatus: status,
    lastRunSessionId: sessionId,
    lastRunError: error,
    updatedAt: nowIso
  };

  // One-shot automations always disable themselves after firing.
  if (next.scheduleKind === 'once') {
    next.enabled = false;
    next.nextRunAt = null;
    return next;
  }

  // afterRuns end-condition: once we've hit the cap, disable.
  if (next.endCondition === 'afterRuns') {
    const cap = Number(next.endAfterRuns) || 0;
    if (cap > 0 && nextRunsCount >= cap) {
      next.enabled = false;
      next.nextRunAt = null;
      return next;
    }
  }

  next.nextRunAt = computeNextRunAt(next, { now });
  // untilDate cap can also leave nextRunAt null. Disable so the row sorts
  // accurately and won't be re-considered by the picker.
  if (!next.nextRunAt && next.endCondition !== 'never') {
    next.enabled = false;
  }
  return next;
}

// Public-facing snapshot — strips nothing for now (future-proof spot if we
// ever need to hide internal fields from the renderer).
export function snapshotAutomation(automation) {
  if (!automation) return null;
  return { ...automation, history: Array.isArray(automation.history) ? automation.history.slice() : [] };
}
