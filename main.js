const { app, BrowserWindow, Menu, shell, session, ipcMain, dialog } = require('electron');
const path = require('path');

const isDev = process.env.NODE_ENV === 'development';
const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173';

// SECURITY: Content-Security-Policy applied to every response headed to the renderer.
// Prod CSP is strict ('self' for scripts, plus the artifact-preview CDNs listed
// below). Dev CSP additionally allows the Vite dev server origin and its HMR
// websocket so `vite` can serve and hot-reload the renderer.
//
// Artifact preview CDNs:
//   · https://cdn.jsdelivr.net — mermaid (diagrams) + pyodide (Python runtime)
//   · https://unpkg.com        — @babel/standalone (React JSX compile in-iframe)
// These are loaded by the sandboxed preview iframes in renderer/features/artifacts.
// 'unsafe-inline' is required on script-src so the srcdoc iframes can run their
// bootstrap <script> block; DOMPurify sanitises the LLM-text rendered in the
// main document, so inline script is not an XSS vector there.
// connect-src includes ws://localhost:3001 so the terminal feature can
// open its WebSocket against the backend (the REST endpoints already work
// over the existing http://localhost:3001 entry).
const CSP_HEADER_VALUE = isDev
  ? "default-src 'self' http://127.0.0.1:5173; script-src 'self' http://127.0.0.1:5173 'unsafe-inline' 'unsafe-eval' https://cdn.jsdelivr.net https://unpkg.com; connect-src 'self' http://127.0.0.1:5173 ws://127.0.0.1:5173 http://localhost:3001 ws://localhost:3001 https://cdn.jsdelivr.net https://unpkg.com; img-src 'self' http://127.0.0.1:5173 data: blob:; style-src 'self' http://127.0.0.1:5173 'unsafe-inline'; font-src 'self' data:; worker-src 'self' blob:; frame-src 'self' blob: data: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self'"
  : "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://unpkg.com; connect-src 'self' http://localhost:3001 ws://localhost:3001 https://cdn.jsdelivr.net https://unpkg.com; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; worker-src 'self' blob:; frame-src 'self' blob: data: http://localhost:* http://127.0.0.1:*; object-src 'none'; base-uri 'self'";

process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection:', reason);
});

function safeOpenExternal(url) {
  try {
    const p = new URL(url).protocol;
    if (!['https:', 'http:', 'mailto:'].includes(p)) {
      console.warn('[main] safeOpenExternal blocked protocol:', p, url);
      return;
    }
    shell.openExternal(url);
  } catch (err) {
    console.warn('[main] safeOpenExternal failed:', err.message);
  }
}

// HMR strategy:
//   - Renderer files (renderer/**): Vite dev server handles HMR over WebSocket.
//   - Main + preload (main.js, preload.js): `electronmon` (the launcher used by
//     `npm run dev`) watches them and restarts the Electron process on change.
// So there's nothing to wire up here — we just log that we're in dev mode.
if (isDev) console.log('[main] dev mode: Vite HMR for renderer, electronmon for main/preload');

// Global window reference
let mainWindow;

