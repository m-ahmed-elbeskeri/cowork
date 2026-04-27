// Chat header: editable title, live status line, breadcrumb, chat menu,
// model + thinking + agent-profile selects, stats chip/popover.
//
// The header is two rows:
//   Row 1  — context strip ( folder › branch · changes ) — hidden for
//            standalone chats.
//   Row 2  — title + live-status line on the left, git toolbar + chat
//            menu on the right.
//
// All visible text comes from pure helpers in lib/header-status.js so the
// rendering logic stays test-friendly.

import { state, render } from '../../state/store.js';
import { STORAGE_KEYS } from '../../state/constants.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import {
  escapeHtml,
  humanizeToken,
  formatNumber,
  formatCurrency,
  formatContextSize
} from '../../lib/format.js';
import {
  currentWorkspace,
  resolveContextWindow,
  inferMessageRole,
  upsertSession,
  computeContextStats
} from '../../state/helpers.js';
import { classifyGauge, gaugeAdvice, gaugeFillWidth, GAUGE_LEVELS } from '../../lib/token-gauge.js';
import {
  activeModelKey,
  firstAvailableModelKey,
  buildModelOptions
} from '../../services/models.js';
import { createModelPicker } from './model-picker.js';
import { renderGitToolbar, refreshGitState } from './git-actions.js';
import { buildStatusLine, buildBreadcrumb } from '../../lib/header-status.js';

// Lazily constructed so initDom() has already resolved `dom.modelSelect`.
let modelPicker = null;
function ensureModelPicker() {
  if (modelPicker) return modelPicker;
  if (!dom.modelSelect) return null;
  modelPicker = createModelPicker({ nativeSelect: dom.modelSelect });
  return modelPicker;
}

// ─── top strip (title / breadcrumb / status line / controls) ─────────────────

export function renderHeader() {
  const workspace = currentWorkspace();
  const isStandaloneWorkspace = !workspace || workspace.id === state.standaloneWorkspaceId;

  // Trigger a fresh git fetch when the workspace context shifts; render is
  // cheap because the toolbar reads from `state.git` synchronously. Only the
  // first call after a transition does network work.
  const targetGitWorkspace = isStandaloneWorkspace ? null : workspace.id;
  if (state.git.workspaceId !== targetGitWorkspace) {
    void refreshGitState();
  }
  renderGitToolbar();

  // Legacy pills are kept in the DOM for theme rules but the header no
  // longer surfaces them — context goes in the breadcrumb, status goes in
  // the live-status line below the title.
  if (dom.sessionWorkspacePill) {
    dom.sessionWorkspacePill.textContent = '';
    dom.sessionWorkspacePill.classList.add('hidden');
  }
  if (dom.sessionStatus) {
    dom.sessionStatus.classList.add('hidden');
  }

  if (dom.sessionTitle && !dom.sessionTitle.isContentEditable) {
    const title = state.activeSession?.title || 'New chat';
    if (dom.sessionTitle.textContent !== title) dom.sessionTitle.textContent = title;
  }

  renderHeaderBreadcrumb({
    workspace: isStandaloneWorkspace ? null : { ...workspace, standalone: false },
    git: state.git
  });

  renderHeaderStatusLine({
    session: state.activeSession,
    transcript: state.transcript,
    stats: state.transcriptStats
  });

  renderModelSelect();
  renderThinkingSelect();
  renderAgentProfileSelect();

  if (dom.composerTargetLabel) {
    if (isStandaloneWorkspace) {
      dom.composerTargetLabel.textContent = '';
      dom.composerTargetLabel.classList.add('hidden');
    } else {
      dom.composerTargetLabel.textContent = workspace.title;
      dom.composerTargetLabel.classList.remove('hidden');
    }
  }
}

// ─── breadcrumb (Row 1) ──────────────────────────────────────────────────────

