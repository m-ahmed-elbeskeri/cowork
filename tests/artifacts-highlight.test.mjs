import test from 'node:test';
import assert from 'node:assert/strict';
import { highlight, SUPPORTED_LANGS } from '../renderer/features/artifacts/highlight.js';

// Strip all tag markup to confirm the underlying text is preserved exactly
// (the editor overlays a <textarea> on top of this output — every source
// character must be accounted for).
function stripTags(html) {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

test('highlight: unknown kind passes through escaped source', () => {
  const html = highlight('<b>', 'no-such-lang');
  assert.equal(html, '&lt;b&gt;');
});

test('highlight: preserves the exact source through round-trip (JS)', () => {
  const src = `function add(a, b) {
  // sum two numbers
  return a + b;
}`;
  const html = highlight(src, 'javascript');
  assert.equal(stripTags(html), src);
});

test('highlight: marks JS keywords with tok-kw', () => {
  const html = highlight('return 42;', 'javascript');
  assert.match(html, /<span class="tok-kw">return<\/span>/);
});

test('highlight: marks JS strings with tok-str', () => {
  const html = highlight('const s = "hi";', 'javascript');
  assert.match(html, /<span class="tok-str">&quot;hi&quot;|<span class="tok-str">"hi"/);
});

test('highlight: marks JS numbers with tok-num', () => {
  const html = highlight('const n = 42;', 'javascript');
  assert.match(html, /<span class="tok-num">42<\/span>/);
});

test('highlight: marks JS line comments with tok-cm', () => {
  const html = highlight('// hello', 'javascript');
  assert.match(html, /<span class="tok-cm">\/\/ hello<\/span>/);
});

test('highlight: marks HTML tags and attributes', () => {
  const html = highlight('<a href="x">y</a>', 'html');
  assert.match(html, /<span class="tok-tag">&lt;a<\/span>/);
  assert.match(html, /<span class="tok-attr"> href<\/span>/);
  assert.match(html, /<span class="tok-str">"x"<\/span>/);
});

test('highlight: SVG handled as markup', () => {
  const html = highlight('<svg width="10"/>', 'svg');
  assert.match(html, /<span class="tok-tag">&lt;svg<\/span>/);
});

test('highlight: Python keywords and strings', () => {
  const html = highlight('def f():\n    return "ok"', 'python');
  assert.match(html, /<span class="tok-kw">def<\/span>/);
  assert.match(html, /<span class="tok-kw">return<\/span>/);
  assert.match(html, /<span class="tok-str">"ok"<\/span>/);
});

test('highlight: Python comments with # tok-cm', () => {
  const html = highlight('# a comment', 'python');
  assert.match(html, /<span class="tok-cm"># a comment<\/span>/);
});

test('highlight: Python decorators tagged as tok-attr', () => {
  const html = highlight('@cache\ndef f(): pass', 'python');
  assert.match(html, /<span class="tok-attr">@cache<\/span>/);
});

test('highlight: mermaid arrows and keywords', () => {
  const html = highlight('flowchart TD\n  A --> B', 'mermaid');
  assert.match(html, /<span class="tok-kw">flowchart<\/span>/);
  assert.match(html, /<span class="tok-tag">--&gt;<\/span>/);
});

test('highlight: CSV marks commas and quoted fields', () => {
  const html = highlight('a,b\n"c,d",e', 'csv');
  assert.match(html, /<span class="tok-punct">,<\/span>/);
  assert.match(html, /<span class="tok-str">"c,d"<\/span>/);
});

test('highlight: escapes HTML in unmatched gaps', () => {
  // "&" and "<" inside a source gap (non-token) must survive escaping.
  const html = highlight('a & <b ok', 'text');
  assert.ok(!html.includes('<b ok'));
  assert.ok(html.includes('&amp;'));
  assert.ok(html.includes('&lt;b ok'));
});

test('highlight: null/undefined input is safe', () => {
  assert.equal(highlight(null, 'javascript'), '');
  assert.equal(highlight(undefined, 'javascript'), '');
});

test('SUPPORTED_LANGS covers the panel kinds', () => {
  for (const k of ['javascript', 'python', 'mermaid', 'csv', 'html', 'svg', 'react']) {
    assert.ok(SUPPORTED_LANGS.includes(k), 'missing lang: ' + k);
  }
});

test('highlight: re-entrancy does not mutate shared regex state', () => {
  // Call highlight twice with overlapping input — tokenize() clones the regex
  // so the second call must return the same result as the first.
  const a = highlight('const x = 1;', 'javascript');
  const b = highlight('const x = 1;', 'javascript');
  assert.equal(a, b);
});
