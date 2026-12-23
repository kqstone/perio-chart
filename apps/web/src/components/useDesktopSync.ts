import { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntdApp } from 'antd';
import {
  isDesktopApp,
  onSyncDataChanged,
  onSyncStatus,
  syncCancelLogin,
  syncConfirmRebind,
  syncConflicts,
  syncDiscardFailed,
  syncDiscardRebind,
  syncEngineStatus,
  syncGetServerUrl,
  syncLogin,
  syncLogout,
  syncMarkConflictRead,
  syncNow,
  syncPreflight,
  syncPreparePreflightReset,
  syncPrepareRebind,
  syncResolvePreflight,
  syncRetryFailed,
  syncSetServerUrl,
  syncStatus,
  type SyncConfirmPrepare,
  type SyncConflictItem,
  type SyncDataChangedInfo,
  type SyncEngineStatus,
  type SyncLoginIntent,
  type SyncPreflightSummary,
  type SyncRebindPrepare,
} from '../api';
import {
  DEFAULT_SYNC_SERVER_URL,
  formatSyncError,
  isLocalPasswordRequiredError,
  isLoginCancelledError,
} from './desktopSyncHelpers';

export interface DesktopSyncController {
  enabled: boolean;
  status: SyncEngineStatus | null;
  serverUrl: string;
  conflicts: SyncConflictItem[];
  conflictsLoading: boolean;
  drawerOpen: boolean;
  passwordPromptOpen: boolean;
  loginWaiting: boolean;
  loginIntent: SyncLoginIntent;
  syncingNow: boolean;
  preflightData: SyncPreflightSummary | null;
  preflightOpen: boolean;
  preflightBusy: boolean;
  preflightResetPrepare: SyncConfirmPrepare | null;
  preflightResetOpen: boolean;
  rebindPrepare: SyncRebindPrepare | null;
  rebindOpen: boolean;
  rebindBusy: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  closePasswordPrompt: () => void;
  refreshStatus: () => Promise<void>;
  refreshConflicts: () => Promise<void>;
  refreshServerUrl: () => Promise<void>;
  startLogin: (intent?: SyncLoginIntent) => Promise<void>;
  cancelLogin: () => Promise<void>;
  logoutSync: () => Promise<void>;
  triggerSyncNow: () => Promise<void>;
  markConflictRead: (id?: string) => Promise<void>;
  retryFailed: (id?: string) => Promise<void>;
  discardFailed: (id?: string) => Promise<void>;
  saveServerUrl: (url: string) => Promise<boolean>;
  openPreflight: () => Promise<void>;
  closePreflight: () => void;
  resolvePreflightMerge: () => Promise<void>;
  openPreflightServerOnlyConfirm: () => Promise<void>;
  closePreflightServerOnlyConfirm: () => void;
  confirmPreflightServerOnly: (confirmText: string) => Promise<void>;
  resolvePreflightCancel: () => Promise<void>;
  openPendingRebind: () => Promise<void>;
  confirmRebind: (confirmText: string) => Promise<void>;
  discardRebind: () => Promise<void>;
  navigateConflict: (conflict: SyncConflictItem, target: 'original' | 'copy') => Promise<void>;
}

