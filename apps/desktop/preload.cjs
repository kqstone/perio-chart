const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  printPreview: () => ipcRenderer.invoke('print-preview'),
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
  patientsBatchExport: (ids) => ipcRenderer.invoke('perio:patientsBatchExport', ids),
  patientsBatchImport: (payload) => ipcRenderer.invoke('perio:patientsBatchImport', payload),
  patientsBatchDelete: (ids) => ipcRenderer.invoke('perio:patientsBatchDelete', ids),
  chartsCreate: (patientId, payload) =>
    ipcRenderer.invoke('perio:chartsCreate', patientId, payload),
  chartsGet: (id) => ipcRenderer.invoke('perio:chartsGet', id),
  chartsUpdate: (id, payload) => ipcRenderer.invoke('perio:chartsUpdate', id, payload),
  chartsDelete: (id) => ipcRenderer.invoke('perio:chartsDelete', id),
  auditPatient: (id, limit) => ipcRenderer.invoke('perio:auditPatient', id, limit),
  auditChart: (id, limit) => ipcRenderer.invoke('perio:auditChart', id, limit),
  auditRecord: (id, action) => ipcRenderer.invoke('perio:auditRecord', id, action),
  // Hospital-queue deep link: live events while running, plus the
  // pending request from a cold start / pre-login click.
  consumePendingOpen: () => ipcRenderer.invoke('perio:consumePendingOpen'),
  onOpenPatient: (callback) => {
    const listener = (_event, request) => callback(request);
    ipcRenderer.on('perio:open-patient', listener);
    return () => ipcRenderer.removeListener('perio:open-patient', listener);
  },
});
