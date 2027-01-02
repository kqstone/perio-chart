import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell,
} from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openStore } from './db/sqlite.mjs';
import { createDesktopDslExtensionManager } from './dslExtensions.mjs';
import { registerIpc } from './ipc.mjs';
import {
  buildSystemPrintOptions,
  normalizePrintMeta,
  sanitizePrinters,
  validatePrintRequest,
} from './print-options.mjs';
import { findProtocolUrl, parseProtocolUrl } from './protocol.mjs';
import { createSyncAuth } from './sync/auth.mjs';
import { createSyncEngine } from './sync/engine.mjs';
import { createOfflineModelManager } from './voice/offlineModelManager.mjs';
import { createOfflineSenseVoiceEngine } from './voice/offlineSenseVoiceEngine.mjs';
import { createVoiceAsrManager } from './voice/voiceAsrManager.mjs';
import { createVoiceSecrets } from './voice/voiceSecrets.mjs';
import { isDesktopVoiceEnabled } from './voice/featureFlag.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PREVIEW_SCHEME = 'perio-preview';
const PREVIEW_ORIGIN = `${PREVIEW_SCHEME}://app`;
const PREVIEW_STATIC_FILES = new Map([
  ['/print-preview.html', { rel: 'print-preview.html', mime: 'text/html; charset=utf-8' }],
  ['/print-preview.css', { rel: 'print-preview.css', mime: 'text/css; charset=utf-8' }],
  ['/print-preview.js', { rel: 'print-preview.js', mime: 'text/javascript; charset=utf-8' }],
  [
    '/vendor/pdfjs/pdf.min.mjs',
    { rel: join('vendor', 'pdfjs', 'pdf.min.mjs'), mime: 'text/javascript; charset=utf-8' },
  ],
  [
    '/vendor/pdfjs/pdf.worker.min.mjs',
    {
      rel: join('vendor', 'pdfjs', 'pdf.worker.min.mjs'),
      mime: 'text/javascript; charset=utf-8',
    },
  ],
]);

// Register internal scheme as standard/secure so ES module scripts and pdf.js
// module workers load with same-origin semantics under strict CSP and webSecurity.
protocol.registerSchemesAsPrivileged([
  {
    scheme: PREVIEW_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

// Master runtime switch for desktop voice (default OFF).
// Enable with PERIO_VOICE_ENABLED=true|1 (plus VITE_VOICE_ENABLED=true|1 in web build).
const desktopVoiceEnabled = isDesktopVoiceEnabled(process.env);

// Allow local wake-word AudioContext and voice prompts to start without
// blocking on Chromium's web autoplay gesture gate when voice is enabled.
if (desktopVoiceEnabled) {
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
}

let mainWindow = null;
let store = null;
let syncAuth = null;
let syncEngine = null;
let voiceAsrManager = null;
// Hospital-queue open request waiting for the renderer (cold start, or
// arrived before login: the workbench only mounts after login and
// consumes this on mount).
let pendingOpenRequest = null;
// Active in-memory print preview session (single dialog at a time).
// The preview window is modal over the main window so the user cannot switch
// patients while preview is open, keeping printToPDF and silent print bound
// to the same frozen source sender DOM without duplicating the web print DOM.
let activePrintPreview = null;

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
    voiceAsrManager?.stopSync?.();
    mainWindow = null;
  });
}

function assertPreviewSender(event) {
  if (
    !activePrintPreview ||
    !activePrintPreview.previewWin ||
    activePrintPreview.previewWin.isDestroyed() ||
    event.sender !== activePrintPreview.previewWin.webContents
  ) {
    throw new Error('拒绝来自非打印预览窗口的请求');
  }
  return activePrintPreview;
}

function notifyPrintCompleted(printSession) {
  const { sourceSender, meta } = printSession;
  if (!meta || meta.chartIds.length === 0) return;
  if (!sourceSender || sourceSender.isDestroyed()) return;
  sourceSender.send('perio:print-completed', {
    chartIds: meta.chartIds,
    mode: meta.mode,
    printedAt: Date.now(),
  });
}

function clearPrintPreviewSession(target) {
  if (!target) return;
  target.pdfBuffer = null;
  target.printers = [];
  target.sourceSender = null;
  target.meta = null;
  target.previewWin = null;
  if (activePrintPreview === target) {
    activePrintPreview = null;
  }
}

