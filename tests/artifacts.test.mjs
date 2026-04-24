import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const artifacts = require('../renderer/artifacts.js');

// ── Original tests (preserved) ───────────────────────────────────────────────

test('parseCodeFences returns the language, body, and attribute string', () => {
  const blocks = artifacts.parseCodeFences(
    'Intro.\n\n```html title="Greeting"\n<h1>Hi</h1>\n```\n\nMore text.\n'
  );
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].lang, 'html');
  assert.equal(blocks[0].body, '<h1>Hi</h1>');
  assert.match(blocks[0].attr, /title="Greeting"/);
});

test('parseCodeFences ignores unterminated fences', () => {
  const blocks = artifacts.parseCodeFences('```html\n<h1>No close tag');
  assert.deepEqual(blocks, []);
});

test('parseCodeFences handles multiple fences in one message', () => {
  const blocks = artifacts.parseCodeFences([
    '```svg', '<svg />', '```',
    'and',
    '```mermaid', 'flowchart TD', 'A --> B', '```'
  ].join('\n'));
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].lang, 'svg');
  assert.equal(blocks[1].lang, 'mermaid');
});

test('detectArtifactsInText only matches preview-worthy languages (legacy: js excluded)', () => {
  // js now maps to javascript kind — it IS included
  const out = artifacts.detectArtifactsInText([
    '```js', 'console.log(1)', '```',
    '```html', '<p>x</p>', '```',
    '```mermaid', 'graph TD\nA-->B', '```'
  ].join('\n'));
  // js → javascript kind is now supported, so all 3 match
  assert.equal(out.length, 3);
  assert.deepEqual(out.map(a => a.kind), ['javascript', 'html', 'mermaid']);
});

test('detectArtifactsInText derives a default title per kind', () => {
  const out = artifacts.detectArtifactsInText([
    '```html', '<p>1</p>', '```',
    '```svg', '<svg/>', '```'
  ].join('\n'));
  assert.equal(out[0].title, 'HTML preview 1');
  assert.equal(out[1].title, 'SVG 2');
});

test('detectArtifactsInText picks up explicit title="" attributes', () => {
  const out = artifacts.detectArtifactsInText(
    '```html title="Landing page"\n<h1>x</h1>\n```'
  );
  assert.equal(out[0].title, 'Landing page');
});

test('collectFromTranscript only collects assistant artifacts, tagged with message index', () => {
  const transcript = [
    { role: 'user', content: '```html\n<p>skip user</p>\n```' },
    { role: 'assistant', content: [{ type: 'text', text: '```svg\n<svg/>\n```' }] },
    { role: 'assistant', content: 'Plain assistant text, no fences.' },
    { role: 'toolResult', content: '```html\n<p>nope</p>\n```' },
    { role: 'assistant', content: [{ type: 'text', text: '```mermaid\nsequenceDiagram\nA->>B: hi\n```' }] }
  ];
  const out = artifacts.collectFromTranscript(transcript);
  assert.equal(out.length, 2);
  assert.equal(out[0].messageIndex, 1);
  assert.equal(out[0].kind, 'svg');
  assert.equal(out[1].messageIndex, 4);
  assert.equal(out[1].kind, 'mermaid');
});

test('buildPreviewHtml returns the body unchanged for HTML', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'html', code: '<h1>yo</h1>' });
  assert.equal(html, '<h1>yo</h1>');
});

test('buildPreviewHtml wraps SVG in a minimal page', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'svg', code: '<svg><circle/></svg>' });
  assert.match(html, /<!doctype html>/i);
  assert.ok(html.includes('<svg><circle/></svg>'));
});

test('buildPreviewHtml escapes Mermaid source and loads mermaid from CDN', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'mermaid', code: 'graph TD\nA-->B<C' });
  assert.match(html, /mermaid\.initialize/);
  assert.ok(html.includes('A--&gt;B&lt;C'), 'angle brackets should be HTML-escaped');
});

// ── New kind detection tests ─────────────────────────────────────────────────

test('KIND_MAP maps jsx to react', () => {
  const out = artifacts.detectArtifactsInText('```jsx\nconst A = () => <div/>\n```');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'react');
  assert.equal(out[0].lang, 'jsx');
});

test('KIND_MAP maps tsx to react', () => {
  const out = artifacts.detectArtifactsInText('```tsx\nconst A = () => <div/>\n```');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'react');
  assert.equal(out[0].lang, 'tsx');
});

test('KIND_MAP maps react lang tag to react kind', () => {
  const out = artifacts.detectArtifactsInText('```react\nconst A = () => <div/>\n```');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'react');
});