function renderHeaderBreadcrumb({ workspace, git }) {
  const root = dom.headerBreadcrumb;
  if (!root) return;

  const crumb = buildBreadcrumb({ workspace, git });
  if (crumb.kind === 'standalone' || crumb.items.length === 0) {
    root.classList.add('hidden');
    root.innerHTML = '';
    return;
  }

  root.classList.remove('hidden');
  root.innerHTML = crumb.items.map((item, i) => {
    const sep = i === 0 ? '' : breadcrumbSeparator();
    if (item.kind === 'folder') {
      const hint = item.hint ? ` title="${escapeHtml(item.hint)}"` : '';
      return `${sep}<span class="context-crumb context-crumb-folder"${hint}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 7.5A2 2 0 0 1 5 5.5h4l2 2h6.5A2 2 0 0 1 19.5 9.5v6.5A2 2 0 0 1 17.5 18h-12A2 2 0 0 1 3.5 16z"/></svg>
        <span class="context-crumb-label">${escapeHtml(item.label)}</span>
      </span>`;
    }
    if (item.kind === 'branch') {
      const dirty = item.dirty ? ' is-dirty' : '';
      return `${sep}<button class="context-crumb context-crumb-branch${dirty}" type="button" data-context-action="switch-branch" title="Switch branch">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="6" cy="5" r="1.6"/><circle cx="6" cy="19" r="1.6"/><circle cx="18" cy="9" r="1.6"/><path d="M6 6.6v10.8"/><path d="M6 13.5c0-3.5 12-1.6 12-5"/></svg>
        <span class="context-crumb-label">${escapeHtml(item.label)}</span>
      </button>`;
    }
    if (item.kind === 'changes') {
      return `${sep}<button class="context-crumb context-crumb-changes" type="button" data-context-action="open-diff" title="Open diff panel">
        <span class="context-crumb-label">${escapeHtml(item.label)}</span>
      </button>`;
    }
    return '';
  }).join('');
}

function breadcrumbSeparator() {
  return `<span class="context-crumb-sep" aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>
  </span>`;
}

// Click delegation for breadcrumb actions. Wired in main.js once.
export async function handleBreadcrumbClick(event) {
  const target = event.target.closest('[data-context-action]');
  if (!target) return;
  const action = target.dataset.contextAction;
  if (action === 'switch-branch') {
    const { toggleBranchMenu } = await import('./git-actions.js');
    toggleBranchMenu(true);
  } else if (action === 'open-diff') {
    const { openWorkspaceReview } = await import('../workspace-review/workspace-review.js');
    openWorkspaceReview('changes');
  }
}

// ─── live status line (under the title) ──────────────────────────────────────

// Inline status indicator next to the title. T3-chat style: a small
// coloured dot + a lightweight label, no separate row. We only show it
// when there's something worth saying — running, compacting, error, or
// idle with a live cost. Pure draft (no session) and idle-no-cost stay
// silent so the header doesn't shout at empty threads.
function renderHeaderStatusLine({ session, transcript, stats }) {
  const root = dom.headerStatusLine;
  const text = dom.headerStatusText;
  const dot  = dom.headerStatusDot;
  if (!root || !text || !dot) return;

  if (!session) {
    root.classList.add('hidden');
    text.innerHTML = '';
    return;
  }

  const errorMessage = session?.errorMessage || session?.error || '';
  const line = buildStatusLine({ session, transcript, stats, errorMessage });

  // For idle threads we only surface the indicator when there's something
  // contextually useful (cost, error, etc.) — no need to plaster "IDLE" on
  // a quiet header. Running/compacting/error always show.
  const hasMeaningfulSegment = line.segments.some((s) => s.kind !== 'level' && s.kind !== 'time');
  const interesting = line.level === 'running' || line.level === 'compacting' || line.level === 'error' || hasMeaningfulSegment;
  if (!interesting) {
    root.classList.add('hidden');
    text.innerHTML = '';
    return;
  }

  root.classList.remove('hidden');
  root.dataset.level = line.level;

  dot.classList.toggle('header-status-dot--pulse', !!line.pulse);

  // For inline mode we only render the level + most-load-bearing segment
  // (turns when running, cost when known, detail when error). Anything
  // else clutters the title row.
  const ordered = [];
  const level = line.segments.find((s) => s.kind === 'level');
  if (level) ordered.push(level);
  const turns = line.segments.find((s) => s.kind === 'turns');
  if (turns && line.level === 'running') ordered.push(turns);
  const cost = line.segments.find((s) => s.kind === 'cost');
  if (cost) ordered.push(cost);
  const detail = line.segments.find((s) => s.kind === 'detail');
  if (detail) ordered.push(detail);

  text.innerHTML = ordered.map((segment) => {
    return `<span class="header-status-segment header-status-segment--${segment.kind}">${escapeHtml(segment.value)}</span>`;
  }).join('');
}

