// Two related panels:
//   1. Tool-approval panel — shown when the agent asks to run a risky tool.
//   2. User-input panel — multi-step question forms (single/multi/confirm/
//      freeform/slider/ranked/select-with-custom) the agent raises mid-turn.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { pi } from '../../services/ipc.js';
import { showToast } from '../../ui/toast.js';
import { escapeHtml, humanizeToken } from '../../lib/format.js';
import { markdownToHtml } from '../../lib/markdown.js';
import { getToolTrustLevel } from '../tools/tools.js';

// ─── Tool-approval panel ─────────────────────────────────────────────────────

export function renderApprovalPanel() {
  const approvals = state.activeSession?.pendingApprovals || [];

  const autoApprovals = [];
  const manualApprovals = [];
  for (const approval of approvals) {
    const level = getToolTrustLevel(approval.toolName);
    if (level === 'always' || level === 'session') autoApprovals.push({ approval, decision: 'accept' });
    else if (level === 'never') autoApprovals.push({ approval, decision: 'decline' });
    else manualApprovals.push(approval);
  }

  for (const { approval, decision } of autoApprovals) {
    if (state.activeSessionId) {
      pi.respondToApproval(state.activeSessionId, approval.id, decision).catch((err) =>
        console.warn('[approval] respondToApproval failed:', err && err.message ? err.message : err)
      );
    }
  }

  dom.pendingApprovalPanel.classList.toggle('hidden', manualApprovals.length === 0);
  if (!manualApprovals.length) {
    dom.pendingApprovalPanel.innerHTML = '';
    return;
  }

  dom.pendingApprovalPanel.innerHTML = manualApprovals
    .map((approval) => {
      const risk = approval.risk || 'medium';
      const preview = approval.preview || '';
      const previewTrunc = preview.length > 200 ? preview.slice(0, 200) + '…' : preview;
      return `
      <section class="pending-card">
        <div class="pending-title-row">
          <span class="pending-label">Approval needed</span>
          <span class="risk-pill risk-${escapeHtml(risk)}">${escapeHtml(risk)}</span>
        </div>
        <h3>${escapeHtml(approval.toolName || 'Tool approval')}</h3>
        ${previewTrunc ? `<div class="approval-preview">${escapeHtml(previewTrunc)}</div>` : ''}
        <div class="pending-actions trust-actions">
          <button class="trust-btn trust-btn-decline" data-approval-id="${escapeHtml(approval.id)}" data-tool-name="${escapeHtml(approval.toolName || '')}" data-decision="decline">Decline</button>
          <button class="trust-btn trust-btn-once" data-approval-id="${escapeHtml(approval.id)}" data-tool-name="${escapeHtml(approval.toolName || '')}" data-decision="accept">Allow once</button>
          <button class="trust-btn trust-btn-session" data-approval-id="${escapeHtml(approval.id)}" data-tool-name="${escapeHtml(approval.toolName || '')}" data-decision="accept-session">Allow session</button>
          <button class="trust-btn trust-btn-always" data-approval-id="${escapeHtml(approval.id)}" data-tool-name="${escapeHtml(approval.toolName || '')}" data-decision="accept-always">Always allow</button>
        </div>
      </section>
    `;
    })
    .join('');
}

// ─── Freeform validation ─────────────────────────────────────────────────────

export function validateFreeformAnswer(value, question) {
  const s = String(value ?? '').trim();
  if ((question.minLength ?? 0) > 0 && s.length < question.minLength)
    return `Must be at least ${question.minLength} characters.`;
  if ((question.maxLength ?? 0) > 0 && s.length > question.maxLength)
    return `Must be at most ${question.maxLength} characters.`;
  if (!s) return null;
  switch (question.validationType) {
    case 'url':    try { new URL(s); } catch { return question.validationError || 'Must be a valid URL.'; } break;
    case 'number': if (isNaN(Number(s))) return question.validationError || 'Must be a number.'; break;
    case 'email':  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return question.validationError || 'Must be a valid email address.'; break;
    case 'regex':
      if (question.validationPattern) {
        try { if (!new RegExp(question.validationPattern).test(s)) return question.validationError || 'Value does not match the required format.'; }
        catch {}
      }
      break;
  }
  return null;
}

