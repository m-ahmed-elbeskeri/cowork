const { app, BrowserWindow, Menu, shell, session } = require('electron');
const path = require('path');

// SECURITY: Content-Security-Policy applied to every response headed to the renderer.
// Belt-and-suspenders alongside the <meta http-equiv="Content-Security-Policy"> tag
// in renderer/index.html. Keep these in sync.
const CSP_HEADER_VALUE = "default-src 'self'; script-src 'self'; connect-src 'self' http://localhost:3001; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'";

const isDev = process.env.NODE_ENV === 'development';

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

if (isDev) {
  try {
    const electronBinary = process.platform === 'win32' ? 'electron.cmd' : 'electron';

    // Hot reload renderer assets and preload in dev. Main-process edits trigger
    // a hard restart automatically through electron-reload.
    require('electron-reload')(
      [
        path.join(__dirname, 'renderer'),
        path.join(__dirname, 'preload.js')
      ],
      {
        electron: path.join(__dirname, 'node_modules', '.bin', electronBinary),
        hardResetMethod: 'exit',
        awaitWriteFinish: {
          stabilityThreshold: 200,
          pollInterval: 100
        },
        ignored: /server|node_modules|[\/\\]\.|reference|docs/
      }
    );

    console.log('Electron hot reload enabled');
  } catch (err) {
    console.warn('Live reload unavailable:', err);
  }
}

// Global window reference
let mainWindow;

// Create Electron window
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
      enableWebSQL: false,
      webSecurity: true
    }
  });

  // Load the app
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Open DevTools in development (comment out for production)
  // if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    safeOpenExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    // If navigating away from our app, open in external browser
    if (!url.startsWith('file://')) {
      event.preventDefault();
      safeOpenExternal(url);
    }
  });
}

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
