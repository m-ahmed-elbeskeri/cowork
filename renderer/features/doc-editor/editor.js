// Paragraph-stream contentEditable surface.
//
// Each paragraph in DocSnapshot.paragraphs renders as one HTML element
// (<h1>/<h2>/<h3> for headings, <li> wrapped in <ul> for list items, <p>
// for everything else). The whole editor is one contentEditable container,
// not per-paragraph editables, so native cursor-up/down works across
// paragraphs and Enter splits paragraphs the way users expect.
//
// On blur OR after a debounce, we walk the DOM and reconcile against the
// last-known DocSnapshot:
//   - For each paragraph element with data-paragraph-id matching a known
//     id, if its inline run-html differs we issue setParagraphText.
//   - If structural shape changed (paragraphs added/removed/reordered),
//     reconcile via insertParagraph / deleteParagraph / moveParagraph.
//
// Format toolbar buttons (Bold/Italic/Heading/List) operate on the
// current selection and re-issue the relevant op. We call them
// "intent ops" — the visual change happens server-side and lands back
// via doc:patch SSE.

import { state, render } from '../../state/store.js';
import { applyOperation } from './services.js';
import {
  styleToTag,
  isListStyle,
  runsToInlineHtml,
  inlineDomToRuns,
  paragraphPlainText,
  KNOWN_STYLES
} from './doc-view-model.js';
import { icons } from './icons.js';

let surfaceEl = null;
let toolbarEl = null;
let mountedDocId = null;
let mountedRev = -1;
let pendingFlushTimer = null;
let unbindHandlers = null;

const FLUSH_DEBOUNCE_MS = 350;

// Bind the editor to the given mount element. Re-bindable; call again to
// re-render after a doc:patch SSE event. Returns an unbind() function.
export function bindEditor(mount) {
  surfaceEl = mount.querySelector('[data-role="doc-surface"]');
  toolbarEl = mount.querySelector('[data-role="doc-toolbar"]');
  if (!surfaceEl) return () => {};

  if (unbindHandlers) unbindHandlers();

  surfaceEl.addEventListener('input', onInput);
  surfaceEl.addEventListener('blur', onBlur, true);
  surfaceEl.addEventListener('keydown', onKeydown);
  surfaceEl.addEventListener('paste', onPaste);

  if (toolbarEl) {
    toolbarEl.addEventListener('click', onToolbarClick);
  }

  unbindHandlers = () => {
    surfaceEl.removeEventListener('input', onInput);
    surfaceEl.removeEventListener('blur', onBlur, true);
    surfaceEl.removeEventListener('keydown', onKeydown);
    surfaceEl.removeEventListener('paste', onPaste);
    if (toolbarEl) toolbarEl.removeEventListener('click', onToolbarClick);
    if (pendingFlushTimer) { clearTimeout(pendingFlushTimer); pendingFlushTimer = null; }
  };

  return unbindHandlers;
}

// Called by the orchestrator after a doc:patch SSE arrives or on initial
// mount. Renders paragraphs into the surface; preserves cursor across
// re-renders by stashing/restoring a (paragraphId, offset) tuple.
export function renderEditor(doc) {
  if (!surfaceEl) return;
  if (!doc || !Array.isArray(doc.paragraphs)) {
    surfaceEl.innerHTML = '<p class="doc-empty">No content</p>';
    return;
  }

  // Skip work if the snapshot hasn't actually changed since last render.
  // We use a simple structural fingerprint (paragraph ids + run text).
  const rev = doc.docId + ':' + doc.paragraphs.map((p) => p.id + ':' + paragraphPlainText(p).length).join('|');
  if (mountedDocId === doc.docId && rev === mountedRev) {
    syncToolbarState();
    return;
  }

  const cursor = captureCursor();
  surfaceEl.innerHTML = paragraphsToHtml(doc.paragraphs);
  mountedDocId = doc.docId;
  mountedRev = rev;
  restoreCursor(cursor);
  syncToolbarState();
}

