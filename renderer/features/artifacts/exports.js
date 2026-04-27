// Export / download handlers. The default download picks the most useful
// format per kind (e.g. Mermaid → rendered SVG, not markdown). A menu can
// ask for alternative formats via getDownloadOptions(kind).
//
// Rendered exports for Mermaid talk to the preview iframe via postMessage
// (see artifacts.js: "artifact:get-svg" bridge).

import { buildPreviewHtml } from './artifacts.js';

const SVG_MIME = 'image/svg+xml';
const PNG_MIME = 'image/png';
const HTML_MIME = 'text/html';
const JS_MIME = 'text/javascript';
const PY_MIME = 'text/x-python';
const CSV_MIME = 'text/csv';
const JSON_MIME = 'application/json';
const MD_MIME = 'text/markdown';
const TXT_MIME = 'text/plain';

export function safeFilename(title) {
  return String(title || 'artifact').replace(/[^a-z0-9_\-. ]/gi, '_').trim() || 'artifact';
}

function downloadBlob(filename, content, mimeType) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}

// ── Rendered SVG capture from a sandboxed preview iframe ──────────────────
// Posts artifact:get-svg and waits up to `timeoutMs` for the response.
function requestRenderedSvg(frame, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    if (!frame || !frame.contentWindow) { reject(new Error('Preview frame is not available.')); return; }
    const nonce = 'nc-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    let timer = null;
    function cleanup() {
      window.removeEventListener('message', onMessage);
      if (timer) clearTimeout(timer);
    }
    function onMessage(ev) {
      if (ev.source !== frame.contentWindow) return;
      const data = ev.data;
      if (!data || data.type !== 'artifact:svg' || data.nonce !== nonce) return;
      cleanup();
      if (!data.ok || !data.payload) reject(new Error('Render not available yet.'));
      else resolve(String(data.payload));
    }
    window.addEventListener('message', onMessage);
    timer = setTimeout(() => { cleanup(); reject(new Error('Render export timed out.')); }, timeoutMs);
    try {
      frame.contentWindow.postMessage({ type: 'artifact:get-svg', nonce }, '*');
    } catch (e) { cleanup(); reject(e); }
  });
}

// Serialise an SVG string → PNG Blob via Canvas. Resolves with the PNG Blob.
// scale multiplies the rendered pixel dimensions for higher-resolution output.
function svgStringToPng(svgString, scale = 2) {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svgString], { type: SVG_MIME });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const w = Math.max(1, img.naturalWidth || img.width || 800);
        const h = Math.max(1, img.naturalHeight || img.height || 600);
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(w * scale);
        canvas.height = Math.ceil(h * scale);
        const ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0);
        canvas.toBlob((out) => {
          URL.revokeObjectURL(url);
          if (!out) reject(new Error('PNG conversion failed.'));
          else resolve(out);
        }, PNG_MIME);
      } catch (err) { URL.revokeObjectURL(url); reject(err); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('SVG failed to decode into an image.')); };
    img.src = url;
  });
}

// ── CSV ↔ JSON ─────────────────────────────────────────────────────────────
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuote = false;
  const s = String(text || '');
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const next = s[i + 1];
    if (inQuote) {
      if (ch === '"' && next === '"') { field += '"'; i += 1; }
      else if (ch === '"') { inQuote = false; }
      else { field += ch; }
    } else if (ch === '"') { inQuote = true; }
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || (ch === '\r' && next === '\n')) {
      row.push(field); field = '';
      if (row.some((f) => f !== '') || rows.length) rows.push(row);
      row = [];
      if (ch === '\r') i += 1;
    } else if (ch === '\r') {
      row.push(field); field = '';
      if (row.some((f) => f !== '') || rows.length) rows.push(row);
      row = [];
    } else { field += ch; }
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function csvToJson(csv) {
  const rows = parseCsv(csv);
  if (!rows.length) return '[]';
  const headers = rows[0].map((h) => String(h || ''));
  const out = [];
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    const obj = {};
    for (let j = 0; j < headers.length; j += 1) obj[headers[j]] = row[j] == null ? '' : row[j];
    out.push(obj);
  }
  return JSON.stringify(out, null, 2);
}

