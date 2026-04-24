// Command palette UI controller.
// Depends on CoworkFuzzy (fuzzy.js) for scoring.

(function (global) {
  const fuzzy = global.CoworkFuzzy;
  if (!fuzzy) {
    console.warn('[palette] CoworkFuzzy is not loaded; palette disabled.');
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

  function createPalette({ providers = [] } = {}) {
    const overlay = document.createElement('div');
    overlay.className = 'palette-overlay hidden';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Command palette');
    overlay.innerHTML = `
      <div class="palette-card" data-role="palette-card">
        <div class="palette-input-row">
          <svg class="palette-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <circle cx="11" cy="11" r="7"/>
            <line x1="20" y1="20" x2="16.5" y2="16.5"/>
          </svg>
          <input type="text" class="palette-input" placeholder="Type a command…" autocomplete="off" spellcheck="false" data-role="palette-input">
          <kbd class="palette-esc">esc</kbd>
        </div>
        <div class="palette-results" role="listbox" aria-label="Commands" data-role="palette-results"></div>
        <div class="palette-footer">
          <span><kbd>↑</kbd> <kbd>↓</kbd> navigate</span>
          <span><kbd>↵</kbd> run</span>
          <span><kbd>esc</kbd> close</span>
        </div>
      </div>
    `;

    const input = overlay.querySelector('[data-role="palette-input"]');
    const resultsEl = overlay.querySelector('[data-role="palette-results"]');
    const card = overlay.querySelector('[data-role="palette-card"]');

    let visible = false;
    let active = 0;
    let scored = [];

    function buildItems() {
      const collected = [];
      for (const provider of providers) {
        try {
          const items = provider() || [];
          for (const item of items) {
            if (!item || typeof item.label !== 'string' || typeof item.run !== 'function') continue;
            collected.push({
              id: item.id || `${item.label}-${collected.length}`,
              label: item.label,
              hint: item.hint || '',
              group: item.group || '',
              keywords: item.keywords ? String(item.keywords) : '',
              shortcut: item.shortcut || '',
              disabled: Boolean(item.disabled),
              run: item.run
            });
          }
        } catch (err) {
          console.warn('[palette] provider threw', err);
        }
      }
      return collected;
    }

    function render() {
      const query = input.value.trim();
      const items = buildItems();
      if (!query) {
        scored = items.map((item, index) => ({ item, score: -index, indices: [] }));
      } else {
        const searchable = items.map((item) => ({
          ...item,
          _searchText: [item.label, item.hint, item.group, item.keywords].filter(Boolean).join(' ')
        }));
        scored = fuzzy.rankItems(query, searchable, (entry) => entry._searchText);
      }

      if (!scored.length) {
        resultsEl.innerHTML = '<div class="palette-empty">No matching commands.</div>';
        return;
      }

      active = Math.min(active, scored.length - 1);

      resultsEl.innerHTML = scored
        .map((entry, index) => {
          const item = entry.item;
          const labelHtml = entry.indices?.length
            ? fuzzy.highlightHtml(item.label, entry.indices.filter((i) => i < item.label.length), escapeHtml)
            : escapeHtml(item.label);
          const hint = item.hint ? `<span class="palette-hint">${escapeHtml(item.hint)}</span>` : '';
          const group = item.group ? `<span class="palette-group">${escapeHtml(item.group)}</span>` : '';
          const shortcut = item.shortcut ? `<kbd class="palette-kbd">${escapeHtml(item.shortcut)}</kbd>` : '';
          const disabled = item.disabled ? ' data-disabled="1"' : '';
          return `
            <div class="palette-item${index === active ? ' active' : ''}" role="option"${index === active ? ' aria-selected="true"' : ''} data-index="${index}"${disabled}>
              <div class="palette-item-main">
                <span class="palette-item-label">${labelHtml}</span>
                ${hint}
              </div>
              <div class="palette-item-meta">${group}${shortcut}</div>
            </div>
          `;
        })
        .join('');

      const activeEl = resultsEl.querySelector('.palette-item.active');
      if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
    }

    function run(index) {
      const entry = scored[index];
      if (!entry || entry.item.disabled) return;
      close();
      try {
        entry.item.run();
      } catch (err) {
        console.error('[palette] command failed', err);
      }
    }

    function open(prefill = '') {
      if (!document.body.contains(overlay)) document.body.appendChild(overlay);
      overlay.classList.remove('hidden');
      visible = true;
      active = 0;
      input.value = prefill;
      render();
      requestAnimationFrame(() => input.focus());
    }

    function close() {
      overlay.classList.add('hidden');
      visible = false;
      input.value = '';
    }

    function toggle() {
      if (visible) close();
      else open();
    }

    input.addEventListener('input', () => {
      active = 0;
      render();
    });

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (scored.length) {
          active = (active + 1) % scored.length;
          render();
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (scored.length) {
          active = (active - 1 + scored.length) % scored.length;
          render();
        }
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        run(active);
      }
    });

    resultsEl.addEventListener('mousemove', (event) => {
      const target = event.target.closest('[data-index]');
      if (!target) return;
      const next = Number(target.dataset.index);
      if (Number.isInteger(next) && next !== active) {
        active = next;
        render();
      }
    });

    resultsEl.addEventListener('click', (event) => {
      const target = event.target.closest('[data-index]');
      if (!target) return;
      const index = Number(target.dataset.index);
      if (Number.isInteger(index)) run(index);
    });

    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) close();
    });

    return {
      open,
      close,
      toggle,
      isVisible: () => visible,
      refresh: () => { if (visible) render(); },
      element: overlay,
      cardElement: card
    };
  }

  global.CoworkPalette = { createPalette };
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this));
