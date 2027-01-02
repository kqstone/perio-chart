// Desktop implementation: Electron preload exposes window.perioApi, which
// talks to the main-process SQLite store over IPC. Local multi-user:
// startup shows the user list (password optional, empty = click to log
// in), each user sees only their own data; the session lives in
// main-process memory, so closing the app logs out. Business IPC is
// rejected by the main process while logged out.
import type {
  AdminSettings,
  AuditEventItem,
  AuthConfig,
  AuthUser,
  ChartDetail,
  PatientLockState,
  ChartPayload,
  ChartUpdatePayload,
  DesktopLocalUser,
  PatientDetail,
  PatientPage,
  PackageAuditMeta,
  PatientBatchImportResult,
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

export interface DesktopAuthStatus {
  hasUser: boolean;
  users: DesktopLocalUser[];
  authenticated: boolean;
  user: AuthUser | null;
  dbPath: string;
}

export interface HospitalOpenRequest {
  card: string;
  name: string;
  phone: string;
  idCard: string;
  gender: 'male' | 'female' | '';
  remark: string;
  visit: string;
}

export type SyncBindingState =
  | 'unbound'
  | 'preflight_pending'
  | 'initializing'
  | 'active'
  | 'auth_expired'
  | 'wiping';

export type SyncLoginIntent = 'login' | 'rebind';
export type SyncPreflightChoice = 'merge' | 'serverOnly' | 'cancel';
export type SyncSettingKey = 'display_preferences';

export interface SyncAccountInfo {
  id: string | null;
  label: string;
  serverOrigin: string | null;
  username?: string | null;
  email?: string | null;
}

export interface SyncPendingRebindSummary {
  newAccount: SyncAccountInfo;
}

export interface SyncStatus {
  bound: boolean;
  state: SyncBindingState;
  serverOrigin: string | null;
  serverAccountLabel: string | null;
  deviceId: string | null;
  lastSeq: number;
  lastSyncAt: string | null;
  lastError: string | null;
  hasLocalPassword: boolean;
  pendingRebind: SyncPendingRebindSummary | null;
  loginInProgress: boolean;
}

export interface SyncFailedItem {
  id: string;
  entity_type: 'patient' | 'chart' | 'app_setting' | string;
  entity_id: string;
  op: 'upsert' | 'delete' | string;
  last_error_code: string | null;
  last_error_msg: string | null;
  updated_at: string | null;
}

export interface SyncEntityCounts {
  patients: number;
  charts: number;
  app_settings: number;
}

export interface SyncPreflightSummary {
  currentSeq: number;
  localCounts: SyncEntityCounts;
  serverCounts: SyncEntityCounts;
  localOnly: SyncEntityCounts;
  serverOnly: SyncEntityCounts;
  bothSameId: SyncEntityCounts;
  suspectedDuplicatePatients: {
    count: number;
    sampleRecordNos: string[];
  };
}

export interface SyncInventoryCounts {
  patients: number;
  charts: number;
  settings: number;
  dirtyPatients: number;
  dirtyCharts: number;
  dirtySettings: number;
  dirtyTotal: number;
  pendingOutbox: number;
  unreadConflicts: number;
}

export interface SyncConfirmPrepare {
  token: string;
  confirmText: string;
  expiresAt: string;
  counts: SyncInventoryCounts;
}

export interface SyncRebindPrepare extends SyncConfirmPrepare {
  currentAccount: SyncAccountInfo;
  newAccount: SyncAccountInfo;
}

export type SyncLoginResult =
  | {
      status: 'bound';
      user: { id: string; username?: string; email?: string; [k: string]: unknown };
      isNewBinding: boolean;
    }
  | {
      status: 'needs_rebind';
      currentAccount: SyncAccountInfo;
      newAccount: SyncAccountInfo;
    };

export interface SyncEngineStatus extends SyncStatus {
  syncing: boolean;
  offline: boolean;
  pendingCount: number;
  failedPermanentCount: number;
  failedPermanentItems?: SyncFailedItem[];
  unreadConflicts: number;
  nextRetryAt: string | null;
  preflight: SyncPreflightSummary | null;
}

export interface SyncConflictItem {
  id: string;
  owner_id: string;
  entity_type: 'patient' | 'chart' | 'app_setting' | string;
  entity_id: string;
  copy_entity_id: string | null;
  patient_id: string | null;
  winner: string | null;
  resolution: string | null;
  message: string;
  created_at: string;
  read_at: string | null;
}

export interface SyncDataChangedInfo {
  source?: 'push_conflict' | 'snapshot' | 'pull' | 'preflight_reset' | 'rebind' | string;
}

export interface SyncUserSettingRow<T = unknown> {
  owner_id: string;
  key: string;
  value: T;
  value_json: string;
  version: number;
  base_version: number | null;
  server_seq: number | null;
  dirty: number;
  dirty_fields: string | null;
  local_rev: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DesktopRegistryCatalogItem {
  extension_id: string;
  origin: 'registry' | 'local_only';
  status: 'revoked' | 'installed_enabled' | 'installed_disabled' | 'incompatible' | 'not_installed';
  update_status: 'none' | 'available' | 'incompatible' | 'revoked';
  installed: (import('../dslExtensions').AvailableDslExtensionItem & {
    revoked?: boolean;
    revocation_reason?: string | null;
  }) | null;
  remote: import('@kqstone/dsl-ext-runtime').ExtensionRegistryEntry | null;
  available_version: string | null;
  release_notes: { readonly zh: string; readonly en?: string } | null;
  registry_hash_mismatch: boolean;
  revocation_reason: string | null;
  incompatibility_reason: string | null;
  reconsent_on_update: boolean;
}

export interface DesktopRegistryCatalogResponse {
  items: DesktopRegistryCatalogItem[];
  source_url: string | null;
  source_name: string | null;
  fetched_at: string | null;
  from_cache: boolean;
  stale: boolean;
  verification_failed: boolean;
  error_code: string | null;
  error_message: string | null;
  core_version: string;
  ext_api_version: number;
}

export interface DesktopVoiceMainDiagnostics {
  pcmFramesReceived: number;
  pcmFramesDroppedGated: number;
  pcmFramesForwardedCloud: number;
  pcmFramesForwardedLocal: number;
  vadSegmentsEmitted: number;
  lastMainRms: number;
  echoGated: boolean;
  wsState: 'none' | 'connecting' | 'open' | 'started';
  offlineWorkerState: 'idle' | 'ready' | 'error';
  offlineLastError: string;
  lastError: string;
}

export interface DesktopVoiceStatus {
  supported: boolean;
  listening: boolean;
  mode: 'cloud' | 'local';
  voicePhase: 'dictation' | 'wake';
  cloudReady: boolean;
  cloudKeySet: boolean;
  channelMode: 'direct' | 'server_relay';
  serverSyncBound: boolean;
  serverRelayAvailable: boolean;
  serverRelayReason: string;
  dailyRemainingSeconds?: number;
  dailyLimitSeconds?: number;
  modelReady: boolean;
  downloading: boolean;
  downloadProgress: number;
  downloadMessage: string;
  modelDir: string;
  runtimeAvailable: boolean;
  runtimeReason: string;
  wakeWatchAvailable: boolean;
  diagnostics?: DesktopVoiceMainDiagnostics;
}

export interface DesktopVoiceAsrEvent {
  type:
    | 'started'
    | 'partial'
    | 'segment'
    | 'finished'
    | 'modeChange'
    | 'wakeDetected'
    | 'error'
    | 'stateChange'
    | 'downloadProgress';
  text?: string;
  seq?: number;
  mode?: 'cloud' | 'local';
  message?: string;
  code?: string;
  kind?: 'wake' | 'resume';
  listening?: boolean;
  voicePhase?: 'dictation' | 'wake';
  progress?: number;
  ready?: boolean;
  downloadedBytes?: number;
  totalBytes?: number;
}

export interface PerioDesktopApi {
  configGet(): Promise<AuthConfig>;
  authStatus(): Promise<DesktopAuthStatus>;
  authRegister(username: string, password: string): Promise<{ user: AuthUser }>;
  authCreateUser(username: string, password: string): Promise<{ user: AuthUser }>;
  authLogin(idOrUsername: string, password: string): Promise<{ user: AuthUser }>;
  authLogout(): Promise<{ ok: boolean }>;
  authChangePassword(current: string, next: string): Promise<{ ok: boolean }>;
  authDeleteUser(password: string): Promise<{ ok: boolean }>;
  patientsList(q: string, limit: number, offset: number): Promise<PatientPage>;
  patientsGet(id: string): Promise<PatientDetail>;
  patientsCreate(payload: PatientPayload): Promise<PatientDetail>;
  patientsUpdate(id: string, payload: PatientUpdatePayload): Promise<PatientDetail>;
  patientsDelete(id: string): Promise<{ deleted: boolean }>;
  patientsBatchExport(ids: string[], auditMeta?: PackageAuditMeta): Promise<PatientExportPackage>;
  patientsBatchImport(payload: {
    package: PatientExportPackage;
    conflict_strategy: PatientImportConflictStrategy;
    audit_meta?: PackageAuditMeta;
  }): Promise<PatientBatchImportResult>;
  patientsBatchDelete(ids: string[]): Promise<{ deleted: number; charts: number }>;
  chartsCreate(patientId: string, payload: ChartPayload): Promise<ChartDetail>;
  chartsGet(id: string): Promise<ChartDetail>;
  chartsUpdate(id: string, payload: ChartUpdatePayload): Promise<ChartDetail>;
  chartsDelete(id: string): Promise<{ deleted: boolean }>;
  // Merged views: same names/signatures as the api layer (camelCase
  // record fields), backed by the local SQLite merged_views table.
  // The mergedViews* spellings are the current preload names; wrappers
  // below accept either until the contract is unified.
  fetchMergedViews?: (patientId: string) => Promise<MergedViewRecord[]>;
  createMergedView?: (
    patientId: string,
    payload: MergedViewCreatePayload
  ) => Promise<MergedViewRecord>;
  updateMergedView?: (
    id: string,
    payload: MergedViewUpdatePayload
  ) => Promise<MergedViewRecord>;
  deleteMergedView?: (
    id: string,
    payload?: MergedViewDeletePayload
  ) => Promise<{ deleted: boolean }>;
  mergedViewsList?: (patientId: string) => Promise<unknown>;
  mergedViewsCreate?: (patientId: string, payload: unknown) => Promise<unknown>;
  mergedViewsUpdate?: (id: string, payload: unknown) => Promise<unknown>;
  mergedViewsDelete?: (id: string) => Promise<{ deleted: boolean }>;
  auditPatient(id: string, limit: number): Promise<{ items: AuditEventItem[] }>;
  auditChart(id: string, limit: number): Promise<{ items: AuditEventItem[] }>;
  auditRecord(id: string, action: string): Promise<{ recorded: boolean }>;
  syncStatus(): Promise<SyncStatus>;
  syncLogin(intent?: SyncLoginIntent): Promise<SyncLoginResult>;
  syncCancelLogin(): Promise<{ ok: boolean; cancelled: boolean }>;
  syncLogout(): Promise<{ ok: boolean }>;
  syncGetServerUrl(): Promise<string>;
  syncSetServerUrl(url: string): Promise<string>;
  syncDiscardRebind(): Promise<{ ok: boolean; discarded: boolean }>;
  syncGetSetting<T = unknown>(key: SyncSettingKey): Promise<SyncUserSettingRow<T> | null>;
  syncSetSetting<T = unknown>(key: SyncSettingKey, value: T): Promise<SyncUserSettingRow<T> | null>;
  syncNow(): Promise<SyncEngineStatus>;
  syncEngineStatus(): Promise<SyncEngineStatus>;
  syncConflicts(options?: { unreadOnly?: boolean; limit?: number }): Promise<SyncConflictItem[]>;
  syncMarkConflictRead(id?: string): Promise<{ ok: boolean; updated: number }>;
  syncRetryFailed(id?: string): Promise<{ ok: boolean; retried: number }>;
  syncDiscardFailed(id?: string): Promise<{ ok: boolean; discarded: number }>;
  syncPreflight(): Promise<SyncPreflightSummary | null>;
  syncPreparePreflightReset(): Promise<SyncConfirmPrepare>;
  syncResolvePreflight(
    choice: SyncPreflightChoice,
    options?: { token?: string; confirmText?: string }
  ): Promise<{ ok: boolean; state: SyncBindingState }>;
  syncPrepareRebind(): Promise<SyncRebindPrepare>;
  syncConfirmRebind(
    token: string,
    confirmText: string
  ): Promise<{ ok: boolean; state: SyncBindingState; bindingEpoch: number }>;
  onSyncStatus(callback: (status: SyncEngineStatus) => void): () => void;
  onSyncDataChanged(callback: (info: SyncDataChangedInfo) => void): () => void;
  consumePendingOpen(): Promise<HospitalOpenRequest | null>;
  onOpenPatient(callback: (request: HospitalOpenRequest) => void): () => void;
  voiceStatus?: (options?: { checkServer?: boolean }) => Promise<DesktopVoiceStatus>;
  voiceSetApiKey?: (apiKey: string) => Promise<{ cloudKeySet: boolean; cloudReady: boolean }>;
  voiceSetChannelMode?: (mode: 'direct' | 'server_relay') => Promise<{ channelMode: 'direct' | 'server_relay' }>;
  voiceModelDownload?: () => Promise<{ ready: boolean; cancelled?: boolean; error?: string; modelDir: string }>;
  voiceModelCancel?: () => Promise<{ cancelled: boolean }>;
  voiceModelDelete?: () => Promise<{ deleted: boolean }>;
  voiceAsrStart?: (options?: { phase?: 'dictation' | 'wake' }) => Promise<{ started: boolean; wakeWatchAvailable?: boolean; mode?: 'cloud' | 'local' }>;
  voiceAsrPause?: () => Promise<{ paused: boolean; cloudDisconnected: boolean; wakeWatchAvailable: boolean }>;
  voiceAsrStop?: () => Promise<{ text: string }>;
  voiceAsrSetEchoGated?: (gated: boolean) => Promise<{ ok: boolean }>;
  voiceAsrSendPcm?: (pcm16: ArrayBuffer) => void;
  onVoiceAsrEvent?: (callback: (ev: DesktopVoiceAsrEvent) => void) => () => void;
  dslExtList?: () => Promise<import('../dslExtensions').AvailableDslExtensionItem[]>;
  dslExtFetchRegistry?: (options?: { forceRefresh?: boolean }) => Promise<DesktopRegistryCatalogResponse>;
  dslExtInstallFromRegistry?: (
    extId: string,
    options?: { expectedVersion?: string },
  ) => Promise<import('../dslExtensions').AvailableDslExtensionItem & { reconsent_required?: boolean }>;
  dslExtPickFile?: () => Promise<string | null>;
  dslExtImportFile?: (filePath: string) => Promise<import('../dslExtensions').AvailableDslExtensionItem & { reconsent_required?: boolean }>;
  dslExtImportBase64?: (base64: string) => Promise<import('../dslExtensions').AvailableDslExtensionItem & { reconsent_required?: boolean }>;
  dslExtInstallUrl?: (url: string) => Promise<import('../dslExtensions').AvailableDslExtensionItem & { reconsent_required?: boolean }>;
  dslExtEnable?: (
    extId: string,
    payload: { consent_accepted: boolean; consent_text_sha256: string },
  ) => Promise<{ ok: boolean; enabled: boolean; extension_id: string; version: string }>;
  dslExtDisable?: (extId: string) => Promise<{ ok: boolean; enabled: boolean; extension_id: string }>;
  dslExtRollback?: (extId: string) => Promise<{ ok: boolean; extension_id: string; version: string }>;
  dslExtUninstall?: (extId: string) => Promise<{ ok: boolean; extension_id: string }>;
  dslExtReadPackage?: (extId: string) => Promise<{
    extension_id: string;
    version: string;
    package_sha256: string;
    trust_level: 'official' | 'custom';
    base64: string;
  }>;
}

declare global {
  interface Window {
    perioApi?: PerioDesktopApi;
  }
}

function api(): PerioDesktopApi {
  if (!window.perioApi) throw new Error('桌面数据接口不可用');
  return window.perioApi;
}

function unsupported(): never {
  throw new Error('桌面端不支持此操作');
}

export function fetchPatientsPage(
  q: string,
  limit: number,
  offset: number
): Promise<PatientPage> {
  return api().patientsList(q, limit, offset);
}

export function fetchPatient(id: string): Promise<PatientDetail> {
  return api().patientsGet(id);
}

export function createPatient(payload: PatientPayload): Promise<PatientDetail> {
  return api().patientsCreate(payload);
}

export function updatePatient(id: string, payload: PatientUpdatePayload): Promise<PatientDetail> {
  return api().patientsUpdate(id, payload);
}

export function deletePatient(id: string): Promise<{ deleted: boolean }> {
  return api().patientsDelete(id);
}

export function exportPatients(
  ids: string[],
  auditMeta?: PackageAuditMeta
): Promise<PatientExportPackage> {
  return api().patientsBatchExport(ids, auditMeta);
}

export function importPatients(
  pkg: PatientExportPackage,
  conflictStrategy: PatientImportConflictStrategy,
  _holderId?: string,
  auditMeta?: PackageAuditMeta
): Promise<PatientBatchImportResult> {
  return api().patientsBatchImport({
    package: pkg,
    conflict_strategy: conflictStrategy,
    ...(auditMeta ? { audit_meta: auditMeta } : {}),
  });
}

export function deletePatientsBatch(ids: string[]): Promise<{ deleted: number; charts: number }> {
  return api().patientsBatchDelete(ids);
}

export function createPatientChart(
  patientId: string,
  payload: ChartPayload
): Promise<ChartDetail> {
  return api().chartsCreate(patientId, payload);
}

export function fetchChart(id: string): Promise<ChartDetail> {
  return api().chartsGet(id);
}

export function updateChart(id: string, payload: ChartUpdatePayload): Promise<ChartDetail> {
  return api().chartsUpdate(id, payload);
}

export function deleteChart(id: string): Promise<{ deleted: boolean }> {
  return api().chartsDelete(id);
}

export async function fetchMergedViews(patientId: string): Promise<MergedViewRecord[]> {
  const a = api();
  const fn = a.fetchMergedViews ?? a.mergedViewsList;
  if (!fn) throw new Error('桌面数据接口不可用：合并视图');
  return normalizeMergedViewList(await fn(patientId));
}

export async function createMergedView(
  patientId: string,
  payload: MergedViewCreatePayload
): Promise<MergedViewRecord> {
  const a = api();
  const fn = a.createMergedView ?? a.mergedViewsCreate;
  if (!fn) throw new Error('桌面数据接口不可用：合并视图');
  const record = normalizeMergedViewRecord(await fn(patientId, payload));
  if (!record) throw new Error('创建合并视图失败：桌面端未返回合并视图');
  return record;
}

export async function updateMergedView(
  id: string,
  payload: MergedViewUpdatePayload
): Promise<MergedViewRecord> {
  const a = api();
  const fn = a.updateMergedView ?? a.mergedViewsUpdate;
  if (!fn) throw new Error('桌面数据接口不可用：合并视图');
  // The desktop store reads expected_version; camelCase is accepted for
  // the other fields. Send both spellings of the version guard.
  const wire = { ...payload, expected_version: payload.expectedVersion };
  const record = normalizeMergedViewRecord(await fn(id, wire));
  if (!record) throw new Error('更新合并视图失败：桌面端未返回合并视图');
  return record;
}

export function deleteMergedView(
  id: string,
  payload?: MergedViewDeletePayload
): Promise<{ deleted: boolean }> {
  const a = api();
  if (a.deleteMergedView) return a.deleteMergedView(id, payload);
  if (a.mergedViewsDelete) return a.mergedViewsDelete(id);
  throw new Error('桌面数据接口不可用：合并视图');
}

export function fetchPatientAudit(id: string): Promise<{ items: AuditEventItem[] }> {
  return api().auditPatient(id, 100);
}

export function fetchChartAudit(id: string): Promise<{ items: AuditEventItem[] }> {
  return api().auditChart(id, 100);
}

export function recordChartAuditEvent(
  id: string,
  action: 'export.qr' | 'export.perio' | 'print'
): Promise<{ recorded: boolean }> {
  return api().auditRecord(id, action);
}

// Desktop is local-only: no edit lock, always the editor.
export function acquirePatientLock(_id: string, holderId: string): Promise<PatientLockState> {
  return Promise.resolve({ locked: true, holder_id: holderId });
}

export function heartbeatPatientLock(_id: string, holderId: string): Promise<PatientLockState> {
  return Promise.resolve({ locked: true, holder_id: holderId });
}

export function releasePatientLock(): Promise<PatientLockState> {
  return Promise.resolve({ locked: false });
}

export function fetchAuthConfig(): Promise<AuthConfig> {
  return api().configGet();
}

export async function fetchMe(): Promise<{ authMode: string; user: AuthUser | null }> {
  const status = await api().authStatus();
  return { authMode: 'local', user: status.user };
}

export function login(username: string, password: string): Promise<{ user: AuthUser }> {
  return api().authLogin(username, password);
}

export function fetchCaptcha(): Promise<{ captcha_id: string; image_base64: string }> {
  return unsupported();
}

export function sendRegisterCode(): Promise<{ cooldown?: number }> {
  return unsupported();
}

export async function register(
  username: string,
  _email: string,
  password: string
): Promise<{ user: AuthUser; pending: boolean }> {
  const { user } = await api().authRegister(username, password);
  return { user, pending: false };
}

export function logout(): Promise<{ ok: boolean }> {
  return api().authLogout();
}

export function changePassword(current: string, next: string): Promise<{ ok: boolean }> {
  return api().authChangePassword(current, next);
}

export async function fetchDesktopUsers(): Promise<DesktopLocalUser[]> {
  return (await api().authStatus()).users;
}

/** Create a local user (password may be empty) and log in as them. */
export function createDesktopUser(
  username: string,
  password: string
): Promise<{ user: AuthUser }> {
  return api().authCreateUser(username, password);
}

/** Log in from the user list; empty-password users need no password. */
export function loginDesktopUser(
  userId: string,
  password: string
): Promise<{ user: AuthUser }> {
  return api().authLogin(userId, password);
}

export function deleteDesktopUser(password: string): Promise<{ ok: boolean }> {
  return api().authDeleteUser(password);
}

export function fetchAdminUsers(): Promise<{ items: AuthUser[] }> {
  return unsupported();
}

export function adminApproveUser(): Promise<{ user: AuthUser }> {
  return unsupported();
}

export function adminRejectUser(): Promise<{ user: AuthUser }> {
  return unsupported();
}

export function adminPatchUser(): Promise<{ user: AuthUser }> {
  return unsupported();
}

export function adminResetPassword(): Promise<{ ok: boolean }> {
  return unsupported();
}

export function fetchAdminSettings(): Promise<AdminSettings> {
  return unsupported();
}

export function updateAdminSettings(): Promise<AdminSettings> {
  return unsupported();
}

// SSO is web-only this phase; desktop never shows or triggers it.
export function fetchSsoStatus(): Promise<SsoStatus> {
  return Promise.resolve({ enabled: false, provider_name: 'Gingiva' });
}

export function ssoStart(): Promise<{ url: string }> {
  return unsupported();
}

export function ssoFinish(): Promise<SsoFinishResult> {
  return unsupported();
}

export function ssoBindExisting(): Promise<SsoBindResult> {
  return unsupported();
}

export function ssoCreateAccount(): Promise<SsoBindResult> {
  return unsupported();
}

export function fetchAdminAudit(): Promise<never> {
  return unsupported();
}

export function purgeAdminAudit(): Promise<never> {
  return unsupported();
}

export function fetchAccountAuditLogs(): Promise<never> {
  return unsupported();
}

export function consumePendingHospitalOpen(): Promise<HospitalOpenRequest | null> {
  return api().consumePendingOpen();
}

export function onHospitalOpenPatient(
  callback: (request: HospitalOpenRequest) => void
): () => void {
  return api().onOpenPatient(callback);
}

export function syncStatus(): Promise<SyncStatus> {
  return api().syncStatus();
}

export function syncLogin(intent?: SyncLoginIntent): Promise<SyncLoginResult> {
  return api().syncLogin(intent);
}

export function syncCancelLogin(): Promise<{ ok: boolean; cancelled: boolean }> {
  return api().syncCancelLogin();
}

export function syncLogout(): Promise<{ ok: boolean }> {
  return api().syncLogout();
}

export function syncGetServerUrl(): Promise<string> {
  return api().syncGetServerUrl();
}

export function syncSetServerUrl(url: string): Promise<string> {
  return api().syncSetServerUrl(url);
}

export function syncDiscardRebind(): Promise<{ ok: boolean; discarded: boolean }> {
  return api().syncDiscardRebind();
}

export function syncGetSetting<T = unknown>(
  key: SyncSettingKey
): Promise<SyncUserSettingRow<T> | null> {
  return api().syncGetSetting<T>(key);
}

export function syncSetSetting<T = unknown>(
  key: SyncSettingKey,
  value: T
): Promise<SyncUserSettingRow<T> | null> {
  return api().syncSetSetting<T>(key, value);
}

export function syncNow(): Promise<SyncEngineStatus> {
  return api().syncNow();
}

export function syncEngineStatus(): Promise<SyncEngineStatus> {
  return api().syncEngineStatus();
}

export function syncConflicts(options?: {
  unreadOnly?: boolean;
  limit?: number;
}): Promise<SyncConflictItem[]> {
  return api().syncConflicts(options);
}

export function syncMarkConflictRead(id?: string): Promise<{ ok: boolean; updated: number }> {
  return api().syncMarkConflictRead(id);
}

export function syncRetryFailed(id?: string): Promise<{ ok: boolean; retried: number }> {
  return api().syncRetryFailed(id);
}

export function syncDiscardFailed(id?: string): Promise<{ ok: boolean; discarded: number }> {
  return api().syncDiscardFailed(id);
}

export function syncPreflight(): Promise<SyncPreflightSummary | null> {
  return api().syncPreflight();
}

export function syncPreparePreflightReset(): Promise<SyncConfirmPrepare> {
  return api().syncPreparePreflightReset();
}

export function syncResolvePreflight(
  choice: SyncPreflightChoice,
  options?: { token?: string; confirmText?: string }
): Promise<{ ok: boolean; state: SyncBindingState }> {
  return api().syncResolvePreflight(choice, options);
}

export function syncPrepareRebind(): Promise<SyncRebindPrepare> {
  return api().syncPrepareRebind();
}

export function syncConfirmRebind(
  token: string,
  confirmText: string
): Promise<{ ok: boolean; state: SyncBindingState; bindingEpoch: number }> {
  return api().syncConfirmRebind(token, confirmText);
}

export function onSyncStatus(callback: (status: SyncEngineStatus) => void): () => void {
  return api().onSyncStatus(callback);
}

export function onSyncDataChanged(callback: (info: SyncDataChangedInfo) => void): () => void {
  return api().onSyncDataChanged(callback);
}
