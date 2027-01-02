// HTTP implementation: FastAPI business API + account-kit auth.
// Access token (Bearer) is kept in localStorage; there is no cookie session.
import type {
  AdminSettings,
  AccountAuditItem,
  AdminAuditPage,
  AuditEventItem,
  AuthConfig,
  AuthUser,
  ChartDetail,
  PatientLockState,
  ChartPayload,
  ChartUpdatePayload,
  PatientDetail,
  PatientPage,
  PatientBatchImportResult,
  PackageAuditMeta,
  PatientExportPackage,
  PatientImportConflictStrategy,
  PatientPayload,
  PatientUpdatePayload,
  SsoBindResult,
  SsoFinishResult,
  SsoStatus,
} from './index';
import type {
  MergedViewCreatePayload,
  MergedViewDeletePayload,
  MergedViewRecord,
  MergedViewUpdatePayload,
} from '../mergeCharts';
import {
  normalizeMergedViewList,
  normalizeMergedViewRecord,
} from '../mergedViewPersistence';

const TOKEN_KEY = 'perio_access_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  code: string;
  /** Structured detail object from the backend (e.g. conflict version). */
  detail?: Record<string, unknown>;
  constructor(
    status: number,
    code: string,
    message: string,
    detail?: Record<string, unknown>
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

function errorFromBody(status: number, body: unknown): ApiError {
  const detail = (body as { detail?: unknown })?.detail;
  // account-kit puts the machine code at the top level, message in detail.
  const topCode = (body as { code?: string })?.code || '';
  if (typeof detail === 'string') return new ApiError(status, topCode, detail);
  if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
    const d = detail as { code?: string; message?: string };
    return new ApiError(
      status,
      d.code || '',
      d.message || d.code || `请求失败 (${status})`,
      detail as Record<string, unknown>
    );
  }
  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0] as { msg?: string };
    return new ApiError(status, 'VALIDATION', first.msg || `请求失败 (${status})`);
  }
  const message = (body as { error?: string })?.error;
  return new ApiError(status, '', message || `请求失败 (${status})`);
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const res = await fetch(url, { ...init, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/v1/auth/')) {
      setToken(null);
      window.dispatchEvent(new Event('perio:unauthorized'));
    }
    throw errorFromBody(res.status, body);
  }
  return body as T;
}

function jsonInit(method: string, payload: unknown): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

export function fetchPatientsPage(
  q: string,
  limit: number,
  offset: number,
  signal?: AbortSignal
): Promise<PatientPage> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (q.trim()) params.set('q', q.trim());
  return requestJson<PatientPage>(`/api/patients?${params.toString()}`, { signal });
}

export function fetchPatient(id: string): Promise<PatientDetail> {
  return requestJson<PatientDetail>(`/api/patients/${id}`);
}

export function createPatient(payload: PatientPayload): Promise<PatientDetail> {
  return requestJson<PatientDetail>('/api/patients', jsonInit('POST', payload));
}

export function updatePatient(id: string, payload: PatientUpdatePayload): Promise<PatientDetail> {
  return requestJson<PatientDetail>(`/api/patients/${id}`, jsonInit('PUT', payload));
}

