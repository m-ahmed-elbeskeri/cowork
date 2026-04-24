(function (global, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    global.CoworkSubagentsPanel = api;
  }
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {

  const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

  const STATUS_ICON = {
    queued:    '○',
    paused:    '⏸',
    running:   null,
    completed: '✓',
    failed:    '✗',
    stopped:   '■'
  };

  function esc(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function fmtBytes(n) {
    if (n < 1024) return `${n}ch`;
    return `${(n / 1024).toFixed(1)}k`;
  }

  class SubagentsPanel {
    constructor({ container, onAbort, onPause, onResume, onPrioritize }) {
      this.container = container;
      this.onAbort = onAbort;
      this.onPause = onPause;
      this.onResume = onResume;
      this.onPrioritize = onPrioritize;
      this.agents = new Map();        // subagentId → record
      this.expanded = new Set();      // subagentIds with output expanded
      this.spinnerFrame = 0;
      this.spinnerTimer = null;
      this.el = null;
      this._build();
    }

    // ─── public ──────────────────────────────────────────────────────────────

    handleEvent(event) {
      const e = event.event ?? event;
      switch (e.type) {
        case 'subagent_queued':
          this._upsert(e.subagentId, {
            type: e.subagentType ?? 'Agent',
            description: e.description ?? '',
            status: 'queued',
            isBackground: !!e.isBackground,
            parentSubagentId: e.parentSubagentId ?? null,
            turns: 0,
            tools: 0,
            lastTool: null,
            outputPreview: ''
          });
          break;
        case 'subagent_started':
          this._update(e.subagentId, { status: 'running' });
          break;
        case 'subagent_paused':
          this._update(e.subagentId, { status: 'paused' });
          break;
        case 'subagent_resumed':
          this._update(e.subagentId, { status: 'queued' });
          break;
        case 'subagent_turn':
          this._update(e.subagentId, { turns: e.turnCount });
          break;
        case 'subagent_tool':
          this._update(e.subagentId, rec => ({ tools: rec.tools + 1, lastTool: e.toolName }));
          break;
        case 'subagent_text':
          if (e.preview != null) {
            this._update(e.subagentId, { outputPreview: e.preview });
          }
          break;
        case 'subagent_completed':
          this._update(e.subagentId, { status: 'completed', lastTool: null });
          this._scheduleHide(e.subagentId);
          break;
        case 'subagent_failed':
          this._update(e.subagentId, { status: 'failed', lastTool: null });
          this._scheduleHide(e.subagentId);
          break;
        case 'subagent_stopped':
          this._update(e.subagentId, { status: 'stopped', lastTool: null });
          this._scheduleHide(e.subagentId);
          break;
        case 'subagent_session_event': {
          const inner = e.innerEvent;
          if (!inner || !e.subagentId) break;
          if (inner.type === 'tool_execution_start') {
            this._update(e.subagentId, rec => ({ tools: rec.tools + 1, lastTool: inner.toolName ?? null }));
          }
          if (inner.type === 'agent_end') {
            this._update(e.subagentId, { lastTool: null });
          }
          break;
        }
      }
    }

    clear() {
      this.agents.clear();
      this.expanded.clear();
      this._render();
      this._stopSpinner();
    }

    // ─── internal ────────────────────────────────────────────────────────────

    _upsert(id, data) {
      this.agents.set(id, { subagentId: id, ...data });
      this._render();
      this._startSpinner();
    }

    _update(id, patchOrFn) {
      const rec = this.agents.get(id);
      if (!rec) return;
      const patch = typeof patchOrFn === 'function' ? patchOrFn(rec) : patchOrFn;
      Object.assign(rec, patch);
      this._render();
    }

    _scheduleHide(id) {
      setTimeout(() => {
        const rec = this.agents.get(id);
        if (!rec) return;
        if (rec.status === 'completed' || rec.status === 'stopped') {
          this.agents.delete(id);
          this.expanded.delete(id);
        }
        this._render();
        const anyActive = [...this.agents.values()].some(r => r.status === 'queued' || r.status === 'running' || r.status === 'paused');
        if (!anyActive) this._stopSpinner();
      }, 4000);
    }

    _build() {
      this.el = document.createElement('div');
      this.el.className = 'subagents-panel';
      this.el.style.display = 'none';
      this.container.appendChild(this.el);
    }

    _startSpinner() {
      if (this.spinnerTimer) return;
      this.spinnerTimer = setInterval(() => {
        this.spinnerFrame = (this.spinnerFrame + 1) % SPINNER_FRAMES.length;
        for (const el of this.el.querySelectorAll('.sa-spinner')) {
          el.textContent = SPINNER_FRAMES[this.spinnerFrame];
        }
      }, 80);
    }

    _stopSpinner() {
      if (!this.spinnerTimer) return;
      clearInterval(this.spinnerTimer);
      this.spinnerTimer = null;
    }

    // Build parent→children map and return ordered list (depth-first)
    _buildTree() {
      const childMap = new Map();
      for (const rec of this.agents.values()) {
        const pid = rec.parentSubagentId;
        if (pid && this.agents.has(pid)) {
          if (!childMap.has(pid)) childMap.set(pid, []);
          childMap.get(pid).push(rec.subagentId);
        }
      }

      const roots = [...this.agents.values()].filter(r => {
        return !r.parentSubagentId || !this.agents.has(r.parentSubagentId);
      });

      const ordered = [];
      const visit = (id, depth) => {
        ordered.push({ id, depth });
        for (const childId of (childMap.get(id) || [])) {
          visit(childId, depth + 1);
        }
      };
      for (const root of roots) visit(root.subagentId, 0);
      return ordered;
    }

    _rowHtml(rec, depth) {
      const isActive = rec.status === 'running';
      const isQueuedOrPaused = rec.status === 'queued' || rec.status === 'paused';

      const icon = STATUS_ICON[rec.status];
      const frame = SPINNER_FRAMES[this.spinnerFrame];
      const iconHtml = icon != null
        ? `<span class="sa-icon sa-icon-${rec.status}">${icon}</span>`
        : `<span class="sa-icon sa-spinner sa-icon-running">${frame}</span>`;

      const indent = depth > 0
        ? `<span class="sa-indent" style="width:${depth * 14}px" aria-hidden="true"></span><span class="sa-connector" aria-hidden="true">└</span>`
        : '';

      const bgBadge = rec.isBackground ? '<span class="sa-bg-badge">bg</span>' : '';

      const meta = [];
      if (rec.turns) meta.push(`⟳${rec.turns}`);
      if (rec.tools) meta.push(`${rec.tools}t`);
      if (rec.outputPreview) meta.push(fmtBytes(rec.outputPreview.length));
      const metaHtml = meta.length ? `<span class="sa-meta">${esc(meta.join(' · '))}</span>` : '';

      const toolHtml = rec.lastTool && isActive
        ? `<span class="sa-last-tool">⎿ ${esc(rec.lastTool)}…</span>`
        : '';

      // Action buttons
      const abortBtn = (isActive || isQueuedOrPaused)
        ? `<button class="sa-btn sa-abort" data-id="${esc(rec.subagentId)}" title="Abort">✕</button>`
        : '';

      const pauseBtn = rec.status === 'queued' && rec.isBackground
        ? `<button class="sa-btn sa-pause" data-id="${esc(rec.subagentId)}" title="Pause">⏸</button>`
        : '';

      const resumeBtn = rec.status === 'paused'
        ? `<button class="sa-btn sa-resume" data-id="${esc(rec.subagentId)}" title="Resume">▶</button>`
        : '';

      const prioBtn = rec.status === 'queued' && rec.isBackground
        ? `<button class="sa-btn sa-prio" data-id="${esc(rec.subagentId)}" title="Prioritize">↑</button>`
        : '';

      const hasOutput = rec.outputPreview && rec.outputPreview.length > 0;
      const isExpanded = this.expanded.has(rec.subagentId);
      const toggleBtn = hasOutput
        ? `<button class="sa-btn sa-toggle" data-id="${esc(rec.subagentId)}" title="Toggle output">${isExpanded ? '▲' : '▼'}</button>`
        : '';

      const outputHtml = hasOutput && isExpanded
        ? `<div class="sa-output">${esc(rec.outputPreview)}${rec.outputPreview.length >= 500 ? '…' : ''}</div>`
        : '';

      return `<div class="sa-row sa-status-${rec.status}">
        <div class="sa-row-main">
          ${indent}${iconHtml}
          <span class="sa-type">${esc(rec.type)}${bgBadge}</span>
          <span class="sa-desc">${esc(rec.description)}</span>
          ${metaHtml}${toolHtml}
          <span class="sa-actions">${toggleBtn}${pauseBtn}${resumeBtn}${prioBtn}${abortBtn}</span>
        </div>
        ${outputHtml}
      </div>`;
    }

    _render() {
      if (this.agents.size === 0) {
        this.el.style.display = 'none';
        return;
      }
      this.el.style.display = '';

      const running = [...this.agents.values()].filter(r => r.status === 'running').length;
      const queued  = [...this.agents.values()].filter(r => r.status === 'queued' || r.status === 'paused').length;
      const headerSub = running ? `${running} running${queued ? `, ${queued} queued` : ''}` : (queued ? `${queued} queued` : '');

      const tree = this._buildTree();
      const rows = tree.map(({ id, depth }) => {
        const rec = this.agents.get(id);
        return rec ? this._rowHtml(rec, depth) : '';
      }).join('');

      this.el.innerHTML = `
        <div class="sa-header">
          <span class="sa-header-dot">●</span> Agents
          ${headerSub ? `<span class="sa-header-sub">${esc(headerSub)}</span>` : ''}
        </div>
        <div class="sa-list">${rows}</div>`;

      for (const btn of this.el.querySelectorAll('.sa-abort')) {
        btn.addEventListener('click', () => this.onAbort?.(btn.dataset.id));
      }
      for (const btn of this.el.querySelectorAll('.sa-pause')) {
        btn.addEventListener('click', () => this.onPause?.(btn.dataset.id));
      }
      for (const btn of this.el.querySelectorAll('.sa-resume')) {
        btn.addEventListener('click', () => this.onResume?.(btn.dataset.id));
      }
      for (const btn of this.el.querySelectorAll('.sa-prio')) {
        btn.addEventListener('click', () => this.onPrioritize?.(btn.dataset.id));
      }
      for (const btn of this.el.querySelectorAll('.sa-toggle')) {
        btn.addEventListener('click', () => {
          const id = btn.dataset.id;
          if (this.expanded.has(id)) this.expanded.delete(id);
          else this.expanded.add(id);
          this._render();
        });
      }
    }
  }

  return { SubagentsPanel };
}));
