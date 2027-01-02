const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  printPreview: (meta) => ipcRenderer.invoke('print-preview', meta),
  onPrintCompleted: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('perio:print-completed', listener);
    return () => ipcRenderer.removeListener('perio:print-completed', listener);
  },
});

// Business API over IPC to the main-process SQLite store. Only named
// business methods are exposed, never raw SQL.
contextBridge.exposeInMainWorld('perioApi', {
  configGet: () => ipcRenderer.invoke('perio:configGet'),
  authStatus: () => ipcRenderer.invoke('perio:authStatus'),
  authRegister: (username, password) =>
    ipcRenderer.invoke('perio:authRegister', username, password),
  authCreateUser: (username, password) =>
    ipcRenderer.invoke('perio:authCreateUser', username, password),
  authLogin: (idOrUsername, password) =>
    ipcRenderer.invoke('perio:authLogin', idOrUsername, password),
  authLogout: () => ipcRenderer.invoke('perio:authLogout'),
  authChangePassword: (current, next) =>
    ipcRenderer.invoke('perio:authChangePassword', current, next),
  authDeleteUser: (password) => ipcRenderer.invoke('perio:authDeleteUser', password),
  patientsList: (q, limit, offset) => ipcRenderer.invoke('perio:patientsList', q, limit, offset),
  patientsGet: (id) => ipcRenderer.invoke('perio:patientsGet', id),
  patientsCreate: (payload) => ipcRenderer.invoke('perio:patientsCreate', payload),
  patientsUpdate: (id, payload) => ipcRenderer.invoke('perio:patientsUpdate', id, payload),
  patientsDelete: (id) => ipcRenderer.invoke('perio:patientsDelete', id),
  patientsBatchExport: (ids, auditMeta) =>
    ipcRenderer.invoke('perio:patientsBatchExport', ids, auditMeta),
  patientsBatchImport: (payload) => ipcRenderer.invoke('perio:patientsBatchImport', payload),
  patientsBatchDelete: (ids) => ipcRenderer.invoke('perio:patientsBatchDelete', ids),
  chartsCreate: (patientId, payload) =>
    ipcRenderer.invoke('perio:chartsCreate', patientId, payload),
  chartsGet: (id) => ipcRenderer.invoke('perio:chartsGet', id),
  chartsUpdate: (id, payload) => ipcRenderer.invoke('perio:chartsUpdate', id, payload),
  chartsDelete: (id) => ipcRenderer.invoke('perio:chartsDelete', id),
  mergedViewsList: (patientId) => ipcRenderer.invoke('perio:mergedViewsList', patientId),
  mergedViewsGet: (id) => ipcRenderer.invoke('perio:mergedViewsGet', id),
  mergedViewsCreate: (patientId, payload) =>
    ipcRenderer.invoke('perio:mergedViewsCreate', patientId, payload),
  mergedViewsUpdate: (id, payload) => ipcRenderer.invoke('perio:mergedViewsUpdate', id, payload),
  mergedViewsDelete: (id, payload) => ipcRenderer.invoke('perio:mergedViewsDelete', id, payload),
  auditPatient: (id, limit) => ipcRenderer.invoke('perio:auditPatient', id, limit),
  auditChart: (id, limit) => ipcRenderer.invoke('perio:auditChart', id, limit),
  auditRecord: (id, action) => ipcRenderer.invoke('perio:auditRecord', id, action),
  syncStatus: () => ipcRenderer.invoke('perio:syncStatus'),
  syncLogin: (intent) => ipcRenderer.invoke('perio:syncLogin', intent),
  syncCancelLogin: () => ipcRenderer.invoke('perio:syncCancelLogin'),
  syncLogout: () => ipcRenderer.invoke('perio:syncLogout'),
  syncGetServerUrl: () => ipcRenderer.invoke('perio:syncGetServerUrl'),
  syncSetServerUrl: (url) => ipcRenderer.invoke('perio:syncSetServerUrl', url),
  syncDiscardRebind: () => ipcRenderer.invoke('perio:syncDiscardRebind'),
  syncGetSetting: (key) => ipcRenderer.invoke('perio:syncGetSetting', key),
  syncSetSetting: (key, value) => ipcRenderer.invoke('perio:syncSetSetting', key, value),
  syncNow: () => ipcRenderer.invoke('perio:syncNow'),
  syncEngineStatus: () => ipcRenderer.invoke('perio:syncEngineStatus'),
  syncConflicts: (options) => ipcRenderer.invoke('perio:syncConflicts', options),
  syncMarkConflictRead: (id) => ipcRenderer.invoke('perio:syncMarkConflictRead', id),
  syncRetryFailed: (id) => ipcRenderer.invoke('perio:syncRetryFailed', id),
  syncDiscardFailed: (id) => ipcRenderer.invoke('perio:syncDiscardFailed', id),
  syncPreflight: () => ipcRenderer.invoke('perio:syncPreflight'),
  syncPreparePreflightReset: () => ipcRenderer.invoke('perio:syncPreparePreflightReset'),
  syncResolvePreflight: (choice, options) =>
    ipcRenderer.invoke('perio:syncResolvePreflight', choice, options),
  syncPrepareRebind: () => ipcRenderer.invoke('perio:syncPrepareRebind'),
  syncConfirmRebind: (token, confirmText) =>
    ipcRenderer.invoke('perio:syncConfirmRebind', token, confirmText),
  onSyncStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('perio:sync-status', listener);
    return () => ipcRenderer.removeListener('perio:sync-status', listener);
  },
  onSyncDataChanged: (callback) => {
    const listener = (_event, info) => callback(info);
    ipcRenderer.on('perio:sync-data-changed', listener);
    return () => ipcRenderer.removeListener('perio:sync-data-changed', listener);
  },
  // DSL extensions (.pdslx) — per-local-account enable/consent state in main SQLite.
  dslExtList: () => ipcRenderer.invoke('perio:dslExtList'),
  dslExtFetchRegistry: (options) => ipcRenderer.invoke('perio:dslExtFetchRegistry', options),
  dslExtInstallFromRegistry: (extId, options) => ipcRenderer.invoke('perio:dslExtInstallFromRegistry', extId, options),
  dslExtPickFile: () => ipcRenderer.invoke('perio:dslExtPickFile'),
  dslExtImportFile: (filePath) => ipcRenderer.invoke('perio:dslExtImportFile', filePath),
  dslExtImportBase64: (base64) => ipcRenderer.invoke('perio:dslExtImportBase64', base64),
  dslExtInstallUrl: (url) => ipcRenderer.invoke('perio:dslExtInstallUrl', url),
  dslExtEnable: (extId, payload) => ipcRenderer.invoke('perio:dslExtEnable', extId, payload),
  dslExtDisable: (extId) => ipcRenderer.invoke('perio:dslExtDisable', extId),
  dslExtRollback: (extId) => ipcRenderer.invoke('perio:dslExtRollback', extId),
  dslExtUninstall: (extId) => ipcRenderer.invoke('perio:dslExtUninstall', extId),
  dslExtReadPackage: (extId) => ipcRenderer.invoke('perio:dslExtReadPackage', extId),
  // Voice ASR over main-process IPC (API keys never enter the renderer).
  voiceStatus: (options) => ipcRenderer.invoke('perio:voiceStatus', options),
  voiceSetApiKey: (apiKey) => ipcRenderer.invoke('perio:voiceSetApiKey', apiKey),
  voiceSetChannelMode: (mode) => ipcRenderer.invoke('perio:voiceSetChannelMode', mode),
  voiceModelDownload: () => ipcRenderer.invoke('perio:voiceModelDownload'),
  voiceModelCancel: () => ipcRenderer.invoke('perio:voiceModelCancel'),
  voiceModelDelete: () => ipcRenderer.invoke('perio:voiceModelDelete'),
  voiceAsrStart: (options) => ipcRenderer.invoke('perio:voiceAsrStart', options),
  voiceAsrPause: () => ipcRenderer.invoke('perio:voiceAsrPause'),
  voiceAsrStop: () => ipcRenderer.invoke('perio:voiceAsrStop'),
  voiceAsrSetEchoGated: (gated) => ipcRenderer.invoke('perio:voiceAsrSetEchoGated', gated),
  voiceAsrSendPcm: (pcm16) => {
    if (!pcm16) return;
    let chunk = null;
    if (ArrayBuffer.isView(pcm16)) {
      chunk = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
    } else if (
      pcm16 instanceof ArrayBuffer ||
      Object.prototype.toString.call(pcm16) === '[object ArrayBuffer]'
    ) {
      chunk = new Uint8Array(pcm16);
    }
    if (chunk && chunk.byteLength > 0) {
      ipcRenderer.send('perio:voiceAsrPcm', chunk);
    }
  },
  onVoiceAsrEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('perio:voice-asr-event', listener);
    return () => ipcRenderer.removeListener('perio:voice-asr-event', listener);
  },
  // Hospital-queue deep link: live events while running, plus the
  // pending request from a cold start / pre-login click.
  consumePendingOpen: () => ipcRenderer.invoke('perio:consumePendingOpen'),
  onOpenPatient: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on('perio:open-patient', listener);
    return () => ipcRenderer.removeListener('perio:open-patient', listener);
  },
});