function paragraphsToHtml(paragraphs) {
  // Group consecutive list items into a single <ul>.
  const out = [];
  let listOpen = false;
  for (const p of paragraphs) {
    const isList = isListStyle(p.style);
    if (isList && !listOpen) { out.push('<ul class="doc-list">'); listOpen = true; }
    if (!isList && listOpen) { out.push('</ul>'); listOpen = false; }
    out.push(paragraphHtml(p));
  }
  if (listOpen) out.push('</ul>');
  return out.join('');
}

function paragraphHtml(p) {
  const tag = styleToTag(p.style);
  const align = p.alignment ? ` style="text-align:${escAttr(mapAlign(p.alignment))}"` : '';
  const cls = `doc-p doc-p-${p.style || 'Normal'}`;
  return `<${tag} class="${cls}" data-paragraph-id="${escAttr(p.id)}" data-style="${escAttr(p.style || 'Normal')}"${align}>${runsToInlineHtml(p.runs)}</${tag}>`;
}

function mapAlign(a) {
  switch (a) {
    case 'center': return 'center';
    case 'right': return 'right';
    case 'both':
    case 'justify': return 'justify';
    default: return 'left';
  }
}

// ─── input handling ──────────────────────────────────────────────────────

function onInput() {
  state.docEditor.dirty = true;
  schedFlush();
  syncToolbarState();
}

function onBlur(e) {
  // Don't flush when focus moves into the toolbar (button click) — wait
  // for the toolbar handler to finish before reconciling.
  if (e.relatedTarget && toolbarEl && toolbarEl.contains(e.relatedTarget)) return;
  flushNow();
}

function onKeydown(e) {
  // Enter on a list item exits the list when the item is empty.
  if (e.key === 'Enter' && !e.shiftKey) {
    const pEl = currentParagraphElement();
    if (pEl && pEl.tagName === 'LI' && (pEl.textContent || '').trim() === '') {
      e.preventDefault();
      const id = pEl.getAttribute('data-paragraph-id');
      if (id) void setStyleAt(id, 'Normal');
      return;
    }
  }
  // Mod+B / Mod+I / Mod+U  → bold/italic/underline via execCommand.
  if (e.key === 'b' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); document.execCommand('bold'); onInput(); }
  else if (e.key === 'i' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); document.execCommand('italic'); onInput(); }
  else if (e.key === 'u' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); document.execCommand('underline'); onInput(); }
}

function onPaste(e) {
  // Strip rich formatting from paste — keep plain text only. Predictable
  // round-trip with the run model is more important than fancy paste.
  e.preventDefault();
  const text = (e.clipboardData || window.clipboardData).getData('text/plain');
  if (!text) return;
  document.execCommand('insertText', false, text);
}

// ─── toolbar ─────────────────────────────────────────────────────────────

function onToolbarClick(e) {
  const btn = e.target.closest('[data-cmd]');
  if (!btn) return;
  const cmd = btn.getAttribute('data-cmd');

  if (cmd === 'bold' || cmd === 'italic' || cmd === 'underline') {
    document.execCommand(cmd);
    onInput();
    syncToolbarState();
    return;
  }

  if (cmd === 'undo' || cmd === 'redo') {
    void applyOperation(state.docEditor.docId, { op: cmd });
    return;
  }

  if (cmd === 'style') {
    const style = btn.getAttribute('data-style');
    const pEl = currentParagraphElement();
    if (!pEl || !style) return;
    const id = pEl.getAttribute('data-paragraph-id');
    if (id) void setStyleAt(id, style);
    return;
  }

  if (cmd === 'align') {
    const alignment = btn.getAttribute('data-align');
    const pEl = currentParagraphElement();
    if (!pEl || !alignment) return;
    const id = pEl.getAttribute('data-paragraph-id');
    if (id) void applyOperation(state.docEditor.docId, {
      op: 'setParagraphStyle', paragraphId: id, alignment
    });
  }
}

async function setStyleAt(paragraphId, style) {
  await applyOperation(state.docEditor.docId, {
    op: 'setParagraphStyle',
    paragraphId,
    style
  });
}

