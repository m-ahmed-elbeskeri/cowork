# Iteration 1 fixer notes — cluster: security-ipc-hardening

## Build / test status
- test command: `npm test`
- test result: ok (31/31 pass)
- lint result: n/a (no lint config)
- build result: n/a (no build step)

## Fixes applied

### Rank 14 — preload.js:209-210 openPath / openExternal exposed with no validation

**Change:** Added `const path = require('path')` at the top of preload.js. Replaced the two one-liner bridge methods with validated wrappers:

- `openExternal(url)`: uses `new URL()` to parse the argument, then checks `parsed.protocol` against an explicit allowlist `['https:', 'http:', 'mailto:']`. Any other protocol (`javascript:`, `data:`, `file:`, `vbscript:`, etc.) throws a descriptive `Error` that the renderer can catch and surface. A non-string argument or an unparseable URL also throws.

- `openPath(filePath)`: rejects non-strings, rejects anything whose first characters match a URL scheme (`://`), rejects relative paths via `path.isAbsolute()`, and rejects `..` segments by scanning the split path array. Only values that pass all four checks are forwarded to `shell.openPath()`.

**Files:** `C:\Users\A\Documents\open-claude-cowork\preload.js`

**Behaviour preserved:** Legitimate `https://`, `http://`, and `mailto:` URLs continue to reach `shell.openExternal` unchanged — the URL object is parsed from the original string, and the original string (not a re-serialised form) is passed through. Absolute file paths that contain no `..` segments and no URL prefix continue to reach `shell.openPath` unchanged. Only inputs that were already semantically invalid (wrong protocol, relative paths, `..` traversal) are now rejected before they reach Electron's shell APIs. The happy path — clicking a link in the UI that produces an `https://` URL, or opening an absolute workspace folder path — is identical to the pre-fix behaviour.

**Expected score impact:** security +0.5

## Fixes skipped
None. Only rank 14 was assigned to this cluster.

## Dependencies added
None. Used Node's built-in `path` module (already available in Electron's preload context) and the platform's built-in `URL` constructor.

## Next-iteration hook
IPC shell bridge is now hardened; the highest remaining security leverage is the XSS surface — missing DOMPurify on marked output (rank 3) and the absent CSP (rank 4) in the renderer.