export function useDesktopSync({
  userId,
  hasLocalPassword,
  onDataChanged,
  onNavigateConflict,
  onPreferencesRefresh,
}: {
  userId: string | null | undefined;
  hasLocalPassword: boolean;
  onDataChanged?: (info: SyncDataChangedInfo) => void;
  onNavigateConflict?: (conflict: SyncConflictItem, target: 'original' | 'copy') => Promise<void> | void;
  onPreferencesRefresh?: () => Promise<void> | void;
}): DesktopSyncController {
  const { message } = AntdApp.useApp();
  const enabled = isDesktopApp && Boolean(userId);

  const [status, setStatus] = useState<SyncEngineStatus | null>(null);
  const [serverUrl, setServerUrl] = useState<string>(DEFAULT_SYNC_SERVER_URL);
  const [conflicts, setConflicts] = useState<SyncConflictItem[]>([]);
  const [conflictsLoading, setConflictsLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [passwordPromptOpen, setPasswordPromptOpen] = useState(false);
  const [loginWaiting, setLoginWaiting] = useState(false);
  const [loginIntent, setLoginIntent] = useState<SyncLoginIntent>('login');
  const [syncingNow, setSyncingNow] = useState(false);

  const [preflightData, setPreflightData] = useState<SyncPreflightSummary | null>(null);
  const [preflightOpen, setPreflightOpen] = useState(false);
  const [preflightBusy, setPreflightBusy] = useState(false);
  const [preflightResetPrepare, setPreflightResetPrepare] = useState<SyncConfirmPrepare | null>(null);
  const [preflightResetOpen, setPreflightResetOpen] = useState(false);

  const [rebindPrepare, setRebindPrepare] = useState<SyncRebindPrepare | null>(null);
  const [rebindOpen, setRebindOpen] = useState(false);
  const [rebindBusy, setRebindBusy] = useState(false);

  const onDataChangedRef = useRef(onDataChanged);
  const onNavigateConflictRef = useRef(onNavigateConflict);
  const onPreferencesRefreshRef = useRef(onPreferencesRefresh);
  const preflightDismissedRef = useRef(false);

  useEffect(() => {
    onDataChangedRef.current = onDataChanged;
  }, [onDataChanged]);
  useEffect(() => {
    onNavigateConflictRef.current = onNavigateConflict;
  }, [onNavigateConflict]);
  useEffect(() => {
    onPreferencesRefreshRef.current = onPreferencesRefresh;
  }, [onPreferencesRefresh]);

  const refreshConflicts = useCallback(async () => {
    if (!enabled) return;
    setConflictsLoading(true);
    try {
      const list = await syncConflicts({ limit: 100 });
      setConflicts(Array.isArray(list) ? list : []);
    } catch {
      // Keep previous list on transient error.
    } finally {
      setConflictsLoading(false);
    }
  }, [enabled]);

  const refreshServerUrl = useCallback(async () => {
    if (!enabled) return;
    try {
      const url = await syncGetServerUrl();
      if (url) setServerUrl(url);
    } catch {
      // Ignore.
    }
  }, [enabled]);

  const loadPreflightIfNeeded = useCallback(async (forceOpen: boolean) => {
    if (!enabled) return;
    try {
      const summary = await syncPreflight();
      if (summary) {
        setPreflightData(summary);
        if (forceOpen || !preflightDismissedRef.current) {
          setPreflightOpen(true);
        }
      }
    } catch (err) {
      if (forceOpen) {
        message.error(formatSyncError(err));
      }
    }
  }, [enabled, message]);

  const refreshStatus = useCallback(async () => {
    if (!enabled) return;
    try {
      const [authSt, engineSt] = await Promise.all([
        syncStatus().catch(() => null),
        syncEngineStatus().catch(() => null),
      ]);
      if (engineSt) {
        setStatus({
          ...engineSt,
          hasLocalPassword: authSt ? authSt.hasLocalPassword : engineSt.hasLocalPassword,
        });
        setLoginWaiting(Boolean(engineSt.loginInProgress));
        if (engineSt.state === 'preflight_pending') {
          if (engineSt.preflight) {
            setPreflightData(engineSt.preflight);
            if (!preflightDismissedRef.current) setPreflightOpen(true);
          } else {
            await loadPreflightIfNeeded(false);
          }
        } else {
          preflightDismissedRef.current = false;
          setPreflightOpen(false);
          setPreflightData(null);
        }
      } else if (authSt) {
        setStatus({
          ...authSt,
          syncing: false,
          offline: false,
          pendingCount: 0,
          failedPermanentCount: 0,
          failedPermanentItems: [],
          unreadConflicts: 0,
          nextRetryAt: null,
          preflight: null,
        });
        setLoginWaiting(Boolean(authSt.loginInProgress));
      }
    } catch {
      // Leave state unchanged on unexpected error.
    }
  }, [enabled, loadPreflightIfNeeded]);

  // Initial load + subscriptions (only on desktop with a logged-in local user).
  useEffect(() => {
    if (!enabled) {
      setStatus(null);
      setConflicts([]);
      setDrawerOpen(false);
      setPreflightOpen(false);
      setPreflightData(null);
      setRebindOpen(false);
      setRebindPrepare(null);
      setLoginWaiting(false);
      return;
    }

    preflightDismissedRef.current = false;
    void refreshStatus();
    void refreshServerUrl();
    void refreshConflicts();
    void onPreferencesRefreshRef.current?.();

    const unsubStatus = onSyncStatus((next) => {
      if (!next) return;
      setStatus(next);
      setLoginWaiting(Boolean(next.loginInProgress));
      if (next.state === 'preflight_pending') {
        if (next.preflight) {
          setPreflightData(next.preflight);
          if (!preflightDismissedRef.current) setPreflightOpen(true);
        } else {
          void loadPreflightIfNeeded(false);
        }
      } else if (next.state !== 'initializing') {
        preflightDismissedRef.current = false;
        setPreflightOpen(false);
        setPreflightData(null);
      }
    });

    const unsubData = onSyncDataChanged((info) => {
      void refreshConflicts();
      void onPreferencesRefreshRef.current?.();
      onDataChangedRef.current?.(info || {});
    });

    return () => {
      unsubStatus();
      unsubData();
    };
  }, [enabled, userId, refreshStatus, refreshServerUrl, refreshConflicts, loadPreflightIfNeeded]);

  const openPendingRebind = useCallback(async () => {
    if (!enabled) return;
    try {
      const prepared = await syncPrepareRebind();
      setRebindPrepare(prepared);
      setRebindOpen(true);
    } catch (err) {
      message.error(formatSyncError(err));
    }
  }, [enabled, message]);

  const startLogin = useCallback(
    async (intent: SyncLoginIntent = 'login') => {
      if (!enabled) return;
      const pwdSet = status ? Boolean(status.hasLocalPassword) : hasLocalPassword;
      if (!pwdSet) {
        setPasswordPromptOpen(true);
        return;
      }
      setLoginIntent(intent);
      setLoginWaiting(true);
      try {
        const res = await syncLogin(intent);
        if (res.status === 'bound') {
          message.success(res.isNewBinding ? '已绑定服务器账号，正在初始化同步' : '已重新登录服务器');
          await refreshStatus();
          await refreshConflicts();
          void onPreferencesRefreshRef.current?.();
          onDataChangedRef.current?.({ source: 'login' });
        } else if (res.status === 'needs_rebind') {
          const prepared = await syncPrepareRebind();
          setRebindPrepare(prepared);
          setRebindOpen(true);
        }
      } catch (err) {
        if (isLocalPasswordRequiredError(err)) {
          setPasswordPromptOpen(true);
        } else if (isLoginCancelledError(err)) {
          message.info(formatSyncError(err));
        } else {
          message.error(formatSyncError(err));
        }
      } finally {
        setLoginWaiting(false);
        await refreshStatus();
      }
    },
    [enabled, hasLocalPassword, message, refreshConflicts, refreshStatus, status]
  );

  const cancelLogin = useCallback(async () => {
    if (!enabled) return;
    try {
      await syncCancelLogin();
    } catch {
      // Ignore cancel error if already finished.
    } finally {
      setLoginWaiting(false);
    }
  }, [enabled]);

  const logoutSync = useCallback(async () => {
    if (!enabled) return;
    try {
      await syncLogout();
      message.success('已退出服务器同步，本地数据已保留');
      preflightDismissedRef.current = false;
      setPreflightOpen(false);
      setPreflightData(null);
      setRebindOpen(false);
      setRebindPrepare(null);
      await refreshStatus();
      await refreshConflicts();
    } catch (err) {
      message.error(formatSyncError(err));
    }
  }, [enabled, message, refreshConflicts, refreshStatus]);

  const triggerSyncNow = useCallback(async () => {
    if (!enabled) return;
    setSyncingNow(true);
    try {
      const next = await syncNow();
      setStatus(next);
      await refreshConflicts();
      if (next.lastError && !next.offline) {
        message.warning(next.lastError);
      } else if (next.offline) {
        message.info('当前离线，将在恢复网络后自动重试');
      } else {
        message.success('同步完成');
      }
    } catch (err) {
      message.error(formatSyncError(err));
    } finally {
      setSyncingNow(false);
    }
  }, [enabled, message, refreshConflicts]);

  const markConflictRead = useCallback(
    async (id?: string) => {
      if (!enabled) return;
      try {
        await syncMarkConflictRead(id);
        await refreshConflicts();
        await refreshStatus();
      } catch (err) {
        message.error(formatSyncError(err));
      }
    },
    [enabled, message, refreshConflicts, refreshStatus]
  );

  const retryFailed = useCallback(
    async (id?: string) => {
      if (!enabled) return;
      try {
        const res = await syncRetryFailed(id);
        message.success(res.retried > 0 ? `已重新加入重试队列（${res.retried} 条）` : '暂无可重试记录');
        await refreshStatus();
      } catch (err) {
        message.error(formatSyncError(err));
      }
    },
    [enabled, message, refreshStatus]
  );

  const discardFailed = useCallback(
    async (id?: string) => {
      if (!enabled) return;
      try {
        const res = await syncDiscardFailed(id);
        message.success(res.discarded > 0 ? `已丢弃 ${res.discarded} 条失败变更` : '暂无可丢弃记录');
        await refreshStatus();
      } catch (err) {
        message.error(formatSyncError(err));
      }
    },
    [enabled, message, refreshStatus]
  );

  const saveServerUrl = useCallback(
    async (url: string): Promise<boolean> => {
      if (!enabled) return false;
      try {
        const normalized = await syncSetServerUrl(url);
        setServerUrl(normalized);
        message.success(`服务器地址已保存：${normalized}`);
        await refreshStatus();
        return true;
      } catch (err) {
        message.error(formatSyncError(err));
        return false;
      }
    },
    [enabled, message, refreshStatus]
  );

  const openPreflight = useCallback(async () => {
    if (!enabled) return;
    preflightDismissedRef.current = false;
    if (preflightData) {
      setPreflightOpen(true);
      return;
    }
    await loadPreflightIfNeeded(true);
  }, [enabled, loadPreflightIfNeeded, preflightData]);

  const closePreflight = useCallback(() => {
    preflightDismissedRef.current = true;
    setPreflightOpen(false);
  }, []);

  const resolvePreflightMerge = useCallback(async () => {
    if (!enabled) return;
    setPreflightBusy(true);
    try {
      await syncResolvePreflight('merge');
      preflightDismissedRef.current = false;
      setPreflightOpen(false);
      setPreflightData(null);
      message.success('已完成双端数据合并');
      await refreshStatus();
      await refreshConflicts();
      void onPreferencesRefreshRef.current?.();
      onDataChangedRef.current?.({ source: 'snapshot' });
    } catch (err) {
      message.error(formatSyncError(err));
    } finally {
      setPreflightBusy(false);
    }
  }, [enabled, message, refreshConflicts, refreshStatus]);

  const openPreflightServerOnlyConfirm = useCallback(async () => {
    if (!enabled) return;
    setPreflightBusy(true);
    try {
      const prepared = await syncPreparePreflightReset();
      setPreflightResetPrepare(prepared);
      setPreflightResetOpen(true);
    } catch (err) {
      message.error(formatSyncError(err));
    } finally {
      setPreflightBusy(false);
    }
  }, [enabled, message]);

  const confirmPreflightServerOnly = useCallback(
    async (confirmText: string) => {
      if (!enabled || !preflightResetPrepare) return;
      setPreflightBusy(true);
      try {
        await syncResolvePreflight('serverOnly', {
          token: preflightResetPrepare.token,
          confirmText,
        });
        preflightDismissedRef.current = false;
        setPreflightResetOpen(false);
        setPreflightResetPrepare(null);
        setPreflightOpen(false);
        setPreflightData(null);
        message.success('已清空本地数据并同步服务器数据');
        await refreshStatus();
        await refreshConflicts();
        void onPreferencesRefreshRef.current?.();
        onDataChangedRef.current?.({ source: 'preflight_reset' });
      } catch (err) {
        message.error(formatSyncError(err));
      } finally {
        setPreflightBusy(false);
      }
    },
    [enabled, message, preflightResetPrepare, refreshConflicts, refreshStatus]
  );

  const resolvePreflightCancel = useCallback(async () => {
    if (!enabled) return;
    setPreflightBusy(true);
    try {
      await syncResolvePreflight('cancel');
      preflightDismissedRef.current = false;
      setPreflightOpen(false);
      setPreflightData(null);
      message.info('已取消绑定，本地数据保持不变');
      await refreshStatus();
    } catch (err) {
      message.error(formatSyncError(err));
    } finally {
      setPreflightBusy(false);
    }
  }, [enabled, message, refreshStatus]);

  const confirmRebind = useCallback(
    async (confirmText: string) => {
      if (!enabled || !rebindPrepare) return;
      setRebindBusy(true);
      try {
        await syncConfirmRebind(rebindPrepare.token, confirmText);
        setRebindOpen(false);
        setRebindPrepare(null);
        setDrawerOpen(false);
        message.success('已完成换绑，正在拉取新账号数据');
        await refreshStatus();
        await refreshConflicts();
        void onPreferencesRefreshRef.current?.();
        onDataChangedRef.current?.({ source: 'rebind' });
      } catch (err) {
        message.error(formatSyncError(err));
      } finally {
        setRebindBusy(false);
      }
    },
    [enabled, message, rebindPrepare, refreshConflicts, refreshStatus]
  );

  const discardRebind = useCallback(async () => {
    if (!enabled) return;
    setRebindBusy(true);
    try {
      await syncDiscardRebind();
      setRebindOpen(false);
      setRebindPrepare(null);
      message.info('已取消换绑，保留原有绑定');
      await refreshStatus();
    } catch (err) {
      message.error(formatSyncError(err));
    } finally {
      setRebindBusy(false);
    }
  }, [enabled, message, refreshStatus]);

  const navigateConflict = useCallback(
    async (conflict: SyncConflictItem, target: 'original' | 'copy') => {
      if (!enabled) return;
      setDrawerOpen(false);
      await onNavigateConflictRef.current?.(conflict, target);
    },
    [enabled]
  );

  const openDrawer = useCallback(() => {
    if (!enabled) return;
    setDrawerOpen(true);
    void refreshStatus();
    void refreshConflicts();
  }, [enabled, refreshConflicts, refreshStatus]);

  return {
    enabled,
    status,
    serverUrl,
    conflicts,
    conflictsLoading,
    drawerOpen,
    passwordPromptOpen,
    loginWaiting,
    loginIntent,
    syncingNow,
    preflightData,
    preflightOpen,
    preflightBusy,
    preflightResetPrepare,
    preflightResetOpen,
    rebindPrepare,
    rebindOpen,
    rebindBusy,
    openDrawer,
    closeDrawer: () => setDrawerOpen(false),
    closePasswordPrompt: () => setPasswordPromptOpen(false),
    refreshStatus,
    refreshConflicts,
    refreshServerUrl,
    startLogin,
    cancelLogin,
    logoutSync,
    triggerSyncNow,
    markConflictRead,
    retryFailed,
    discardFailed,
    saveServerUrl,
    openPreflight,
    closePreflight,
    resolvePreflightMerge,
    openPreflightServerOnlyConfirm,
    closePreflightServerOnlyConfirm: () => {
      setPreflightResetOpen(false);
      setPreflightResetPrepare(null);
    },
    confirmPreflightServerOnly,
    resolvePreflightCancel,
    openPendingRebind,
    confirmRebind,
    discardRebind,
    navigateConflict,
  };
}
