(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CoworkArtifacts = api;
  }
}(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this, function () {

  const KIND_MAP = {
    html: 'html',
    htm: 'html',
    svg: 'svg',
    mermaid: 'mermaid',
    chart: 'mermaid',
    flowchart: 'mermaid',
    diagram: 'mermaid',
    sequence: 'mermaid',
    gantt: 'mermaid',
    er: 'mermaid',
    erdiagram: 'mermaid',
    jsx: 'react',
    tsx: 'react',
    react: 'react',
    javascript: 'javascript',
    js: 'javascript',
    python: 'python',
    py: 'python',
    csv: 'csv'
  };

  const SUPPORTED_KINDS = new Set(['html', 'svg', 'mermaid', 'react', 'javascript', 'python', 'csv']);

  function parseCodeFences(text) {
    if (!text || typeof text !== 'string') return [];
    const blocks = [];
    const lines = text.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const open = line.match(/^\s*```([a-zA-Z0-9_-]+)\s*(.*)$/);
      if (!open) { i += 1; continue; }
      const lang = open[1].toLowerCase();
      const attr = open[2] || '';
      const bodyLines = [];
      i += 1;
      let found = false;
      while (i < lines.length) {
        if (/^\s*```\s*$/.test(lines[i])) { found = true; i += 1; break; }
        bodyLines.push(lines[i]);
        i += 1;
      }
      if (!found) break;
      blocks.push({ lang, body: bodyLines.join('\n'), attr });
    }
    return blocks;
  }

  function normaliseTitle(raw, fallback) {
    const text = String(raw || '').trim();
    const titleMatch = text.match(/title\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
    const filenameMatch = text.match(/filename\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i);
    const raw1 = titleMatch ? (titleMatch[1] || titleMatch[2] || titleMatch[3]) : null;
    const raw2 = filenameMatch ? (filenameMatch[1] || filenameMatch[2] || filenameMatch[3]) : null;
    return raw1 || raw2 || fallback;
  }

  function defaultTitle(kind, index) {
    const n = index + 1;
    if (kind === 'html') return `HTML preview ${n}`;
    if (kind === 'svg') return `SVG ${n}`;
    if (kind === 'mermaid') return `Diagram ${n}`;
    if (kind === 'react') return `React component ${n}`;
    if (kind === 'javascript') return `JavaScript ${n}`;
    if (kind === 'python') return `Python script ${n}`;
    if (kind === 'csv') return `Table ${n}`;
    return `Artifact ${n}`;
  }

  function detectArtifactsInText(text) {
    return parseCodeFences(text)
      .map((block, index) => {
        const kind = KIND_MAP[block.lang];
        if (!kind) return null;
        return {
          kind,
          lang: block.lang,
          code: block.body,
          title: normaliseTitle(block.attr, defaultTitle(kind, index))
        };
      })
      .filter(Boolean);
  }

  function extractAssistantText(message) {
    if (!message || typeof message !== 'object') return '';
    const content = message.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content
      .map((block) => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
      .filter(Boolean)
      .join('\n');
  }

  function collectFromTranscript(transcript) {
    const out = [];
    const messages = Array.isArray(transcript) ? transcript : [];
    for (let i = 0; i < messages.length; i += 1) {
      const message = messages[i];
      const role = String(message?.role || '').toLowerCase();
      if (!role.includes('assistant')) continue;
      const text = extractAssistantText(message);
      if (!text) continue;
      const artifacts = detectArtifactsInText(text);
      for (let j = 0; j < artifacts.length; j += 1) {
        out.push({ id: `artifact-${i}-${j}`, messageIndex: i, ...artifacts[j] });
      }
    }
    return out;
  }

  const DEFAULT_MERMAID_CDN = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
  const DEFAULT_BABEL_CDN = 'https://unpkg.com/@babel/standalone/babel.min.js';
  const DEFAULT_PYODIDE_CDN = 'https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.js';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function jsStr(s) {
    return JSON.stringify(String(s == null ? '' : s));
  }

  function buildReactPreview(code, babelCdn) {
    const src = String(code || '');
    const hasRootRender = /ReactDOM\s*\.\s*render\s*\(|createRoot\s*\(/.test(src);
    const hasAppFunction = /function\s+App\s*\(|const\s+App\s*=/.test(src);

    let bootstrap;
    if (hasRootRender) {
      bootstrap = src;
    } else if (hasAppFunction) {
      bootstrap = src + '\n;(function(){\n' +
        'const _root = ReactDOM.createRoot(document.getElementById("root"));\n' +
        '_root.render(React.createElement(App));\n' +
        '})();';
    } else {
      bootstrap = '(function(){\n' +
        'const _root = ReactDOM.createRoot(document.getElementById("root"));\n' +
        '_root.render(React.createElement(() => {\n' +
        src + '\n' +
        '}));\n' +
        '})();';
    }

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{margin:0;padding:0;height:100%;font-family:system-ui,sans-serif;}
body{background:#fff;}
@media(prefers-color-scheme:dark){body{background:#1e1e1e;color:#e0e0e0;}}
#root{padding:16px;}
#_err{display:none;margin:12px;padding:12px 16px;border-radius:6px;background:#fff0f0;
  border:1px solid #fca5a5;color:#dc2626;font-size:12.5px;font-family:monospace;
  white-space:pre-wrap;word-break:break-word;}
</style>
</head>
<body>
<div id="_err"></div>
<div id="root" style="padding:16px"></div>
<script src=${JSON.stringify(babelCdn)}></script>
<script>
window.addEventListener('error', function(e){
  var el=document.getElementById('_err');
  el.style.display='block';
  el.textContent='Error: '+(e.message||String(e));
});
</script>
<script type="text/babel" data-presets="react">
try {
${bootstrap}
} catch(e) {
  var el = document.getElementById('_err');
  el.style.display = 'block';
  el.textContent = 'Compile/runtime error: ' + (e && e.message ? e.message : String(e));
}
</script>
</body>
</html>`;
  }

  function buildJavaScriptPreview(code) {
    const src = String(code || '');
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
html,body{margin:0;padding:0;height:100%;font-family:system-ui,sans-serif;}
body{background:#1e1e1e;color:#d4d4d4;padding:0;display:flex;flex-direction:column;}
#output{flex:1;overflow:auto;padding:16px;font-family:"Cascadia Code","Fira Mono",monospace;font-size:13px;
  white-space:pre-wrap;word-break:break-word;line-height:1.6;}
.line-log{color:#d4d4d4;}
.line-warn{color:#e5c07b;}
.line-error{color:#e06c75;}
.line-info{color:#61afef;}
.line-return{color:#98c379;border-top:1px solid #333;margin-top:8px;padding-top:8px;}
</style>
</head>
<body>
<div id="output"></div>
<script>
(function(){
  var out = document.getElementById('output');
  function append(cls, args) {
    var div = document.createElement('div');
    div.className = cls;
    div.textContent = args.map(function(a){
      if (a === null) return 'null';
      if (a === undefined) return 'undefined';
      if (typeof a === 'object') {
        try { return JSON.stringify(a, null, 2); } catch(e) { return String(a); }
      }
      return String(a);
    }).join(' ');
    out.appendChild(div);
  }
  var _log = console.log.bind(console);
  var _warn = console.warn.bind(console);
  var _error = console.error.bind(console);
  var _info = console.info.bind(console);
  var _table = console.table ? console.table.bind(console) : function(){};
  console.log = function(){ append('line-log', Array.from(arguments)); _log.apply(console, arguments); };
  console.warn = function(){ append('line-warn', Array.from(arguments)); _warn.apply(console, arguments); };
  console.error = function(){ append('line-error', Array.from(arguments)); _error.apply(console, arguments); };
  console.info = function(){ append('line-info', Array.from(arguments)); _info.apply(console, arguments); };
  console.table = function(data){
    if (data && typeof data === 'object') {
      var rows = Array.isArray(data) ? data : Object.entries(data).map(function(e){ return Object.assign({_key:e[0]}, e[1]); });
      if (rows.length) {
        var keys = Object.keys(rows[0]);
        var lines = [keys.join('\\t')];
        rows.forEach(function(r){ lines.push(keys.map(function(k){ return r[k]; }).join('\\t')); });
        append('line-log', [lines.join('\\n')]);
        _table.apply(console, arguments);
        return;
      }
    }
    append('line-log', [String(data)]);
    _table.apply(console, arguments);
  };
  try {
    var _result = (function(){
${src}
    })();
    if (_result !== undefined) {
      append('line-return', ['↳ ' + (typeof _result === 'object' ? JSON.stringify(_result, null, 2) : String(_result))]);
    }
  } catch(e) {
    append('line-error', ['Uncaught ' + (e && e.stack ? e.stack : String(e))]);
  }
})();
</script>
</body>
</html>`;
  }

  function buildPythonPreview(code, pyodideCdn) {
    const safeSrc = jsStr(String(code || ''));
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{margin:0;padding:0;height:100%;font-family:system-ui,sans-serif;}
body{background:#1e1e1e;color:#d4d4d4;display:flex;flex-direction:column;}
#loader{padding:24px;text-align:center;color:#888;font-size:14px;}
#loader .spinner{display:inline-block;width:20px;height:20px;border:2px solid #444;
  border-top-color:#61afef;border-radius:50%;animation:spin 0.8s linear infinite;margin-right:8px;vertical-align:middle;}
@keyframes spin{to{transform:rotate(360deg);}}
#output{flex:1;overflow:auto;padding:16px;font-family:"Cascadia Code","Fira Mono",monospace;font-size:13px;
  white-space:pre-wrap;word-break:break-word;line-height:1.6;display:none;}
.line-stdout{color:#d4d4d4;}
.line-error{color:#e06c75;}
#controls{padding:8px 16px;border-top:1px solid #333;display:none;}
#run-again{background:#3a3a3a;border:1px solid #555;color:#d4d4d4;padding:6px 14px;
  border-radius:4px;cursor:pointer;font-size:13px;}
#run-again:hover{background:#4a4a4a;}
</style>
</head>
<body>
<div id="loader"><span class="spinner"></span>Loading Python runtime…</div>
<div id="output"></div>
<div id="controls"><button id="run-again" type="button">Run again</button></div>
<script src=${JSON.stringify(pyodideCdn)}></script>
<script>
var pyCode = ${safeSrc};
var pyodideInstance = null;
var out = document.getElementById('output');
var loader = document.getElementById('loader');
var controls = document.getElementById('controls');

function append(cls, text) {
  var div = document.createElement('div');
  div.className = cls;
  div.textContent = text;
  out.appendChild(div);
}

async function runCode() {
  out.innerHTML = '';
  try {
    pyodideInstance.setStdout({ batched: function(text){ append('line-stdout', text); } });
    pyodideInstance.setStderr({ batched: function(text){ append('line-error', text); } });
    await pyodideInstance.runPythonAsync(pyCode);
  } catch(e) {
    append('line-error', String(e && e.message ? e.message : e));
  }
}

async function init() {
  try {
    pyodideInstance = await loadPyodide();
    loader.style.display = 'none';
    out.style.display = 'block';
    controls.style.display = 'block';
    await runCode();
  } catch(e) {
    loader.textContent = 'Failed to load Python runtime: ' + String(e);
  }
}

document.getElementById('run-again').addEventListener('click', function(){ runCode(); });
init();
</script>
</body>
</html>`;
  }

  function buildCsvPreview(code) {
    function parseCsv(text) {
      const rows = [];
      let row = [];
      let field = '';
      let inQuote = false;
      const s = String(text || '');
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        const next = s[i + 1];
        if (inQuote) {
          if (ch === '"' && next === '"') { field += '"'; i++; }
          else if (ch === '"') { inQuote = false; }
          else { field += ch; }
        } else {
          if (ch === '"') { inQuote = true; }
          else if (ch === ',') { row.push(field); field = ''; }
          else if (ch === '\n' || (ch === '\r' && next === '\n')) {
            row.push(field); field = '';
            if (row.some(f => f !== '') || rows.length) rows.push(row);
            row = [];
            if (ch === '\r') i++;
          } else if (ch === '\r') {
            row.push(field); field = '';
            if (row.some(f => f !== '') || rows.length) rows.push(row);
            row = [];
          } else { field += ch; }
        }
      }
      if (field || row.length) { row.push(field); rows.push(row); }
      return rows;
    }

    const rows = parseCsv(String(code || ''));
    const headers = rows.length ? rows[0] : [];
    const dataRows = rows.slice(1);

    const theadHtml = '<tr>' + headers.map((h, i) =>
      `<th data-col="${i}" tabindex="0" role="columnheader" aria-sort="none">${esc(h)}<span class="sort-ind"></span></th>`
    ).join('') + '</tr>';

    const tbodyHtml = dataRows.map(row =>
      '<tr>' + headers.map((_, i) => `<td>${esc(row[i] == null ? '' : row[i])}</td>`).join('') + '</tr>'
    ).join('');

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
html,body{margin:0;padding:0;font-family:system-ui,sans-serif;font-size:13px;}
body{background:#fff;color:#111;padding:8px;}
@media(prefers-color-scheme:dark){
  body{background:#1e1e1e;color:#d4d4d4;}
  table{border-color:#444;}
  th{background:#2d2d2d;color:#abb2bf;border-color:#444;}
  td{border-color:#333;}
  tr:nth-child(even) td{background:#252526;}
  tr:hover td{background:#2a2d2e;}
}
table{width:100%;border-collapse:collapse;border:1px solid #ddd;}
th,td{padding:6px 10px;text-align:left;border:1px solid #ddd;max-width:300px;word-break:break-word;}
th{background:#f4f4f5;font-weight:600;cursor:pointer;user-select:none;white-space:nowrap;position:sticky;top:0;z-index:1;}
th:hover{background:#e8e8e9;}
tr:nth-child(even) td{background:#f9fafb;}
tr:hover td{background:#f0f7ff;}
.sort-ind{margin-left:6px;font-size:10px;color:#888;}
th[aria-sort="ascending"] .sort-ind::after{content:" ▲";}
th[aria-sort="descending"] .sort-ind::after{content:" ▼";}
th[aria-sort="none"] .sort-ind::after{content:" ▲▼";opacity:0.3;}
#rowcount{margin-top:8px;color:#888;font-size:12px;}
</style>
</head>
<body>
<div style="overflow:auto;">
<table id="csv-table">
<thead>${theadHtml}</thead>
<tbody id="csv-body">${tbodyHtml}</tbody>
</table>
</div>
<div id="rowcount">${dataRows.length} row${dataRows.length === 1 ? '' : 's'}</div>
<script>
(function(){
  var table = document.getElementById('csv-table');
  var tbody = document.getElementById('csv-body');
  var headers = table.querySelectorAll('thead th');
  var sortState = {col: -1, dir: 'none'};
  var originalRows = Array.from(tbody.querySelectorAll('tr')).map(function(r){
    return {el: r, cells: Array.from(r.querySelectorAll('td')).map(function(td){ return td.textContent; })};
  });

  function sortBy(col) {
    if (sortState.col === col) {
      sortState.dir = sortState.dir === 'ascending' ? 'descending' : 'ascending';
    } else {
      sortState.col = col;
      sortState.dir = 'ascending';
    }
    headers.forEach(function(th, i){
      th.setAttribute('aria-sort', i === col ? sortState.dir : 'none');
    });
    var sorted = originalRows.slice().sort(function(a, b){
      var av = a.cells[col] || '';
      var bv = b.cells[col] || '';
      var an = parseFloat(av), bn = parseFloat(bv);
      var cmp = (!isNaN(an) && !isNaN(bn)) ? (an - bn) : av.localeCompare(bv);
      return sortState.dir === 'ascending' ? cmp : -cmp;
    });
    tbody.innerHTML = '';
    sorted.forEach(function(r){ tbody.appendChild(r.el); });
  }

  headers.forEach(function(th, i){
    th.addEventListener('click', function(){ sortBy(i); });
    th.addEventListener('keydown', function(e){ if(e.key==='Enter'||e.key===' '){ sortBy(i); e.preventDefault(); } });
  });
})();
</script>
</body>
</html>`;
  }

  function buildPreviewHtml({ kind, code }, {
    mermaidCdn = DEFAULT_MERMAID_CDN,
    babelCdn = DEFAULT_BABEL_CDN,
    pyodideCdn = DEFAULT_PYODIDE_CDN
  } = {}) {
    if (kind === 'html') return code;

    if (kind === 'svg') {
      return '<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fafafa;font-family:system-ui,sans-serif;">' +
        code + '</body></html>';
    }

    if (kind === 'mermaid') {
      const safeBody = String(code || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const esmUrl = mermaidCdn.endsWith('.min.js') ? mermaidCdn.slice(0, -7) + '.esm.min.mjs' : mermaidCdn;
      return [
        '<!doctype html><html><head>',
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width,initial-scale=1">',
        '<style>',
        'html,body{margin:0;padding:0;height:100%;}',
        'body{padding:20px;font-family:system-ui,sans-serif;background:#fafafa;overflow:auto;box-sizing:border-box;}',
        '@media(prefers-color-scheme:dark){body{background:#1e1e1e;}}',
        '.mermaid{display:flex;justify-content:center;min-width:0;}',
        '.mermaid svg{max-width:100%;height:auto;}',
        '#mer-err{display:none;margin:0;padding:12px 16px;border-radius:6px;background:#fff0f0;',
        'border:1px solid #fca5a5;color:#dc2626;font-size:12.5px;font-family:monospace;',
        'white-space:pre-wrap;word-break:break-word;}',
        '</style></head><body>',
        '<pre id="mer-err"></pre>',
        '<pre class="mermaid">', safeBody, '</pre>',
        '<script type="module">',
        `import mermaid from "${esmUrl}";`,
        'const dark=window.matchMedia("(prefers-color-scheme:dark)").matches;',
        'mermaid.initialize({startOnLoad:false,theme:dark?"dark":"default",securityLevel:"strict"});',
        'try{await mermaid.run({querySelector:".mermaid"});}',
        'catch(e){',
        '  const el=document.getElementById("mer-err");',
        '  el.style.display="block";',
        '  document.querySelector(".mermaid").style.display="none";',
        '  el.textContent="Diagram error: "+(e&&e.message||String(e));',
        '}',
        '<\/script>',
        '</body></html>'
      ].join('');
    }

    if (kind === 'react') return buildReactPreview(code, babelCdn);
    if (kind === 'javascript') return buildJavaScriptPreview(code);
    if (kind === 'python') return buildPythonPreview(code, pyodideCdn);
    if (kind === 'csv') return buildCsvPreview(code);

    return '<pre style="padding:16px;font-family:monospace;white-space:pre-wrap;">' + esc(code) + '</pre>';
  }

  return {
    parseCodeFences,
    detectArtifactsInText,
    collectFromTranscript,
    buildPreviewHtml,
    defaultTitle,
    SUPPORTED_KINDS,
    KIND_MAP
  };
}));
