// Read-only modal that renders the current shortcut registry.
// Depends on CoworkShortcuts (shortcuts.js).

(function (global) {
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function createShortcutsPanel({ registry }) {
    if (!registry) throw new Error('Shortcuts panel requires a registry.');

    const overlay = document.createElement('div');
    overlay.className = 'shortcuts-overlay hidden';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Keyboard shortcuts');
    overlay.innerHTML = `
      <div class="shortcuts-card">
        <div class="shortcuts-header">
          <h2>Keyboard shortcuts</h2>
          <button class="ghost-icon-btn" type="button" data-role="shortcuts-close" title="Close shortcuts">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
        <div class="shortcuts-body" data-role="shortcuts-body"></div>
      </div>
    `;

    const body = overlay.querySelector('[data-role="shortcuts-body"]');
    let visible = false;

    function render() {
      const grouped = registry.groups();
      if (!grouped.length) {
        body.innerHTML = '<p class="shortcuts-empty">No shortcuts registered.</p>';
        return;
      }

      body.innerHTML = grouped
        .map(({ group, items }) => {
          const rows = items
            .map((item) => {
              const parts = item.display
                .split(/(?<=\D)(?=\D)|(?<=[^+])\+/)
                .filter(Boolean);
              const kbd = parts.map((part) => `<kbd>${escapeHtml(part.replace('+', ''))}</kbd>`).join(' ');
              return `
                <tr>
                  <td>${escapeHtml(item.label || item.id)}</td>
                  <td class="shortcut-keys">${kbd || `<kbd>${escapeHtml(item.display)}</kbd>`}</td>
                </tr>
              `;
            })
            .join('');
          return `
            <section class="shortcuts-group">
              <h3>${escapeHtml(group)}</h3>
              <table class="shortcuts-table">
                <tbody>${rows}</tbody>
              </table>
            </section>
          `;
        })
        .join('');
    }

    function open() {
      if (!document.body.contains(overlay)) document.body.appendChild(overlay);
      render();
      overlay.classList.remove('hidden');
      visible = true;
    }

    function close() {
      overlay.classList.add('hidden');
      visible = false;
    }

    function toggle() {
      if (visible) close();
      else open();
    }

    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) close();
    });

    overlay.addEventListener('click', (event) => {
      if (event.target.closest('[data-role="shortcuts-close"]')) close();
    });

    return {
      open,
      close,
      toggle,
      isVisible: () => visible,
      element: overlay
    };
  }

  global.CoworkShortcutsPanel = { createShortcutsPanel };
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this));
