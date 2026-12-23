import { app, BrowserWindow, ipcMain, powerMonitor, safeStorage, session, shell } from 'electron';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openStore } from './db/sqlite.mjs';
import { registerIpc } from './ipc.mjs';
import { findProtocolUrl, parseProtocolUrl } from './protocol.mjs';
import { createSyncAuth } from './sync/auth.mjs';
import { createSyncEngine } from './sync/engine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

let mainWindow = null;
let store = null;
let syncAuth = null;
let syncEngine = null;
// Hospital-queue open request waiting for the renderer (cold start, or
// arrived before login: the workbench only mounts after login and
// consumes this on mount).
let pendingOpenRequest = null;

function focusMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  }
}

function handleProtocolUrl(raw) {
  const request = parseProtocolUrl(raw);
  if (!request) return;
  if (request.action === 'focus') {
    focusMainWindow();
    return;
  }
  pendingOpenRequest = request;
  focusMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('perio:open-patient', request);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'Perio Chart',
    width: 1280,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const indexHtml = app.isPackaged
    ? join(process.resourcesPath, 'dist', 'index.html')
    : resolve(__dirname, '../web/dist/index.html');
  mainWindow.loadURL(pathToFileURL(indexHtml).href);
  mainWindow.on('focus', () => {
    void syncEngine?.pullNow?.();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function openPrintPreview(sender) {
  const pdfBuffer = await sender.printToPDF({
    printBackground: true,
    preferCSSPageSize: true,
    pageSize: 'A4',
  });
  const dir = await mkdtemp(join(tmpdir(), 'perio-print-'));
  const pdfPath = join(dir, 'perio-chart-preview.pdf');
  await writeFile(pdfPath, pdfBuffer);

  const parent = BrowserWindow.fromWebContents(sender) ?? undefined;
  const previewWin = new BrowserWindow({
    width: 900,
    height: 960,
    title: '打印预览',
    parent,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  previewWin.on('closed', () => {
    void rm(dir, { recursive: true, force: true });
  });

  await previewWin.loadURL(pathToFileURL(pdfPath).href);
}

// Single instance: a periochart:// click while running focuses this
// window and forwards the URL instead of launching a second copy
// (which would also fight over the SQLite database).
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const url = findProtocolUrl(argv);
    if (url) handleProtocolUrl(url);
    else focusMainWindow();
  });
  // macOS delivers protocol URLs via open-url instead of argv.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    handleProtocolUrl(url);
  });
  // Register periochart:// (NSIS install records it on Windows; this
  // also covers dev runs). In dev the entry script must be passed.
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient('periochart', process.execPath, [resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient('periochart');
  }
  // Cold start via protocol click: URL is in our own argv.
  const coldUrl = findProtocolUrl(process.argv);
  if (coldUrl) {
    const request = parseProtocolUrl(coldUrl);
    if (request && request.action !== 'focus') pendingOpenRequest = request;
  }
}

app.whenReady().then(() => {
  // Grant camera access for QR scanning (USB/UVC scanner cameras included);
  // without a handler Electron denies media permission requests.
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return permission === 'media';
  });
  // Pre-monorepo builds kept data in appData/perio-chart-desktop (the old
  // package name); the scoped rename moved userData, stranding perio.db
  // there. Pass it as a legacy candidate so startup detects and imports
  // it while the new database is still empty (see db/sqlite.mjs).
  store = openStore({
    dataDir: app.getPath('userData'),
    legacyPaths: [join(app.getPath('appData'), 'perio-chart-desktop', 'perio.db')],
  });
  const legacy = store.legacyImportResult;
  if (legacy?.imported > 0) {
    console.log(`[perio] 已从旧库导入 ${legacy.imported} 名患者：${legacy.source}`);
  } else if (legacy?.error) {
    console.warn(`[perio] 旧库导入失败，下次启动重试：${legacy.source} ${legacy.error}`);
  }
  const safeStorageCipher = {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (plain) => safeStorage.encryptString(plain),
    decryptString: (buf) => safeStorage.decryptString(buf),
  };
  const sendSyncStatus = (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('perio:sync-status', payload);
    }
  };
  const sendSyncDataChanged = (info) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('perio:sync-data-changed', info);
    }
  };
  syncAuth = createSyncAuth({
    store,
    cipher: safeStorageCipher,
    openExternal: (url) => shell.openExternal(url),
    getCurrentLocalUser: () => store.auth.currentUser(),
    appVersion: app.getVersion(),
    deviceName: hostname(),
    platform: process.platform,
    onFocusWindow: focusMainWindow,
    onStatusChange: () => {
      if (syncEngine) sendSyncStatus(syncEngine.status());
    },
  });
  syncEngine = createSyncEngine({
    db: store.db,
    syncStore: store.sync,
    syncAuth,
    cipher: safeStorageCipher,
    getCurrentLocalUser: () => store.auth.currentUser(),
    onStatusChange: sendSyncStatus,
    onDataChanged: sendSyncDataChanged,
  });
  // Electron main has no reliable cross-platform OS "online" event; combine
  // powerMonitor resume + window focus pull + 30s interval timer as fallback.
  powerMonitor.on('resume', () => {
    void syncEngine?.notifyOnline?.();
  });
  // Business + print + sync channels are login-gated inside registerIpc.
  registerIpc(ipcMain, store, {
    syncAuth,
    syncEngine,
    printPreview: (event) => openPrintPreview(event.sender),
    consumePendingOpen: () => {
      const request = pendingOpenRequest;
      pendingOpenRequest = null;
      return request;
    },
  });
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