export function deletePatient(
  id: string,
  holderId?: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/patients/${id}`,
    jsonInit('DELETE', { lock_holder_id: holderId })
  );
}

export function exportPatients(
  ids: string[],
  auditMeta?: PackageAuditMeta
): Promise<PatientExportPackage> {
  return requestJson(
    '/api/patients/batch-export',
    jsonInit('POST', { patient_ids: ids, ...(auditMeta ? { audit_meta: auditMeta } : {}) })
  );
}

export function importPatients(
  pkg: PatientExportPackage,
  conflictStrategy: PatientImportConflictStrategy,
  holderId?: string,
  auditMeta?: PackageAuditMeta
): Promise<PatientBatchImportResult> {
  return requestJson(
    '/api/patients/batch-import',
    jsonInit('POST', {
      package: pkg,
      conflict_strategy: conflictStrategy,
      lock_holder_id: holderId,
      ...(auditMeta ? { audit_meta: auditMeta } : {}),
    })
  );
}

export function deletePatientsBatch(
  ids: string[],
  holderId?: string
): Promise<{ deleted: number; charts: number }> {
  return requestJson(
    '/api/patients/batch-delete',
    jsonInit('POST', { patient_ids: ids, lock_holder_id: holderId })
  );
}

export function createPatientChart(
  patientId: string,
  payload: ChartPayload
): Promise<ChartDetail> {
  return requestJson<ChartDetail>(`/api/patients/${patientId}/charts`, jsonInit('POST', payload));
}

export function fetchChart(id: string): Promise<ChartDetail> {
  return requestJson<ChartDetail>(`/api/charts/${id}`);
}

export function updateChart(id: string, payload: ChartUpdatePayload): Promise<ChartDetail> {
  return requestJson<ChartDetail>(`/api/charts/${id}`, jsonInit('PUT', payload));
}

export function deleteChart(
  id: string,
  holderId?: string
): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/api/charts/${id}`,
    jsonInit('DELETE', { lock_holder_id: holderId })
  );
}

// ---- merged views ---------------------------------------------------------
// Contract (camelCase fields): GET/POST /patients/{id}/merged-views,
// PATCH/DELETE /merged-views/{id}. The current backend instead speaks
// snake_case payloads and nests PATCH/DELETE under the patient, so
// writes carry both key spellings and PATCH/DELETE fall back to the
// nested route on 404/405; responses are normalized either way. Drop
// the aliases/fallback once the contract is unified.

function mergedViewWirePayload(
  payload: MergedViewCreatePayload | MergedViewUpdatePayload | MergedViewDeletePayload
): Record<string, unknown> {
  const p = payload as Record<string, unknown>;
  const wire: Record<string, unknown> = { ...p };
  if (p.sourceIds !== undefined) wire.source_ids = p.sourceIds;
  if (p.displayDate !== undefined) wire.display_date = p.displayDate;
  if (p.expectedVersion !== undefined) wire.expected_version = p.expectedVersion;
  if (p.lockHolderId !== undefined) wire.lock_holder_id = p.lockHolderId;
  return wire;
}

async function mergedViewWrite<T>(
  id: string,
  patientId: string | undefined,
  method: 'PATCH' | 'DELETE',
  payload: MergedViewUpdatePayload | MergedViewDeletePayload
): Promise<T> {
  const init = jsonInit(method, mergedViewWirePayload(payload));
  try {
    return await requestJson<T>(`/api/merged-views/${encodeURIComponent(id)}`, init);
  } catch (err) {
    if (
      patientId &&
      err instanceof ApiError &&
      (err.status === 404 || err.status === 405)
    ) {
      return requestJson<T>(
        `/api/patients/${encodeURIComponent(patientId)}/merged-views/${encodeURIComponent(id)}`,
        init
      );
    }
    throw err;
  }
}

export async function fetchMergedViews(patientId: string): Promise<MergedViewRecord[]> {
  const body = await requestJson<unknown>(
    `/api/patients/${encodeURIComponent(patientId)}/merged-views`
  );
  return normalizeMergedViewList(body);
}

export async function createMergedView(
  patientId: string,
  payload: MergedViewCreatePayload
): Promise<MergedViewRecord> {
  const body = await requestJson<unknown>(
    `/api/patients/${encodeURIComponent(patientId)}/merged-views`,
    jsonInit('POST', mergedViewWirePayload(payload))
  );
  const record = normalizeMergedViewRecord(body);
  if (!record) throw new Error('创建合并视图失败：服务端未返回合并视图');
  return record;
}

