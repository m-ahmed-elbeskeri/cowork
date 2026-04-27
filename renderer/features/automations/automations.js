// Schedules feature — runs a fixed prompt on a schedule (interval, weekly,
// or once) against a chosen workspace + agent profile + model.
//
// Architecture mirrors features/ppt-editor:
//   • A chat-area panel (`#schedulesPanel`) takes over the conversation
//     stage. The chrome (sidebar, header) stays put; chat affordances are
//     suppressed while open.
//   • The editor lives in a slide-in sheet on the right of the panel,
//     opened by + New, row click, or the calendar pill click. List +
//     calendar get full width when the sheet is closed.
//   • All persistence + scheduling math runs server-side. The client uses
//     pure helpers in automations-helpers.js for display + previews.
//
// Naming note: code path remains `automations` (file/state names) for
// continuity with the existing tests + IPC. The user-facing surface is
// "Schedules" — there's exactly one place where "Automation" still appears
// (the auto-titled session prefix), which is intentional so a re-entered
// automation is still findable by search.

import { state, render } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { escapeHtml, formatRelativeTime } from '../../lib/format.js';
import { findModel, availableModels } from '../../services/models.js';
import { openSession } from '../session/session.js';
import {
  formatScheduleSummary,
  formatDateTime,
  formatRelativeFuture,
  formatEndCondition,
  formatTimeOfDay,
  formatDaysShort,
  monthGrid,
  projectFiresOntoGrid,
  dayKey,
  pillColorsForId,
  estimateCostPerRunUsd,
  estimateRunsPerMonth,
  formatUsd,
  validateForm,
  previewNextRuns,
  localDateTimeInputToIso,
  isoToLocalDateTimeInput,
  localDateInputToIso,
  isoToLocalDateInput,
  applyStageTransition,
  DAY_OPTIONS,
  DAY_PRESETS
} from './automations-helpers.js';

const INTERVAL_PRESETS = [
  { value: 5,            label: 'Every 5 minutes' },
  { value: 15,           label: 'Every 15 minutes' },
  { value: 30,           label: 'Every 30 minutes' },
  { value: 60,           label: 'Every hour' },
  { value: 60 * 4,       label: 'Every 4 hours' },
  { value: 60 * 12,      label: 'Every 12 hours' },
  { value: 60 * 24,      label: 'Every day' },
  { value: 60 * 24 * 7,  label: 'Every week' }
];

// Same suppression set the ppt-editor uses, plus the chat header so the
// panel reads as a destination, not a peer of the conversation.
const SUPPRESSED_WHEN_OPEN = [
  'messagesContainer',
  'welcomeView',
  'pinnedZone',
  'pendingApprovalPanel',
  'pendingUserInputPanel',
  'contextWarning',
  'liveToolBar',
  'suggestionsRow',
  'composerQueue',
  'slashCommandHint',
  'composerForm'
];

let panel = null;
let mount = null;
let unbindKeys = null;
let nowTickerTimer = null;
const previouslyHidden = new Map();

function ensurePanel() {
  if (panel) return panel;
  panel = dom.schedulesPanel || document.getElementById('schedulesPanel');
  mount = dom.schedulesMount || document.getElementById('schedulesMount');
  return panel || null;
}

function setStageMode(active) {
  // The bookkeeping (decide / track / restore) lives in the pure helper
  // applyStageTransition so the same logic — and its re-entrancy invariants
  // — can be shared with the doc and ppt editors. See the comment block on
  // planStageTransition in automations-helpers.js for what those invariants
  // are. The crux: openAutomationsOverlay() calls setStageMode(true) once
  // eagerly, then the ensuing render() pipeline calls renderAutomations
  // Overlay() which calls setStageMode(true) again. The helper only captures
  // the prior `hidden` state on the FIRST add, so the snapshot reflects the
  // user's *real* prior state — not the freshly-imposed hidden:true. On
  // close, that snapshot drives the right restore action; otherwise the
  // composer would collapse to its 18 px padding-only height.
  applyStageTransition({
    active,
    tracker: previouslyHidden,
    ids: SUPPRESSED_WHEN_OPEN,
    resolve: (id) => dom[id] || document.getElementById(id)
  });
  document.body.classList.toggle('schedules-active', active);
}

// ─── state slot ─────────────────────────────────────────────────────────────

function ensureAutomationsState() {
  if (!state.automations) {
    state.automations = {
      open: false,
      view: 'list',                   // 'list' | 'calendar'
      list: [],
      loading: false,
      error: null,
      filter: '',                     // search/filter string
      // Multi-select status filters. Each entry is one of
      // 'enabled' | 'paused' | 'error'. Empty array = show all.
      // Enabled and Paused are mutually-exclusive in the click handler
      // (they contradict); Errors stacks freely with either.
      statusFilters: [],
      editor: {
        open: false,
        mode: 'create',               // 'create' | 'edit'
        editingId: null,
        busy: false,
        errors: {},
        form: makeBlankForm()
      },
      calendarAnchor: new Date().toISOString()
    };
  }
  // Migrate any state shape from before the segmented tabs → multi-select
  // chips refactor. The field used to be `statusFilter: 'all'|...` and
  // could persist into the in-memory state across hot reloads.
  if (!Array.isArray(state.automations.statusFilters)) {
    const legacy = state.automations.statusFilter;
    state.automations.statusFilters = (legacy && legacy !== 'all') ? [legacy] : [];
    delete state.automations.statusFilter;
  }
  return state.automations;
}

function makeBlankForm() {
  return {
    id: '',
    name: '',
    prompt: '',
    workspaceId: '',
    agentProfileId: 'default',
    modelKey: '',
    scheduleKind: 'interval',
    intervalMinutes: 60,
    daysOfWeek: [1, 2, 3, 4, 5],     // weekdays default for the weekly kind
    timeOfDay: '09:00',
    runAt: '',                        // datetime-local string
    endCondition: 'never',
    endUntil: '',                     // date input string
    endAfterRuns: 10
  };
}

function ensureFormDefaults(form) {
  if (!form.workspaceId) {
    const first = (state.workspaces || []).find((w) => w.id !== state.standaloneWorkspaceId)
      || (state.workspaces || [])[0];
    if (first) form.workspaceId = first.id;
  }
  if (!form.agentProfileId) form.agentProfileId = 'default';
  if (!form.modelKey) {
    const preferred = state.preferredModelKey;
    if (preferred) form.modelKey = preferred;
    else {
      const m = availableModels()[0];
      if (m) form.modelKey = `${m.provider}/${m.id}`;
    }
  }
  if (form.scheduleKind === 'once' && !form.runAt) {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    form.runAt = isoToLocalDateTimeInput(d.toISOString());
  }
}

function modelFromKey(key) {
  if (!key) return null;
  const [provider, ...rest] = String(key).split('/');
  const id = rest.join('/');
  if (!provider || !id) return null;
  return { provider, id };
}

// ─── lifecycle ──────────────────────────────────────────────────────────────

export async function openAutomationsOverlay() {
  const s = ensureAutomationsState();
  if (!ensurePanel()) return;
  s.open = true;
  s.error = null;
  s.editor.open = false;
  panel.classList.remove('hidden');
  setStageMode(true);
  bindKeyboard();
  startNowTicker();
  render();
  await refreshAutomations();
}

