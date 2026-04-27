// Title-bar contract tests.
//
// The custom in-app title bar replaces the OS-native window chrome (Electron
// BrowserWindow is created with `frame:false`). These checks make sure the
// three pieces stay in sync:
//   1. main.js declares the BrowserWindow as frameless and registers IPC
//      handlers for window:minimize / window:maximize-toggle / window:close.
//   2. preload.js exposes those handlers under window.pi.window.* with the
//      expected method names.
//   3. renderer/index.html mounts the title-bar markup with the right IDs
//      so the renderer module can wire up the buttons.
//   4. renderer/styles registers the title-bar CSS partial.
//   5. renderer/main.js imports + initialises the title-bar feature.
//
// These are deliberately string-grep checks rather than runtime ones — the
// renderer init pulls in too many side-effecty modules to load in Node, so
// we audit the source-of-truth files directly. Mirrors how dom-ids.test.mjs
// validates index.html against renderer/ui/dom.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..');

async function read(rel) {
  return readFile(join(repoRoot, rel), 'utf8');
}

// ─── main.js: frameless window + IPC handlers ──────────────────────────────

test('main.js creates the BrowserWindow as frameless', async () => {
  const src = await read('main.js');
  assert.match(src, /frame:\s*false/, 'BrowserWindow must opt out of the OS frame');
  assert.match(
    src,
    /titleBarStyle:[^,\n]*?darwin/,
    'macOS should keep traffic-light buttons via titleBarStyle'
  );
});

test('main.js registers window:* IPC handlers for the renderer', async () => {
  const src = await read('main.js');
  for (const channel of [
    'window:minimize',
    'window:maximize-toggle',
    'window:close',
    'window:is-maximized'
  ]) {
    assert.ok(
      src.includes(`ipcMain.handle('${channel}'`),
      `main.js must register ipcMain handler for '${channel}'`
    );
  }
});

