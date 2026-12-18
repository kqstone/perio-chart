import { app, BrowserWindow, session } from 'electron';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

let mainWindow = null;
let serverInstance = null;

async function startBackend() {
  process.env.PERIO_DATA_DIR = app.getPath('userData');

  const serverEntry = app.isPackaged
    ? join(process.resourcesPath, 'server', 'index.mjs')
    : resolve(__dirname, '../server/index.mjs');

  const staticDir = app.isPackaged
    ? join(process.resourcesPath, 'dist')
    : resolve(__dirname, '../dist');

  const { startServer } = await import(pathToFileURL(serverEntry).href);
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1', staticDir });
  serverInstance = server;
  return port;
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  // Grant camera access for QR scanning (USB/UVC scanner cameras included);
  // without a handler Electron denies media permission requests.
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return permission === 'media';
  });
  const port = await startBackend();
  createWindow(port);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow(port);
    }
  });
});

app.on('window-all-closed', () => {
  if (serverInstance) {
    serverInstance.close();
    serverInstance = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
