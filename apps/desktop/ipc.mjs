import { validateServerUrl } from './sync/store.mjs';

const ALLOWED_SYNC_SETTING_KEYS = new Set(['display_preferences']);
const ALL_PERIO_ITEMS = ['pd', 'gm', 'bop', 'pi', 'mob', 'furc', 'ktw', 'sup'];
const DEFAULT_PERIO_ITEMS = ['pd', 'gm', 'bop', 'pi', 'mob', 'furc'];

function normalizeDisplayPreferencesSetting(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw makeError('INVALID_SETTING_VALUE', '显示偏好设置格式不正确');
  }
  return {
    chartDisplayMode: value.chartDisplayMode === 'anatomic' ? 'anatomic' : 'classic',
    invertLingual: Boolean(value.invertLingual),
    hideToothChart: Boolean(value.hideToothChart),
    hideEntryItemsPanel: Boolean(value.hideEntryItemsPanel),
    defaultEntryItems: (() => {
      if (!Array.isArray(value.defaultEntryItems)) return [...DEFAULT_PERIO_ITEMS];
      const wanted = new Set(value.defaultEntryItems);
      const normalized = ALL_PERIO_ITEMS.filter((item) => wanted.has(item));
      return normalized.length ? normalized : [...DEFAULT_PERIO_ITEMS];
    })(),
  };
}

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function assertTrustedSyncSender(event) {
  // Existing unit tests invoke handlers directly with `{}` or `undefined`.
  // Real Electron IPC events always carry `senderFrame` / `sender`; for those,
  // enforce that the caller originates from the local packaged `file:` page.
  if (!event || typeof event !== 'object') return;
  if (!('senderFrame' in event) && !('sender' in event)) return;
  const frame = event.senderFrame;
  const url = frame && typeof frame.url === 'string' ? frame.url : '';
  if (!frame || !url.startsWith('file:')) {
    throw makeError('UNTRUSTED_IPC_SENDER', '拒绝来自非本地页面的同步请求');
  }
}

