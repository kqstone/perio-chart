import type { SyncEngineStatus, SyncPreflightSummary } from '../api';
import { entryOrderEqual, normalizeEntryOrder } from '@kqstone/perio-chart';
import {
  normalizeChartDisplayMode,
  normalizeDefaultEntryItems,
  type DisplayPreferences,
} from '../preferences';

export const DEFAULT_SYNC_SERVER_URL = 'https://periochart.gingiva.top:18443';
export const REBIND_CONFIRM_TEXT = '清空并换绑';

export type SyncStatusTone = 'neutral' | 'ok' | 'syncing' | 'warn' | 'error';

export interface SyncStatusSummary {
  tone: SyncStatusTone;
  shortLabel: string;
  detailLabel: string;
  badgeCount: number;
  needsAction: boolean;
}

export interface PreflightComparisonRow {
  key: 'patients' | 'charts' | 'app_settings';
  label: string;
  local: number;
  server: number;
  localOnly: number;
  serverOnly: number;
  bothSameId: number;
}

export interface FormattedPreflightSummary {
  rows: PreflightComparisonRow[];
  totalLocal: number;
  totalServer: number;
  bothHaveData: boolean;
  hasDuplicateWarning: boolean;
  duplicateCount: number;
  duplicateSampleText: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatRelativeTime(
  iso: string | null | undefined,
  nowMs: number = Date.now()
): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.floor((nowMs - ts) / 1000);
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  return formatShortDateTime(iso).slice(0, 10);
}

export function formatChartConflictLabel(createdAt: string | null | undefined): string {
  const dt = formatShortDateTime(createdAt);
  return dt === '—' ? '[冲突副本]' : `[冲突副本 ${dt}]`;
}

export function getSyncStatusSummary(
  status: SyncEngineStatus | null | undefined,
  nowMs: number = Date.now()
): SyncStatusSummary {
  if (!status || !status.bound || status.state === 'unbound') {
    return {
      tone: 'neutral',
      shortLabel: '仅本地',
      detailLabel: '未绑定服务器账号，数据仅保存在本机',
      badgeCount: 0,
      needsAction: false,
    };
  }

  const unread = Math.max(0, Number(status.unreadConflicts ?? 0));
  const pending = Math.max(0, Number(status.pendingCount ?? 0));
  const failed = Math.max(0, Number(status.failedPermanentCount ?? 0));

  if (status.state === 'auth_expired') {
    return {
      tone: 'error',
      shortLabel: '需重新登录',
      detailLabel: status.lastError || '服务器授权已失效，请重新登录',
      badgeCount: unread + failed,
      needsAction: true,
    };
  }
  if (status.state === 'preflight_pending') {
    return {
      tone: 'warn',
      shortLabel: '待确认合并',
      detailLabel: '双端均有数据，请确认合并方式后继续同步',
      badgeCount: unread,
      needsAction: true,
    };
  }
  if (status.state === 'wiping') {
    return {
      tone: 'syncing',
      shortLabel: '正在清理…',
      detailLabel: '正在清空旧绑定数据并准备拉取新账号数据',
      badgeCount: 0,
      needsAction: false,
    };
  }
  if (status.state === 'initializing') {
    return {
      tone: 'syncing',
      shortLabel: status.offline ? '离线 · 初始化待完成' : '初始化中…',
      detailLabel: status.lastError || '正在准备与服务器同步',
      badgeCount: unread,
      needsAction: false,
    };
  }
  if (status.syncing) {
    return {
      tone: 'syncing',
      shortLabel: '同步中…',
      detailLabel: pending > 0 ? `正在同步（待推送 ${pending} 条）` : '正在与服务器同步',
      badgeCount: unread,
      needsAction: false,
    };
  }
  if (status.offline) {
    return {
      tone: 'warn',
      shortLabel: pending > 0 ? `离线 · 待推 ${pending}` : '离线',
      detailLabel: status.lastError || (pending > 0 ? `当前离线，待推送 ${pending} 条` : '当前离线'),
      badgeCount: unread + failed,
      needsAction: true,
    };
  }
  if (failed > 0) {
    return {
      tone: 'error',
      shortLabel: `异常 ${failed} 条`,
      detailLabel: `有 ${failed} 条变更同步失败，请查看并重试或丢弃`,
      badgeCount: unread + failed,
      needsAction: true,
    };
  }
  if (pending > 0) {
    return {
      tone: 'warn',
      shortLabel: `待推 ${pending} 条`,
      detailLabel: status.lastError
        ? `待推送 ${pending} 条（${status.lastError}）`
        : `待推送 ${pending} 条变更`,
      badgeCount: unread,
      needsAction: Boolean(status.lastError),
    };
  }
  if (status.lastError) {
    return {
      tone: 'warn',
      shortLabel: '同步异常',
      detailLabel: status.lastError,
      badgeCount: unread,
      needsAction: true,
    };
  }
  const rel = formatRelativeTime(status.lastSyncAt, nowMs);
  return {
    tone: 'ok',
    shortLabel: rel ? `已同步 · ${rel}` : '已同步',
    detailLabel: status.lastSyncAt ? `上次同步：${formatShortDateTime(status.lastSyncAt)}` : '已与服务器同步',
    badgeCount: unread,
    needsAction: false,
  };
}