// ─── model / thinking / agent profile selects ────────────────────────────────

export function renderAgentProfileSelect() {
  if (!dom.agentProfileSelect) return;
  const profiles = state.agentProfiles || [];
  dom.agentProfileSelect.innerHTML = profiles.length
    ? profiles
      .map((profile) => `<option value="${escapeHtml(profile.id)}">${escapeHtml(profile.name)}</option>`)
      .join('')
    : '<option value="default">Default</option>';
  const selected = profiles.some((profile) => profile.id === state.selectedAgentProfileId)
    ? state.selectedAgentProfileId
    : (profiles[0]?.id || 'default');
  state.selectedAgentProfileId = selected;
  localStorage.setItem(STORAGE_KEYS.selectedAgentProfile, selected);
  dom.agentProfileSelect.value = selected;
}

export function renderModelSelect() {
  const selectedKey = activeModelKey() || state.preferredModelKey || firstAvailableModelKey();
  const options = buildModelOptions(selectedKey);
  dom.modelSelect.innerHTML = options;
  if (selectedKey) dom.modelSelect.value = selectedKey;
  dom.modelSelect.disabled = !state.models.length;
  ensureModelPicker()?.sync();
}

export function renderThinkingSelect() {
  const levels = state.activeSession?.availableThinkingLevels || [];
  const showThinking = Boolean(
    state.activeSessionId &&
    state.activeSession?.supportsThinking &&
    levels.length > 0
  );

  dom.thinkingField.classList.toggle('hidden', !showThinking);
  if (!showThinking) {
    dom.thinkingSelect.innerHTML = '';
    return;
  }

  dom.thinkingSelect.innerHTML = levels
    .map((level) => `<option value="${escapeHtml(level)}">${escapeHtml(humanizeToken(level))}</option>`)
    .join('');
  dom.thinkingSelect.value = state.activeSession.thinkingLevel || levels[0];
}

// ─── inline title editing ────────────────────────────────────────────────────