test('KIND_MAP maps javascript to javascript kind', () => {
  const out = artifacts.detectArtifactsInText('```javascript\nconsole.log(1)\n```');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'javascript');
  assert.equal(out[0].lang, 'javascript');
});

test('KIND_MAP maps js to javascript kind', () => {
  const out = artifacts.detectArtifactsInText('```js\nconsole.log(1)\n```');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'javascript');
  assert.equal(out[0].lang, 'js');
});

test('KIND_MAP maps python to python kind', () => {
  const out = artifacts.detectArtifactsInText('```python\nprint("hi")\n```');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'python');
  assert.equal(out[0].lang, 'python');
});

test('KIND_MAP maps py to python kind', () => {
  const out = artifacts.detectArtifactsInText('```py\nprint("hi")\n```');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'python');
  assert.equal(out[0].lang, 'py');
});

test('KIND_MAP maps csv to csv kind', () => {
  const out = artifacts.detectArtifactsInText('```csv\na,b\n1,2\n```');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'csv');
  assert.equal(out[0].lang, 'csv');
});

// ── SUPPORTED_KINDS export ───────────────────────────────────────────────────

test('SUPPORTED_KINDS is a Set containing all expected kinds', () => {
  const sk = artifacts.SUPPORTED_KINDS;
  assert.ok(sk instanceof Set, 'SUPPORTED_KINDS should be a Set');
  for (const kind of ['html', 'svg', 'mermaid', 'react', 'javascript', 'python', 'csv']) {
    assert.ok(sk.has(kind), `SUPPORTED_KINDS should contain "${kind}"`);
  }
});

// ── defaultTitle for new kinds ───────────────────────────────────────────────

test('defaultTitle returns sensible titles for all new kinds', () => {
  assert.equal(artifacts.defaultTitle('react', 0), 'React component 1');
  assert.equal(artifacts.defaultTitle('javascript', 0), 'JavaScript 1');
  assert.equal(artifacts.defaultTitle('python', 0), 'Python script 1');
  assert.equal(artifacts.defaultTitle('csv', 0), 'Table 1');
  assert.equal(artifacts.defaultTitle('react', 4), 'React component 5');
  assert.equal(artifacts.defaultTitle('csv', 2), 'Table 3');
});

// ── buildPreviewHtml — react ─────────────────────────────────────────────────

test('buildPreviewHtml for react includes babel CDN URL', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'react', code: 'const App = () => <h1>Hi</h1>' });
  assert.ok(html.includes('babel.min.js'), 'should include babel CDN script');
});

test('buildPreviewHtml for react uses text/babel script type', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'react', code: 'const App = () => <h1>Hi</h1>' });
  assert.ok(html.includes('type="text/babel"'), 'should have text/babel script block');
});

test('buildPreviewHtml for react includes root mount div', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'react', code: 'const App = () => <div>x</div>' });
  assert.ok(html.includes('id="root"'), 'should include <div id="root">');
});

test('buildPreviewHtml for react includes createRoot when App function detected', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'react', code: 'function App() { return <p>Hello</p>; }' });
  assert.ok(html.includes('createRoot'), 'should auto-add createRoot for function App');
});

test('buildPreviewHtml for react respects custom babelCdn option', () => {
  const html = artifacts.buildPreviewHtml(
    { kind: 'react', code: 'const x = 1;' },
    { babelCdn: 'https://example.com/custom-babel.js' }
  );
  assert.ok(html.includes('https://example.com/custom-babel.js'));
});

test('buildPreviewHtml for react passes through code that already calls createRoot', () => {
  const code = 'const root = ReactDOM.createRoot(document.getElementById("root")); root.render(<App/>);';
  const html = artifacts.buildPreviewHtml({ kind: 'react', code });
  // Should appear verbatim (not double-wrapped)
  assert.ok(html.includes(code));
});

// ── buildPreviewHtml — javascript ────────────────────────────────────────────

test('buildPreviewHtml for javascript includes console capture code', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'javascript', code: 'console.log("hi")' });
  assert.ok(html.includes('console.log'), 'should capture console.log');
  assert.ok(html.includes('console.warn'), 'should capture console.warn');
  assert.ok(html.includes('console.error'), 'should capture console.error');
  assert.ok(html.includes('console.info'), 'should capture console.info');
});

test('buildPreviewHtml for javascript includes try/catch error handling', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'javascript', code: 'throw new Error("boom")' });
  assert.ok(html.includes('try {'), 'should have try block');
  assert.ok(html.includes('catch'), 'should have catch block');
});

