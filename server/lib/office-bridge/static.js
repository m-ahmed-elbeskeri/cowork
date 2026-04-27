// Serve the Office add-in's static files (manifest XML, task pane HTML/CSS/JS,
// icons) from the running Express server. Office fetches the manifest URL,
// the task pane URL, and the icon URLs declared in manifest.xml — all of
// them resolve here.
//
// Why an Express handler instead of express.static(): we need
//   · a stable Cache-Control: no-store on the manifest so sideload updates
//     take effect without a cache flush
//   · explicit content-types for .xml and .js (Express's default is brittle
//     across platforms)
//   · CORS Allow-Origin "*" on these specific routes so the Office host
//     can fetch them in its sandboxed iframe regardless of how the user
//     reached the server (electron file:// vs http://localhost vs LAN ip)

import path from 'node:path';
import { existsSync, statSync, createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Resolved at module load — points to <repo>/office-addin
const ADDIN_DIR = path.resolve(__dirname, '..', '..', '..', 'office-addin');

const MIME = {
  '.xml':  'application/xml; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.txt':  'text/plain; charset=utf-8',
};

// Allow-list of file paths the add-in legitimately needs. Anything outside
// this list is 404'd — defence in depth against ../../../etc/passwd-style
// traversal even though we already normalise.
const ALLOWED = new Set([
  'manifest.xml',
  'taskpane.html',
  'taskpane.css',
  'taskpane.js',
  'op-protocol.js',
  'op-applier-ppt.js',
  'op-applier-doc.js',
  'assets/icon-16.png',
  'assets/icon-32.png',
  'assets/icon-80.png',
  'assets/icon.svg',
]);

export function mountOfficeAddinStatic(app) {
  if (!app || typeof app.get !== 'function') {
    throw new Error('mountOfficeAddinStatic: Express app required');
  }

  app.get('/office-addin/*splat', (req, res) => {
    // The express 5 wildcard fills `req.params.splat` with the matched
    // segments as either a string ("foo/bar") or an array depending on the
    // version. Normalise to a single relative path.
    const tail = Array.isArray(req.params.splat) ? req.params.splat.join('/') : (req.params.splat || '');
    const cleaned = tail.replace(/\\/g, '/').replace(/^\/+/, '');

    // Reject traversal attempts after normalisation.
    if (cleaned.includes('..')) {
      return res.status(400).type('text/plain').send('Bad path');
    }
    if (!ALLOWED.has(cleaned)) {
      return res.status(404).type('text/plain').send('Not found');
    }

    const abs = path.join(ADDIN_DIR, cleaned);
    if (!existsSync(abs)) {
      return res.status(404).type('text/plain').send('Not found');
    }
    let stat;
    try { stat = statSync(abs); }
    catch { return res.status(500).type('text/plain').send('stat failed'); }
    if (!stat.isFile()) {
      return res.status(404).type('text/plain').send('Not a file');
    }

    const ext = path.extname(abs).toLowerCase();
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Access-Control-Allow-Origin', '*');
    // The manifest changes content/version across releases — never cache.
    // Other static files are versioned by URL implicitly (we ship one set
    // per server build) so a short cache is fine.
    if (cleaned === 'manifest.xml') {
      res.setHeader('Cache-Control', 'no-store, must-revalidate');
    } else {
      res.setHeader('Cache-Control', 'no-cache');
    }

    createReadStream(abs)
      .on('error', () => { if (!res.headersSent) res.status(500); res.end(); })
      .pipe(res);
  });

  // A tiny status page useful for sideload debugging — visit
  // http://localhost:3001/office-addin/ in any browser to confirm the
  // server is reachable BEFORE you sideload into Office.
  app.get('/office-addin', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<meta charset="utf-8">
<title>Cowork Office add-in</title>
<style>
  body { font: 14px/1.5 system-ui, sans-serif; max-width: 640px; margin: 48px auto; padding: 0 16px; color: #252116; }
  h1 { font-size: 18px; }
  code { background: #f6f4ef; padding: 2px 6px; border-radius: 4px; font-size: 12.5px; }
  ul { padding-left: 18px; }
  a { color: #bf7743; }
</style>
<h1>Cowork Office add-in &mdash; status page</h1>
<p>The backend is reachable. The add-in itself is loaded by Word or PowerPoint after sideloading.</p>
<ul>
  <li>Manifest: <a href="/office-addin/manifest.xml">/office-addin/manifest.xml</a></li>
  <li>Task pane: <a href="/office-addin/taskpane.html">/office-addin/taskpane.html</a></li>
  <li>WS endpoint: <code>ws://localhost:3001/api/office/socket</code></li>
</ul>
<p>To install on Windows: run <code>scripts\\install-addin.ps1</code>.<br>
   On macOS: run <code>scripts/install-addin.sh</code>.<br>
   Then open any <code>.pptx</code> or <code>.docx</code>, click <strong>Home &rarr; Open Cowork</strong>.</p>`);
  });
}

export { ADDIN_DIR };