function syncToolbarState() {
  if (!toolbarEl) return;
  const sel = document.getSelection();
  const inSurface = sel && sel.anchorNode && surfaceEl && surfaceEl.contains(sel.anchorNode);
  for (const btn of toolbarEl.querySelectorAll('[data-cmd]')) {
    const cmd = btn.getAttribute('data-cmd');
    let pressed = false;
    if (inSurface) {
      if (cmd === 'bold') pressed = document.queryCommandState('bold');
      else if (cmd === 'italic') pressed = document.queryCommandState('italic');
      else if (cmd === 'underline') pressed = document.queryCommandState('underline');
      else if (cmd === 'style') {
        const pEl = currentParagraphElement();
        const cur = pEl ? pEl.getAttribute('data-style') : '';
        pressed = cur === btn.getAttribute('data-style');
      } else if (cmd === 'align') {
        const pEl = currentParagraphElement();
        const cur = pEl && pEl.style && pEl.style.textAlign ? pEl.style.textAlign : 'left';
        pressed = cur === btn.getAttribute('data-align');
      }
    }
    btn.classList.toggle('active', !!pressed);
    btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
  }
  const undoBtn = toolbarEl.querySelector('[data-cmd="undo"]');
  const redoBtn = toolbarEl.querySelector('[data-cmd="redo"]');
  if (undoBtn) undoBtn.toggleAttribute('disabled', !(state.docEditor.undoDepth > 0));
  if (redoBtn) redoBtn.toggleAttribute('disabled', !(state.docEditor.redoDepth > 0));
}

// ─── selection helpers ──────────────────────────────────────────────────

function currentParagraphElement() {
  const sel = document.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  let node = sel.anchorNode;
  if (!node) return null;
  if (node.nodeType !== 1) node = node.parentNode;
  while (node && node !== surfaceEl) {
    if (node.hasAttribute && node.hasAttribute('data-paragraph-id')) return node;
    node = node.parentNode;
  }
  return null;
}

function captureCursor() {
  const sel = document.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const pEl = ascendToParagraph(range.startContainer);
  if (!pEl) return null;
  // Compute character offset within the paragraph by summing text nodes
  // up to the range start.
  const offset = textOffsetUpTo(pEl, range.startContainer, range.startOffset);
  return { paragraphId: pEl.getAttribute('data-paragraph-id'), offset };
}