// Create Electron window
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 360,
    minHeight: 480,
    // Frameless window: the OS-native title bar (and its min/max/close
    // controls) is removed so the renderer can paint a custom title bar
    // that lives inside the app shell. We use `titleBarStyle: 'hidden'`
    // on macOS so the traffic-light buttons stay (people expect them
    // there) while still surfacing our own controls everywhere else.
    frame: false,
    titleBarStyle: process.platform === 'darwin' ? 'hidden' : 'default',
    titleBarOverlay: false,
    backgroundColor: '#fbfbf9',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // Electron 20+ enables preload sandboxing by default, which restricts
      // `require()` to a tiny allowlist (no `path`, no `shell`). preload.js
      // uses both, so we opt out. contextIsolation still protects the world
      // boundary between preload and renderer.
      sandbox: false,
      preload: path.join(__dirname, 'preload.js'),
      enableWebSQL: false,
      webSecurity: true
    }
  });

  // Dev: load from Vite dev server (HMR). Prod: load built static files.
  if (isDev) {
    mainWindow.loadURL(VITE_DEV_SERVER_URL);
    // DevTools open by default in dev — errors during renderer init would
    // otherwise be invisible and the app would just look broken.
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, 'renderer-dist', 'index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Notify the renderer when the maximize state changes so the custom title
  // bar can swap its maximize/restore icon. The renderer subscribes through
  // window.pi.window.onMaximizedChanged().
  const sendMaxState = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('window:maximized-changed', mainWindow.isMaximized());
  };
  mainWindow.on('maximize', sendMaxState);
  mainWindow.on('unmaximize', sendMaxState);
  mainWindow.on('enter-full-screen', sendMaxState);
  mainWindow.on('leave-full-screen', sendMaxState);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    safeOpenExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    // Allow navigation only within our own origin (file:// in prod, Vite dev server in dev).
    const isAppOrigin = url.startsWith('file://') || (isDev && url.startsWith(VITE_DEV_SERVER_URL));
    if (!isAppOrigin) {
      event.preventDefault();
      safeOpenExternal(url);
    }
  });
}

// ─── Window control IPC ────────────────────────────────────────────────────
// The renderer's custom title bar (renderer/styles/components/title-bar.css
// + renderer/features/title-bar/title-bar.js) calls these handlers via
// window.pi.window.{minimize,maximize,close,isMaximized}() to drive the
// frameless BrowserWindow. We resolve the *focused* window first so a future
// multi-window app keeps working; mainWindow is the fallback.
function focusedWindow() {
  return BrowserWindow.getFocusedWindow() || mainWindow || BrowserWindow.getAllWindows()[0] || null;
}

ipcMain.handle('window:minimize', () => {
  const win = focusedWindow();
  if (!win || win.isDestroyed()) return false;
  win.minimize();
  return true;
});

ipcMain.handle('window:maximize-toggle', () => {
  const win = focusedWindow();
  if (!win || win.isDestroyed()) return false;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
  return win.isMaximized();
});

ipcMain.handle('window:close', () => {
  const win = focusedWindow();
  if (!win || win.isDestroyed()) return false;
  win.close();
  return true;
});

ipcMain.handle('window:is-maximized', () => {
  const win = focusedWindow();
  if (!win || win.isDestroyed()) return false;
  return win.isMaximized();
});

// Native folder picker. Renderer calls window.pi.pickFolder() → preload uses
// ipcRenderer.invoke('pick-folder') → this handler opens the OS dialog and
// returns either an absolute folder path or null when the user cancels.
//
// The dialog is parented to the focused window (or the first BrowserWindow if
// none is focused) so it correctly behaves as a modal child on Windows/macOS.
ipcMain.handle('pick-folder', async (_event, options = {}) => {
  const parent = BrowserWindow.getFocusedWindow() || mainWindow || BrowserWindow.getAllWindows()[0] || null;
  const dialogOptions = {
    title: typeof options.title === 'string' && options.title ? options.title : 'Select project folder',
    properties: ['openDirectory', 'createDirectory']
  };
  if (typeof options.defaultPath === 'string' && options.defaultPath) {
    dialogOptions.defaultPath = options.defaultPath;
  }
  const result = parent
    ? await dialog.showOpenDialog(parent, dialogOptions)
    : await dialog.showOpenDialog(dialogOptions);

  if (result.canceled || !result.filePaths || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// App lifecycle
app.on('ready', () => {
  console.log('Electron app ready');
  Menu.setApplicationMenu(null);

  // SECURITY: Inject CSP header on every response to the renderer. This augments
  // the <meta http-equiv="Content-Security-Policy"> in renderer/index.html so
  // that responses without meta parsing (e.g. file:// loads, subresources) are
  // still covered.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [CSP_HEADER_VALUE]
      }
    });
  });

  createWindow();
});

app.on('window-all-closed', () => {
  // On macOS, apps stay active until user explicitly quits
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  // On macOS, re-create window when dock icon is clicked
  if (mainWindow === null) {
    createWindow();
  }
});