function registerPrintPreviewIpc() {
  ipcMain.handle('print-preview:get-init', (event) => {
    const s = assertPreviewSender(event);
    return {
      pdfBytes: s.pdfBuffer ? new Uint8Array(s.pdfBuffer) : null,
      pdfError: s.pdfError || '',
      printers: s.printers,
      printerError: s.printerError || '',
      mode: s.meta.mode,
    };
  });

  ipcMain.handle('print-preview:set-page-count', (event, count) => {
    const s = assertPreviewSender(event);
    if (!Number.isInteger(count) || count < 1 || count > 5000) {
      throw new Error('无效的文档页数');
    }
    s.pageCount = count;
    return { ok: true };
  });

  ipcMain.handle('print-preview:print', (event, rawOptions) => {
    const s = assertPreviewSender(event);
    if (s.printing) {
      return { ok: false, failureReason: '正在打印中，请勿重复提交' };
    }
    if (!s.sourceSender || s.sourceSender.isDestroyed()) {
      return { ok: false, failureReason: '源窗口已关闭，无法执行打印' };
    }
    if (!s.pdfBuffer) {
      return { ok: false, failureReason: '预览 PDF 未就绪，请使用系统打印对话框' };
    }
    const check = validatePrintRequest(rawOptions, {
      printers: s.printers,
      pageCount: s.pageCount,
    });
    if (!check.ok) {
      return { ok: false, failureReason: check.error };
    }

    s.printing = true;
    const targetSender = s.sourceSender;
    return new Promise((resolvePromise) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        s.printing = false;
        resolvePromise(result);
      };
      try {
        targetSender.print(check.options, (success, failureReason) => {
          if (success) {
            notifyPrintCompleted(s);
            const win = s.previewWin;
            finish({ ok: true });
            if (win && !win.isDestroyed()) {
              setTimeout(() => {
                if (!win.isDestroyed()) win.close();
              }, 120);
            }
          } else {
            finish({ ok: false, failureReason: failureReason || '打印失败' });
          }
        });
      } catch (err) {
        finish({
          ok: false,
          failureReason: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });

  ipcMain.handle('print-preview:system-print', (event, rawOptions) => {
    const s = assertPreviewSender(event);
    if (s.printing) {
      return { ok: false, failureReason: '正在打印中，请勿重复提交' };
    }
    if (!s.sourceSender || s.sourceSender.isDestroyed()) {
      return { ok: false, failureReason: '源窗口已关闭，无法执行打印' };
    }
    const options = buildSystemPrintOptions(rawOptions?.pageSize);
    s.printing = true;
    const targetSender = s.sourceSender;
    return new Promise((resolvePromise) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        s.printing = false;
        resolvePromise(result);
      };
      try {
        targetSender.print(options, (success, failureReason) => {
          if (success) {
            notifyPrintCompleted(s);
            const win = s.previewWin;
            finish({ ok: true });
            if (win && !win.isDestroyed()) {
              setTimeout(() => {
                if (!win.isDestroyed()) win.close();
              }, 120);
            }
          } else {
            const reason = failureReason || '';
            const canceled = /cancel/i.test(reason);
            finish({
              ok: false,
              canceled,
              failureReason: canceled ? '已取消打印' : reason || '系统打印失败',
            });
          }
        });
      } catch (err) {
        finish({
          ok: false,
          canceled: false,
          failureReason: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });

  ipcMain.handle('print-preview:export-pdf', async (event) => {
    const s = assertPreviewSender(event);
    if (!s.pdfBuffer) {
      return { saved: false, error: '当前没有可导出的 PDF 数据' };
    }
    const defaultName = s.meta.mode === 'all' ? 'perio-charts-all.pdf' : 'perio-chart.pdf';
    const result = await dialog.showSaveDialog(s.previewWin, {
      title: '导出 PDF',
      defaultPath: defaultName,
      filters: [{ name: 'PDF 文件', extensions: ['pdf'] }],
    });
    if (result.canceled || !result.filePath) {
      return { saved: false, canceled: true };
    }
    try {
      await writeFile(result.filePath, s.pdfBuffer);
      return { saved: true, path: result.filePath };
    } catch (err) {
      return {
        saved: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle('print-preview:cancel', (event) => {
    const s = assertPreviewSender(event);
    if (s.printing) return { ok: false };
    if (s.previewWin && !s.previewWin.isDestroyed()) {
      s.previewWin.close();
    }
    return { ok: true };
  });
}

async function openPrintPreview(sender, rawMeta) {
  if (!sender || sender.isDestroyed()) {
    throw new Error('源窗口不可用，无法打开打印预览');
  }
  if (activePrintPreview?.printing) {
    if (activePrintPreview.previewWin && !activePrintPreview.previewWin.isDestroyed()) {
      activePrintPreview.previewWin.focus();
    }
    return { opened: false, busy: true };
  }
  if (activePrintPreview?.previewWin && !activePrintPreview.previewWin.isDestroyed()) {
    activePrintPreview.previewWin.close();
  }

  const meta = normalizePrintMeta(rawMeta);
  let pdfBuffer = null;
  let pdfError = '';
  let printers = [];
  let printerError = '';

  const [pdfResult, printersResult] = await Promise.allSettled([
    sender.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      // @page already declares 10mm margins; Electron's default PDF
      // margins would stack on top, clipping row labels / tooth-chart
      // overlays and truncating the sheet. Match silent print (none).
      margins: { marginType: 'none' },
      pageSize: 'A4',
    }),
    typeof sender.getPrintersAsync === 'function'
      ? sender.getPrintersAsync()
      : Promise.resolve([]),
  ]);

  if (pdfResult.status === 'fulfilled') {
    pdfBuffer = Buffer.isBuffer(pdfResult.value)
      ? pdfResult.value
      : Buffer.from(pdfResult.value);
  } else {
    pdfError =
      pdfResult.reason instanceof Error
        ? pdfResult.reason.message
        : String(pdfResult.reason || '生成 PDF 失败');
  }

  if (printersResult.status === 'fulfilled') {
    printers = sanitizePrinters(printersResult.value);
  } else {
    printerError =
      printersResult.reason instanceof Error
        ? printersResult.reason.message
        : String(printersResult.reason || '无法枚举打印机');
  }

  const parent = BrowserWindow.fromWebContents(sender) ?? undefined;
  const previewWin = new BrowserWindow({
    width: 1120,
    height: 820,
    minWidth: 860,
    minHeight: 620,
    title: '打印预览',
    parent,
    modal: Boolean(parent),
    autoHideMenuBar: true,
    backgroundColor: '#e9edf2',
    webPreferences: {
      preload: join(__dirname, 'print-preview-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const printSession = {
    previewWin,
    sourceSender: sender,
    pdfBuffer,
    pdfError,
    printers,
    printerError,
    pageCount: 0,
    meta,
    printing: false,
  };
  activePrintPreview = printSession;

  previewWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  previewWin.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  previewWin.on('close', (event) => {
    if (printSession.printing) {
      event.preventDefault();
    }
  });
  previewWin.on('closed', () => {
    clearPrintPreviewSession(printSession);
  });

  await previewWin.loadURL(`${PREVIEW_ORIGIN}/print-preview.html`);
  return { opened: true };
}

function registerPreviewProtocol() {
  protocol.handle(PREVIEW_SCHEME, async (request) => {
    let parsed;
    try {
      parsed = new URL(request.url);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (parsed.hostname !== 'app') {
      return new Response('Forbidden', { status: 403 });
    }
    const entry = PREVIEW_STATIC_FILES.get(parsed.pathname);
    if (!entry) {
      return new Response('Not Found', { status: 404 });
    }
    try {
      const content = await readFile(join(__dirname, entry.rel));
      return new Response(content, {
        status: 200,
        headers: {
          'Content-Type': entry.mime,
          'Cache-Control': 'no-store',
        },
      });
    } catch {
      return new Response('Internal Server Error', { status: 500 });
    }
  });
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
  // Internal custom scheme serving allowlisted print-preview assets (ES modules + worker).
  registerPreviewProtocol();
  // Dedicated IPC handlers for the isolated print preview window.
  registerPrintPreviewIpc();
  // Business + print + sync + DSL extension + voice channels are login-gated inside registerIpc.
  // Voice modules are NOT initialized and voice IPC is NOT registered when PERIO_VOICE_ENABLED is off.
  const dslExtManager = createDesktopDslExtensionManager(store);
  if (desktopVoiceEnabled) {
    const voiceSecrets = createVoiceSecrets(store.db, safeStorageCipher);
    const offlineModelManager = createOfflineModelManager({
      userDataDir: app.getPath('userData'),
    });
    const offlineSenseVoiceEngine = createOfflineSenseVoiceEngine({
      modelManager: offlineModelManager,
    });
    voiceAsrManager = createVoiceAsrManager({
      voiceSecrets,
      modelManager: offlineModelManager,
      offlineEngine: offlineSenseVoiceEngine,
      syncStore: store.sync,
      syncAuth,
      onEvent: (ev) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('perio:voice-asr-event', ev);
        }
      },
    });
  }
  registerIpc(ipcMain, store, {
    syncAuth,
    syncEngine,
    dslExtManager,
    voiceEnabled: desktopVoiceEnabled,
    voiceAsrManager,
    pickPdslxFile: async () => {
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '选择 DSL 扩展包（.pdslx）',
        properties: ['openFile'],
        filters: [{ name: 'PerioDSL 扩展包', extensions: ['pdslx'] }],
      });
      if (res.canceled || !res.filePaths?.[0]) return null;
      return res.filePaths[0];
    },
    printPreview: (event, meta) => openPrintPreview(event.sender, meta),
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

app.on('before-quit', () => {
  voiceAsrManager?.dispose?.();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