export async function updateMergedView(
  id: string,
  payload: MergedViewUpdatePayload
): Promise<MergedViewRecord> {
  const body = await mergedViewWrite<unknown>(id, payload.patientId, 'PATCH', payload);
  const record = normalizeMergedViewRecord(body);
  if (!record) throw new Error('更新合并视图失败：服务端未返回合并视图');
  return record;
}

export function deleteMergedView(
  id: string,
  payload?: MergedViewDeletePayload
): Promise<{ deleted: boolean }> {
  return mergedViewWrite<{ deleted: boolean }>(id, payload?.patientId, 'DELETE', payload ?? {});
}

export function fetchPatientAudit(id: string): Promise<{ items: AuditEventItem[] }> {
  return requestJson(`/api/patients/${id}/audit`);
}

export function fetchChartAudit(id: string): Promise<{ items: AuditEventItem[] }> {
  return requestJson(`/api/charts/${id}/audit`);
}

export function recordChartAuditEvent(
  id: string,
  action: 'export.qr' | 'export.perio' | 'print'
): Promise<{ recorded: boolean }> {
  return requestJson(`/api/charts/${id}/audit-events`, jsonInit('POST', { action }));
}

export function acquirePatientLock(
  id: string,
  holderId: string,
  force = false
): Promise<PatientLockState> {
  return requestJson<PatientLockState>(
    `/api/patients/${id}/lock`,
    jsonInit('POST', { holder_id: holderId, force })
  );
}

export function heartbeatPatientLock(id: string, holderId: string): Promise<PatientLockState> {
  return requestJson<PatientLockState>(
    `/api/patients/${id}/lock/heartbeat`,
    jsonInit('POST', { holder_id: holderId })
  );
}

export function releasePatientLock(id: string, holderId: string): Promise<PatientLockState> {
  return requestJson<PatientLockState>(
    `/api/patients/${id}/lock/release`,
    jsonInit('POST', { holder_id: holderId })
  );
}

/** Fire-and-forget release on page close (keepalive + auth header). */
export function releasePatientLockBeacon(id: string, holderId: string): void {
  const token = getToken();
  void fetch(`/api/patients/${id}/lock/release`, {
    method: 'POST',
    keepalive: true,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ holder_id: holderId }),
  }).catch(() => undefined);
}

// ---- auth (account-kit) ---------------------------------------------------

export function fetchAuthConfig(): Promise<AuthConfig> {
  return requestJson<AuthConfig>('/api/config');
}

export interface WebVoiceStatus {
  available: boolean;
  relayEnabled: boolean;
  keyConfigured: boolean;
  whitelisted: boolean;
  reason: string;
  dailyLimitSeconds: number;
  dailyUsedSeconds: number;
  dailyRemainingSeconds: number;
  maxSessionSeconds: number;
  idleTimeoutSeconds: number;
}

export function fetchVoiceStatus(): Promise<WebVoiceStatus> {
  return requestJson<WebVoiceStatus>('/api/v1/voice/status');
}

export async function fetchMe(): Promise<{ authMode: string; user: AuthUser | null }> {
  if (!getToken()) return { authMode: 'local', user: null };
  try {
    const user = await requestJson<AuthUser>('/api/v1/auth/me');
    return { authMode: 'local', user };
  } catch {
    setToken(null);
    return { authMode: 'local', user: null };
  }
}

