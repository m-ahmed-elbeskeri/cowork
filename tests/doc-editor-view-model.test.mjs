import test from 'node:test';
import assert from 'node:assert/strict';

import {
  styleToTag,
  isListStyle,
  paragraphPlainText,
  deriveDocTitle,
  findParagraphIndex,
  findParagraph,
  runsToInlineHtml,
  inlineDomToRuns,
  sanitisePath,
  KNOWN_STYLES
} from '../renderer/features/doc-editor/doc-view-model.js';

test('styleToTag maps known styles', () => {
  assert.equal(styleToTag('Normal'), 'p');
  assert.equal(styleToTag('Heading1'), 'h1');
  assert.equal(styleToTag('Heading2'), 'h2');
  assert.equal(styleToTag('Heading3'), 'h3');
  assert.equal(styleToTag('ListParagraph'), 'li');
  assert.equal(styleToTag('Title'), 'p');
  assert.equal(styleToTag('Unknown'), 'p');
});

test('isListStyle is true only for ListParagraph', () => {
  assert.equal(isListStyle('ListParagraph'), true);
  assert.equal(isListStyle('Heading1'), false);
  assert.equal(isListStyle('Normal'), false);
});

test('paragraphPlainText concatenates runs', () => {
  assert.equal(paragraphPlainText({ runs: [{ text: 'a' }, { text: 'b' }, { text: 'c' }] }), 'abc');
  assert.equal(paragraphPlainText({ runs: [] }), '');
  assert.equal(paragraphPlainText(null), '');
  assert.equal(paragraphPlainText({}), '');
});

test('deriveDocTitle prefers docProps title', () => {
  assert.equal(deriveDocTitle({ title: 'Real Title', paragraphs: [{ runs: [{ text: 'body' }] }] }), 'Real Title');
});

test('deriveDocTitle falls back to first non-empty paragraph', () => {
  const doc = { title: '', paragraphs: [{ runs: [{ text: '' }] }, { runs: [{ text: 'first body' }] }] };
  assert.equal(deriveDocTitle(doc), 'first body');
});

test('deriveDocTitle truncates long fallback', () => {
  const long = 'x'.repeat(120);
  const doc = { title: '', paragraphs: [{ runs: [{ text: long }] }] };
  const result = deriveDocTitle(doc);
  assert.ok(result.length <= 61, `expected <=61 chars, got ${result.length}`);
  assert.ok(result.endsWith('…'));
});

test('deriveDocTitle returns Untitled when nothing helpful', () => {
  assert.equal(deriveDocTitle({ title: '', paragraphs: [] }), 'Untitled document');
  assert.equal(deriveDocTitle(null), '');
});

test('findParagraph returns matching entry', () => {
  const doc = { paragraphs: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }] };
  assert.equal(findParagraphIndex(doc, 'p2'), 1);
  assert.equal(findParagraph(doc, 'p2').id, 'p2');
  assert.equal(findParagraph(doc, 'pX'), null);
});

test('runsToInlineHtml escapes special characters', () => {
  const html = runsToInlineHtml([{ text: 'a < b & c > d' }]);
  assert.ok(html.includes('a &lt; b &amp; c &gt; d'));
});

test('runsToInlineHtml wraps marks', () => {
  const html = runsToInlineHtml([
    { text: 'Bold', bold: true },
    { text: ' and ' },
    { text: 'italic', italic: true }
  ]);
  assert.ok(html.includes('<strong>Bold</strong>'));
  assert.ok(html.includes('<em>italic</em>'));
});

test('runsToInlineHtml emits <br> for empty paragraph', () => {
  assert.equal(runsToInlineHtml([]), '<br>');
  assert.equal(runsToInlineHtml(null), '<br>');
  assert.equal(runsToInlineHtml([{ text: '' }]), '<br>');
});

test('runsToInlineHtml converts \\n to <br>', () => {
  const html = runsToInlineHtml([{ text: 'line one\nline two' }]);
  assert.ok(html.includes('line one<br>line two'));
});

test('sanitisePath enforces .docx extension', () => {
  assert.equal(sanitisePath('documents/notes'), 'documents/notes.docx');
  assert.equal(sanitisePath('documents/notes.docx'), 'documents/notes.docx');
});

test('sanitisePath rejects path traversal', () => {
  assert.throws(() => sanitisePath('../escape.docx'), /\.\./);
  assert.throws(() => sanitisePath('documents/../escape.docx'), /\.\./);
});

test('sanitisePath rejects empty input', () => {
  assert.throws(() => sanitisePath(''), /required/i);
  assert.throws(() => sanitisePath('   '), /required/i);
});

test('sanitisePath strips leading slashes and normalises backslashes', () => {
  assert.equal(sanitisePath('/documents/notes.docx'), 'documents/notes.docx');
  assert.equal(sanitisePath('documents\\notes.docx'), 'documents/notes.docx');
});

test('KNOWN_STYLES includes all expected styleIds', () => {
  for (const s of ['Normal', 'Title', 'Heading1', 'Heading2', 'Heading3', 'ListParagraph']) {
    assert.ok(KNOWN_STYLES.includes(s), `missing ${s}`);
  }
});

// inlineDomToRuns walks a real DOM tree. We mock minimal node interfaces so
// the test stays node:test-compatible without jsdom.
test('inlineDomToRuns reconstructs runs from a synthetic DOM', () => {
  // Emulate enough of the DOM API for the walker.
  function textNode(text) {
    return { nodeType: 3, nodeValue: text };
  }
  function el(tag, ...kids) {
    return { nodeType: 1, tagName: tag.toUpperCase(), childNodes: kids };
  }
  // <p>plain <strong>bold</strong> <em>italic</em></p>
  const root = el('p',
    textNode('plain '),
    el('strong', textNode('bold')),
    textNode(' '),
    el('em', textNode('italic'))
  );
  const runs = inlineDomToRuns(root);
  assert.equal(runs.length, 4);
  assert.equal(runs[0].text, 'plain ');
  assert.equal(runs[1].text, 'bold');
  assert.equal(runs[1].bold, true);
  assert.equal(runs[2].text, ' ');
  assert.equal(runs[3].text, 'italic');
  assert.equal(runs[3].italic, true);
});

test('inlineDomToRuns folds <br> into newline characters', () => {
  function textNode(text) { return { nodeType: 3, nodeValue: text }; }
  function el(tag, ...kids) { return { nodeType: 1, tagName: tag.toUpperCase(), childNodes: kids }; }
  const root = el('p', textNode('a'), el('br'), textNode('b'));
  const runs = inlineDomToRuns(root);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].text, 'a\nb');
});

test('inlineDomToRuns merges adjacent runs with identical marks', () => {
  function textNode(text) { return { nodeType: 3, nodeValue: text }; }
  function el(tag, ...kids) { return { nodeType: 1, tagName: tag.toUpperCase(), childNodes: kids }; }
  const root = el('p',
    el('strong', textNode('one ')),
    el('strong', textNode('two'))
  );
  const runs = inlineDomToRuns(root);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].text, 'one two');
  assert.equal(runs[0].bold, true);
});