// ─── Answer history (localStorage) ───────────────────────────────────────────

export function getAnswerHistory(questionId) {
  try { return JSON.parse(localStorage.getItem(`qi:${questionId}`) || 'null'); }
  catch { return null; }
}

export function saveAnswerHistory(questionId, label, value) {
  try {
    localStorage.setItem(`qi:${questionId}`, JSON.stringify({ label: String(label).slice(0, 80), value, at: Date.now() }));
  } catch {}
}

// ─── Non-blocking countdown timers ───────────────────────────────────────────

const _nbTimers = new Map();

export function startNonBlockingCountdown(requestId, timeoutMs, createdAt) {
  if (_nbTimers.has(requestId)) return;
  const bar = dom.pendingUserInputPanel.querySelector(`[data-nb-bar="${requestId}"]`);
  if (!bar) return;
  const deadline = new Date(createdAt).getTime() + timeoutMs;
  const tick = () => {
    const remaining = Math.max(0, deadline - Date.now());
    const pct = (remaining / timeoutMs) * 100;
    bar.style.setProperty('--nb-pct', `${pct}%`);
    if (remaining === 0) stopNonBlockingCountdown(requestId);
  };
  tick();
  _nbTimers.set(requestId, setInterval(tick, 250));
}

export function stopNonBlockingCountdown(requestId) {
  const id = _nbTimers.get(requestId);
  if (id != null) { clearInterval(id); _nbTimers.delete(requestId); }
}

// ─── Step management ─────────────────────────────────────────────────────────

export function applyQuestionStep(form) {
  const step = parseInt(form.dataset.currentStep || '0', 10);
  const total = parseInt(form.dataset.totalSteps || '1', 10);

  form.querySelectorAll('.question-step').forEach((el, i) => { el.hidden = i !== step; });
  form.querySelectorAll('.qbc-dot').forEach((dot, i) => {
    dot.classList.toggle('active', i === step);
    dot.setAttribute('aria-current', i === step ? 'step' : 'false');
  });

  const backBtn = form.querySelector('[data-nav="back"]');
  if (backBtn) backBtn.disabled = step === 0;
  const nextBtn = form.querySelector('[data-nav="next"]');
  if (nextBtn) nextBtn.hidden = step === total - 1;
  const sendBtn = form.querySelector('[data-nav="send"]');
  if (sendBtn) sendBtn.hidden = total > 1 && step !== total - 1;
}

export function focusFirstInStep(form) {
  if (!form) return;
  const step = form.querySelector('.question-step:not([hidden])');
  const first = step?.querySelector('.question-option, .question-freeform, .question-slider, .confirm-btn');
  first?.focus();
}

// ─── Question sub-renderers ──────────────────────────────────────────────────

function renderQuestionContext(q) {
  if (!q.context) return '';
  const isCode = q.contextType === 'code' || q.contextType === 'diff';
  const lang = q.contextType === 'diff' ? 'diff' : (q.contextLanguage || '');
  const body = isCode
    ? `<pre class="question-context-pre"><code class="${lang ? `language-${escapeHtml(lang)}` : ''}">${escapeHtml(q.context)}</code></pre>`
    : `<div class="question-context-md">${markdownToHtml(q.context)}</div>`;
  return `<details class="question-context"><summary class="question-context-toggle">Show context</summary>${body}</details>`;
}

function renderConfidenceBadge(q) {
  if (!q.agentConfidence) return '';
  const label = { low: 'Low confidence', medium: 'Medium confidence', high: 'High confidence' }[q.agentConfidence] ?? '';
  return `<span class="confidence-badge confidence-${escapeHtml(q.agentConfidence)}">${label}</span>`;
}

function renderAnswerHistoryChip(q) {
  const h = getAnswerHistory(q.id);
  if (!h) return '';
  return `<button type="button" class="history-chip" data-history-qid="${escapeHtml(q.id)}" title="Click to restore">Last: ${escapeHtml(h.label)}</button>`;
}

