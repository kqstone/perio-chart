import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES } from '../src/preferences';
import {
  DEFAULT_SYNC_SERVER_URL,
  REBIND_CONFIRM_TEXT,
  canConfirmDestructiveSync,
  conflictEntityLabel,
  conflictResolutionLabel,
  formatChartConflictLabel,
  formatPreflightSummary,
  formatRelativeTime,
  formatSyncError,
  getSyncStatusSummary,
  isLocalPasswordRequiredError,
  isLoginCancelledError,
  normalizeDisplayPreferences,
  preferencesEqual,
  stripIpcErrorPrefix,
} from '../src/components/desktopSyncHelpers';
import type { SyncEngineStatus, SyncPreflightSummary } from '../src/api';

function makeStatus(overrides: Partial<SyncEngineStatus> = {}): SyncEngineStatus {
  return {
    bound: true,
    state: 'active',
    syncing: false,
    offline: false,
    pendingCount: 0,
    failedPermanentCount: 0,
    failedPermanentItems: [],
    unreadConflicts: 0,
    lastSyncAt: '2026-12-22T12:00:00.000Z',
    lastError: null,
    nextRetryAt: null,
    serverOrigin: DEFAULT_SYNC_SERVER_URL,
    serverAccountLabel: 'alice',
    deviceId: 'dev-1',
    lastSeq: 10,
    preflight: null,
    loginInProgress: false,
    hasLocalPassword: true,
    pendingRebind: null,
    ...overrides,
  };
}

