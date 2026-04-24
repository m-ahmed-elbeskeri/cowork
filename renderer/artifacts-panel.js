// Right-side slide-in pane that previews detected artifacts.
// Depends on CoworkArtifacts.buildPreviewHtml.

(function (global) {
  const artifacts = global.CoworkArtifacts;
  if (!artifacts) {
    console.warn('[artifacts-panel] CoworkArtifacts missing; pane disabled.');
    return;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ── LCS-based character-level diff ─────────────────────────────────────────
  // Returns an array of {text, type} where type is 'same'|'add'|'remove'.
  // Works on strings up to ~2000 chars; beyond that falls back to line diff.
  function lcsCharDiff(oldStr, newStr) {
    const a = String(oldStr || '');
    const b = String(newStr || '');

    // For large inputs use line-level diff to avoid O(n²) blow-up
    if (a.length * b.length > 800000) {
      return lcsLineDiff(a, b);
    }

    const m = a.length, n = b.length;
    // Build LCS table
    const dp = [];
    for (let i = 0; i <= m; i++) { dp[i] = new Uint32Array(n + 1); }
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
    // Backtrack
    const ops = [];
    let i = m, j = n;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
        ops.push({ text: a[i - 1], type: 'same' }); i--; j--;
      } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
        ops.push({ text: b[j - 1], type: 'add' }); j--;
      } else {
        ops.push({ text: a[i - 1], type: 'remove' }); i--;
      }
    }
    ops.reverse();
    return mergeOps(ops);
  }

  function lcsLineDiff(oldStr, newStr) {
    const a = oldStr.split('\n');
    const b = newStr.split('\n');
    const m = a.length, n = b.length;
    const dp = [];
    for (let i = 0; i <= m; i++) { dp[i] = new Uint32Array(n + 1); }
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
    const ops = [];
    let i = m, j = n;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
        ops.push({ text: a[i - 1] + '\n', type: 'same' }); i--; j--;
      } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
        ops.push({ text: b[j - 1] + '\n', type: 'add' }); j--;
      } else {
        ops.push({ text: a[i - 1] + '\n', type: 'remove' }); i--;
      }
    }
    ops.reverse();
    return mergeOps(ops);
  }

  function mergeOps(ops) {
    const out = [];
    for (const op of ops) {
      if (out.length && out[out.length - 1].type === op.type) {
        out[out.length - 1].text += op.text;
      } else {
        out.push({ text: op.text, type: op.type });
      }
    }
    return out;
  }

  function renderDiff(oldCode, newCode) {
    const ops = lcsCharDiff(oldCode, newCode);
    return ops.map(op => {
      const escaped = escapeHtml(op.text);
      if (op.type === 'same') return escaped;
      if (op.type === 'add') return `<span style="background:#1a4a1a;color:#98c379;">${escaped}</span>`;
      return `<span style="background:#4a1a1a;color:#e06c75;text-decoration:line-through;">${escaped}</span>`;
    }).join('');
  }

  // ── Download helper ──────────────────────────────────────────────────────────
  function downloadBlob(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  }

  function downloadArtifact(artifact) {
    const { kind, code, title } = artifact;
    const safe = (title || 'artifact').replace(/[^a-z0-9_\-. ]/gi, '_').trim();
    if (kind === 'html' || kind === 'react' || kind === 'javascript' || kind === 'python') {
      const previewHtml = artifacts.buildPreviewHtml(artifact);
      if (kind === 'javascript') return downloadBlob(safe + '.js', code, 'text/javascript');
      if (kind === 'python') return downloadBlob(safe + '.py', code, 'text/x-python');
      return downloadBlob(safe + '.html', previewHtml, 'text/html');
    }
    if (kind === 'svg') return downloadBlob(safe + '.svg', code, 'image/svg+xml');
    if (kind === 'mermaid') return downloadBlob(safe + '.md', '```mermaid\n' + code + '\n```', 'text/markdown');
    if (kind === 'csv') return downloadBlob(safe + '.csv', code, 'text/csv');
    downloadBlob(safe + '.txt', code, 'text/plain');
  }

  // ── Eyebrow label ────────────────────────────────────────────────────────────
  function kindLabel(artifact) {
    const k = artifact.kind;
    if (k === 'mermaid') return 'Diagram · mermaid';
    if (k === 'svg') return 'Vector · svg';
    if (k === 'react') return 'React · ' + artifact.lang;
    if (k === 'javascript') return 'JavaScript · ' + artifact.lang;
    if (k === 'python') return 'Python · ' + artifact.lang;
    if (k === 'csv') return 'CSV table';
    return 'Markup · ' + artifact.lang;
  }

  // ── Icons ────────────────────────────────────────────────────────────────────
  const ICON_FULLSCREEN = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
    <polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/>
    <line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>
  </svg>`;
  const ICON_DOWNLOAD = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
    <polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>
  </svg>`;
  const ICON_CLOSE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
    <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
  </svg>`;
  const ICON_COPY = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
    <rect x="9" y="9" width="12" height="12" rx="2"/>
    <path d="M5 15V5a2 2 0 0 1 2-2h10"/>
  </svg>`;

  function createArtifactsPanel() {
    // ── Version history store ────────────────────────────────────────────────
    // Map<artifactId, Array<{code, timestamp, version}>>
    const versionHistory = new Map();

    function recordVersion(id, code) {
      if (!versionHistory.has(id)) versionHistory.set(id, []);
      const hist = versionHistory.get(id);
      if (hist.length && hist[hist.length - 1].code === code) return;
      hist.push({ code, timestamp: Date.now(), version: hist.length + 1 });
    }

    // ── Panel DOM ────────────────────────────────────────────────────────────
    const panel = document.createElement('aside');
    panel.className = 'artifacts-panel hidden';
    panel.setAttribute('role', 'complementary');
    panel.setAttribute('aria-label', 'Artifact preview');
    panel.innerHTML = `
      <div class="artifacts-head">
        <div class="artifacts-head-copy">
          <span class="artifacts-eyebrow" data-role="artifact-kind">Preview</span>
          <h2 class="artifacts-title" data-role="artifact-title">Artifact</h2>
        </div>
        <div class="artifacts-head-actions">
          <div class="artifacts-tabs" role="tablist" aria-label="Artifact view mode">
            <button type="button" class="artifacts-tab active" data-tab="preview" role="tab" aria-selected="true">Preview</button>
            <button type="button" class="artifacts-tab" data-tab="code" role="tab" aria-selected="false">Code</button>
            <button type="button" class="artifacts-tab" data-tab="edit" role="tab" aria-selected="false">Edit</button>
            <button type="button" class="artifacts-tab" data-tab="history" role="tab" aria-selected="false">History</button>
          </div>
          <button type="button" class="ghost-icon-btn" data-role="artifact-fullscreen" title="Full screen" aria-label="Full screen">${ICON_FULLSCREEN}</button>
          <button type="button" class="ghost-icon-btn" data-role="artifact-download" title="Download" aria-label="Download artifact">${ICON_DOWNLOAD}</button>
          <button type="button" class="ghost-icon-btn" data-role="artifact-copy" title="Copy source" aria-label="Copy source code">${ICON_COPY}</button>
          <button type="button" class="ghost-icon-btn" data-role="artifact-close" title="Close (Esc)" aria-label="Close panel">${ICON_CLOSE}</button>
        </div>
      </div>
      <div class="artifacts-nav" data-role="artifact-nav"></div>
      <div class="artifacts-body" data-role="artifact-body">
        <iframe class="artifacts-preview" data-role="artifact-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Artifact preview"></iframe>
        <pre class="artifacts-code hidden" data-role="artifact-code"></pre>
        <div class="artifacts-edit hidden" data-role="artifact-edit">
          <div class="artifacts-edit-split">
            <div class="artifacts-edit-left">
              <textarea class="artifacts-edit-textarea" data-role="artifact-edit-area" spellcheck="false" aria-label="Edit artifact source"></textarea>
              <div class="artifacts-edit-actions">
                <button type="button" class="artifacts-edit-save" data-role="artifact-edit-save">Save as new version</button>
                <span class="artifacts-edit-hint">Changes are discarded if not saved</span>
              </div>
            </div>
            <iframe class="artifacts-edit-preview" data-role="artifact-edit-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Live edit preview"></iframe>
          </div>
        </div>
        <div class="artifacts-history hidden" data-role="artifact-history">
          <div class="artifacts-history-list" data-role="artifact-history-list"></div>
          <div class="artifacts-history-detail hidden" data-role="artifact-history-detail">
            <div class="artifacts-history-detail-actions">
              <button type="button" class="ghost-icon-btn artifacts-history-back" data-role="artifact-history-back" title="Back to list" aria-label="Back to version list">← Back</button>
            </div>
            <pre class="artifacts-history-code" data-role="artifact-history-code"></pre>
          </div>
        </div>
      </div>
    `;

    const eyebrow    = panel.querySelector('[data-role="artifact-kind"]');
    const titleEl    = panel.querySelector('[data-role="artifact-title"]');
    const frame      = panel.querySelector('[data-role="artifact-frame"]');
    const codeEl     = panel.querySelector('[data-role="artifact-code"]');
    const navEl      = panel.querySelector('[data-role="artifact-nav"]');
    const editPane   = panel.querySelector('[data-role="artifact-edit"]');
    const editArea   = panel.querySelector('[data-role="artifact-edit-area"]');
    const editFrame  = panel.querySelector('[data-role="artifact-edit-frame"]');
    const histPane   = panel.querySelector('[data-role="artifact-history"]');
    const histList   = panel.querySelector('[data-role="artifact-history-list"]');
    const histDetail = panel.querySelector('[data-role="artifact-history-detail"]');
    const histCode   = panel.querySelector('[data-role="artifact-history-code"]');
    const tabs       = panel.querySelectorAll('.artifacts-tab');

    let current   = [];
    let activeId  = null;
    let activeTab = 'preview';
    let visible   = false;
    let editDebounceTimer = null;

    // ── Full-screen dialog ───────────────────────────────────────────────────
    let fsDialog = null;
    let fsFrame  = null;

    function ensureDialog() {
      if (fsDialog) return;
      fsDialog = document.createElement('dialog');
      fsDialog.className = 'artifacts-fullscreen-dialog';
      fsDialog.setAttribute('aria-label', 'Artifact full screen');
      fsDialog.innerHTML = `
        <div class="artifacts-fs-head">
          <span class="artifacts-fs-title" data-role="fs-title"></span>
          <button type="button" class="ghost-icon-btn" data-role="fs-close" title="Close full screen (Esc)" aria-label="Close full screen">${ICON_CLOSE}</button>
        </div>
        <iframe class="artifacts-fs-frame" data-role="fs-frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Artifact full screen preview"></iframe>
      `;
      document.body.appendChild(fsDialog);
      fsFrame = fsDialog.querySelector('[data-role="fs-frame"]');

      fsDialog.querySelector('[data-role="fs-close"]').addEventListener('click', () => {
        fsDialog.close();
      });
      fsDialog.addEventListener('click', (e) => {
        // Click on backdrop (the dialog element itself, not its content)
        if (e.target === fsDialog) fsDialog.close();
      });
      // Fallback for browsers without <dialog> support
      if (typeof fsDialog.showModal !== 'function') {
        fsDialog.style.cssText = 'display:none;position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,0.85);border:none;padding:0;margin:0;width:100%;height:100%;';
        fsDialog.showModal = function () { fsDialog.style.display = 'flex'; fsDialog.style.flexDirection = 'column'; };
        fsDialog.close = function () { fsDialog.style.display = 'none'; };
      }
    }

    function openFullscreen() {
      const artifact = current.find(a => a.id === activeId);
      if (!artifact) return;
      ensureDialog();
      const titleNode = fsDialog.querySelector('[data-role="fs-title"]');
      if (titleNode) titleNode.textContent = artifact.title;
      fsFrame.srcdoc = artifacts.buildPreviewHtml(artifact);
      try { fsDialog.showModal(); } catch { fsDialog.style.display = 'flex'; }
    }

    // ── Render helpers ───────────────────────────────────────────────────────
    function showPanes() {
      frame.classList.toggle('hidden', activeTab !== 'preview');
      codeEl.classList.toggle('hidden', activeTab !== 'code');
      editPane.classList.toggle('hidden', activeTab !== 'edit');
      histPane.classList.toggle('hidden', activeTab !== 'history');
    }

    function renderHistory() {
      const artifact = current.find(a => a.id === activeId);
      if (!artifact) { histList.innerHTML = '<p style="padding:16px;color:#888;">No history.</p>'; return; }

      const hist = versionHistory.get(artifact.id) || [];
      histDetail.classList.add('hidden');
      histList.classList.remove('hidden');

      if (!hist.length) {
        histList.innerHTML = '<p style="padding:16px;color:#888;">No saved versions yet.</p>';
        return;
      }

      const currentCode = hist[hist.length - 1].code;

      histList.innerHTML = hist.map((entry, idx) => {
        const d = new Date(entry.timestamp);
        const label = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
          ' — v' + entry.version;
        const isCurrent = idx === hist.length - 1;
        return `<div class="artifacts-history-item${isCurrent ? ' current' : ''}" data-hist-idx="${idx}">
          <span class="artifacts-history-label">${escapeHtml(label)}${isCurrent ? ' <em>(current)</em>' : ''}</span>
          <div class="artifacts-history-item-actions">
            <button type="button" class="artifacts-hist-btn" data-action="view" data-hist-idx="${idx}" title="View this version">View</button>
            ${!isCurrent ? `<button type="button" class="artifacts-hist-btn" data-action="diff" data-hist-idx="${idx}" data-base-code="${escapeHtml(currentCode)}" title="Diff against current">Diff</button>` : ''}
          </div>
        </div>`;
      }).join('');
    }

    function showHistoryDetail(content, isHtml) {
      histList.classList.add('hidden');
      histDetail.classList.remove('hidden');
      if (isHtml) {
        histCode.innerHTML = content;
      } else {
        histCode.textContent = content;
      }
    }

    function renderEditPane() {
      const artifact = current.find(a => a.id === activeId);
      if (!artifact) return;
      editArea.value = artifact.code;
      editFrame.srcdoc = artifacts.buildPreviewHtml(artifact);
    }

    function render() {
      if (!current.length) {
        eyebrow.textContent = 'Preview';
        titleEl.textContent = 'No artifact selected';
        navEl.innerHTML = '';
        frame.srcdoc = '<html><body style="margin:0;padding:24px;font-family:system-ui;color:#666">No artifact selected.</body></html>';
        codeEl.textContent = '';
        showPanes();
        return;
      }
      const artifact = current.find(a => a.id === activeId) || current[0];
      activeId = artifact.id;

      eyebrow.textContent = kindLabel(artifact);
      titleEl.textContent = artifact.title;
      frame.srcdoc = artifacts.buildPreviewHtml(artifact);
      codeEl.textContent = artifact.code;

      navEl.innerHTML = current.length > 1
        ? current.map((a, i) => `
            <button type="button" class="artifact-chip${a.id === activeId ? ' active' : ''}" data-artifact-id="${escapeHtml(a.id)}" title="${escapeHtml(a.title)}">
              <span class="artifact-chip-dot artifact-chip-dot-${escapeHtml(a.kind)}"></span>
              <span class="artifact-chip-label">${i + 1}. ${escapeHtml(a.title)}</span>
            </button>`).join('')
        : '';

      tabs.forEach(tab => {
        const active = tab.dataset.tab === activeTab;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-selected', String(active));
      });

      showPanes();

      if (activeTab === 'history') renderHistory();
      if (activeTab === 'edit') renderEditPane();
    }

    // ── Live edit debounce ───────────────────────────────────────────────────
    editArea.addEventListener('input', () => {
      clearTimeout(editDebounceTimer);
      editDebounceTimer = setTimeout(() => {
        const artifact = current.find(a => a.id === activeId);
        if (!artifact) return;
        const tempArtifact = Object.assign({}, artifact, { code: editArea.value });
        editFrame.srcdoc = artifacts.buildPreviewHtml(tempArtifact);
      }, 300);
    });

    // ── setArtifacts ─────────────────────────────────────────────────────────
    function setArtifacts(list, { openId } = {}) {
      current = Array.isArray(list) ? list : [];
      // Record versions for new/changed code
      current.forEach(a => recordVersion(a.id, a.code));

      if (!current.length) {
        activeId = null;
      } else if (openId && current.some(a => a.id === openId)) {
        activeId = openId;
      } else if (!current.some(a => a.id === activeId)) {
        activeId = current[0].id;
      }
      render();
    }

    function openTo(artifactId) {
      if (!document.body.contains(panel)) document.body.appendChild(panel);
      panel.classList.remove('hidden');
      document.body.classList.add('artifacts-open');
      if (artifactId) activeId = artifactId;
      visible = true;
      activeTab = 'preview';
      render();
    }

    function close() {
      panel.classList.add('hidden');
      document.body.classList.remove('artifacts-open');
      visible = false;
    }

    function toggle() {
      if (visible) close();
      else openTo(activeId);
    }

    // ── Event delegation ─────────────────────────────────────────────────────
    panel.addEventListener('click', async (event) => {
      // Tab switching
      const tabBtn = event.target.closest('.artifacts-tab');
      if (tabBtn) {
        const prevTab = activeTab;
        activeTab = tabBtn.dataset.tab || 'preview';
        // If leaving edit without saving, restore pane state (just re-render)
        if (prevTab === 'edit' && activeTab !== 'edit') {
          // Edits discarded
        }
        render();
        return;
      }

      // Close button
      if (event.target.closest('[data-role="artifact-close"]')) { close(); return; }

      // Fullscreen
      if (event.target.closest('[data-role="artifact-fullscreen"]')) { openFullscreen(); return; }

      // Download
      if (event.target.closest('[data-role="artifact-download"]')) {
        const artifact = current.find(a => a.id === activeId);
        if (artifact) downloadArtifact(artifact);
        return;
      }

      // Copy
      if (event.target.closest('[data-role="artifact-copy"]')) {
        const artifact = current.find(a => a.id === activeId);
        if (!artifact) return;
        try { await navigator.clipboard.writeText(artifact.code); flashCopy(panel); } catch { /* silent */ }
        return;
      }

      // Navigation chips
      const chip = event.target.closest('[data-artifact-id]');
      if (chip) {
        activeId = chip.dataset.artifactId;
        if (activeTab === 'edit') editPane.querySelector('[data-role="artifact-edit-area"]').value = '';
        render();
        return;
      }

      // Save as new version (Edit tab)
      if (event.target.closest('[data-role="artifact-edit-save"]')) {
        const artifact = current.find(a => a.id === activeId);
        if (!artifact) return;
        const newCode = editArea.value;
        // Update code in current list
        artifact.code = newCode;
        recordVersion(artifact.id, newCode);
        frame.srcdoc = artifacts.buildPreviewHtml(artifact);
        codeEl.textContent = newCode;
        flashSave(panel);
        return;
      }

      // History back button
      if (event.target.closest('[data-role="artifact-history-back"]')) {
        histDetail.classList.add('hidden');
        histList.classList.remove('hidden');
        return;
      }

      // History view / diff buttons
      const histBtn = event.target.closest('.artifacts-hist-btn');
      if (histBtn) {
        const artifact = current.find(a => a.id === activeId);
        if (!artifact) return;
        const hist = versionHistory.get(artifact.id) || [];
        const idx = parseInt(histBtn.dataset.histIdx, 10);
        const entry = hist[idx];
        if (!entry) return;
        const action = histBtn.dataset.action;
        if (action === 'view') {
          showHistoryDetail(entry.code, false);
        } else if (action === 'diff') {
          const currentCode = hist[hist.length - 1].code;
          const diffHtml = renderDiff(entry.code, currentCode);
          showHistoryDetail(diffHtml, true);
        }
        return;
      }
    });

    // Keyboard: Escape closes panel
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && visible && !(fsDialog && fsDialog.open)) close();
    });

    return {
      setArtifacts,
      openTo,
      close,
      toggle,
      isVisible: () => visible,
      activeArtifactId: () => activeId,
      element: panel,
      // Exposed for testing
      _lcsCharDiff: lcsCharDiff,
      _versionHistory: versionHistory
    };
  }

  function flashCopy(panel) {
    const btn = panel.querySelector('[data-role="artifact-copy"]');
    if (!btn) return;
    btn.classList.add('copied');
    setTimeout(() => btn.classList.remove('copied'), 600);
  }

  function flashSave(panel) {
    const btn = panel.querySelector('[data-role="artifact-edit-save"]');
    if (!btn) return;
    const orig = btn.textContent;
    btn.textContent = 'Saved!';
    btn.disabled = true;
    setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 1000);
  }

  global.CoworkArtifactsPanel = { createArtifactsPanel };
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this));
