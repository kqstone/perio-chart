// IPC handler map for the desktop app, kept Electron-free so tests can
// drive it directly. Login enforcement lives here in the main process:
// only the auth status/register/login and config channels are open before
// login; every business channel (and printing) requires a session, so a
// compromised or bypassed renderer still cannot reach the data.
export function createIpcHandlers(store, { printPreview, consumePendingOpen } = {}) {
  const guarded = (fn) => (...args) => {
    store.auth.requireAuth();
    return fn(...args);
  };

  const handlers = {
    // Open before login: the auth gate needs these to render.
    'perio:configGet': () => store.configGet(),
    'perio:authStatus': () => store.authStatus(),
    'perio:authRegister': (_e, username, password) => store.authRegister(username, password),
    'perio:authCreateUser': (_e, username, password) =>
      store.authCreateUser(username, password),
    'perio:authLogin': (_e, idOrUsername, password) =>
      store.authLogin(idOrUsername, password),

    'perio:authLogout': guarded(() => store.authLogout()),
    'perio:authChangePassword': guarded((_e, current, next) =>
      store.authChangePassword(current, next)
    ),
    'perio:authDeleteUser': guarded((_e, password) => store.authDeleteUser(password)),
    'perio:patientsList': guarded((_e, q, limit, offset) => store.patientsList(q, limit, offset)),
    'perio:patientsGet': guarded((_e, id) => store.patientsGet(id)),
    'perio:patientsCreate': guarded((_e, payload) => store.patientsCreate(payload)),
    'perio:patientsUpdate': guarded((_e, id, payload) => store.patientsUpdate(id, payload)),
    'perio:patientsDelete': guarded((_e, id) => store.patientsDelete(id)),
    'perio:patientsBatchExport': guarded((_e, ids) => store.patientsBatchExport(ids)),
    'perio:patientsBatchImport': guarded((_e, payload) => store.patientsBatchImport(payload)),
    'perio:patientsBatchDelete': guarded((_e, ids) => store.patientsBatchDelete(ids)),
    'perio:chartsCreate': guarded((_e, patientId, payload) =>
      store.chartsCreate(patientId, payload)
    ),
    'perio:chartsGet': guarded((_e, id) => store.chartsGet(id)),
    'perio:chartsUpdate': guarded((_e, id, payload) => store.chartsUpdate(id, payload)),
    'perio:chartsDelete': guarded((_e, id) => store.chartsDelete(id)),
    'perio:auditPatient': guarded((_e, id, limit) => store.auditPatient(id, limit)),
    'perio:auditChart': guarded((_e, id, limit) => store.auditChart(id, limit)),
    'perio:auditRecord': guarded((_e, id, action) => store.auditRecord(id, action)),
  };

  if (consumePendingOpen) {
    // Login-gated like business channels: the pending hospital-queue
    // request is only handed to a logged-in workbench.
    handlers['perio:consumePendingOpen'] = guarded(() => consumePendingOpen());
  }
  if (printPreview) {
    handlers['print-preview'] = guarded((event) => printPreview(event));
  }
  return handlers;
}

export function registerIpc(ipcMain, store, options) {
  for (const [channel, handler] of Object.entries(createIpcHandlers(store, options))) {
    ipcMain.handle(channel, handler);
  }
}