function renderOptionMeta(opt) {
  const chips = [];
  if (opt.consequence) chips.push(`<span class="option-chip option-chip-consequence">${escapeHtml(opt.consequence)}</span>`);
  if (opt.risk) chips.push(`<span class="option-chip option-chip-risk option-chip-risk-${escapeHtml(opt.risk)}">${escapeHtml(opt.risk)}</span>`);
  return chips.length ? `<span class="option-chips">${chips.join('')}</span>` : '';
}

function renderOption(opt, index, inputType, qid, preChecked) {
  const isRec = opt.recommendedByAgent;
  return `
    <label class="question-option${preChecked ? ' is-checked' : ''}${isRec ? ' is-recommended' : ''}"
           tabindex="0" data-option-idx="${index}">
      <input type="${inputType}" name="${escapeHtml(qid)}" value="${escapeHtml(opt.label)}"
             ${preChecked ? 'checked' : ''} tabindex="-1">
      <kbd class="option-key">${index + 1}</kbd>
      <span class="option-copy">
        <span class="option-label-row">
          <strong>${escapeHtml(opt.label)}</strong>
          ${isRec ? `<span class="rec-badge">Suggested</span>` : ''}
        </span>
        ${opt.description ? `<span class="option-desc">${escapeHtml(opt.description)}</span>` : ''}
        ${opt.recommendationReason ? `<span class="option-rec-reason">${escapeHtml(opt.recommendationReason)}</span>` : ''}
        ${renderOptionMeta(opt)}
      </span>
      <button type="button" class="explain-btn" aria-label="Explain this option"
              data-explain-qid="${escapeHtml(qid)}"
              data-explain-label="${escapeHtml(opt.label)}"
              data-explain-desc="${escapeHtml(opt.description || '')}"
              data-explain-consequence="${escapeHtml(opt.consequence || '')}">?</button>
    </label>
    <div class="explain-panel hidden" data-explain-panel="${escapeHtml(qid)}-${index}"></div>`;
}

function renderSingleOrMultiQuestion(q) {
  const inputType = q.type === 'multi' ? 'checkbox' : 'radio';
  const rec = q.options.findIndex((o) => o.recommendedByAgent);
  return `<div class="question-options">
    ${q.options.map((opt, i) => {
      const preChecked = inputType === 'radio' && (rec >= 0 ? i === rec : i === 0);
      return renderOption(opt, i, inputType, q.id, preChecked);
    }).join('')}
  </div>`;
}

function renderConfirmQuestion(q) {
  return `
    <div class="confirm-buttons">
      <button type="button" class="confirm-btn confirm-no" data-confirm-value="no" data-question-id="${escapeHtml(q.id)}">No</button>
      <button type="button" class="confirm-btn confirm-yes" data-confirm-value="yes" data-question-id="${escapeHtml(q.id)}">Yes</button>
    </div>
    <input type="hidden" name="${escapeHtml(q.id)}" value="">`;
}

function renderFreeformQuestion(q) {
  const constraints = [];
  if (q.minLength > 0) constraints.push(`min ${q.minLength} chars`);
  if (q.maxLength > 0) constraints.push(`max ${q.maxLength} chars`);
  if (q.validationType) constraints.push(q.validationType);
  return `
    <textarea class="question-freeform" name="${escapeHtml(q.id)}" rows="3"
      placeholder="${escapeHtml(q.placeholder || 'Type your answer…')}"
      ${q.minLength > 0 ? `minlength="${q.minLength}"` : ''}
      ${q.maxLength > 0 ? `maxlength="${q.maxLength}"` : ''}
      data-validation-type="${escapeHtml(q.validationType || '')}"
      data-validation-pattern="${escapeHtml(q.validationPattern || '')}"
      data-validation-error="${escapeHtml(q.validationError || '')}"></textarea>
    ${constraints.length ? `<span class="freeform-constraints">${constraints.join(' · ')}</span>` : ''}
    <div class="freeform-error hidden" data-freeform-error="${escapeHtml(q.id)}"></div>`;
}