function restoreCursor(c) {
  if (!c || !c.paragraphId) return;
  const pEl = surfaceEl.querySelector(`[data-paragraph-id="${cssEscape(c.paragraphId)}"]`);
  if (!pEl) return;
  const target = locateOffset(pEl, c.offset || 0);
  if (!target) return;
  const range = document.createRange();
  range.setStart(target.node, target.offset);
  range.collapse(true);
  const sel = document.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function ascendToParagraph(node) {
  let n = node;
  if (n && n.nodeType !== 1) n = n.parentNode;
  while (n && n !== surfaceEl) {
    if (n.hasAttribute && n.hasAttribute('data-paragraph-id')) return n;
    n = n.parentNode;
  }
  return null;
}

function textOffsetUpTo(rootEl, container, offsetWithin) {
  let count = 0;
  let done = false;
  function walk(node) {
    if (done) return;
    if (node === container) {
      if (node.nodeType === 3) count += offsetWithin;
      else {
        for (let i = 0; i < offsetWithin && i < node.childNodes.length; i++) count += plainTextLen(node.childNodes[i]);
      }
      done = true;
      return;
    }
    if (node.nodeType === 3) { count += (node.nodeValue || '').length; return; }
    if (node.nodeType === 1) {
      const tag = node.tagName.toLowerCase();
      if (tag === 'br') { count += 1; return; }
      for (const k of node.childNodes) { walk(k); if (done) return; }
    }
  }
  walk(rootEl);
  return count;
}

function plainTextLen(node) {
  if (!node) return 0;
  if (node.nodeType === 3) return (node.nodeValue || '').length;
  if (node.nodeType !== 1) return 0;
  if (node.tagName.toLowerCase() === 'br') return 1;
  let n = 0;
  for (const k of node.childNodes) n += plainTextLen(k);
  return n;
}

function locateOffset(rootEl, target) {
  let remaining = target;
  let found = null;
  function walk(node) {
    if (found) return;
    if (node.nodeType === 3) {
      const len = (node.nodeValue || '').length;
      if (remaining <= len) { found = { node, offset: Math.max(0, Math.min(len, remaining)) }; return; }
      remaining -= len;
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (tag === 'br') {
      if (remaining <= 1) { found = { node: node.parentNode, offset: indexOf(node.parentNode, node) }; return; }
      remaining -= 1;
      return;
    }
    for (const k of node.childNodes) { walk(k); if (found) return; }
  }
  walk(rootEl);
  if (found) return found;
  // Fallback: end of paragraph.
  return { node: rootEl, offset: rootEl.childNodes.length };
}

function indexOf(parent, child) {
  let i = 0;
  for (const k of parent.childNodes) { if (k === child) return i; i++; }
  return 0;
}

function cssEscape(id) {
  if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(id);
  return String(id).replace(/[^\w-]/g, (c) => '\\' + c);
}

// ─── reconciliation ──────────────────────────────────────────────────────

function schedFlush() {
  if (pendingFlushTimer) clearTimeout(pendingFlushTimer);
  pendingFlushTimer = setTimeout(() => {
    pendingFlushTimer = null;
    flushNow();
  }, FLUSH_DEBOUNCE_MS);
}

async function flushNow() {
  if (!surfaceEl || !state.docEditor.docId || !state.docEditor.doc) return;
  if (pendingFlushTimer) { clearTimeout(pendingFlushTimer); pendingFlushTimer = null; }

  const before = state.docEditor.doc.paragraphs || [];
  const beforeIds = before.map((p) => p.id);

  // Walk the surface and pair each paragraph element with its known id.
  // New paragraphs (no data-paragraph-id) get marked as "_pending" for
  // sequential insertion.
  const liveEls = Array.from(surfaceEl.querySelectorAll('[data-paragraph-id], p:not([data-paragraph-id]), li:not([data-paragraph-id]), h1:not([data-paragraph-id]), h2:not([data-paragraph-id]), h3:not([data-paragraph-id])'));
  const liveIds = liveEls.map((el) => el.getAttribute('data-paragraph-id') || null);

  // 1) Deletions: any beforeId not in liveIds.
  for (const id of beforeIds) {
    if (!liveIds.includes(id)) {
      try { await applyOperation(state.docEditor.docId, { op: 'deleteParagraph', paragraphId: id }); }
      catch (err) { console.warn('[doc-editor] deleteParagraph failed:', err.message); }
    }
  }

  // 2) Text edits on existing paragraphs.
  for (const el of liveEls) {
    const id = el.getAttribute('data-paragraph-id');
    if (!id) continue;
    const beforeP = before.find((p) => p.id === id);
    if (!beforeP) continue;
    const newRuns = inlineDomToRuns(el);
    if (runsEqual(newRuns, beforeP.runs)) continue;
    try { await applyOperation(state.docEditor.docId, { op: 'setParagraphText', paragraphId: id, runs: newRuns }); }
    catch (err) { console.warn('[doc-editor] setParagraphText failed:', err.message); }
  }

  // 3) Insertions: any liveEl with no id. Insert in document order, after
  //    the previous paragraph's id (or at start if first).
  for (let i = 0; i < liveEls.length; i++) {
    const el = liveEls[i];
    if (el.getAttribute('data-paragraph-id')) continue;
    const text = (el.textContent || '').replace(/ /g, ' ');
    const style = inferStyleFromTag(el);
    const prev = i > 0 ? liveEls[i - 1] : null;
    const afterId = prev ? prev.getAttribute('data-paragraph-id') : null;
    try {
      await applyOperation(state.docEditor.docId, {
        op: 'insertParagraph',
        afterParagraphId: afterId,
        atIndex: afterId ? undefined : i,
        style,
        text
      });
    } catch (err) { console.warn('[doc-editor] insertParagraph failed:', err.message); }
  }
}

function inferStyleFromTag(el) {
  const tag = el.tagName ? el.tagName.toLowerCase() : 'p';
  if (tag === 'h1') return 'Heading1';
  if (tag === 'h2') return 'Heading2';
  if (tag === 'h3') return 'Heading3';
  if (tag === 'li') return 'ListParagraph';
  return 'Normal';
}

function runsEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if ((a[i].text || '') !== (b[i].text || '')) return false;
    if (!!a[i].bold !== !!b[i].bold) return false;
    if (!!a[i].italic !== !!b[i].italic) return false;
    if (!!a[i].underline !== !!b[i].underline) return false;
    if (!!a[i].strike !== !!b[i].strike) return false;
  }
  return true;
}

function escAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ─── toolbar HTML (consumed by index.js when building the editor pane) ──

export function toolbarHtml() {
  return `
    <div class="doc-toolbar" data-role="doc-toolbar" aria-label="Document formatting">
      <div class="doc-toolbar-group">
        <button type="button" class="doc-toolbar-btn" data-cmd="undo" title="Undo (Ctrl+Z)">${icons.undo({ size: 16 })}</button>
        <button type="button" class="doc-toolbar-btn" data-cmd="redo" title="Redo (Ctrl+Shift+Z)">${icons.redo({ size: 16 })}</button>
      </div>
      <div class="doc-toolbar-divider"></div>
      <div class="doc-toolbar-group">
        <button type="button" class="doc-toolbar-btn" data-cmd="style" data-style="Normal" title="Body">¶</button>
        <button type="button" class="doc-toolbar-btn" data-cmd="style" data-style="Heading1" title="Heading 1">${icons.h1({ size: 16 })}</button>
        <button type="button" class="doc-toolbar-btn" data-cmd="style" data-style="Heading2" title="Heading 2">${icons.h2({ size: 16 })}</button>
        <button type="button" class="doc-toolbar-btn" data-cmd="style" data-style="Heading3" title="Heading 3">${icons.h3({ size: 16 })}</button>
        <button type="button" class="doc-toolbar-btn" data-cmd="style" data-style="ListParagraph" title="Bulleted list">${icons.list({ size: 16 })}</button>
      </div>
      <div class="doc-toolbar-divider"></div>
      <div class="doc-toolbar-group">
        <button type="button" class="doc-toolbar-btn" data-cmd="bold" title="Bold (Ctrl+B)">${icons.bold({ size: 16 })}</button>
        <button type="button" class="doc-toolbar-btn" data-cmd="italic" title="Italic (Ctrl+I)">${icons.italic({ size: 16 })}</button>
        <button type="button" class="doc-toolbar-btn" data-cmd="underline" title="Underline (Ctrl+U)">${icons.underline({ size: 16 })}</button>
      </div>
      <div class="doc-toolbar-divider"></div>
      <div class="doc-toolbar-group">
        <button type="button" class="doc-toolbar-btn" data-cmd="align" data-align="left" title="Align left">${icons.alignLeft({ size: 16 })}</button>
        <button type="button" class="doc-toolbar-btn" data-cmd="align" data-align="center" title="Align center">${icons.alignCenter({ size: 16 })}</button>
        <button type="button" class="doc-toolbar-btn" data-cmd="align" data-align="right" title="Align right">${icons.alignRight({ size: 16 })}</button>
      </div>
    </div>
  `;
}

export function surfaceHtml() {
  return '<div class="doc-surface" data-role="doc-surface" contenteditable="true" spellcheck="true"></div>';
}

// Force a full re-render on next renderEditor call. Used after a save
// (not strictly necessary, but defensive).
export function invalidateEditor() {
  mountedDocId = null;
  mountedRev = -1;
}