describe('desktopSyncHelpers', () => {
  it('formats relative time in Chinese', () => {
    const now = Date.parse('2026-12-22T12:00:00.000Z');
    expect(formatRelativeTime('2026-12-22T11:59:30.000Z', now)).toBe('刚刚');
    expect(formatRelativeTime('2026-12-22T11:55:00.000Z', now)).toBe('5 分钟前');
    expect(formatRelativeTime('2026-12-22T09:00:00.000Z', now)).toBe('3 小时前');
    expect(formatRelativeTime('2026-12-20T12:00:00.000Z', now)).toBe('2 天前');
    expect(formatRelativeTime('2026-10-01T12:00:00.000Z', now)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(formatRelativeTime(null, now)).toBe('');
  });

  it('maps sync engine statuses to clear summary pills', () => {
    const now = Date.parse('2026-12-22T12:02:00.000Z');
    expect(getSyncStatusSummary(null, now).shortLabel).toBe('仅本地');
    expect(getSyncStatusSummary(makeStatus({ bound: false, state: 'unbound' }), now).shortLabel).toBe(
      '仅本地'
    );
    expect(getSyncStatusSummary(makeStatus(), now)).toMatchObject({
      tone: 'ok',
      shortLabel: '已同步 · 2 分钟前',
      badgeCount: 0,
      needsAction: false,
    });
    expect(getSyncStatusSummary(makeStatus({ syncing: true }), now)).toMatchObject({
      tone: 'syncing',
      shortLabel: '同步中…',
    });
    expect(getSyncStatusSummary(makeStatus({ pendingCount: 4 }), now)).toMatchObject({
      tone: 'warn',
      shortLabel: '待推 4 条',
    });
    expect(
      getSyncStatusSummary(makeStatus({ offline: true, pendingCount: 2 }), now)
    ).toMatchObject({
      tone: 'warn',
      shortLabel: '离线 · 待推 2',
      needsAction: true,
    });
    expect(getSyncStatusSummary(makeStatus({ state: 'auth_expired' }), now)).toMatchObject({
      tone: 'error',
      shortLabel: '需重新登录',
      needsAction: true,
    });
    expect(
      getSyncStatusSummary(
        makeStatus({ state: 'preflight_pending', unreadConflicts: 1 }),
        now
      )
    ).toMatchObject({
      tone: 'warn',
      shortLabel: '待确认合并',
      badgeCount: 1,
      needsAction: true,
    });
    expect(
      getSyncStatusSummary(
        makeStatus({ failedPermanentCount: 2, unreadConflicts: 3 }),
        now
      )
    ).toMatchObject({
      tone: 'error',
      shortLabel: '异常 2 条',
      badgeCount: 5,
      needsAction: true,
    });
  });

  it('validates destructive confirmation gating', () => {
    expect(canConfirmDestructiveSync(false, REBIND_CONFIRM_TEXT)).toBe(false);
    expect(canConfirmDestructiveSync(true, '')).toBe(false);
    expect(canConfirmDestructiveSync(true, '清空')).toBe(false);
    expect(canConfirmDestructiveSync(true, `  ${REBIND_CONFIRM_TEXT}  `)).toBe(true);
    expect(canConfirmDestructiveSync(true, '自定义确认', '自定义确认')).toBe(true);
  });

  it('formats preflight summary and duplicate patient warning', () => {
    const preflight: SyncPreflightSummary = {
      currentSeq: 42,
      localCounts: { patients: 3, charts: 5, app_settings: 1 },
      serverCounts: { patients: 4, charts: 7, app_settings: 1 },
      localOnly: { patients: 2, charts: 3, app_settings: 0 },
      serverOnly: { patients: 3, charts: 5, app_settings: 0 },
      bothSameId: { patients: 1, charts: 2, app_settings: 1 },
      suspectedDuplicatePatients: { count: 2, sampleRecordNos: ['A001'] },
    };
    const formatted = formatPreflightSummary(preflight);
    expect(formatted.bothHaveData).toBe(true);
    expect(formatted.totalLocal).toBe(8);
    expect(formatted.totalServer).toBe(11);
    expect(formatted.rows.map((r) => r.label)).toEqual(['患者', '检查表', '显示偏好']);
    expect(formatted.hasDuplicateWarning).toBe(true);
    expect(formatted.duplicateSampleText).toBe('A001 等');
  });

  it('maps sync errors and detects LOCAL_PASSWORD_REQUIRED cleanly', () => {
    expect(
      stripIpcErrorPrefix("Error invoking remote method 'perio:syncSetServerUrl': Error: 地址无效")
    ).toBe('地址无效');
    expect(isLocalPasswordRequiredError({ code: 'LOCAL_PASSWORD_REQUIRED', message: 'x' })).toBe(
      true
    );
    expect(
      isLocalPasswordRequiredError(
        new Error("Error invoking remote method 'perio:syncLogin': Error: 登录服务器前须先设置本地密码")
      )
    ).toBe(true);
    expect(isLoginCancelledError({ code: 'SYNC_LOGIN_CANCELLED' })).toBe(true);
    expect(isLoginCancelledError({ oauthError: 'access_denied' })).toBe(true);

    expect(formatSyncError({ code: 'SYNC_DISABLED' })).toBe('服务器未启用桌面同步功能');
    expect(formatSyncError({ code: 'DEVICE_ID_CONFLICT' })).toContain('换绑账号');
    expect(formatSyncError({ oauthError: 'access_denied' })).toBe('已取消授权');
    expect(formatSyncError({ code: 'SYNC_SERVER_URL_LOCKED' })).toContain('请先解绑');
    expect(formatSyncError({ code: 'SYNC_ACCOUNT_ALREADY_BOUND' })).toContain('其他本地用户');
  });

  it('formats conflict labels and normalizes display preferences', () => {
    expect(formatChartConflictLabel('2026-12-22T08:05:00')).toBe('[冲突副本 2026-12-22 08:05]');
    expect(conflictEntityLabel('chart')).toBe('检查表');
    expect(conflictResolutionLabel('copy_saved')).toBe('旧版已另存副本');

    expect(normalizeDisplayPreferences(null)).toBeNull();
    expect(normalizeDisplayPreferences({ unrelated: true })).toBeNull();
    const prefs = normalizeDisplayPreferences({ invertLingual: true, hideToothChart: false });
    expect(prefs).toEqual({
      chartDisplayMode: 'classic',
      invertLingual: true,
      hideToothChart: false,
      hideEntryItemsPanel: false,
      defaultEntryItems: ['pd', 'gm', 'bop', 'pi', 'mob', 'furc'],
      entryOrder: DEFAULT_PREFERENCES.entryOrder,
    });
    expect(
      preferencesEqual(prefs!, {
        chartDisplayMode: 'classic',
        invertLingual: true,
        hideToothChart: false,
        hideEntryItemsPanel: false,
        defaultEntryItems: ['pd', 'gm', 'bop', 'pi', 'mob', 'furc'],
        entryOrder: DEFAULT_PREFERENCES.entryOrder,
      })
    ).toBe(true);
    expect(
      preferencesEqual(prefs!, {
        chartDisplayMode: 'anatomic',
        invertLingual: true,
        hideToothChart: false,
        hideEntryItemsPanel: false,
        defaultEntryItems: ['pd', 'gm', 'bop', 'pi', 'mob', 'furc'],
        entryOrder: DEFAULT_PREFERENCES.entryOrder,
      })
    ).toBe(false);
    expect(
      normalizeDisplayPreferences({ chartDisplayMode: 'anatomic' })
    ).toMatchObject({
      chartDisplayMode: 'anatomic',
      invertLingual: false,
    });
    expect(
      preferencesEqual(prefs!, {
        chartDisplayMode: 'classic',
        invertLingual: true,
        hideToothChart: false,
        hideEntryItemsPanel: false,
        defaultEntryItems: ['pd', 'gm', 'bop', 'pi', 'mob', 'furc'],
        entryOrder: { ...DEFAULT_PREFERENCES.entryOrder, scope: 'tooth' },
      })
    ).toBe(false);
    expect(
      preferencesEqual(prefs!, {
        chartDisplayMode: 'classic',
        invertLingual: false,
        hideToothChart: false,
        hideEntryItemsPanel: false,
        defaultEntryItems: ['pd', 'gm', 'bop', 'pi', 'mob', 'furc'],
        entryOrder: DEFAULT_PREFERENCES.entryOrder,
      })
    ).toBe(false);
    expect(
      normalizeDisplayPreferences({
        entryOrder: { scope: 'quadrant', quadrantOrder: [1, 2, 3, 4], skipFilled: true },
      })?.entryOrder
    ).toMatchObject({
      scope: 'quadrant',
      quadrantOrder: [1, 2, 3, 4],
      skipFilled: true,
    });
    expect(
      normalizeDisplayPreferences({ defaultEntryItems: ['sup', 'pd', 'nope', 'ktw'] })
        ?.defaultEntryItems
    ).toEqual(['pd', 'ktw', 'sup']);
    expect(
      normalizeDisplayPreferences({ defaultEntryItems: [] })?.defaultEntryItems
    ).toEqual(['pd', 'gm', 'bop', 'pi', 'mob', 'furc']);
  });
});
