const { contextBridge, ipcRenderer } = require('electron');

// Dedicated preload for the print preview window.
// Exposes ONLY print-preview IPC methods — never business/SQLite/sync/auth APIs.
contextBridge.exposeInMainWorld('printPreviewAPI', {
  getInitData: () => ipcRenderer.invoke('print-preview:get-init'),
  setPageCount: (count) => ipcRenderer.invoke('print-preview:set-page-count', count),
  print: (options) => ipcRenderer.invoke('print-preview:print', options),
  systemPrint: (options) => ipcRenderer.invoke('print-preview:system-print', options),
  exportPdf: () => ipcRenderer.invoke('print-preview:export-pdf'),
  cancel: () => ipcRenderer.invoke('print-preview:cancel'),
});