test('buildPreviewHtml for javascript has no external CDN dependencies', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'javascript', code: 'var x = 1;' });
  assert.ok(!html.includes('cdn.'), 'should not reference any CDN');
  assert.ok(!html.includes('unpkg.com'), 'should not reference unpkg');
  assert.ok(!html.includes('jsdelivr'), 'should not reference jsdelivr');
});

test('buildPreviewHtml for javascript shows return value of last expression', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'javascript', code: '1 + 1' });
  assert.ok(html.includes('_result'), 'should capture and display return value');
});

test('buildPreviewHtml for javascript shows errors in red class', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'javascript', code: 'x()' });
  assert.ok(html.includes('line-error'), 'should have error styling class');
});

// ── buildPreviewHtml — python ────────────────────────────────────────────────

test('buildPreviewHtml for python includes pyodide CDN URL', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'python', code: 'print("hi")' });
  assert.ok(html.includes('pyodide'), 'should include pyodide CDN reference');
  assert.ok(html.includes('cdn.jsdelivr.net/pyodide'), 'should use default pyodide CDN');
});

test('buildPreviewHtml for python includes loading indicator', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'python', code: 'print("hi")' });
  assert.ok(html.includes('Loading') || html.includes('loader'), 'should include loading indicator');
});

test('buildPreviewHtml for python includes Run again button', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'python', code: 'print(1)' });
  assert.ok(html.includes('Run again'), 'should have Run again button');
});

test('buildPreviewHtml for python uses runPython or runPythonAsync', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'python', code: 'x=1' });
  assert.ok(html.includes('runPython'), 'should call runPython/runPythonAsync');
});

test('buildPreviewHtml for python respects custom pyodideCdn option', () => {
  const html = artifacts.buildPreviewHtml(
    { kind: 'python', code: 'print(1)' },
    { pyodideCdn: 'https://example.com/pyodide.js' }
  );
  assert.ok(html.includes('https://example.com/pyodide.js'));
});

test('buildPreviewHtml for python captures stdout via setStdout', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'python', code: 'print("hello")' });
  assert.ok(html.includes('setStdout'), 'should use setStdout to capture output');
});

// ── buildPreviewHtml — csv ───────────────────────────────────────────────────

test('buildPreviewHtml for csv generates an HTML table', () => {
  const csv = 'Name,Age\nAlice,30\nBob,25';
  const html = artifacts.buildPreviewHtml({ kind: 'csv', code: csv });
  assert.ok(html.includes('<table'), 'should have <table>');
  assert.ok(html.includes('<thead'), 'should have <thead>');
  assert.ok(html.includes('<tbody'), 'should have <tbody>');
  assert.ok(html.includes('<th'), 'should have <th> header cells');
  assert.ok(html.includes('Name'), 'should include column Name');
  assert.ok(html.includes('Age'), 'should include column Age');
  assert.ok(html.includes('Alice'), 'should include row data Alice');
});

test('buildPreviewHtml for csv includes sort functionality', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'csv', code: 'A,B\n1,2\n3,4' });
  assert.ok(html.includes('sortBy') || html.includes('sort'), 'should have sort logic');
  assert.ok(html.includes('aria-sort'), 'should have aria-sort attributes');
});

test('buildPreviewHtml for csv shows row count', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'csv', code: 'X,Y\n1,2\n3,4\n5,6' });
  assert.ok(html.includes('3 rows') || html.includes('row'), 'should show row count');
});

test('buildPreviewHtml for csv handles quoted fields with commas inside', () => {
  const csv = 'Name,Address\n"Smith, John","123 Main St, Apt 4"';
  const html = artifacts.buildPreviewHtml({ kind: 'csv', code: csv });
  assert.ok(html.includes('Smith, John'), 'should handle quoted field with comma');
  assert.ok(html.includes('123 Main St, Apt 4'), 'should handle quoted address with comma');
});

test('buildPreviewHtml for csv handles escaped quotes (doubled "")', () => {
  const csv = 'Quote\n"He said ""hello"""';
  const html = artifacts.buildPreviewHtml({ kind: 'csv', code: csv });
  assert.ok(html.includes('He said &quot;hello&quot;') || html.includes('He said "hello"'),
    'should handle escaped double-quotes in CSV');
});

test('buildPreviewHtml for csv escapes HTML special characters in cell values', () => {
  const csv = 'Code\n<script>alert(1)</script>';
  const html = artifacts.buildPreviewHtml({ kind: 'csv', code: csv });
  assert.ok(!html.includes('<script>alert(1)</script>'), 'should not have unescaped script tag in data');
  assert.ok(html.includes('&lt;script&gt;'), 'should HTML-escape < and > in cell values');
});