function renderSliderQuestion(q) {
  const min = q.sliderMin ?? 0, max = q.sliderMax ?? 10;
  const step = q.sliderStep ?? 1, def = q.sliderDefault ?? Math.round((min + max) / 2);
  const unit = q.sliderUnit || '';
  return `
    <div class="slider-wrapper">
      <div class="slider-value-display">
        <span class="slider-current" data-slider-display="${escapeHtml(q.id)}">${def}</span>${unit ? `<span class="slider-unit">${escapeHtml(unit)}</span>` : ''}
      </div>
      <input type="range" class="question-slider" name="${escapeHtml(q.id)}"
             min="${min}" max="${max}" step="${step}" value="${def}"
             data-slider-id="${escapeHtml(q.id)}">
      <div class="slider-track-labels">
        <span>${min}${unit}</span><span>${max}${unit}</span>
      </div>
    </div>`;
}

function renderRankedQuestion(q) {
  const initialOrder = JSON.stringify(q.options.map((o) => o.label));
  return `
    <div class="ranked-list" data-question-id="${escapeHtml(q.id)}" data-ranked-id="${escapeHtml(q.id)}">
      ${q.options.map((opt, i) => `
        <div class="ranked-item" draggable="true" data-value="${escapeHtml(opt.label)}">
          <span class="ranked-handle" aria-hidden="true">⠿</span>
          <span class="ranked-rank">${i + 1}</span>
          <span class="ranked-content">
            <strong>${escapeHtml(opt.label)}</strong>
            ${opt.description ? `<span>${escapeHtml(opt.description)}</span>` : ''}
          </span>
        </div>`).join('')}
    </div>
    <input type="hidden" name="${escapeHtml(q.id)}" value="${escapeHtml(initialOrder)}">`;
}

function renderSelectWithCustomQuestion(q) {
  const rec = q.options.findIndex((o) => o.recommendedByAgent);
  return `
    <div class="question-options">
      ${q.options.map((opt, i) => {
        const preChecked = rec >= 0 ? i === rec : i === 0;
        return renderOption(opt, i, 'radio', q.id, preChecked);
      }).join('')}
      <label class="question-option question-option-other" tabindex="0">
        <input type="radio" name="${escapeHtml(q.id)}" value="__other__" tabindex="-1">
        <kbd class="option-key">O</kbd>
        <span class="option-copy"><span class="option-label-row"><strong>Other…</strong></span></span>
      </label>
    </div>
    <textarea class="question-freeform question-custom-input hidden"
              name="${escapeHtml(q.id)}__custom" rows="2"
              placeholder="${escapeHtml(q.placeholder || 'Describe your answer…')}"></textarea>`;
}

function renderQuestion(q) {
  const legend = escapeHtml(q.header || humanizeToken(q.id || 'Question'));
  const prompt = escapeHtml(q.question || 'Choose an option.');
  const type = q.type || (q.freeform ? 'freeform' : q.multiSelect ? 'multi' : 'single');

  let body;
  switch (type) {
    case 'confirm':             body = renderConfirmQuestion(q); break;
    case 'freeform':            body = renderFreeformQuestion(q); break;
    case 'slider':              body = renderSliderQuestion(q); break;
    case 'ranked':              body = renderRankedQuestion(q); break;
    case 'select-with-custom':  body = renderSelectWithCustomQuestion(q); break;
    case 'multi':
    case 'single':
    default:                    body = renderSingleOrMultiQuestion(q); break;
  }

  return `
    <fieldset class="question-group">
      <div class="question-group-header">
        <legend>${legend}</legend>
        ${renderConfidenceBadge(q)}
        ${renderAnswerHistoryChip(q)}
      </div>
      ${renderQuestionContext(q)}
      <p class="question-prompt">${prompt}</p>
      ${body}
    </fieldset>`;
}

// ─── User-input panel (top-level render) ─────────────────────────────────────