// ── Download option catalogue per kind ────────────────────────────────────
export function getDownloadOptions(kind) {
  const K = String(kind || '').toLowerCase();
  if (K === 'html')       return [{ id: 'html', label: 'Standalone .html' }];
  if (K === 'react')      return [{ id: 'html', label: 'Standalone .html' }, { id: 'source', label: 'Source .jsx' }];
  if (K === 'svg')        return [{ id: 'svg', label: 'Vector .svg' }, { id: 'png', label: 'Raster .png' }];
  if (K === 'mermaid')    return [{ id: 'svg', label: 'Rendered .svg', needsFrame: true }, { id: 'png', label: 'Rendered .png', needsFrame: true }, { id: 'source', label: 'Source .mmd' }];
  if (K === 'javascript') return [{ id: 'source', label: 'Source .js' }];
  if (K === 'python')     return [{ id: 'source', label: 'Source .py' }];
  if (K === 'csv')        return [{ id: 'csv', label: 'Spreadsheet .csv' }, { id: 'json', label: 'Converted .json' }];
  return [{ id: 'source', label: 'Source .txt' }];
}

export function defaultDownloadFormat(kind) {
  const options = getDownloadOptions(kind);
  return options.length ? options[0].id : 'source';
}

// ── Main dispatch ──────────────────────────────────────────────────────────
export async function downloadArtifact(artifact, format, opts = {}) {
  const fmt = format || defaultDownloadFormat(artifact.kind);
  const base = safeFilename(artifact.title);
  const { frame } = opts;

  switch (artifact.kind) {
    case 'html':
      downloadBlob(base + '.html', artifact.code, HTML_MIME);
      return;

    case 'react':
      if (fmt === 'source') {
        const ext = artifact.lang === 'tsx' ? '.tsx' : '.jsx';
        downloadBlob(base + ext, artifact.code, JS_MIME);
      } else {
        downloadBlob(base + '.html', buildPreviewHtml(artifact), HTML_MIME);
      }
      return;

    case 'javascript':
      downloadBlob(base + '.js', artifact.code, JS_MIME);
      return;

    case 'python':
      downloadBlob(base + '.py', artifact.code, PY_MIME);
      return;

    case 'svg':
      if (fmt === 'png') {
        const png = await svgStringToPng(artifact.code, 2);
        downloadBlob(base + '.png', png, PNG_MIME);
      } else {
        downloadBlob(base + '.svg', artifact.code, SVG_MIME);
      }
      return;

    case 'mermaid': {
      if (fmt === 'source') {
        downloadBlob(base + '.mmd', artifact.code, TXT_MIME);
        return;
      }
      try {
        const svg = await requestRenderedSvg(frame);
        if (fmt === 'png') {
          const png = await svgStringToPng(svg, 2);
          downloadBlob(base + '.png', png, PNG_MIME);
        } else {
          downloadBlob(base + '.svg', svg, SVG_MIME);
        }
      } catch (err) {
        // Graceful fallback to markdown fences if the diagram hasn't rendered.
        downloadBlob(base + '.md', '```mermaid\n' + artifact.code + '\n```', MD_MIME);
        throw err;
      }
      return;
    }

    case 'csv':
      if (fmt === 'json') downloadBlob(base + '.json', csvToJson(artifact.code), JSON_MIME);
      else downloadBlob(base + '.csv', artifact.code, CSV_MIME);
      return;

    default:
      downloadBlob(base + '.txt', artifact.code, TXT_MIME);
  }
}

export default { downloadArtifact, getDownloadOptions, defaultDownloadFormat, safeFilename };
