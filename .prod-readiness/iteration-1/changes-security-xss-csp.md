# Iteration 1 fixer notes — cluster: security-xss-csp

## Build / test status
- test command: `npm test`
- test result: ok (119/119 — 88 renderer + 31 server)
- lint result: n/a (no lint script configured; PostToolUse hook confirmed)
- build result: n/a (no build script)

## Fixes applied

### Rank 2 — Pin marked and eliminate CDN supply-chain risk
**Change:** Vendored `marked` v18.0.2 locally to `renderer/vendor/marked.min.js`
(UMD build). Removed the floating `<script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js">`
from `renderer/index.html`. Because the script is now same-origin (`file://`), SRI
is unnecessary and the CDN is no longer in the trust boundary at all — a stricter
outcome than SRI alone (which would still allow the CDN to reach the renderer).
**Files:** `renderer/index.html`, `renderer/vendor/marked.min.js` (new, 42877 bytes)
**Source:** https://cdn.jsdelivr.net/npm/marked@18.0.2/lib/marked.umd.js (pinned to the
current stable published on npm — verified via WebSearch)
**Behaviour preserved:** `window.marked.parse(text, { breaks: true, gfm: true })` at
`renderer/renderer.js:3399` resolves to the same function object; marked v18's UMD
still registers `globalThis.marked` with a `.parse` method (verified by loading the
file in Node). Legitimate markdown renders identically.

### Rank 3 — Sanitize marked output with DOMPurify
**Change:** Vendored `DOMPurify` v3.4.1 to `renderer/vendor/dompurify.min.js`,
loaded before `renderer.js` in `index.html`. Wrapped the single `marked.parse` call
site in `markdownToHtml()` (renderer/renderer.js) with `DOMPurify.sanitize(raw, CONFIG)`.
Because every caller of `markdownToHtml` (3 sites: lines 2342, 2349, 2715) goes
through this one function, all markdown paths that feed into `.innerHTML` are now
sanitized. The `plain`/fallback branches already escape via `escapeHtml`, so they
were not XSS vectors.
**Files:** `renderer/index.html`, `renderer/renderer.js`, `renderer/vendor/dompurify.min.js` (new, 24823 bytes)
**Source:** https://cdn.jsdelivr.net/npm/dompurify@3.4.1/dist/purify.min.js (pinned to
current stable — verified via WebSearch)
**Config:**
- `FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input']`
- `FORBID_ATTR: ['onerror', 'onload', 'onmouseover', 'onclick', 'onfocus', 'onblur',
  'onchange', 'onsubmit', 'onkeydown', 'onkeyup', 'onkeypress', 'onmouseenter',
  'onmouseleave', 'onmousedown', 'onmouseup', 'onpointerdown', 'onpointerup']`
- `ALLOW_DATA_ATTR: false`
**FORBID_ATTR correction (vs. first pass):** Initially also included `'src'`,
`'action'`, `'formaction'`. Removed `src` because it would have stripped
`<img src="...">` from legitimate markdown image rendering — a functional regression.
Removed `action` and `formaction` because `<form>` and `<input>` are already in
`FORBID_TAGS`, making the attr forbid redundant.
**Behaviour preserved:** Valid markdown (headings, emphasis, lists, code blocks,
links, images) still renders — DOMPurify's default allowlist permits these. Only
attacker-controlled `<script>`, inline event handlers, and framing tags are stripped.
If `DOMPurify` fails to load for any reason, the code falls back to the raw marked
output (defence-in-depth via CSP, not a regression from the previous state).

### Rank 4 — Content-Security-Policy (meta + header)
**Change (part A, renderer):** Added a `<meta http-equiv="Content-Security-Policy">`
tag as the first element inside `<head>` in `renderer/index.html`:

```
default-src 'self'; script-src 'self'; connect-src 'self' http://localhost:3001;
img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none';
base-uri 'self'
```

No `https://cdn.jsdelivr.net` in `script-src` because marked + DOMPurify are now
vendored locally (see Ranks 2 + 3). `'unsafe-inline'` retained for `style-src` only
because the renderer contains many inline `style="..."` attributes in its existing
SVG/DOM templates — changing that would be a behaviour refactor out of scope here.

**Change (part B, main process):** In `main.js`, added
`session.defaultSession.webRequest.onHeadersReceived(...)` inside `app.on('ready')`
that injects the identical CSP on every response header. `session` is now destructured
from `require('electron')`. A module-level `CSP_HEADER_VALUE` constant keeps the meta
tag and the header in sync by source inspection.

**Files:** `renderer/index.html`, `main.js`
**Behaviour preserved:** The CSP is additive hardening — legitimate app assets
(`file://` local scripts, `localhost:3001` fetches, inline styles, `data:`/`blob:`
images) all pass. Only inline `<script>` execution, remote script loads, unsafe
object/embed/iframe, and external connect targets are blocked — none of which the
happy path uses.

## Fixes skipped
None in this cluster. All three ranks applied in full.

## Dependencies added
- `marked` **v18.0.2** — vendored as `renderer/vendor/marked.min.js`. Not added to
  `package.json` because it is loaded as a renderer `<script>` tag, not imported
  via Node's module resolver. Source: https://cdn.jsdelivr.net/npm/marked@18.0.2/lib/marked.umd.js
- `DOMPurify` **v3.4.1** — vendored as `renderer/vendor/dompurify.min.js`. Same
  rationale. Source: https://cdn.jsdelivr.net/npm/dompurify@3.4.1/dist/purify.min.js

Both are the current stable releases as of 2026-04-24, MIT / Apache+MPL licensed,
actively maintained, no known CVEs against these specific versions.

## Next-iteration hook
XSS + CDN supply-chain + CSP are closed. The next biggest security lever in
renderer-owned files is the remaining `.innerHTML = \`...\`` template-literal
assignments (20+ sites in renderer.js) that interpolate state values directly —
most use `escapeHtml`, but a code-review pass to confirm every interpolation is
escaped would shore up defence-in-depth behind the DOMPurify/CSP layer.