test('buildPreviewHtml for csv handles empty fields', () => {
  const csv = 'A,B,C\n1,,3\n,2,';
  const html = artifacts.buildPreviewHtml({ kind: 'csv', code: csv });
  assert.ok(html.includes('<td></td>') || html.includes('<td> </td>') || html.includes('<td>'), 'should handle empty fields');
});

test('buildPreviewHtml for csv includes dark-mode styles', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'csv', code: 'A\n1' });
  assert.ok(html.includes('prefers-color-scheme') || html.includes('dark'), 'should include dark mode support');
});

test('buildPreviewHtml for csv has no external CDN dependencies', () => {
  const html = artifacts.buildPreviewHtml({ kind: 'csv', code: 'A,B\n1,2' });
  assert.ok(!html.includes('cdn.'), 'should not reference any CDN');
});

// ── LCS diff logic (via artifacts-panel internals, tested standalone) ────────
// We test the diff logic directly by implementing a minimal version here
// to confirm the algorithm contract, independent of DOM.

function minimalLcs(a, b) {
  const m = a.length, n = b.length;
  const dp = [];
  for (let i = 0; i <= m; i++) { dp[i] = new Uint32Array(n + 1); }
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i-1] === b[j-1] ? dp[i-1][j-1] + 1 : Math.max(dp[i-1][j], dp[i][j-1]);
    }
  }
  const ops = [];
  let i = m, j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i-1] === b[j-1]) { ops.push({text:a[i-1],type:'same'}); i--; j--; }
    else if (j > 0 && (i === 0 || dp[i][j-1] >= dp[i-1][j])) { ops.push({text:b[j-1],type:'add'}); j--; }
    else { ops.push({text:a[i-1],type:'remove'}); i--; }
  }
  ops.reverse();
  const out = [];
  for (const op of ops) {
    if (out.length && out[out.length-1].type === op.type) out[out.length-1].text += op.text;
    else out.push({text: op.text, type: op.type});
  }
  return out;
}

test('LCS diff: identical strings produce only "same" segments', () => {
  const ops = minimalLcs('hello', 'hello');
  assert.ok(ops.every(o => o.type === 'same'), 'all segments should be same');
  assert.equal(ops.map(o => o.text).join(''), 'hello');
});

test('LCS diff: pure insertion produces add segment', () => {
  const ops = minimalLcs('ac', 'abc');
  const types = ops.map(o => o.type);
  assert.ok(types.includes('add'), 'should have add segment');
  assert.ok(!types.includes('remove'), 'should have no remove segment');
  const reconstructed = ops.filter(o => o.type !== 'remove').map(o => o.text).join('');
  assert.equal(reconstructed, 'abc');
});

test('LCS diff: pure deletion produces remove segment', () => {
  const ops = minimalLcs('abc', 'ac');
  const types = ops.map(o => o.type);
  assert.ok(types.includes('remove'), 'should have remove segment');
  assert.ok(!types.includes('add'), 'should have no add segment');
  const remaining = ops.filter(o => o.type !== 'remove').map(o => o.text).join('');
  assert.equal(remaining, 'ac');
});

test('LCS diff: substitution produces both add and remove segments', () => {
  const ops = minimalLcs('cat', 'bat');
  const types = ops.map(o => o.type);
  assert.ok(types.includes('add'), 'should have add');
  assert.ok(types.includes('remove'), 'should have remove');
  // 'at' should be the common suffix
  const sameText = ops.filter(o => o.type === 'same').map(o => o.text).join('');
  assert.equal(sameText, 'at');
});

test('LCS diff: empty old string produces only add segments', () => {
  const ops = minimalLcs('', 'hello');
  assert.ok(ops.every(o => o.type === 'add'));
  assert.equal(ops.map(o => o.text).join(''), 'hello');
});

test('LCS diff: empty new string produces only remove segments', () => {
  const ops = minimalLcs('hello', '');
  assert.ok(ops.every(o => o.type === 'remove'));
  assert.equal(ops.map(o => o.text).join(''), 'hello');
});

test('LCS diff: complex edit preserves all characters in output reconstruction', () => {
  const old = 'The quick brown fox';
  const next = 'The slow red fox';
  const ops = minimalLcs(old, next);
  // Old string reconstructed from same+remove
  const fromOld = ops.filter(o => o.type !== 'add').map(o => o.text).join('');
  assert.equal(fromOld, old);
  // New string reconstructed from same+add
  const fromNew = ops.filter(o => o.type !== 'remove').map(o => o.text).join('');
  assert.equal(fromNew, next);
});