export async function login(
  username: string,
  password: string,
  captcha?: { captcha_id: string; captcha_code: string }
): Promise<{ user: AuthUser }> {
  const form = new URLSearchParams({ username, password });
  if (captcha) {
    form.set('captcha_id', captcha.captcha_id);
    form.set('captcha_code', captcha.captcha_code);
  }
  const body = await requestJson<{ access_token: string }>('/api/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  setToken(body.access_token);
  const user = await requestJson<AuthUser>('/api/v1/auth/me');
  return { user };
}

export function fetchCaptcha(): Promise<{ captcha_id: string; image_base64: string }> {
  return requestJson('/api/v1/auth/captcha');
}

export function sendRegisterCode(email: string): Promise<{ cooldown?: number }> {
  return requestJson('/api/v1/auth/send-code', jsonInit('POST', { email, purpose: 'register' }));
}

export async function register(
  username: string,
  email: string,
  password: string,
  code: string
): Promise<{ user: AuthUser; pending: boolean }> {
  const user = await requestJson<AuthUser>(
    '/api/v1/auth/register',
    jsonInit('POST', { username, email, password, code })
  );
  if (user.approval_status === 'pending') return { user, pending: true };
  // Approved immediately: log in so the workbench opens without a second step.
  const { user: loggedIn } = await login(username, password);
  return { user: loggedIn, pending: false };
}

export async function logout(): Promise<{ ok: boolean }> {
  try {
    await requestJson('/api/v1/auth/logout', { method: 'POST' });
  } catch {
    // Token may already be expired; local sign-out still proceeds.
  }
  setToken(null);
  return { ok: true };
}

export async function changePassword(
  currentPassword: string,
  newPassword: string
): Promise<{ ok: boolean }> {
  await requestJson(
    '/api/v1/auth/change-password',
    jsonInit('POST', { old_password: currentPassword, new_password: newPassword })
  );
  return { ok: true };
}

export async function fetchAdminUsers(status: string): Promise<{ items: AuthUser[] }> {
  const params =
    status && status !== 'all' ? `?approval_status=${encodeURIComponent(status)}` : '';
  const items = await requestJson<AuthUser[]>(`/api/v1/admin/account/users${params}`);
  return { items };
}

export function adminApproveUser(id: string): Promise<{ user: AuthUser }> {
  return requestJson(`/api/v1/admin/account/users/${id}/approval`, jsonInit('PATCH', { status: 'approved' })).then(
    (user) => ({ user: user as AuthUser })
  );
}

export function adminRejectUser(id: string): Promise<{ user: AuthUser }> {
  return requestJson(
    `/api/v1/admin/account/users/${id}/approval`,
    jsonInit('PATCH', { status: 'rejected', reason: '管理员拒绝' })
  ).then((user) => ({ user: user as AuthUser }));
}

export function adminPatchUser(
  id: string,
  patch: { is_active?: boolean }
): Promise<{ user: AuthUser }> {
  return requestJson(`/api/v1/admin/account/users/${id}`, jsonInit('PATCH', patch)).then(
    (user) => ({ user: user as AuthUser })
  );
}

export async function adminResetPassword(
  id: string,
  password: string
): Promise<{ ok: boolean }> {
  return requestJson(`/api/admin/users/${id}/reset-password`, jsonInit('POST', { password }));
}

export function fetchAdminSettings(): Promise<AdminSettings> {
  return requestJson('/api/admin/settings');
}

export function updateAdminSettings(
  settings: Partial<AdminSettings>
): Promise<AdminSettings> {
  return requestJson('/api/admin/settings', jsonInit('PUT', settings));
}

// ---- SSO relying party (course IdP) ---------------------------------------

export function fetchSsoStatus(): Promise<SsoStatus> {
  return requestJson<SsoStatus>('/api/v1/auth/sso/status');
}

export function ssoStart(): Promise<{ url: string }> {
  return requestJson<{ url: string }>('/api/v1/auth/sso/start', { method: 'POST' });
}

export async function ssoFinish(code: string, state: string): Promise<SsoFinishResult> {
  const body = await requestJson<SsoFinishResult>(
    '/api/v1/auth/sso/finish',
    jsonInit('POST', { code, state })
  );
  if (body.status === 'ok') setToken(body.access_token);
  return body;
}

export async function ssoBindExisting(
  bindTicket: string,
  username: string,
  password: string,
  captcha?: { captcha_id: string; captcha_code: string }
): Promise<SsoBindResult> {
  const body = await requestJson<SsoBindResult>(
    '/api/v1/auth/sso/bind-existing',
    jsonInit('POST', {
      bind_ticket: bindTicket,
      username,
      password,
      ...(captcha || {}),
    })
  );
  if (body.status === 'ok') setToken(body.access_token);
  return body;
}

export async function ssoCreateAccount(bindTicket: string): Promise<SsoBindResult> {
  const body = await requestJson<SsoBindResult>(
    '/api/v1/auth/sso/create-account',
    jsonInit('POST', { bind_ticket: bindTicket })
  );
  if (body.status === 'ok') setToken(body.access_token);
  return body;
}

export function fetchAdminAudit(params: {
  actor?: string;
  action?: string;
  riskOnly?: boolean;
  cursorAt?: string;
  cursorId?: string;
  limit?: number;
}): Promise<AdminAuditPage> {
  const q = new URLSearchParams();
  if (params.actor) q.set('actor', params.actor);
  if (params.action) q.set('action', params.action);
  if (params.riskOnly) q.set('risk_only', 'true');
  if (params.cursorAt) q.set('cursor_at', params.cursorAt);
  if (params.cursorId) q.set('cursor_id', params.cursorId);
  q.set('limit', String(params.limit ?? 50));
  return requestJson(`/api/admin/audit?${q.toString()}`);
}

export function purgeAdminAudit(): Promise<{ purged_events: number; purged_snapshots: number }> {
  return requestJson('/api/admin/audit/purge', jsonInit('POST', {}));
}

export function fetchAccountAuditLogs(page: number): Promise<{
  items: AccountAuditItem[];
  total: number;
  page: number;
  page_size: number;
}> {
  return requestJson(`/api/v1/admin/account/audit-logs?page=${page}&page_size=50`);
}


// Desktop local multi-user is Electron-only; web never calls these.
export function fetchDesktopUsers(): Promise<never> {
  throw new Error('桌面端专用');
}
export function createDesktopUser(): Promise<never> {
  throw new Error('桌面端专用');
}
export function loginDesktopUser(): Promise<never> {
  throw new Error('桌面端专用');
}
export function deleteDesktopUser(): Promise<never> {
  throw new Error('桌面端专用');
}

// Hospital-queue deep links only exist in the desktop app.
export function consumePendingHospitalOpen(): Promise<null> {
  return Promise.resolve(null);
}

export function onHospitalOpenPatient(): () => void {
  return () => {};
}

// Desktop sync is Electron-only; web never renders or calls these.
function desktopSyncOnly(): Promise<never> {
  return Promise.reject(new Error('桌面同步仅在桌面客户端可用'));
}
export const syncStatus = desktopSyncOnly;
export const syncLogin = desktopSyncOnly;
export const syncCancelLogin = desktopSyncOnly;
export const syncLogout = desktopSyncOnly;
export const syncGetServerUrl = desktopSyncOnly;
export const syncSetServerUrl = desktopSyncOnly;
export const syncDiscardRebind = desktopSyncOnly;
export const syncGetSetting = (): Promise<null> => Promise.resolve(null);
export const syncSetSetting = (): Promise<null> => Promise.resolve(null);
export const syncNow = desktopSyncOnly;
export const syncEngineStatus = desktopSyncOnly;
export const syncConflicts = (): Promise<never[]> => Promise.resolve([]);
export const syncMarkConflictRead = desktopSyncOnly;
export const syncRetryFailed = desktopSyncOnly;
export const syncDiscardFailed = desktopSyncOnly;
export const syncPreflight = (): Promise<null> => Promise.resolve(null);
export const syncPreparePreflightReset = desktopSyncOnly;
export const syncResolvePreflight = desktopSyncOnly;
export const syncPrepareRebind = desktopSyncOnly;
export const syncConfirmRebind = desktopSyncOnly;
export function onSyncStatus(): () => void {
  return () => {};
}
export function onSyncDataChanged(): () => void {
  return () => {};
}