export function closeAutomationsOverlay() {
  const s = ensureAutomationsState();
  s.open = false;
  s.editor.open = false;
  if (panel) panel.classList.add('hidden');
  setStageMode(false);
  unbindKeyboard();
  stopNowTicker();
  render();
}

function startNowTicker() {
  stopNowTicker();
  // Refresh every 30 s so "in 12m" / "due now" stays honest without thrashing.
  nowTickerTimer = setInterval(() => {
    const s = ensureAutomationsState();
    if (s.open) render();
  }, 30_000);
}
function stopNowTicker() {
  if (nowTickerTimer) clearInterval(nowTickerTimer);
  nowTickerTimer = null;
}

export function setAutomationsView(view) {
  const s = ensureAutomationsState();
  s.view = view === 'calendar' ? 'calendar' : 'list';
  render();
}

export async function refreshAutomations() {
  const s = ensureAutomationsState();
  s.loading = true;
  s.error = null;
  render();
  try {
    const result = await pi.listAutomations();
    s.list = Array.isArray(result?.automations) ? result.automations : [];
  } catch (err) {
    s.error = err?.message || 'Failed to load schedules.';
  } finally {
    s.loading = false;
    render();
  }
}

// ─── editor sheet ───────────────────────────────────────────────────────────

export function openCreateEditor() {
  const s = ensureAutomationsState();
  s.editor.open = true;
  s.editor.mode = 'create';
  s.editor.editingId = null;
  s.editor.busy = false;
  s.editor.errors = {};
  s.editor.form = makeBlankForm();
  ensureFormDefaults(s.editor.form);
  render();
  queueMicrotask(() => focusFirstEditorInput());
}

export function openEditEditor(id) {
  const s = ensureAutomationsState();
  const found = s.list.find((a) => a.id === id);
  if (!found) return;
  s.editor.open = true;
  s.editor.mode = 'edit';
  s.editor.editingId = id;
  s.editor.busy = false;
  s.editor.errors = {};
  s.editor.form = formFromAutomation(found);
  ensureFormDefaults(s.editor.form);
  render();
  queueMicrotask(() => focusFirstEditorInput());
}

export function openDuplicateEditor(id) {
  const s = ensureAutomationsState();
  const found = s.list.find((a) => a.id === id);
  if (!found) return;
  s.editor.open = true;
  s.editor.mode = 'create';
  s.editor.editingId = null;
  s.editor.busy = false;
  s.editor.errors = {};
  const f = formFromAutomation(found);
  f.id = '';
  f.name = `${found.name || 'Schedule'} (copy)`;
  s.editor.form = f;
  ensureFormDefaults(s.editor.form);
  render();
  queueMicrotask(() => {
    const nameInput = document.getElementById('automationNameInput');
    nameInput?.focus();
    nameInput?.select();
  });
}

export function closeEditor() {
  const s = ensureAutomationsState();
  s.editor.open = false;
  s.editor.editingId = null;
  s.editor.errors = {};
  s.editor.form = makeBlankForm();
  render();
}

function focusFirstEditorInput() {
  const inp = document.getElementById('automationNameInput');
  inp?.focus();
  if (inp && !inp.value) return;
  inp?.select();
}

function formFromAutomation(found) {
  return {
    id: found.id || '',
    name: found.name || '',
    prompt: found.prompt || '',
    workspaceId: found.workspaceId || '',
    agentProfileId: found.agentProfileId || 'default',
    modelKey: found.model ? `${found.model.provider}/${found.model.id}` : '',
    scheduleKind: found.scheduleKind || 'interval',
    intervalMinutes: Number(found.intervalMinutes) || 60,
    daysOfWeek: Array.isArray(found.daysOfWeek) ? found.daysOfWeek.slice() : [1, 2, 3, 4, 5],
    timeOfDay: found.timeOfDay || '09:00',
    runAt: found.runAt ? isoToLocalDateTimeInput(found.runAt) : '',
    endCondition: found.endCondition || 'never',
    endUntil: found.endUntil ? isoToLocalDateInput(found.endUntil) : '',
    endAfterRuns: Number(found.endAfterRuns) || 10
  };
}

function buildPayloadFromForm(f) {
  const payload = {
    name: f.name.trim(),
    prompt: f.prompt.trim(),
    workspaceId: f.workspaceId || null,
    agentProfileId: f.agentProfileId || 'default',
    model: modelFromKey(f.modelKey),
    scheduleKind: f.scheduleKind,
    intervalMinutes: f.scheduleKind === 'interval' ? Math.round(Number(f.intervalMinutes) || 0) : null,
    daysOfWeek: f.scheduleKind === 'weekly' ? (f.daysOfWeek || []).slice() : [],
    timeOfDay: f.scheduleKind === 'weekly' ? f.timeOfDay : '',
    runAt: f.scheduleKind === 'once' ? localDateTimeInputToIso(f.runAt) : null,
    endCondition: f.endCondition || 'never',
    endUntil: f.endCondition === 'untilDate' ? localDateInputToIso(f.endUntil) : null,
    endAfterRuns: f.endCondition === 'afterRuns' ? Math.round(Number(f.endAfterRuns) || 0) : null,
    enabled: true
  };
  if (f.id) payload.id = f.id;
  return payload;
}

export async function handleAutomationFormSubmit(event) {
  event?.preventDefault?.();
  const s = ensureAutomationsState();
  if (s.editor.busy) return;
  pullEditorFormFromDom();
  const f = s.editor.form;

  const errors = validateForm(f);
  s.editor.errors = errors;
  if (Object.keys(errors).length) {
    render();
    queueMicrotask(() => {
      // Focus the first invalid control so the user lands on the fix.
      const firstKey = Object.keys(errors)[0];
      const target = document.querySelector(`[data-field="${firstKey}"] :is(input, textarea, select, button)`);
      target?.focus();
    });
    return;
  }

  s.editor.busy = true;
  render();
  try {
    const saved = await pi.saveAutomation(buildPayloadFromForm(f));
    await refreshAutomations();
    // Keep the editor open in 'edit' mode so the user can immediately
    // tweak the saved row, but reflect the assigned id + cleared dirty
    // state. Mirrors the agent-profiles overlay's affordance.
    s.editor.mode = 'edit';
    s.editor.editingId = saved.id;
    s.editor.form = formFromAutomation(saved);
    ensureFormDefaults(s.editor.form);
    s.editor.errors = {};
    showToast(f.id ? 'Schedule updated.' : 'Schedule created.');
  } catch (err) {
    s.editor.errors = { _form: err?.message || 'Could not save the schedule.' };
    showToast(err.message || 'Could not save the schedule.', 'error');
  } finally {
    s.editor.busy = false;
    render();
  }
}

export async function deleteAutomation(id) {
  const s = ensureAutomationsState();
  if (s.editor.busy) return;
  const found = s.list.find((a) => a.id === id);
  const label = found?.name ? `"${found.name}"` : 'this schedule';
  if (!confirm(`Delete ${label}? This cannot be undone.`)) return;
  s.editor.busy = true;
  render();
  try {
    await pi.deleteAutomation(id);
    if (s.editor.editingId === id) closeEditor();
    await refreshAutomations();
    showToast('Schedule deleted.');
  } catch (err) {
    showToast(err.message || 'Could not delete the schedule.', 'error');
  } finally {
    s.editor.busy = false;
    render();
  }
}

