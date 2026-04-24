const { app, BrowserWindow, Menu, shell } = require('electron');
const path = require('path');

const isDev = process.env.NODE_ENV === 'development';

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
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    // If navigating away from our app, open in external browser
    if (!url.startsWith('file://')) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
}

// App lifecycle
app.on('ready', () => {
  console.log('Electron app ready');
  Menu.setApplicationMenu(null);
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