export function renderUserInputPanel() {
  const requests = state.activeSession?.pendingUserInputs || [];
  const wasHidden = dom.pendingUserInputPanel.classList.contains('hidden');

  const savedSteps = {};
  dom.pendingUserInputPanel.querySelectorAll('form[data-request-id]').forEach((form) => {
    savedSteps[form.dataset.requestId] = parseInt(form.dataset.currentStep || '0', 10);
  });

  for (const id of _nbTimers.keys()) {
    if (!requests.find((r) => r.id === id)) stopNonBlockingCountdown(id);
  }

  dom.pendingUserInputPanel.classList.toggle('hidden', requests.length === 0);
  if (!requests.length) { dom.pendingUserInputPanel.innerHTML = ''; return; }

  dom.pendingUserInputPanel.innerHTML = requests.map((request) => {
    const questions = request.questions || [];
    const total = questions.length;
    const currentStep = Math.min(savedSteps[request.id] ?? 0, Math.max(total - 1, 0));
    const priorityClass = questions[currentStep]?.priority === 'critical' ? ' question-card-critical' : '';

    const breadcrumbs = total > 1
      ? `<div class="question-breadcrumbs" role="tablist">
          ${questions.map((q, i) => `
            <button type="button" class="qbc-dot${i === currentStep ? ' active' : ''}"
              data-breadcrumb-step="${i}" role="tab"
              aria-current="${i === currentStep ? 'step' : 'false'}"
              title="${escapeHtml(q.header || q.question || `Step ${i + 1}`)}"></button>`).join('')}
        </div>`
      : '';

    const nonBlockingBanner = request.nonBlocking
      ? `<div class="nb-banner">
          <div class="nb-bar" data-nb-bar="${request.id}" style="--nb-pct:100%"></div>
          <span class="nb-label">Claude will proceed with default in ~30s</span>
        </div>`
      : '';

    return `
      <form class="pending-card question-card${priorityClass}" data-request-id="${request.id}"
            data-current-step="${currentStep}" data-total-steps="${total}">
        <div class="pending-title-row">
          <span class="pending-label${questions[currentStep]?.priority === 'critical' ? ' pending-label-critical' : ''}">
            ${questions[currentStep]?.priority === 'critical' ? '⚠ ' : ''}Input requested
          </span>
          ${breadcrumbs}
          <div class="skip-wrapper">
            <button type="button" class="link-btn" data-open-skip="${request.id}">Skip ▾</button>
            <div class="skip-popover hidden" data-skip-popover="${request.id}">
              <button type="button" class="skip-option" data-skip-type="you_decide" data-skip-request-id="${request.id}">
                <strong>You decide</strong><span>Claude uses its best judgment</span>
              </button>
              <button type="button" class="skip-option" data-skip-type="not_relevant" data-skip-request-id="${request.id}">
                <strong>Not relevant</strong><span>Drop this concern entirely</span>
              </button>
              <button type="button" class="skip-option" data-skip-type="come_back" data-skip-request-id="${request.id}">
                <strong>Come back to this</strong><span>Claude proceeds, you follow up</span>
              </button>
            </div>
          </div>
        </div>
        ${nonBlockingBanner}
        ${questions.map((q, i) => `<div class="question-step" data-step="${i}"${i !== currentStep ? ' hidden' : ''}>${renderQuestion(q)}</div>`).join('')}
        <div class="pending-actions question-nav-actions">
          ${total > 1 ? `<button type="button" class="secondary-btn compact" data-nav="back">Back</button>` : ''}
          ${total > 1 ? `<button type="button" class="primary-btn compact" data-nav="next">Next</button>` : ''}
          <button type="button" class="primary-btn compact" data-nav="send">Send answer</button>
        </div>
      </form>`;
  }).join('');

  dom.pendingUserInputPanel.querySelectorAll('form[data-request-id]').forEach(applyQuestionStep);

  for (const req of requests) {
    if (req.nonBlocking && req.timeoutMs > 0) {
      startNonBlockingCountdown(req.id, req.timeoutMs, req.createdAt);
    }
  }

  if (wasHidden) {
    requestAnimationFrame(() => focusFirstInStep(dom.pendingUserInputPanel.querySelector('form[data-request-id]')));
  }
}