export async function toggleAutomationEnabled(id) {
  const s = ensureAutomationsState();
  const current = s.list.find((a) => a.id === id);
  if (!current) return;
  try {
    await pi.toggleAutomationEnabled(id, !current.enabled);
    await refreshAutomations();
  } catch (err) {
    showToast(err.message || 'Could not toggle schedule.', 'error');
  }
}

// Run-now fires the automation, then closes the panel and opens the resulting
// session so the user lands on the running agent. If we can't get a session
// id back (very rare — only if the agent failed to start), fall back to a
// toast and stay on the panel.
export async function runAutomationNow(id) {
  try {
    const result = await pi.runAutomationNow(id);
    const sessionId = result?.lastRunSessionId;
    await refreshAutomations();
    if (sessionId) {
      closeAutomationsOverlay();
      await openSession(sessionId);
    } else {
      showToast('Schedule fired — no session id was returned.', 'error');
    }
  } catch (err) {
    showToast(err.message || 'Could not run schedule now.', 'error');
  }
}

// Click the "Last run · Error" badge → open the session that errored so the
// user can read the actual stderr/agent output.
export async function openLastRunSession(id) {
  const s = ensureAutomationsState();
  const found = s.list.find((a) => a.id === id);
  if (!found?.lastRunSessionId) return;
  closeAutomationsOverlay();
  await openSession(found.lastRunSessionId);
}

// ─── form-DOM round-trip ────────────────────────────────────────────────────

function pullEditorFormFromDom() {
  const s = ensureAutomationsState();
  const f = s.editor.form;
  const get = (id) => document.getElementById(id);

  if (get('automationNameInput'))     f.name = get('automationNameInput').value;
  if (get('automationPromptInput'))   f.prompt = get('automationPromptInput').value;
  if (get('automationWorkspaceSelect')) f.workspaceId = get('automationWorkspaceSelect').value;
  if (get('automationProfileSelect')) f.agentProfileId = get('automationProfileSelect').value;
  if (get('automationModelSelect'))   f.modelKey = get('automationModelSelect').value;

  const kindRadio = document.querySelector('input[name="automationKind"]:checked');
  if (kindRadio) f.scheduleKind = kindRadio.value;

  if (get('automationIntervalInput')) {
    const v = Number(get('automationIntervalInput').value);
    if (Number.isFinite(v)) f.intervalMinutes = Math.max(1, Math.round(v));
  }
  if (get('automationTimeOfDayInput')) f.timeOfDay = get('automationTimeOfDayInput').value || '';
  if (get('automationRunAtInput'))     f.runAt = get('automationRunAtInput').value || '';

  // Day-of-week chips
  const dayChips = document.querySelectorAll('[data-day-chip][aria-pressed]');
  if (dayChips.length) {
    const picked = [];
    for (const chip of dayChips) {
      if (chip.getAttribute('aria-pressed') === 'true') picked.push(Number(chip.dataset.dayChip));
    }
    f.daysOfWeek = picked.sort((a, b) => a - b);
  }

  const endRadio = document.querySelector('input[name="automationEnd"]:checked');
  if (endRadio) f.endCondition = endRadio.value;
  if (get('automationEndUntilInput'))   f.endUntil = get('automationEndUntilInput').value || '';
  if (get('automationEndAfterInput'))   f.endAfterRuns = Math.max(1, Math.round(Number(get('automationEndAfterInput').value) || 0));
}

// ─── render ─────────────────────────────────────────────────────────────────

export function renderAutomationsOverlay() {
  if (!ensurePanel()) return;
  const s = ensureAutomationsState();
  if (!s.open) {
    panel.classList.add('hidden');
    setStageMode(false);
    return;
  }
  panel.classList.remove('hidden');
  setStageMode(true);

  // Capture which input had focus and where its caret was, so we can restore
  // both after `innerHTML = …` blows the DOM away. Without this, every state
  // update (filter typing, day-chip toggle, schedule-kind switch, …) would
  // yank the caret out of whichever input the user was working in.
  const focused = document.activeElement;
  const captureFocus = focused && mount && mount.contains(focused) && focused.id
    ? {
        id: focused.id,
        selStart: typeof focused.selectionStart === 'number' ? focused.selectionStart : null,
        selEnd:   typeof focused.selectionEnd   === 'number' ? focused.selectionEnd   : null
      }
    : null;

  mount.innerHTML = renderShell(s);
  bindShell();

  if (captureFocus) {
    const el = document.getElementById(captureFocus.id);
    if (el && typeof el.focus === 'function') {
      el.focus({ preventScroll: true });
      if (captureFocus.selStart !== null && typeof el.setSelectionRange === 'function') {
        try {
          el.setSelectionRange(captureFocus.selStart, captureFocus.selEnd ?? captureFocus.selStart);
        } catch { /* selection not supported on this input type */ }
      }
    }
  }
}

function renderShell(s) {
  const filtered = applyFilters(s.list, s);
  const headerCount = s.list.length
    ? `<span class="schedules-count">${filtered.length}/${s.list.length}</span>`
    : '';
  const errBanner = s.error
    ? `<div class="schedules-error">${escapeHtml(s.error)}</div>`
    : '';

  return `
    <div class="schedules-shell${s.editor.open ? ' editor-open' : ''}">
      <header class="schedules-topbar" role="toolbar" aria-label="Schedules">
        <div class="schedules-topbar-left">
          <h1 class="schedules-title">Schedules</h1>
          ${headerCount}
        </div>
        <div class="schedules-topbar-center">
          ${renderViewSwitcher(s)}
        </div>
        <div class="schedules-topbar-right">
          ${renderFilterBar(s)}
          <button type="button" class="schedules-btn schedules-btn-primary" data-action="new" title="New schedule (⌘N)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19"/>
              <line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            <span>New</span>
          </button>
          <button type="button" class="schedules-icon-btn" data-action="close" title="Close (Esc)" aria-label="Close">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      </header>
      ${renderAgendaStrip(s)}
      ${errBanner}
      <div class="schedules-body">
        <div class="schedules-main">
          ${s.view === 'calendar' ? renderCalendar(s, filtered) : renderList(s, filtered)}
        </div>
        ${s.editor.open ? renderEditorSheet(s) : ''}
      </div>
    </div>`;
}

function applyFilters(list, s) {
  let out = Array.isArray(list) ? list.slice() : [];
  const q = String(s.filter || '').trim().toLowerCase();
  if (q) {
    out = out.filter((a) => {
      return (a.name || '').toLowerCase().includes(q)
          || (a.prompt || '').toLowerCase().includes(q)
          || formatScheduleSummary(a).toLowerCase().includes(q);
    });
  }
  // AND across selected filters. The click handler enforces enabled⊕paused
  // mutual exclusion, so we'll never AND a contradiction here in practice;
  // if someone wires the state up by hand the result is just an empty list.
  const filters = Array.isArray(s.statusFilters) ? s.statusFilters : [];
  if (filters.includes('enabled')) out = out.filter((a) => a.enabled);
  if (filters.includes('paused'))  out = out.filter((a) => !a.enabled);
  if (filters.includes('error'))   out = out.filter((a) => a.lastRunStatus === 'error');
  return out;
}