test('main.js forwards maximize state changes to the renderer', async () => {
  const src = await read('main.js');
  assert.ok(
    src.includes("'window:maximized-changed'"),
    "main.js must emit 'window:maximized-changed' so the title bar can toggle the icon"
  );
  // Both maximize and unmaximize are needed — without the unmaximize hook
  // the icon would stick on "restore" after the user un-maximizes.
  assert.match(src, /\.on\('maximize',/, 'must subscribe to maximize event');
  assert.match(src, /\.on\('unmaximize',/, 'must subscribe to unmaximize event');
});

// ─── preload.js: contextBridge surface ──────────────────────────────────────

test('preload.js exposes window controls under window.pi.window.*', async () => {
  const src = await read('preload.js');
  // Look at the literal `window:` block — there's a `window` object on the
  // api with the right method names. We assert both method names AND that
  // they actually invoke the matching IPC channels.
  for (const fn of ['minimize', 'maximizeToggle', 'close', 'isMaximized', 'onMaximizedChanged']) {
    assert.match(src, new RegExp(`${fn}\\s*:\\s*`), `preload api.window must expose ${fn}`);
  }
  for (const channel of ['window:minimize', 'window:maximize-toggle', 'window:close', 'window:is-maximized']) {
    assert.ok(
      src.includes(`ipcRenderer.invoke('${channel}'`),
      `preload must invoke '${channel}' via ipcRenderer`
    );
  }
  assert.match(src, /'window:maximized-changed'/, 'preload must subscribe to maximized-changed');
});

test('preload.js exposes the platform string for CSS gating', async () => {
  const src = await read('preload.js');
  assert.match(src, /platform:\s*process\.platform/, 'platform must be exposed for the renderer');
});

// ─── index.html: title-bar markup ──────────────────────────────────────────

test('index.html mounts the title-bar with the expected control IDs', async () => {
  const html = await read('renderer/index.html');
  for (const id of [
    'titleBar',
    'titleBarMenuBtn',
    'titleBarControls',
    'winMinimizeBtn',
    'winMaximizeBtn',
    'winCloseBtn',
    'sidebarScrim'
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html must contain element #${id}`);
  }
});

test('index.html title-bar precedes the app-shell', async () => {
  const html = await read('renderer/index.html');
  const tbIdx = html.indexOf('id="titleBar"');
  const shellIdx = html.indexOf('class="app-shell"');
  assert.ok(tbIdx > 0 && shellIdx > 0, 'both anchors must be present');
  assert.ok(tbIdx < shellIdx, 'title-bar must appear above the app-shell in source order');
});

// ─── stylesheet registration ────────────────────────────────────────────────

test('styles/index.css imports the title-bar partial', async () => {
  const css = await read('renderer/styles/index.css');
  assert.match(css, /@import\s+["']\.\/components\/title-bar\.css["']/);
});

test('styles/index.css imports the responsive overrides last', async () => {
  const css = await read('renderer/styles/index.css');
  // It must come after every component partial so its media queries win on
  // specificity ties. We assert that the responsive import appears later in
  // the file than every components/* import.
  const responsiveIdx = css.search(/@import\s+["']\.\/responsive\.css["']/);
  assert.ok(responsiveIdx > 0, 'responsive.css import not found');
  for (const m of css.matchAll(/@import\s+["']\.\/components\/[^"']+["']/g)) {
    assert.ok(
      m.index < responsiveIdx,
      `components import "${m[0]}" should appear before the responsive override`
    );
  }
});

test('layout.css declares responsive breakpoints for the new shell', async () => {
  const css = await read('renderer/styles/layout.css');
  // Title-bar requires the body to be a flex column so the app-shell fills
  // the rest of the viewport — the original layout.css used min-height:100vh
  // on .app-shell which conflicts with the title bar.
  assert.match(css, /body\s*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column/s);
  // Drawer breakpoint must exist (the title-bar hamburger relies on it).
  assert.match(css, /@media\s*\(max-width:\s*980px\)/);
  assert.match(css, /data-sidebar-drawer="open"/);
});

test('title-bar.css declares drag region and platform-specific gating', async () => {
  const css = await read('renderer/styles/components/title-bar.css');
  assert.match(css, /-webkit-app-region:\s*drag/, 'must declare the drag region');
  assert.match(css, /-webkit-app-region:\s*no-drag/, 'must declare a no-drag opt-out');
  assert.match(css, /data-platform="darwin"/, 'must hide right-side controls on macOS');
  // Maximize/restore icon swap.
  assert.match(css, /title-bar\[data-maximized="true"\]/, 'must toggle icon by data-maximized');
});

// ─── renderer/main.js: imports + init call ──────────────────────────────────

test('renderer/main.js imports and initialises the title-bar feature', async () => {
  const src = await read('renderer/main.js');
  assert.match(src, /from\s+['"]\.\/features\/title-bar\/title-bar\.js['"]/);
  assert.match(src, /\binitTitleBar\s*\(\s*\)/, 'initTitleBar must actually be called');
});

test('title-bar feature module exports initTitleBar', async () => {
  const src = await read('renderer/features/title-bar/title-bar.js');
  assert.match(src, /export\s+function\s+initTitleBar/);
  // It must consult the IPC bridge — otherwise the buttons would be inert.
  assert.match(src, /pi\?\.window\?\.minimize|pi\.window\.minimize/);
  // Hamburger drawer integration: must toggle data-sidebar-drawer.
  assert.match(src, /sidebarDrawer/);
});

// ─── responsive.css: covers the headline breakpoints ───────────────────────

test('responsive.css covers tablet, phone, and small-phone breakpoints', async () => {
  const css = await read('renderer/styles/responsive.css');
  for (const bp of ['1100px', '980px', '720px', '560px', '380px']) {
    assert.ok(
      new RegExp(`@media\\s*\\(max-width:\\s*${bp}\\)`).test(css),
      `responsive.css must cover the ${bp} breakpoint`
    );
  }
  // Pointer-coarse hardening for touch devices.
  assert.match(css, /pointer:\s*coarse/, 'must include pointer:coarse hardening');
});
