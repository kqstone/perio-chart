import { app, BrowserWindow, ipcMain, session } from 'electron';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openStore } from './db/sqlite.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

let mainWindow = null;
let store = null;

function registerIpc() {
  const handlers = {
    'perio:configGet': () => store.configGet(),
    'perio:patientsList': (_e, q, limit, offset) => store.patientsList(q, limit, offset),
    'perio:patientsGet': (_e, id) => store.patientsGet(id),
    'perio:patientsCreate': (_e, payload) => store.patientsCreate(payload),
    'perio:patientsUpdate': (_e, id, payload) => store.patientsUpdate(id, payload),
    'perio:patientsDelete': (_e, id) => store.patientsDelete(id),
    'perio:patientsBatchExport': (_e, ids) => store.patientsBatchExport(ids),
    'perio:patientsBatchImport': (_e, payload) => store.patientsBatchImport(payload),
    'perio:patientsBatchDelete': (_e, ids) => store.patientsBatchDelete(ids),
    'perio:chartsCreate': (_e, patientId, payload) => store.chartsCreate(patientId, payload),
    'perio:chartsGet': (_e, id) => store.chartsGet(id),
    'perio:chartsUpdate': (_e, id, payload) => store.chartsUpdate(id, payload),
    'perio:chartsDelete': (_e, id) => store.chartsDelete(id),
    'perio:auditPatient': (_e, id, limit) => store.auditPatient(id, limit),
    'perio:auditChart': (_e, id, limit) => store.auditChart(id, limit),
    'perio:auditRecord': (_e, id, action) => store.auditRecord(id, action),
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, handler);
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

app.whenReady().then(() => {
  // Grant camera access for QR scanning (USB/UVC scanner cameras included);
  // without a handler Electron denies media permission requests.
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media');
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    return permission === 'media';
  });
  ipcMain.handle('print-preview', async (event) => {
    await openPrintPreview(event.sender);
  });
  store = openStore({ dataDir: app.getPath('userData') });
  registerIpc();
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