function renderViewSwitcher(s) {
  return `
    <div class="schedules-view-switch" role="tablist" aria-label="View">
      <button type="button" class="schedules-view-tab${s.view === 'list' ? ' active' : ''}"
              data-action="view" data-view="list" role="tab" aria-selected="${s.view === 'list'}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/>
          <line x1="8" y1="18" x2="21" y2="18"/>
          <line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/>
          <line x1="3" y1="18" x2="3.01" y2="18"/>
        </svg>
        List
      </button>
      <button type="button" class="schedules-view-tab${s.view === 'calendar' ? ' active' : ''}"
              data-action="view" data-view="calendar" role="tab" aria-selected="${s.view === 'calendar'}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <rect x="3" y="4" width="18" height="18" rx="2"/>
          <line x1="16" y1="2" x2="16" y2="6"/>
          <line x1="8" y1="2" x2="8" y2="6"/>
          <line x1="3" y1="10" x2="21" y2="10"/>
        </svg>
        Calendar
      </button>
    </div>`;
}

function renderFilterBar(s) {
  // Loose multi-select chips. No "All" — empty selection means show all,
  // and we surface a Clear affordance whenever at least one chip is on.
  // Enabled/Paused are mutually-exclusive in the click handler; Errors
  // stacks freely with either.
  const filterOptions = [
    { id: 'enabled', label: 'Enabled' },
    { id: 'paused',  label: 'Paused'  },
    { id: 'error',   label: 'Errors'  }
  ];
  const filters = Array.isArray(s.statusFilters) ? s.statusFilters : [];
  const checkSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  return `
    <input type="search" class="schedules-search" id="schedulesSearch" value="${escapeHtml(s.filter)}"
           placeholder="Search…" autocomplete="off">
    <div class="schedules-status-filter" role="group" aria-label="Status filters">
      ${filterOptions.map((opt) => {
        const active = filters.includes(opt.id);
        return `<button type="button" class="schedules-chip${active ? ' active' : ''}"
                data-action="status-filter" data-filter="${opt.id}"
                aria-pressed="${active}">
          <span class="schedules-chip-check">${checkSvg}</span>${escapeHtml(opt.label)}
        </button>`;
      }).join('')}
      ${filters.length ? '<button type="button" class="schedules-clear-filters" data-action="clear-status-filters" title="Clear status filters">Clear</button>' : ''}
    </div>`;
}

// Today's agenda — answers the headline question "what's running today?"
// without making the user open the calendar. Hidden when the list is empty.
function renderAgendaStrip(s) {
  if (!s.list.length) return '';
  const now = Date.now();
  const endOfDay = new Date(); endOfDay.setHours(23, 59, 59, 999);
  const endMs = endOfDay.getTime();

  const todayFires = [];
  for (const a of s.list) {
    if (a.enabled === false) continue;
    const projected = previewNextRuns(a, 24);
    for (const iso of projected) {
      const t = new Date(iso).getTime();
      if (t > endMs) break;
      if (t >= now) todayFires.push({ at: iso, automation: a });
    }
  }
  todayFires.sort((a, b) => new Date(a.at) - new Date(b.at));
  if (!todayFires.length) {
    return '<div class="schedules-agenda agenda-empty">Nothing else scheduled today.</div>';
  }
  const next = todayFires[0];
  const colors = pillColorsForId(next.automation.id);
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(next.at));
  const remaining = todayFires.length - 1;
  return `<div class="schedules-agenda">
    <span class="agenda-label">Up next today</span>
    <button type="button" class="agenda-pill" data-action="edit-id" data-id="${escapeHtml(next.automation.id)}"
            style="--pill-bg:${colors.bg};--pill-border:${colors.border};--pill-text:${colors.text};">
      <strong>${escapeHtml(time)}</strong>
      <span>${escapeHtml(next.automation.name)}</span>
    </button>
    ${remaining > 0 ? `<span class="agenda-more">+${remaining} more later today</span>` : ''}
  </div>`;
}

// ─── list view ──────────────────────────────────────────────────────────────

