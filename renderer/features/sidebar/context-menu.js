// Floating context menu used by sidebar threads + project rows.
//
// Rendered into a fixed mount (#contextMenuMount in index.html) and driven by
// `state.contextMenu`. Items are plain { id, label, icon?, destructive?,
// separator?, disabled? } shapes, and the caller wires the action handler via
// `openContextMenu(items, position, onPick)`.
//
// The menu auto-clamps to the viewport so it never opens off-screen, and
// closes on: Esc, scroll, outside click, or after any item action.

import { state } from '../../state/store.js';
import { dom } from '../../ui/dom.js';
import { escapeHtml } from '../../lib/format.js';

let onPickHandler = null;

const MENU_OFFSET = 4;

export function openContextMenu({ items, x, y, onPick }) {
  if (!Array.isArray(items) || items.length === 0) return;
  state.contextMenu = {
    open: true,
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    items: items.slice(),
    target: null
  };
  onPickHandler = typeof onPick === 'function' ? onPick : null;
  renderContextMenu();
}

export function closeContextMenu() {
  if (!state.contextMenu?.open) return;
  state.contextMenu = { open: false, x: 0, y: 0, items: [], target: null };
  onPickHandler = null;
  renderContextMenu();
}

export function renderContextMenu() {
  const mount = dom.contextMenuMount;
  if (!mount) return;
  const { open, x, y, items } = state.contextMenu || {};
  if (!open) {
    mount.innerHTML = '';
    mount.classList.add('hidden');
    return;
  }

  const html = `
    <div class="context-menu" role="menu" data-context-menu>
      ${items
        .map((item) => {
          if (item.separator) return '<div class="context-menu-separator" role="separator"></div>';
          const cls = [
            'context-menu-item',
            item.destructive ? 'context-menu-item-danger' : '',
            item.disabled ? 'context-menu-item-disabled' : ''
          ].filter(Boolean).join(' ');
          const disabled = item.disabled ? 'aria-disabled="true" tabindex="-1"' : 'tabindex="0"';
          const icon = item.icon ? `<span class="context-menu-icon" aria-hidden="true">${item.icon}</span>` : '';
          const hint = item.hint ? `<span class="context-menu-hint">${escapeHtml(item.hint)}</span>` : '';
          return `
            <button class="${cls}" type="button" role="menuitem" data-context-menu-id="${escapeHtml(item.id)}" ${disabled}>
              ${icon}<span class="context-menu-label">${escapeHtml(item.label)}</span>${hint}
            </button>`;
        })
        .join('')}
    </div>
  `;

  mount.innerHTML = html;
  mount.classList.remove('hidden');

  const menuEl = mount.querySelector('.context-menu');
  if (!menuEl) return;
  // Position once the node is in the DOM so we can measure its dimensions
  // and clamp into the viewport — otherwise menus near the right/bottom edge
  // get clipped.
  const rect = menuEl.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(MENU_OFFSET, Math.min(x, vw - rect.width - MENU_OFFSET));
  const top = Math.max(MENU_OFFSET, Math.min(y, vh - rect.height - MENU_OFFSET));
  menuEl.style.left = `${left}px`;
  menuEl.style.top = `${top}px`;

  // Focus the first non-disabled item so keyboard users can navigate
  // immediately after the menu opens.
  const firstFocusable = menuEl.querySelector('[role="menuitem"]:not([aria-disabled="true"])');
  firstFocusable?.focus({ preventScroll: true });
}

export function bindContextMenuEvents() {
  const mount = dom.contextMenuMount;
  if (!mount) return;

  mount.addEventListener('click', (event) => {
    const item = event.target.closest('[data-context-menu-id]');
    if (!item) return;
    if (item.getAttribute('aria-disabled') === 'true') return;
    const id = item.dataset.contextMenuId;
    const handler = onPickHandler;
    closeContextMenu();
    handler?.(id);
  });

  mount.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeContextMenu();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const buttons = Array.from(mount.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"])'));
      if (!buttons.length) return;
      const i = buttons.indexOf(document.activeElement);
      const next = event.key === 'ArrowDown'
        ? buttons[(i + 1 + buttons.length) % buttons.length]
        : buttons[(i - 1 + buttons.length) % buttons.length];
      next?.focus();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      const focused = document.activeElement;
      if (focused?.matches('[role="menuitem"]')) {
        event.preventDefault();
        focused.click();
      }
    }
  });

  // Outside-click closes the menu.
  document.addEventListener('mousedown', (event) => {
    if (!state.contextMenu?.open) return;
    if (event.target.closest('[data-context-menu]')) return;
    closeContextMenu();
  });

  // Scroll outside the menu closes it — same convention as native menus.
  document.addEventListener('scroll', (event) => {
    if (!state.contextMenu?.open) return;
    if (event.target?.closest?.('[data-context-menu]')) return;
    closeContextMenu();
  }, true);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.contextMenu?.open) {
      event.preventDefault();
      closeContextMenu();
    }
  });

  window.addEventListener('blur', () => closeContextMenu());
}