export function canConfirmDestructiveSync(
  acknowledged: boolean,
  inputText: string,
  expectedText: string = REBIND_CONFIRM_TEXT
): boolean {
  return acknowledged === true && inputText.trim() === expectedText;
}

export function stripIpcErrorPrefix(raw: string): string {
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:[A-Za-z]*Error):\s*/, '')
    .trim();
}

function readErrorMeta(err: unknown): { code: string; oauthError: string; message: string } {
  if (!err || typeof err !== 'object') {
    return { code: '', oauthError: '', message: typeof err === 'string' ? err : '' };
  }
  const obj = err as { code?: unknown; oauthError?: unknown; message?: unknown };
  return {
    code: typeof obj.code === 'string' ? obj.code : '',
    oauthError: typeof obj.oauthError === 'string' ? obj.oauthError : '',
    message: typeof obj.message === 'string' ? stripIpcErrorPrefix(obj.message) : '',
  };
}

export function isLocalPasswordRequiredError(err: unknown): boolean {
  const { code, message } = readErrorMeta(err);
  if (code === 'LOCAL_PASSWORD_REQUIRED') return true;
  return (
    message.includes('LOCAL_PASSWORD_REQUIRED') ||
    message.includes('登录服务器前须先设置本地密码') ||
    message.includes('先设置本地密码')
  );
}

export function isLoginCancelledError(err: unknown): boolean {
  const { code, oauthError, message } = readErrorMeta(err);
  return (
    code === 'SYNC_LOGIN_CANCELLED' ||
    oauthError === 'access_denied' ||
    message.includes('已取消登录')
  );
}

export function formatSyncError(err: unknown): string {
  const { code, oauthError, message } = readErrorMeta(err);
  const key = code || oauthError;
  if (key === 'LOCAL_PASSWORD_REQUIRED' || isLocalPasswordRequiredError(err)) {
    return '为保护同步数据，登录服务器前须先设置本地密码';
  }
  if (key === 'SYNC_DISABLED' || message.includes('SYNC_DISABLED')) {
    return '服务器未启用桌面同步功能';
  }
  if (key === 'DEVICE_ID_CONFLICT' || message.includes('DEVICE_ID_CONFLICT')) {
    return '授权账号与当前绑定不同，请使用「换绑账号」入口重新登录';
  }
  if (oauthError === 'access_denied' || key === 'access_denied') {
    return '已取消授权';
  }
  if (key === 'SYNC_LOGIN_CANCELLED') {
    return '已取消登录';
  }
  if (key === 'SYNC_LOGIN_TIMEOUT') {
    return '登录超时，请重试';
  }
  if (key === 'SYNC_NETWORK') {
    return message || '网络错误，无法连接服务器，请稍后重试';
  }
  if (key === 'SYNC_SERVER_URL_LOCKED' || message.includes('请先解绑')) {
    return '当前账号已绑定服务器，请先解绑后再修改服务器地址';
  }
  if (key === 'SYNC_ACCOUNT_ALREADY_BOUND') {
    return '该服务器账号已绑定到本机其他本地用户';
  }
  if (key === 'SYNC_AUTH_EXPIRED') {
    return message || '授权已失效，请重新登录服务器';
  }
  if (key === 'SYNC_SECRET_UNAVAILABLE') {
    return '系统安全存储不可用，无法安全保存同步凭据';
  }
  if (key === 'INVALID_SERVER_URL') {
    return message || '服务器地址格式不正确';
  }
  return message || '同步操作失败，请稍后重试';
}