function renderList(s, filtered) {
  if (s.loading && !s.list.length) {
    return '<div class="schedules-empty">Loading…</div>';
  }
  if (!s.list.length) {
    return `<div class="schedules-empty">
      <h3>No schedules yet</h3>
      <p>Click <strong>+ New</strong> to schedule a prompt — every X, weekly, or once at a specific date and time.</p>
      <button type="button" class="schedules-btn schedules-btn-primary" data-action="new">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19"/>
          <line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
        Create your first schedule
      </button>
    </div>`;
  }
  if (!filtered.length) {
    return '<div class="schedules-empty"><p>No schedules match your filter.</p></div>';
  }

  const editingId = s.editor.open ? s.editor.editingId : null;
  const rows = filtered.map((a, idx) => {
    const colors = pillColorsForId(a.id);
    const next = a.nextRunAt ? `${formatDateTime(a.nextRunAt)} · ${formatRelativeFuture(a.nextRunAt)}` : '—';
    const last = a.lastRunAt ? formatRelativeTime(a.lastRunAt) : '—';
    const lastBadge = a.lastRunStatus === 'error'
      ? `<button type="button" class="schedule-tag schedule-tag-error" data-action="open-last-run" data-id="${escapeHtml(a.id)}" title="${escapeHtml(a.lastRunError || 'Error — open session')}">Error ↗</button>`
      : a.lastRunStatus === 'ok'
        ? `<button type="button" class="schedule-tag schedule-tag-ok" data-action="open-last-run" data-id="${escapeHtml(a.id)}" title="Open the session that last ran">OK ↗</button>`
        : '';
    const ws = (state.workspaces || []).find((w) => w.id === a.workspaceId);
    const wsLabel = ws ? ws.title : '— any workspace —';
    const isActive = editingId === a.id;
    return `<tr data-row-index="${idx}" data-automation-row="${escapeHtml(a.id)}"${isActive ? ' class="active"' : ''}>
      <td class="schedule-color-cell" aria-hidden="true">
        <span class="schedule-color-dot" style="background:${colors.bg};border-color:${colors.border};"></span>
      </td>
      <td class="schedule-name-cell">
        <button type="button" class="schedule-name-btn" data-action="edit-id" data-id="${escapeHtml(a.id)}">
          <strong>${escapeHtml(a.name)}</strong>
          <span class="schedule-prompt-snippet">${escapeHtml((a.prompt || '').slice(0, 80))}${a.prompt && a.prompt.length > 80 ? '…' : ''}</span>
        </button>
      </td>
      <td class="schedule-schedule-cell">${escapeHtml(formatScheduleSummary(a))}</td>
      <td>${escapeHtml(wsLabel)}</td>
      <td>${escapeHtml(formatEndCondition(a))}</td>
      <td>${a.enabled ? escapeHtml(next) : '<em class="schedule-paused">Paused</em>'}</td>
      <td>${escapeHtml(last)} ${lastBadge}</td>
      <td class="schedule-actions-cell">
        <button type="button" class="schedule-mini-btn" data-action="toggle" data-id="${escapeHtml(a.id)}"
                title="${a.enabled ? 'Pause' : 'Resume'}">
          <span class="toggle-switch ${a.enabled ? 'on' : ''}" role="switch" aria-checked="${a.enabled}"><span class="toggle-thumb"></span></span>
        </button>
        <button type="button" class="schedule-mini-btn" data-action="run" data-id="${escapeHtml(a.id)}" title="Run now">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <polygon points="6 4 20 12 6 20 6 4"/>
          </svg>
        </button>
        <button type="button" class="schedule-mini-btn" data-action="duplicate" data-id="${escapeHtml(a.id)}" title="Duplicate (⌘D)">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <rect x="9" y="9" width="11" height="11" rx="2"/>
            <path d="M5 15V5a2 2 0 0 1 2-2h10"/>
          </svg>
        </button>
        <button type="button" class="schedule-mini-btn schedule-mini-btn-danger" data-action="delete" data-id="${escapeHtml(a.id)}" title="Delete">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <polyline points="3 6 5 6 21 6"/>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
          </svg>
        </button>
      </td>
    </tr>`;
  }).join('');

  return `<div class="schedules-table-wrap">
    <table class="schedules-table" id="schedulesTable" tabindex="0">
      <thead>
        <tr>
          <th aria-hidden="true"></th>
          <th>Name</th><th>Schedule</th><th>Workspace</th><th>Ends</th><th>Next run</th><th>Last run</th><th></th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

// ─── calendar view ──────────────────────────────────────────────────────────

function renderCalendar(s, filtered) {
  const anchorDate = s.calendarAnchor ? new Date(s.calendarAnchor) : new Date();
  const grid = monthGrid(anchorDate);
  const fires = projectFiresOntoGrid(filtered, grid.cells[0], grid.cells[grid.cells.length - 1]);
  const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(grid.monthStart);
  const todayKey = dayKey(new Date());

  const dows = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    .map((d) => `<div class="cal-dow">${d}</div>`).join('');

  const cells = grid.cells.map((day) => {
    const inMonth = day.getMonth() === grid.monthStart.getMonth();
    const k = dayKey(day);
    const isToday = k === todayKey;
    const dayFires = (fires.get(k) || []).sort((a, b) => new Date(a.at) - new Date(b.at));
    const items = dayFires.slice(0, 4).map((f) => renderFirePill(f)).join('');
    const more = dayFires.length > 4 ? `<span class="cal-more">+${dayFires.length - 4} more</span>` : '';
    return `<div class="cal-cell${inMonth ? '' : ' out'}${isToday ? ' today' : ''}">
      <span class="cal-daynum">${day.getDate()}</span>
      <div class="cal-fires">${items}${more}</div>
    </div>`;
  }).join('');

  const legend = filtered.length
    ? renderCalendarLegend(filtered)
    : '';

  return `<div class="schedules-calendar">
    <div class="cal-toolbar">
      <button type="button" class="schedules-icon-btn" data-action="cal-prev" title="Previous month" aria-label="Previous month">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
      </button>
      <span class="cal-month-label">${escapeHtml(monthLabel)}</span>
      <button type="button" class="schedules-icon-btn" data-action="cal-next" title="Next month" aria-label="Next month">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
      </button>
      <button type="button" class="schedules-btn schedules-btn-quiet" data-action="cal-today">Today</button>
      ${legend}
    </div>
    <div class="cal-grid">
      ${dows}
      ${cells}
    </div>
  </div>`;
}

function renderFirePill(fire) {
  const a = fire.automation;
  const colors = pillColorsForId(a.id);
  const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(fire.at));
  const past = fire.past;
  const errored = past && fire.status === 'error';
  const cls = `cal-fire${past ? ' past' : ''}${errored ? ' errored' : ''}`;
  const icon = past
    ? (errored
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>')
    : '';
  return `<button type="button" class="${cls}" data-action="edit-id" data-id="${escapeHtml(a.id)}"
    style="--pill-bg:${colors.bg};--pill-border:${colors.border};--pill-text:${colors.text};"
    title="${escapeHtml(a.name)} · ${escapeHtml(time)}${past ? ` · ${errored ? 'error' : 'completed'}` : ''}">
    <span class="cal-fire-icon">${icon}</span>
    <span class="cal-fire-time">${escapeHtml(time)}</span>
    <span class="cal-fire-name">${escapeHtml(a.name)}</span>
  </button>`;
}

function renderCalendarLegend(list) {
  const seen = new Set();
  const items = [];
  for (const a of list) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    const colors = pillColorsForId(a.id);
    items.push(`<span class="cal-legend-item" title="${escapeHtml(a.name)}">
      <span class="cal-legend-dot" style="background:${colors.bg};border-color:${colors.border};"></span>
      <span>${escapeHtml(a.name)}</span>
    </span>`);
    if (items.length >= 8) break;
  }
  if (!items.length) return '';
  return `<div class="cal-legend">${items.join('')}</div>`;
}

// ─── editor sheet ───────────────────────────────────────────────────────────

function renderEditorSheet(s) {
  const f = s.editor.form;
  const editing = s.editor.mode === 'edit';
  const errors = s.editor.errors || {};
  const workspaces = (state.workspaces || []).filter((w) => w.id);
  const profiles = state.agentProfiles || [];
  const models = availableModels();

  const wsOptions = ['<option value="">— any workspace —</option>']
    .concat(workspaces.map((w) =>
      `<option value="${escapeHtml(w.id)}"${w.id === f.workspaceId ? ' selected' : ''}>${escapeHtml(w.title)}</option>`
    )).join('');

  const profileOptions = profiles.map((p) =>
    `<option value="${escapeHtml(p.id)}"${p.id === (f.agentProfileId || 'default') ? ' selected' : ''}>${escapeHtml(p.name)}${p.description ? ` — ${escapeHtml(p.description)}` : ''}</option>`
  ).join('');

  const modelOptions = ['<option value="">— inherit profile / default —</option>']
    .concat(models.map((m) => {
      const key = `${m.provider}/${m.id}`;
      return `<option value="${escapeHtml(key)}"${key === f.modelKey ? ' selected' : ''}>${escapeHtml(m.label || m.id)}</option>`;
    })).join('');

  const intervalCustomSelected = !INTERVAL_PRESETS.some((preset) => preset.value === Number(f.intervalMinutes));
  const intervalOptions = INTERVAL_PRESETS.map((preset) =>
    `<option value="${preset.value}"${Number(f.intervalMinutes) === preset.value ? ' selected' : ''}>${escapeHtml(preset.label)}</option>`
  ).join('') + `<option value="custom"${intervalCustomSelected ? ' selected' : ''}>Custom…</option>`;

  const dayChips = DAY_OPTIONS.map((opt) => {
    const pressed = (f.daysOfWeek || []).includes(opt.value);
    return `<button type="button" class="day-chip${pressed ? ' on' : ''}" data-day-chip="${opt.value}"
      aria-pressed="${pressed}" title="${escapeHtml(opt.fullLabel)}">${escapeHtml(opt.label)}</button>`;
  }).join('');

  const dayPresetBtns = DAY_PRESETS.map((preset) =>
    `<button type="button" class="day-preset" data-day-preset="${escapeHtml(preset.id)}">${escapeHtml(preset.label)}</button>`
  ).join('');

  // Live preview of the next 5 runs, computed from the current form state
  // (no server round-trip on every keystroke).
  const previewAutomation = previewAutomationFromForm(f);
  const upcoming = previewNextRuns(previewAutomation, 5);

  // Cost estimate
  const modelRef = modelFromKey(f.modelKey) || (state.preferredModelKey ? modelFromKey(state.preferredModelKey) : null);
  const perRun = estimateCostPerRunUsd(modelRef);
  const runsPerMonth = estimateRunsPerMonth(previewAutomation);
  const monthlyUsd = perRun.usd * runsPerMonth;

  const fieldErr = (key) => errors[key]
    ? `<span class="field-error" id="err-${key}">${escapeHtml(errors[key])}</span>`
    : '';

  return `<aside class="schedules-editor" role="dialog" aria-label="${editing ? 'Edit schedule' : 'New schedule'}">
    <header class="schedules-editor-head">
      <h2>${editing ? 'Edit schedule' : 'New schedule'}</h2>
      <button type="button" class="schedules-icon-btn" data-action="editor-close" title="Close (Esc)" aria-label="Close editor">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>
    </header>

    <form id="automationForm" class="schedules-editor-form" novalidate>
      ${errors._form ? `<div class="schedules-error">${escapeHtml(errors._form)}</div>` : ''}

      <section class="editor-headline">
        <p class="editor-headline-text">${escapeHtml(buildHeadlineSentence(f, workspaces, profiles))}</p>
      </section>

      <fieldset class="editor-section" data-field="scheduleKind">
        <legend>How often</legend>
        <div class="editor-segmented" role="radiogroup">
          ${[
            { v: 'interval', label: 'Repeat every X' },
            { v: 'weekly',   label: 'Weekly' },
            { v: 'once',     label: 'Once' }
          ].map((opt) => `
            <label class="editor-segment${f.scheduleKind === opt.v ? ' on' : ''}">
              <input type="radio" name="automationKind" value="${opt.v}" ${f.scheduleKind === opt.v ? 'checked' : ''}>
              <span>${escapeHtml(opt.label)}</span>
            </label>`).join('')}
        </div>

        ${f.scheduleKind === 'interval' ? `
          <div class="editor-row" data-field="intervalMinutes">
            <select id="automationIntervalPreset">${intervalOptions}</select>
            <input id="automationIntervalInput" type="number" min="1" step="1"
                   class="${intervalCustomSelected ? '' : 'hidden'}"
                   value="${escapeHtml(String(f.intervalMinutes || 60))}">
            <span class="editor-suffix">${intervalCustomSelected ? 'minutes' : ''}</span>
            ${fieldErr('intervalMinutes')}
          </div>` : ''}

        ${f.scheduleKind === 'weekly' ? `
          <div class="editor-row editor-row-stack" data-field="daysOfWeek">
            <div class="day-chips" role="group" aria-label="Days of week">${dayChips}</div>
            <div class="day-presets">${dayPresetBtns}</div>
            ${fieldErr('daysOfWeek')}
          </div>
          <div class="editor-row" data-field="timeOfDay">
            <label class="editor-inline-label" for="automationTimeOfDayInput">at</label>
            <input id="automationTimeOfDayInput" type="time" value="${escapeHtml(f.timeOfDay)}">
            ${fieldErr('timeOfDay')}
          </div>` : ''}

        ${f.scheduleKind === 'once' ? `
          <div class="editor-row" data-field="runAt">
            <input id="automationRunAtInput" type="datetime-local" value="${escapeHtml(f.runAt)}">
            ${fieldErr('runAt')}
          </div>` : ''}
      </fieldset>

      <section class="editor-section editor-preview-section">
        <h3>Next 5 runs</h3>
        ${upcoming.length ? `
          <ol class="editor-preview-list">
            ${upcoming.map((iso) => `<li><span class="preview-time">${escapeHtml(formatDateTime(iso))}</span><span class="preview-rel">${escapeHtml(formatRelativeFuture(iso))}</span></li>`).join('')}
          </ol>` : '<p class="editor-preview-empty">Set a valid schedule to see upcoming runs.</p>'}
        ${runsPerMonth > 0 ? `
          <div class="editor-cost-card" title="${escapeHtml(`Estimated using ${perRun.profile.inputTokens.toLocaleString()} input + ${perRun.profile.outputTokens.toLocaleString()} output tokens per run at ${escapeHtml(perRun.family)} pricing.`)}">
            <span class="cost-label">Approx</span>
            <span class="cost-row"><strong>${escapeHtml(formatUsd(perRun.usd))}</strong> per run</span>
            <span class="cost-row"><strong>${escapeHtml(formatUsd(monthlyUsd))}</strong> per month at ~${runsPerMonth >= 10 ? Math.round(runsPerMonth) : runsPerMonth.toFixed(1)} runs</span>
          </div>` : ''}
      </section>

      <fieldset class="editor-section" data-field="endCondition">
        <legend>Ends</legend>
        <div class="editor-segmented" role="radiogroup">
          ${[
            { v: 'never',     label: 'Never' },
            { v: 'untilDate', label: 'Until' },
            { v: 'afterRuns', label: 'After N' }
          ].map((opt) => `
            <label class="editor-segment${f.endCondition === opt.v ? ' on' : ''}">
              <input type="radio" name="automationEnd" value="${opt.v}" ${f.endCondition === opt.v ? 'checked' : ''}>
              <span>${escapeHtml(opt.label)}</span>
            </label>`).join('')}
        </div>
        ${f.endCondition === 'untilDate' ? `
          <div class="editor-row" data-field="endUntil">
            <input id="automationEndUntilInput" type="date" value="${escapeHtml(f.endUntil)}">
            ${fieldErr('endUntil')}
          </div>` : ''}
        ${f.endCondition === 'afterRuns' ? `
          <div class="editor-row" data-field="endAfterRuns">
            <input id="automationEndAfterInput" type="number" min="1" step="1" value="${escapeHtml(String(f.endAfterRuns || 10))}">
            <span class="editor-suffix">runs</span>
            ${fieldErr('endAfterRuns')}
          </div>` : ''}
      </fieldset>

      <div class="editor-row editor-row-stack" data-field="name">
        <label class="editor-label" for="automationNameInput">Name</label>
        <input id="automationNameInput" type="text" placeholder="Daily standup" maxlength="200"
               value="${escapeHtml(f.name)}" required>
        ${fieldErr('name')}
      </div>

      <div class="editor-row editor-row-stack" data-field="prompt">
        <label class="editor-label" for="automationPromptInput">Prompt</label>
        <textarea id="automationPromptInput" rows="6" placeholder="What should the agent do each time it runs?" required>${escapeHtml(f.prompt)}</textarea>
        ${fieldErr('prompt')}
      </div>

      <div class="editor-row editor-row-stack">
        <label class="editor-label" for="automationWorkspaceSelect">Workspace</label>
        <select id="automationWorkspaceSelect">${wsOptions}</select>
      </div>

      <div class="editor-row editor-row-pair">
        <div class="editor-col">
          <label class="editor-label" for="automationProfileSelect">Agent profile</label>
          <select id="automationProfileSelect">${profileOptions}</select>
        </div>
        <div class="editor-col">
          <label class="editor-label" for="automationModelSelect">Model</label>
          <select id="automationModelSelect">${modelOptions}</select>
        </div>
      </div>

      <div class="schedules-editor-actions">
        ${editing ? `<button type="button" class="schedules-btn schedules-btn-danger" data-action="delete" data-id="${escapeHtml(s.editor.editingId)}">Delete</button>` : '<span></span>'}
        <div class="editor-actions-right">
          <span class="editor-shortcut-hint">⌘↵ to save</span>
          <button type="submit" class="schedules-btn schedules-btn-primary" ${s.editor.busy ? 'disabled' : ''}>
            ${editing ? 'Save changes' : 'Schedule it'}
          </button>
        </div>
      </div>
    </form>
  </aside>`;
}

// Build the natural-language headline that summarises the form. Reads like a
// sentence so "what does this schedule do" is answered before the user reads
// any field. Falls back to fragments when fields are incomplete.
function buildHeadlineSentence(f, workspaces, profiles) {
  const cadence = f.scheduleKind === 'interval'
    ? (f.intervalMinutes ? formatScheduleSummary({ scheduleKind: 'interval', intervalMinutes: f.intervalMinutes }) : 'Every…')
    : f.scheduleKind === 'weekly'
      ? (f.daysOfWeek?.length && f.timeOfDay
          ? `${formatDaysShort(f.daysOfWeek)} at ${formatTimeOfDay(f.timeOfDay)}`
          : 'Pick days + time')
      : (f.runAt ? `Once · ${formatDateTime(localDateTimeInputToIso(f.runAt))}` : 'Once · pick a date/time');
  const ws = workspaces.find((w) => w.id === f.workspaceId);
  const wsLabel = ws ? `in ${ws.title}` : 'in any workspace';
  const profile = profiles.find((p) => p.id === (f.agentProfileId || 'default'));
  const profileLabel = profile ? `using ${profile.name}` : '';
  return [cadence, wsLabel, profileLabel].filter(Boolean).join(', ') + '.';
}

function previewAutomationFromForm(f) {
  const a = {
    scheduleKind: f.scheduleKind,
    intervalMinutes: Number(f.intervalMinutes) || 0,
    daysOfWeek: Array.isArray(f.daysOfWeek) ? f.daysOfWeek.slice() : [],
    timeOfDay: f.timeOfDay || '',
    runAt: f.scheduleKind === 'once' ? localDateTimeInputToIso(f.runAt) : null,
    enabled: true,
    endCondition: f.endCondition || 'never',
    endUntil: f.endCondition === 'untilDate' ? localDateInputToIso(f.endUntil) : null,
    endAfterRuns: f.endCondition === 'afterRuns' ? Math.round(Number(f.endAfterRuns) || 0) : null,
    runsCount: 0
  };
  return a;
}

// ─── event binding ──────────────────────────────────────────────────────────

function bindShell() {
  if (!mount) return;
  const root = mount;

  root.addEventListener('click', async (event) => {
    // Delegated action dispatch
    const actionBtn = event.target.closest('[data-action]');
    if (!actionBtn) return;
    const action = actionBtn.dataset.action;
    const id = actionBtn.dataset.id;
    const s = ensureAutomationsState();

    // If the user is mid-edit, preserve their unblurred form state so a stray
    // click (e.g. status filter, calendar nav) doesn't lose typed text.
    if (s.editor.open) pullEditorFormFromDom();

    if (action === 'close')      return closeAutomationsOverlay();
    if (action === 'editor-close') return closeEditor();
    if (action === 'new')        return openCreateEditor();
    if (action === 'view')       return setAutomationsView(actionBtn.dataset.view);
    if (action === 'status-filter') {
      const filter = actionBtn.dataset.filter;
      const set = new Set(Array.isArray(s.statusFilters) ? s.statusFilters : []);
      if (set.has(filter)) {
        set.delete(filter);
      } else {
        // Mutual exclusion: enabled and paused contradict, so toggling
        // one on clears the other. Errors stacks freely.
        if (filter === 'enabled') set.delete('paused');
        if (filter === 'paused')  set.delete('enabled');
        set.add(filter);
      }
      s.statusFilters = Array.from(set);
      render();
      return;
    }
    if (action === 'clear-status-filters') {
      s.statusFilters = [];
      render();
      return;
    }
    if (action === 'edit-id' && id)    return openEditEditor(id);
    if (action === 'duplicate' && id)  return openDuplicateEditor(id);
    if (action === 'toggle' && id)     return toggleAutomationEnabled(id);
    if (action === 'run' && id)        return runAutomationNow(id);
    if (action === 'delete' && id)     return deleteAutomation(id);
    if (action === 'open-last-run' && id) return openLastRunSession(id);
    if (action === 'cal-prev') {
      const d = new Date(s.calendarAnchor); d.setMonth(d.getMonth() - 1);
      s.calendarAnchor = d.toISOString(); render(); return;
    }
    if (action === 'cal-next') {
      const d = new Date(s.calendarAnchor); d.setMonth(d.getMonth() + 1);
      s.calendarAnchor = d.toISOString(); render(); return;
    }
    if (action === 'cal-today') {
      s.calendarAnchor = new Date().toISOString(); render(); return;
    }
  });

  // Day-chip + day-preset clicks (toggle aria-pressed locally; commit to form on render).
  // Always pull the current form state from the DOM first, so name/prompt
  // typed-but-not-blurred values survive the re-render the chip click triggers.
  root.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-day-chip]');
    if (chip) {
      event.preventDefault();
      pullEditorFormFromDom();
      const s = ensureAutomationsState();
      const v = Number(chip.dataset.dayChip);
      const set = new Set(s.editor.form.daysOfWeek || []);
      if (set.has(v)) set.delete(v); else set.add(v);
      s.editor.form.daysOfWeek = Array.from(set).sort((a, b) => a - b);
      render();
      return;
    }
    const preset = event.target.closest('[data-day-preset]');
    if (preset) {
      event.preventDefault();
      pullEditorFormFromDom();
      const s = ensureAutomationsState();
      const def = DAY_PRESETS.find((p) => p.id === preset.dataset.dayPreset);
      if (def) {
        s.editor.form.daysOfWeek = def.days.slice();
        render();
      }
    }
  });

  // Form-level wiring (re-bound every render since innerHTML is replaced)
  const form = root.querySelector('#automationForm');
  if (form) {
    form.addEventListener('submit', handleAutomationFormSubmit);

    // Schedule kind change → re-render so the right inputs show + headline updates
    form.querySelectorAll('input[name="automationKind"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        pullEditorFormFromDom();
        ensureAutomationsState().editor.form.scheduleKind = radio.value;
        ensureFormDefaults(ensureAutomationsState().editor.form);
        render();
      });
    });
    form.querySelectorAll('input[name="automationEnd"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        pullEditorFormFromDom();
        ensureAutomationsState().editor.form.endCondition = radio.value;
        render();
      });
    });

    // Interval preset dropdown
    const presetSelect = form.querySelector('#automationIntervalPreset');
    if (presetSelect) {
      presetSelect.addEventListener('change', () => {
        const s = ensureAutomationsState();
        const v = presetSelect.value;
        if (v === 'custom') {
          form.querySelector('#automationIntervalInput')?.classList.remove('hidden');
        } else {
          s.editor.form.intervalMinutes = Number(v);
          render();
        }
      });
    }

    // Live updates: name/prompt/interval/time inputs feed the headline +
    // preview block. We re-render on input so the user sees the sentence
    // and "Next 5 runs" track their typing.
    //
    // We also bind `change` so selects (workspace, profile, model) update
    // the headline + cost preview when the user picks a new option — most
    // modern browsers fire `input` on selects, but `change` is the
    // universally-fired event so this belt-and-braces it.
    const onLiveEdit = () => {
      pullEditorFormFromDom();
      const s = ensureAutomationsState();
      // Clear field-level errors as soon as the user touches a field.
      if (Object.keys(s.editor.errors).length) {
        s.editor.errors = {};
      }
      // Throttle re-render via rAF — typing in a textarea triggers many
      // input events; one render per frame is plenty.
      scheduleEditorRefresh();
    };
    form.addEventListener('input', onLiveEdit);
    form.addEventListener('change', onLiveEdit);
  }

  // Search input — re-render preserves caret + focus via the focus-capture
  // pass in renderAutomationsOverlay(). The list re-filters as the user types.
  const search = root.querySelector('#schedulesSearch');
  if (search) {
    search.addEventListener('input', () => {
      const s = ensureAutomationsState();
      s.filter = search.value;
      render();
    });
  }

  // List keyboard navigation: J/K row movement, Enter to edit
  const table = root.querySelector('#schedulesTable');
  if (table) {
    table.addEventListener('keydown', (event) => {
      if (['ArrowDown', 'ArrowUp', 'j', 'k', 'J', 'K', 'Enter'].includes(event.key)) {
        event.preventDefault();
        handleListKeydown(event.key);
      }
    });
  }
}

let editorRefreshScheduled = false;
function scheduleEditorRefresh() {
  if (editorRefreshScheduled) return;
  editorRefreshScheduled = true;
  requestAnimationFrame(() => {
    editorRefreshScheduled = false;
    refreshEditorBlocks();
  });
}

// Surgical refresh of the live blocks (headline + preview + cost) so we don't
// blow away the caret on every keystroke. Inputs aren't re-rendered.
function refreshEditorBlocks() {
  const s = ensureAutomationsState();
  if (!s.open || !s.editor.open) return;
  const f = s.editor.form;
  const workspaces = (state.workspaces || []).filter((w) => w.id);
  const profiles = state.agentProfiles || [];

  const headlineEl = mount.querySelector('.editor-headline-text');
  if (headlineEl) headlineEl.textContent = buildHeadlineSentence(f, workspaces, profiles);

  const previewSection = mount.querySelector('.editor-preview-section');
  if (previewSection) {
    const previewAutomation = previewAutomationFromForm(f);
    const upcoming = previewNextRuns(previewAutomation, 5);
    const modelRef = modelFromKey(f.modelKey) || (state.preferredModelKey ? modelFromKey(state.preferredModelKey) : null);
    const perRun = estimateCostPerRunUsd(modelRef);
    const runsPerMonth = estimateRunsPerMonth(previewAutomation);
    const monthlyUsd = perRun.usd * runsPerMonth;

    const listHtml = upcoming.length
      ? `<ol class="editor-preview-list">${upcoming.map((iso) =>
          `<li><span class="preview-time">${escapeHtml(formatDateTime(iso))}</span><span class="preview-rel">${escapeHtml(formatRelativeFuture(iso))}</span></li>`
        ).join('')}</ol>`
      : '<p class="editor-preview-empty">Set a valid schedule to see upcoming runs.</p>';
    const costHtml = runsPerMonth > 0
      ? `<div class="editor-cost-card">
          <span class="cost-label">Approx</span>
          <span class="cost-row"><strong>${escapeHtml(formatUsd(perRun.usd))}</strong> per run</span>
          <span class="cost-row"><strong>${escapeHtml(formatUsd(monthlyUsd))}</strong> per month at ~${runsPerMonth >= 10 ? Math.round(runsPerMonth) : runsPerMonth.toFixed(1)} runs</span>
        </div>`
      : '';
    previewSection.innerHTML = `<h3>Next 5 runs</h3>${listHtml}${costHtml}`;
  }
}

// ─── keyboard shortcuts ─────────────────────────────────────────────────────

function bindKeyboard() {
  if (unbindKeys) return;
  const handler = (event) => {
    const s = ensureAutomationsState();
    if (!s.open) return;
    const editorOpen = s.editor.open;
    const inEditor = !!event.target.closest('.schedules-editor');
    const isInputLike = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName);

    if (event.key === 'Escape' && !editorOpen) {
      closeAutomationsOverlay();
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape' && editorOpen) {
      closeEditor();
      event.preventDefault();
      return;
    }
    const isCmd = event.metaKey || event.ctrlKey;
    if (isCmd && (event.key === 'n' || event.key === 'N') && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      openCreateEditor();
      return;
    }
    if (isCmd && (event.key === 'd' || event.key === 'D') && !event.shiftKey && !event.altKey) {
      const editingId = s.editor.editingId;
      if (editingId) { event.preventDefault(); openDuplicateEditor(editingId); }
      return;
    }
    if (isCmd && event.key === 'Enter' && inEditor) {
      event.preventDefault();
      const form = document.getElementById('automationForm');
      if (form) form.requestSubmit();
      return;
    }
    if (!editorOpen && !isInputLike && (event.key === 'j' || event.key === 'k' || event.key === 'J' || event.key === 'K')) {
      event.preventDefault();
      handleListKeydown(event.key);
    }
  };
  document.addEventListener('keydown', handler, true);
  unbindKeys = () => document.removeEventListener('keydown', handler, true);
}

function unbindKeyboard() {
  if (unbindKeys) { unbindKeys(); unbindKeys = null; }
}

let cursorIndex = 0;
function handleListKeydown(key) {
  const s = ensureAutomationsState();
  const filtered = applyFilters(s.list, s);
  if (!filtered.length) return;
  if (key === 'j' || key === 'J' || key === 'ArrowDown') cursorIndex = Math.min(filtered.length - 1, cursorIndex + 1);
  else if (key === 'k' || key === 'K' || key === 'ArrowUp') cursorIndex = Math.max(0, cursorIndex - 1);
  else if (key === 'Enter') {
    const target = filtered[Math.min(filtered.length - 1, Math.max(0, cursorIndex))];
    if (target) openEditEditor(target.id);
    return;
  }
  // Highlight the active row by data attribute (visual only, no full render).
  const rows = mount.querySelectorAll('[data-row-index]');
  rows.forEach((row) => row.classList.toggle('cursor', Number(row.dataset.rowIndex) === cursorIndex));
  const row = mount.querySelector(`[data-row-index="${cursorIndex}"]`);
  row?.scrollIntoView({ block: 'nearest' });
}