export function beginEditSessionTitle() {
  if (!dom.sessionTitle) return;
  if (dom.sessionTitle.isContentEditable) return;
  dom.sessionTitle.dataset.originalTitle = dom.sessionTitle.textContent || '';
  dom.sessionTitle.contentEditable = 'true';
  dom.sessionTitle.focus();
  const range = document.createRange();
  range.selectNodeContents(dom.sessionTitle);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

export function cancelEditSessionTitle() {
  if (!dom.sessionTitle) return;
  dom.sessionTitle.textContent = dom.sessionTitle.dataset.originalTitle || 'New chat';
  dom.sessionTitle.contentEditable = 'false';
  delete dom.sessionTitle.dataset.originalTitle;
  dom.sessionTitle.blur();
}

export async function commitEditSessionTitle() {
  if (!dom.sessionTitle) return;
  dom.sessionTitle.contentEditable = 'false';
  const next = (dom.sessionTitle.textContent || '').trim();
  const prev = dom.sessionTitle.dataset.originalTitle || '';
  delete dom.sessionTitle.dataset.originalTitle;

  if (!next) {
    dom.sessionTitle.textContent = prev || 'New chat';
    return;
  }
  if (next === prev) return;

  if (!state.activeSessionId) {
    dom.sessionTitle.textContent = next;
    if (state.activeSession) state.activeSession.title = next;
    return;
  }

  try {
    if (pi.renameSession) await pi.renameSession(state.activeSessionId, next);
    if (state.activeSession) state.activeSession.title = next;
    const session = state.sessions.find((s) => s.sessionId === state.activeSessionId);
    if (session) session.title = next;
    render();
  } catch (error) {
    dom.sessionTitle.textContent = prev || 'New chat';
    showToast(error.message || 'Could not rename chat.', 'error');
  }
}

export async function regenerateTitle({ force = true } = {}) {
  if (!state.activeSessionId) return;
  try {
    const result = await pi.autoTitleSession(state.activeSessionId, force);
    if (result?.title && state.activeSession) {
      state.activeSession.title = result.title;
      upsertSession(state.activeSession);
      renderHeader();
      render();
    }
    showToast(result?.changed === false ? 'Title already set.' : 'Title regenerated.');
  } catch (err) {
    showToast(err.message || 'Could not regenerate the title.', 'error');
  }
}

// ─── stats chip + popover ────────────────────────────────────────────────────

export function toggleStatsPopover() {
  if (!dom.statsPopover) return;
  const nowOpen = dom.statsPopover.classList.toggle('hidden') === false;
  dom.statsChip.setAttribute('aria-expanded', String(nowOpen));
}

export function closeStatsPopover() {
  if (!dom.statsPopover) return;
  dom.statsPopover.classList.add('hidden');
  if (dom.statsChip) dom.statsChip.setAttribute('aria-expanded', 'false');
}

export function renderStats() {
  const turns = state.transcript.filter((message) => inferMessageRole(message) === 'user').length;
  const ctxWindow = resolveContextWindow(state.preferredModelKey || activeModelKey());
  const { tokens, cost, pct, pctLabel } = computeContextStats(state.transcriptStats, ctxWindow);

  if (dom.statTokens) dom.statTokens.textContent = tokens != null ? formatNumber(tokens) : '--';
  if (dom.statCost) dom.statCost.textContent = cost != null ? formatCurrency(cost) : '--';
  if (dom.statTurns) dom.statTurns.textContent = turns ? formatNumber(turns) : '0';

  if (dom.statsChipPct) dom.statsChipPct.textContent = pctLabel;
  if (dom.statsChipTokens) dom.statsChipTokens.textContent = tokens != null ? `${formatNumber(tokens)} tok` : '-- tok';
  const fillWidth = gaugeFillWidth(pct);
  if (dom.statsChipFill) dom.statsChipFill.style.width = `${fillWidth}%`;
  if (dom.statsPopoverFill) dom.statsPopoverFill.style.width = `${fillWidth}%`;
  if (dom.statsCtxTokens) dom.statsCtxTokens.textContent = tokens != null ? formatNumber(tokens) : '--';
  if (dom.statsCtxWindow) dom.statsCtxWindow.textContent = ctxWindow ? `of ${formatContextSize(ctxWindow)}` : 'of --';

  const level = classifyGauge(pct);
  if (dom.statsChip) {
    for (const l of GAUGE_LEVELS) dom.statsChip.classList.remove(`gauge-${l}`);
    dom.statsChip.classList.add(`gauge-${level}`);
    // Keep legacy warn/hot classes so any theme override still matches.
    dom.statsChip.classList.toggle('warn', level === 'warn');
    dom.statsChip.classList.toggle('hot', level === 'hot');
    const advice = gaugeAdvice(level);
    const tokensLabel = tokens != null ? `${formatNumber(tokens)} tokens` : 'token usage';
    dom.statsChip.setAttribute('title', `${tokensLabel} — ${advice}`);
  }
  if (dom.statsPopover) {
    for (const l of GAUGE_LEVELS) dom.statsPopover.classList.remove(`gauge-${l}`);
    dom.statsPopover.classList.add(`gauge-${level}`);
  }

  renderContextWarning(pct, tokens, ctxWindow);
}

// ─── inspector (stats + composer queue + tools/skills badges) ────────────────

export function renderInspector() {
  renderStats();
}

// ─── context warning near the composer ───────────────────────────────────────

export function renderContextWarning(pct, tokens, ctxWindow) {
  if (!dom.contextWarning) return;
  if (!state.activeSessionId || pct < 70) {
    dom.contextWarning.classList.add('hidden');
    dom.contextWarning.classList.remove('context-warning-hot');
    return;
  }
  dom.contextWarning.classList.remove('hidden');
  if (pct >= 90) {
    dom.contextWarning.classList.add('context-warning-hot');
    if (dom.contextWarningText) dom.contextWarningText.textContent = 'Context nearly full — compact now to continue';
  } else {
    dom.contextWarning.classList.remove('context-warning-hot');
    if (dom.contextWarningText) dom.contextWarningText.textContent = `Context is ${Math.round(pct)}% full`;
  }
}

// ─── compact ─────────────────────────────────────────────────────────────────

export async function compactActiveSession() {
  if (!state.activeSessionId) return;
  try {
    await pi.compactSession(state.activeSessionId);
    const { refreshActiveSession } = await import('../session/session.js');
    await refreshActiveSession();
    showToast('Session compacted.');
  } catch (err) {
    showToast(err.message || 'Could not compact.', 'error');
  }
}