// IPC handler map for the desktop app, kept Electron-free so tests can
// drive it directly. Login enforcement lives here in the main process:
// only the auth status/register/login and config channels are open before
// login; every business channel (and printing / sync) requires a session,
// so a compromised or bypassed renderer still cannot reach the data.
export function createIpcHandlers(
  store,
  {
    printPreview,
    consumePendingOpen,
    syncAuth,
    syncEngine,
    dslExtManager,
    pickPdslxFile,
    voiceEnabled = false,
    voiceAsrManager,
  } = {}
) {
  const voiceActive = Boolean(voiceEnabled) && Boolean(voiceAsrManager);
  const guarded = (fn) => (...args) => {
    store.auth.requireAuth();
    return fn(...args);
  };

  const notifyWrite = (result) => {
    syncEngine?.notifyLocalWrite?.();
    return result;
  };

  const requireSyncAuth = () => {
    if (!syncAuth) {
      throw makeError('SYNC_UNAVAILABLE', '同步模块未初始化');
    }
    return syncAuth;
  };

  const requireSyncEngine = () => {
    if (!syncEngine) {
      throw makeError('SYNC_ENGINE_UNAVAILABLE', '同步引擎未初始化');
    }
    return syncEngine;
  };

  const syncGuarded = (fn) => (event, ...rest) => {
    store.auth.requireAuth();
    assertTrustedSyncSender(event);
    requireSyncAuth();
    return fn(event, ...rest);
  };

  const engineGuarded = (fn) => (event, ...rest) => {
    store.auth.requireAuth();
    assertTrustedSyncSender(event);
    requireSyncEngine();
    return fn(event, ...rest);
  };

  const voiceGuarded = (fn) => (event, ...rest) => {
    const user = store.auth.requireAuth();
    assertTrustedSyncSender(event);
    if (!voiceAsrManager) {
      throw makeError('VOICE_UNAVAILABLE', '语音模块未初始化');
    }
    return fn(user, event, ...rest);
  };

  const startEngineAfterAuth = (result) => {
    void syncEngine?.start?.();
    return result;
  };

  const handlers = {
    // Open before login: the auth gate needs these to render.
    'perio:configGet': () => ({
      ...store.configGet(),
      voiceEnabled: voiceActive,
    }),
    'perio:authStatus': () => store.authStatus(),
    'perio:authRegister': (_e, username, password) =>
      startEngineAfterAuth(store.authRegister(username, password)),
    'perio:authCreateUser': (_e, username, password) =>
      startEngineAfterAuth(store.authCreateUser(username, password)),
    'perio:authLogin': (_e, idOrUsername, password) =>
      Promise.resolve(store.authLogin(idOrUsername, password)).then(startEngineAfterAuth),

    'perio:authLogout': guarded(() => {
      voiceAsrManager?.stopSync?.();
      syncEngine?.stop?.();
      return store.authLogout();
    }),
    'perio:authChangePassword': guarded((_e, current, next) =>
      store.authChangePassword(current, next)
    ),
    'perio:authDeleteUser': guarded((_e, password) => {
      voiceAsrManager?.stopSync?.();
      syncEngine?.stop?.();
      return store.authDeleteUser(password);
    }),
    'perio:patientsList': guarded((_e, q, limit, offset) => store.patientsList(q, limit, offset)),
    'perio:patientsGet': guarded((_e, id) => store.patientsGet(id)),
    'perio:patientsCreate': guarded((_e, payload) =>
      notifyWrite(store.patientsCreate(payload))
    ),
    'perio:patientsUpdate': guarded((_e, id, payload) =>
      notifyWrite(store.patientsUpdate(id, payload))
    ),
    'perio:patientsDelete': guarded((_e, id) => notifyWrite(store.patientsDelete(id))),
    'perio:patientsBatchExport': guarded((_e, ids, auditMeta) =>
      store.patientsBatchExport(ids, auditMeta)
    ),
    'perio:patientsBatchImport': guarded((_e, payload) =>
      notifyWrite(store.patientsBatchImport(payload))
    ),
    'perio:patientsBatchDelete': guarded((_e, ids) =>
      notifyWrite(store.patientsBatchDelete(ids))
    ),
    'perio:chartsCreate': guarded((_e, patientId, payload) =>
      notifyWrite(store.chartsCreate(patientId, payload))
    ),
    'perio:chartsGet': guarded((_e, id) => store.chartsGet(id)),
    'perio:chartsUpdate': guarded((_e, id, payload) =>
      notifyWrite(store.chartsUpdate(id, payload))
    ),
    'perio:chartsDelete': guarded((_e, id) => notifyWrite(store.chartsDelete(id))),
    'perio:mergedViewsList': guarded((_e, patientId) => store.mergedViewsList(patientId)),
    'perio:mergedViewsGet': guarded((_e, id) => store.mergedViewsGet(id)),
    'perio:mergedViewsCreate': guarded((_e, patientId, payload) =>
      notifyWrite(store.mergedViewsCreate(patientId, payload))
    ),
    'perio:mergedViewsUpdate': guarded((_e, id, payload) =>
      notifyWrite(store.mergedViewsUpdate(id, payload))
    ),
    'perio:mergedViewsDelete': guarded((_e, id, payload) =>
      notifyWrite(store.mergedViewsDelete(id, payload))
    ),
    'perio:auditPatient': guarded((_e, id, limit) => store.auditPatient(id, limit)),
    'perio:auditChart': guarded((_e, id, limit) => store.auditChart(id, limit)),
    'perio:auditRecord': guarded((_e, id, action) => store.auditRecord(id, action)),

    // Desktop sync channels: login-gated + trusted local frame check.
    // Return values never expose access_token, refresh_token, code, or verifier.
    'perio:syncStatus': syncGuarded(() => requireSyncAuth().status()),
    'perio:syncLogin': syncGuarded((_e, intent) => {
      if (intent !== undefined && intent !== 'login' && intent !== 'rebind') {
        throw makeError('INVALID_LOGIN_INTENT', '登录意图参数只允许 login 或 rebind');
      }
      const normalized = intent === undefined ? 'login' : intent;
      return Promise.resolve(requireSyncAuth().startLogin({ intent: normalized })).then((res) => {
        if (res?.status === 'bound') {
          void syncEngine?.start?.();
        }
        return res;
      });
    }),
    'perio:syncCancelLogin': syncGuarded(() => requireSyncAuth().cancelLogin()),
    'perio:syncLogout': syncGuarded(() => {
      syncEngine?.stop?.();
      return requireSyncAuth().logoutSync();
    }),
    'perio:syncGetServerUrl': syncGuarded(() => store.sync.getServerUrl()),
    'perio:syncSetServerUrl': syncGuarded((_e, url) => {
      const normalized = validateServerUrl(url);
      const user = store.auth.requireAuth();
      const binding = store.sync.getBinding(user.id);
      if (
        binding &&
        binding.state !== 'unbound' &&
        binding.server_origin &&
        binding.server_origin !== normalized
      ) {
        throw makeError(
          'SYNC_SERVER_URL_LOCKED',
          '当前账号已绑定服务器，请先解绑后再修改服务器地址'
        );
      }
      return store.sync.setServerUrl(normalized);
    }),
    'perio:syncDiscardRebind': syncGuarded(() => requireSyncAuth().discardPendingRebind()),
    'perio:syncGetSetting': (event, key) => {
      const user = store.auth.requireAuth();
      assertTrustedSyncSender(event);
      if (typeof key !== 'string' || !ALLOWED_SYNC_SETTING_KEYS.has(key)) {
        throw makeError('INVALID_SETTING_KEY', '不支持的同步设置键');
      }
      return store.sync.getSetting(String(user.id), key);
    },
    'perio:syncSetSetting': (event, key, value) => {
      const user = store.auth.requireAuth();
      assertTrustedSyncSender(event);
      if (typeof key !== 'string' || !ALLOWED_SYNC_SETTING_KEYS.has(key)) {
        throw makeError('INVALID_SETTING_KEY', '不支持的同步设置键');
      }
      const normalized =
        key === 'display_preferences' ? normalizeDisplayPreferencesSetting(value) : value;
      return notifyWrite(store.sync.setSetting(String(user.id), key, normalized));
    },

    // Desktop sync engine channels (Phase 6).
    'perio:syncNow': engineGuarded(() => requireSyncEngine().syncNow()),
    'perio:syncEngineStatus': engineGuarded(() => requireSyncEngine().status()),
    'perio:syncConflicts': engineGuarded((_e, options) =>
      requireSyncEngine().listConflicts(options)
    ),
    'perio:syncMarkConflictRead': engineGuarded((_e, id) =>
      requireSyncEngine().markConflictRead(id)
    ),
    'perio:syncRetryFailed': engineGuarded((_e, id) =>
      requireSyncEngine().retryFailedOutbox(id)
    ),
    'perio:syncDiscardFailed': engineGuarded((_e, id) =>
      requireSyncEngine().discardFailedOutbox(id)
    ),
    'perio:syncPreflight': engineGuarded(() => requireSyncEngine().getPreflight()),
    'perio:syncPreparePreflightReset': engineGuarded(() =>
      requireSyncEngine().preparePreflightReset()
    ),
    'perio:syncResolvePreflight': engineGuarded((_e, choice, options) =>
      requireSyncEngine().resolvePreflight(choice, options)
    ),
    'perio:syncPrepareRebind': engineGuarded(() => requireSyncEngine().prepareRebind()),
    'perio:syncConfirmRebind': engineGuarded((_e, token, confirmText) =>
      requireSyncEngine().confirmRebind(token, confirmText)
    ),
  };

  if (dslExtManager) {
    const owner = () => String(store.auth.requireAuth().id);
    handlers['perio:dslExtList'] = guarded(() => dslExtManager.listForOwner(owner()));
    handlers['perio:dslExtFetchRegistry'] = guarded((_e, options) =>
      dslExtManager.fetchRegistry(owner(), options || {})
    );
    handlers['perio:dslExtInstallFromRegistry'] = guarded((_e, extId, options) =>
      dslExtManager.installFromRegistry(owner(), extId, options || {})
    );
    handlers['perio:dslExtImportFile'] = guarded((_e, filePath) =>
      dslExtManager.importFromFile(owner(), filePath)
    );
    handlers['perio:dslExtImportBase64'] = guarded((_e, base64) =>
      dslExtManager.importFromBase64(owner(), base64)
    );
    handlers['perio:dslExtInstallUrl'] = guarded((_e, url) =>
      dslExtManager.installFromUrl(owner(), url)
    );
    handlers['perio:dslExtEnable'] = guarded((_e, extId, payload) =>
      dslExtManager.enableForOwner(owner(), extId, payload || {})
    );
    handlers['perio:dslExtDisable'] = guarded((_e, extId) =>
      dslExtManager.disableForOwner(owner(), extId)
    );
    handlers['perio:dslExtRollback'] = guarded((_e, extId) =>
      dslExtManager.rollback(extId, owner())
    );
    handlers['perio:dslExtUninstall'] = guarded((_e, extId) =>
      dslExtManager.uninstall(extId, owner())
    );
    handlers['perio:dslExtReadPackage'] = guarded((_e, extId) =>
      dslExtManager.readPackageBase64(owner(), extId)
    );
  }
  if (pickPdslxFile) {
    handlers['perio:dslExtPickFile'] = guarded(() => pickPdslxFile());
  }
  if (consumePendingOpen) {
    // Login-gated like business channels: the pending hospital-queue
    // request is only handed to a logged-in workbench.
    handlers['perio:consumePendingOpen'] = guarded(() => consumePendingOpen());
  }
  if (voiceActive) {
    // Voice ASR channels: login-gated + trusted local file: sender.
    // Registered ONLY when PERIO_VOICE_ENABLED=true|1 and manager is initialized.
    // API keys and OAuth tokens are NEVER returned over IPC.
    handlers['perio:voiceStatus'] = voiceGuarded((user, _e, options) =>
      voiceAsrManager.getStatus(String(user.id), options || {})
    );
    handlers['perio:voiceSetApiKey'] = voiceGuarded((user, _e, apiKey) =>
      voiceAsrManager.setApiKey(String(user.id), apiKey)
    );
    handlers['perio:voiceSetChannelMode'] = voiceGuarded((user, _e, mode) =>
      voiceAsrManager.setChannelMode(String(user.id), mode)
    );
    handlers['perio:voiceModelDownload'] = voiceGuarded(() =>
      voiceAsrManager.downloadModel()
    );
    handlers['perio:voiceModelCancel'] = voiceGuarded(() =>
      voiceAsrManager.cancelModelDownload()
    );
    handlers['perio:voiceModelDelete'] = voiceGuarded(() =>
      voiceAsrManager.deleteModel()
    );
    handlers['perio:voiceAsrStart'] = voiceGuarded((user, _e, options) =>
      voiceAsrManager.start(String(user.id), options || {})
    );
    handlers['perio:voiceAsrPause'] = voiceGuarded(() =>
      voiceAsrManager.pause()
    );
    handlers['perio:voiceAsrStop'] = voiceGuarded(() =>
      voiceAsrManager.stop()
    );
    handlers['perio:voiceAsrSetEchoGated'] = voiceGuarded((_user, _e, gated) => {
      voiceAsrManager.setEchoGated(Boolean(gated));
      return { ok: true };
    });
  }
  if (printPreview) {
    handlers['print-preview'] = guarded((event, meta) => printPreview(event, meta));
  }
  return handlers;
}

export function registerIpc(ipcMain, store, options) {
  for (const [channel, handler] of Object.entries(createIpcHandlers(store, options))) {
    ipcMain.handle(channel, handler);
  }
  if (Boolean(options?.voiceEnabled) && options?.voiceAsrManager && typeof ipcMain.on === 'function') {
    ipcMain.on('perio:voiceAsrPcm', (event, pcmChunk) => {
      try {
        store.auth.requireAuth();
        assertTrustedSyncSender(event);
        options.voiceAsrManager.feedPcm(pcmChunk);
      } catch {
        // Drop unauthorized or untrusted PCM frames silently.
      }
    });
  }
}
