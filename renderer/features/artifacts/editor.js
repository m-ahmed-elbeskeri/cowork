// Code editor: a transparent <textarea> layered over a syntax-highlighted
// <pre><code>, with a line-number gutter on the left. Scroll-sync is manual
// (transform on the highlight child + gutter child, driven by the textarea).
//
// Read-only by default; setReadOnly(false) unlocks edits. Tracks dirty state
// against a baseline value that callers can commit() or revert() to.

import { highlight } from './highlight.js';

const PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
const INDENT = '  ';

export function createEditor(options = {}) {
  const {
    initialValue = '',
    initialLang = 'text',
    readOnly = true,
    onChange = null,
    onDirtyChange = null
  } = options;

  const root = document.createElement('div');
  root.className = 'artifacts-editor';
  root.innerHTML = [
    '<div class="artifacts-editor-gutter" data-role="gutter">',
      '<div class="artifacts-editor-gutter-inner" data-role="gutter-inner"></div>',
    '</div>',
    '<div class="artifacts-editor-main" data-role="main">',
      '<pre class="artifacts-editor-highlight" data-role="highlight" aria-hidden="true"><code></code></pre>',
      '<textarea class="artifacts-editor-textarea" data-role="textarea" ',
        'spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" ',
        'wrap="off" aria-label="Source code"></textarea>',
    '</div>'
  ].join('');

  const gutter       = root.querySelector('[data-role="gutter-inner"]');
  const highlightPre = root.querySelector('[data-role="highlight"]');
  const highlightEl  = highlightPre.querySelector('code');
  const textarea     = root.querySelector('[data-role="textarea"]');

  let currentLang = String(initialLang || 'text');
  let baseValue   = String(initialValue || '');
  let readOnlyFlag = Boolean(readOnly);
  let suppressDirty = false;
  let lastDirty    = null;

  function renderHighlight() {
    highlightEl.innerHTML = highlight(textarea.value, currentLang);
  }

  function renderGutter() {
    const lines = textarea.value.split('\n').length;
    const buf = [];
    for (let i = 1; i <= lines; i += 1) buf.push(String(i));
    gutter.textContent = buf.join('\n');
  }

  function syncScroll() {
    const st = textarea.scrollTop;
    const sl = textarea.scrollLeft;
    highlightEl.style.transform = 'translate(' + (-sl) + 'px,' + (-st) + 'px)';
    gutter.style.transform = 'translateY(' + (-st) + 'px)';
  }

  function emitDirty() {
    if (!onDirtyChange || suppressDirty) return;
    const isDirty = textarea.value !== baseValue;
    if (isDirty === lastDirty) return;
    lastDirty = isDirty;
    onDirtyChange(isDirty);
  }

  function setValue(value, lang) {
    suppressDirty = true;
    textarea.value = String(value == null ? '' : value);
    if (typeof lang === 'string' && lang) currentLang = lang;
    baseValue = textarea.value;
    renderHighlight();
    renderGutter();
    textarea.scrollTop = 0;
    textarea.scrollLeft = 0;
    syncScroll();
    suppressDirty = false;
    lastDirty = null;
    emitDirty();
  }

  function setLanguage(lang) {
    currentLang = String(lang || 'text');
    renderHighlight();
  }

  function setReadOnly(flag) {
    readOnlyFlag = Boolean(flag);
    textarea.readOnly = readOnlyFlag;
    root.classList.toggle('readonly', readOnlyFlag);
    root.classList.toggle('editing', !readOnlyFlag);
  }

  function commit(value) {
    if (typeof value === 'string') baseValue = value;
    else baseValue = textarea.value;
    emitDirty();
  }

  function revert() {
    suppressDirty = true;
    textarea.value = baseValue;
    renderHighlight();
    renderGutter();
    suppressDirty = false;
    emitDirty();
  }

  function replaceRange(start, end, replacement, newStart, newEnd) {
    textarea.setSelectionRange(start, end);
    let handled = false;
    try {
      handled = document.execCommand && document.execCommand('insertText', false, replacement);
    } catch { handled = false; }
    if (!handled) {
      textarea.value = textarea.value.slice(0, start) + replacement + textarea.value.slice(end);
    }
    const a = newStart == null ? start + replacement.length : newStart;
    const b = newEnd == null ? a : newEnd;
    textarea.setSelectionRange(a, b);
    renderHighlight();
    renderGutter();
    syncScroll();
    emitDirty();
    if (onChange) onChange(textarea.value);
  }

  function handleTab(shift) {
    const value = textarea.value;
    const start = textarea.selectionStart;
    const end   = textarea.selectionEnd;

    // Multi-line selection → indent/outdent each line
    if (start !== end && value.slice(start, end).indexOf('\n') !== -1) {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const sliceEnd  = end;
      const before = value.slice(0, lineStart);
      const selected = value.slice(lineStart, sliceEnd);
      const after = value.slice(sliceEnd);
      const lines = selected.split('\n');
      let changed;
      if (shift) {
        changed = lines.map((ln) => ln.startsWith(INDENT) ? ln.slice(INDENT.length) : ln.replace(/^\s{1,2}/, ''));
      } else {
        changed = lines.map((ln) => INDENT + ln);
      }
      const replacement = changed.join('\n');
      const delta = replacement.length - selected.length;
      replaceRange(lineStart, sliceEnd, replacement, lineStart, sliceEnd + delta);
      return;
    }

    if (shift) {
      // Outdent current line if it starts with indent
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      if (value.slice(lineStart, lineStart + INDENT.length) === INDENT) {
        replaceRange(lineStart, lineStart + INDENT.length, '', Math.max(lineStart, start - INDENT.length), Math.max(lineStart, end - INDENT.length));
      }
      return;
    }

    // Plain insert
    replaceRange(start, end, INDENT, start + INDENT.length, start + INDENT.length);
  }

  function handleEnter(e) {
    const value = textarea.value;
    const start = textarea.selectionStart;
    if (start !== textarea.selectionEnd) return false;
    const lineStart = value.lastIndexOf('\n', start - 1) + 1;
    const currentLine = value.slice(lineStart, start);
    const indentMatch = currentLine.match(/^[ \t]*/);
    const leading = indentMatch ? indentMatch[0] : '';

    const prevChar = value[start - 1];
    const nextChar = value[start];
    const bumpsBlock = prevChar === '{' && nextChar === '}';
    if (bumpsBlock) {
      e.preventDefault();
      const inner = '\n' + leading + INDENT + '\n' + leading;
      replaceRange(start, start, inner, start + 1 + leading.length + INDENT.length, start + 1 + leading.length + INDENT.length);
      return true;
    }
    if (leading) {
      e.preventDefault();
      const insert = '\n' + leading;
      replaceRange(start, start, insert, start + insert.length, start + insert.length);
      return true;
    }
    return false;
  }

  function handlePair(e) {
    const key = e.key;
    const close = PAIRS[key];
    if (!close) return false;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;

    // Wrap selection
    if (start !== end) {
      e.preventDefault();
      const selected = textarea.value.slice(start, end);
      replaceRange(start, end, key + selected + close, start + 1, end + 1);
      return true;
    }

    // Skip over the closing char if it's already typed (so typing ")" when on ")" moves past)
    if (key === close && textarea.value[start] === close) {
      e.preventDefault();
      textarea.setSelectionRange(start + 1, start + 1);
      return true;
    }
    return false;
  }

  function handleBackspace(e) {
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    if (start !== end || start === 0) return false;
    const prev = textarea.value[start - 1];
    const next = textarea.value[start];
    if (PAIRS[prev] && PAIRS[prev] === next) {
      e.preventDefault();
      replaceRange(start - 1, start + 1, '', start - 1, start - 1);
      return true;
    }
    return false;
  }

  textarea.addEventListener('input', () => {
    renderHighlight();
    renderGutter();
    syncScroll();
    emitDirty();
    if (onChange) onChange(textarea.value);
  });

  textarea.addEventListener('scroll', syncScroll, { passive: true });

  textarea.addEventListener('keydown', (e) => {
    if (readOnlyFlag) {
      // Allow copy / select-all / navigation; block all mutation keys
      const k = e.key;
      const passThrough = (
        e.metaKey || e.ctrlKey || e.altKey ||
        k === 'ArrowUp' || k === 'ArrowDown' || k === 'ArrowLeft' || k === 'ArrowRight' ||
        k === 'Home' || k === 'End' || k === 'PageUp' || k === 'PageDown' ||
        k === 'Shift' || k === 'Meta' || k === 'Control' || k === 'Alt'
      );
      if (!passThrough) e.preventDefault();
      return;
    }
    if (e.key === 'Tab') { e.preventDefault(); handleTab(e.shiftKey); return; }
    if (e.key === 'Enter') { if (handleEnter(e)) return; }
    if (e.key === 'Backspace') { if (handleBackspace(e)) return; }
    if (handlePair(e)) return;
  });

  // Initial render
  setValue(initialValue, initialLang);
  setReadOnly(readOnlyFlag);

  return {
    element: root,
    focus: () => textarea.focus(),
    blur:  () => textarea.blur(),
    getValue: () => textarea.value,
    getLanguage: () => currentLang,
    isReadOnly: () => readOnlyFlag,
    isDirty: () => textarea.value !== baseValue,
    setValue,
    setLanguage,
    setReadOnly,
    commit,
    revert
  };
}

export default { createEditor };