export function formatPreflightSummary(
  summary: SyncPreflightSummary
): FormattedPreflightSummary {
  const rows: PreflightComparisonRow[] = [
    {
      key: 'patients',
      label: '患者',
      local: Number(summary.localCounts?.patients ?? 0),
      server: Number(summary.serverCounts?.patients ?? 0),
      localOnly: Number(summary.localOnly?.patients ?? 0),
      serverOnly: Number(summary.serverOnly?.patients ?? 0),
      bothSameId: Number(summary.bothSameId?.patients ?? 0),
    },
    {
      key: 'charts',
      label: '检查表',
      local: Number(summary.localCounts?.charts ?? 0),
      server: Number(summary.serverCounts?.charts ?? 0),
      localOnly: Number(summary.localOnly?.charts ?? 0),
      serverOnly: Number(summary.serverOnly?.charts ?? 0),
      bothSameId: Number(summary.bothSameId?.charts ?? 0),
    },
    {
      key: 'app_settings',
      label: '显示偏好',
      local: Number(summary.localCounts?.app_settings ?? 0),
      server: Number(summary.serverCounts?.app_settings ?? 0),
      localOnly: Number(summary.localOnly?.app_settings ?? 0),
      serverOnly: Number(summary.serverOnly?.app_settings ?? 0),
      bothSameId: Number(summary.bothSameId?.app_settings ?? 0),
    },
  ];
  const totalLocal = rows[0].local + rows[1].local;
  const totalServer = rows[0].server + rows[1].server;
  const duplicateCount = Number(summary.suspectedDuplicatePatients?.count ?? 0);
  const samples = Array.isArray(summary.suspectedDuplicatePatients?.sampleRecordNos)
    ? summary.suspectedDuplicatePatients.sampleRecordNos.filter(Boolean)
    : [];
  const duplicateSampleText = samples.length
    ? duplicateCount > samples.length
      ? `${samples.join('、')} 等`
      : samples.join('、')
    : '';
  return {
    rows,
    totalLocal,
    totalServer,
    bothHaveData: totalLocal > 0 && totalServer > 0,
    hasDuplicateWarning: duplicateCount > 0,
    duplicateCount,
    duplicateSampleText,
  };
}

export function conflictEntityLabel(entityType: string): string {
  if (entityType === 'patient') return '患者';
  if (entityType === 'chart') return '检查表';
  if (entityType === 'app_setting') return '显示偏好';
  return entityType || '数据';
}

export function conflictResolutionLabel(resolution: string | null | undefined): string {
  if (resolution === 'copy_saved') return '旧版已另存副本';
  if (resolution === 'field_merge') return '字段已合并';
  if (resolution === 'edit_kept') return '已保留编辑';
  if (resolution === 'delete_kept') return '已保留删除并另存编辑';
  if (resolution === 'server_won') return '已采用服务器版本';
  if (resolution === 'local_won') return '已保留本地版本';
  return '已处理';
}

export function isValidDisplayPreferences(raw: unknown): raw is DisplayPreferences {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const obj = raw as Record<string, unknown>;
  return (
    obj.chartDisplayMode === 'classic' ||
    obj.chartDisplayMode === 'anatomic' ||
    typeof obj.invertLingual === 'boolean' ||
    typeof obj.hideToothChart === 'boolean' ||
    typeof obj.hideEntryItemsPanel === 'boolean' ||
    Array.isArray(obj.defaultEntryItems) ||
    (obj.entryOrder != null && typeof obj.entryOrder === 'object' && !Array.isArray(obj.entryOrder))
  );
}

export function normalizeDisplayPreferences(raw: unknown): DisplayPreferences | null {
  if (!isValidDisplayPreferences(raw)) return null;
  return {
    chartDisplayMode: normalizeChartDisplayMode(raw.chartDisplayMode),
    invertLingual: raw.invertLingual === true,
    hideToothChart: raw.hideToothChart === true,
    hideEntryItemsPanel: raw.hideEntryItemsPanel === true,
    defaultEntryItems: normalizeDefaultEntryItems(raw.defaultEntryItems),
    entryOrder: normalizeEntryOrder(raw.entryOrder),
  };
}

export function preferencesEqual(a: DisplayPreferences, b: DisplayPreferences): boolean {
  return (
    a.chartDisplayMode === b.chartDisplayMode &&
    a.invertLingual === b.invertLingual &&
    a.hideToothChart === b.hideToothChart &&
    a.hideEntryItemsPanel === b.hideEntryItemsPanel &&
    a.defaultEntryItems.length === b.defaultEntryItems.length &&
    a.defaultEntryItems.every((item, idx) => item === b.defaultEntryItems[idx]) &&
    entryOrderEqual(a.entryOrder, b.entryOrder)
  );
}
