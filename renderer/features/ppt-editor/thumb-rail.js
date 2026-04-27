// Left rail — slide thumbnails with derived titles and drag-to-reorder.
//
// Each row shows: ordinal (1,2,3…), thumbnail SVG, derived title (first
// non-empty text on the slide), and a hidden kebab on hover. Clicking
// selects; dragging onto another row reorders via presentation_reorder_slide.

import { state, render } from '../../state/store.js';
import { renderSlideToSvg } from './canvas.js';
import { deriveSlideTitle } from './deck-view-model.js';
import { icons } from './icons.js';

export function renderThumbRail(deck, activeIndex) {
  if (!deck || !Array.isArray(deck.slides) || !deck.slides.length) {
    return '<div class="ppt-thumb-empty">No slides yet.</div>';
  }
  const reorder = state.pptEditor.reorderState;
  const rows = deck.slides.map((s, i) => {
    const title = deriveSlideTitle(s.view) || `Slide ${i + 1}`;
    const isActive = i === activeIndex ? ' is-active' : '';
    const isDragging = reorder && reorder.fromIndex === i ? ' is-dragging' : '';
    const isDropBefore = reorder && reorder.toIndex === i && reorder.fromIndex !== i ? ' is-drop-target' : '';
    return [
      `<div class="ppt-thumb-row${isActive}${isDragging}${isDropBefore}" `,
      `data-slide-index="${i}" data-slide-id="${escAttr(s.slideId)}" `,
      `draggable="true" role="button" tabindex="0" `,
      `aria-label="${escAttr(`Slide ${i + 1}: ${title}`)}" aria-current="${i === activeIndex ? 'true' : 'false'}">`,
      `<span class="ppt-thumb-num">${i + 1}</span>`,
      `<div class="ppt-thumb-svg" aria-hidden="true">${renderSlideToSvg(s.view, deck, {})}</div>`,
      `<div class="ppt-thumb-meta">`,
      `<span class="ppt-thumb-title" title="${escAttr(title)}">${escHtml(truncate(title, 40))}</span>`,
      `</div>`,
      `<button type="button" class="ppt-thumb-kebab" data-action="thumb-menu" data-slide-id="${escAttr(s.slideId)}" aria-label="Slide options">${icons.drag({ size: 14 })}</button>`,
      `</div>`
    ].join('');
  }).join('');
  return [
    '<div class="ppt-thumb-list" role="listbox" aria-label="Slides">',
    rows,
    '</div>',
    `<button type="button" class="ppt-thumb-addbtn" data-action="add-slide">${icons.plus({ size: 14 })}<span>New slide</span></button>`
  ].join('');
}

// Wire pointer events for click-to-select, drag-to-reorder, kebab menu.
// runOperation is passed in so we don't pull in index.js (avoids circular).
export function bindThumbRail(rail, { runOperation, onSelect }) {
  if (!rail) return () => {};

  function getRow(target) {
    return target.closest('[data-slide-index]');
  }

  function onClick(e) {
    if (e.target.closest('[data-action="thumb-menu"]')) return;
    if (e.target.closest('[data-action="add-slide"]')) {
      void runOperation({ op: 'addSlide', title: 'New slide', body: [''] });
      return;
    }
    const row = getRow(e.target);
    if (!row) return;
    const idx = Number(row.getAttribute('data-slide-index'));
    if (Number.isInteger(idx) && onSelect) onSelect(idx);
  }

  function onKeydown(e) {
    const row = getRow(e.target);
    if (!row) return;
    if (e.key === 'Enter' || e.key === ' ') {
      const idx = Number(row.getAttribute('data-slide-index'));
      if (Number.isInteger(idx) && onSelect) onSelect(idx);
      e.preventDefault();
    }
  }

  function onDragStart(e) {
    const row = getRow(e.target);
    if (!row) return;
    const idx = Number(row.getAttribute('data-slide-index'));
    state.pptEditor.reorderState = { fromIndex: idx, toIndex: idx };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(idx));
    render();
  }

  function onDragOver(e) {
    if (!state.pptEditor.reorderState) return;
    const row = getRow(e.target);
    if (!row) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const idx = Number(row.getAttribute('data-slide-index'));
    if (state.pptEditor.reorderState.toIndex !== idx) {
      state.pptEditor.reorderState.toIndex = idx;
      render();
    }
  }

  async function onDrop(e) {
    const drag = state.pptEditor.reorderState;
    if (!drag) return;
    e.preventDefault();
    const { fromIndex, toIndex } = drag;
    state.pptEditor.reorderState = null;
    if (fromIndex === toIndex) { render(); return; }
    const deck = state.pptEditor.deck;
    if (!deck) return;
    const slide = deck.slides[fromIndex];
    if (!slide) return;
    await runOperation({ op: 'reorderSlide', slideId: slide.slideId, toIndex });
  }

  function onDragEnd() {
    if (state.pptEditor.reorderState) {
      state.pptEditor.reorderState = null;
      render();
    }
  }

  rail.addEventListener('click', onClick);
  rail.addEventListener('keydown', onKeydown);
  rail.addEventListener('dragstart', onDragStart);
  rail.addEventListener('dragover', onDragOver);
  rail.addEventListener('drop', onDrop);
  rail.addEventListener('dragend', onDragEnd);

  return () => {
    rail.removeEventListener('click', onClick);
    rail.removeEventListener('keydown', onKeydown);
    rail.removeEventListener('dragstart', onDragStart);
    rail.removeEventListener('dragover', onDragOver);
    rail.removeEventListener('drop', onDrop);
    rail.removeEventListener('dragend', onDragEnd);
  };
}

function truncate(s, n) {
  if (!s) return '';
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function escHtml(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function escAttr(s) { return escHtml(s).replace(/"/g, '&quot;'); }
