// Data layer: one interface, two transports. In the Electron desktop app
// window.perioApi exists and calls go over IPC to local SQLite; in the
// browser they go over HTTP to the FastAPI backend.
import type { ChartData, PerioItem } from '@kqstone/perio-chart';
import type { SmokingStatus, SystemicFactor } from '../pra';
import * as desktop from './desktop';
import * as http from './http';

export type { SmokingStatus, SystemicFactor };
export { ApiError } from './http';

export type Gender = 'male' | 'female' | '';

export interface PatientSummary {
  id: string;
  record_no: string;
  name: string;
  gender: Gender;
  birth_date: string;
  phone: string;
  id_card: string;
  version: number;
  created_at: string;
  updated_at: string;
  chart_count: number;
  last_chart_date: string | null;
}

export interface ChartSummary {
  id: string;
  patient_id: string;
  chart_date: string;
  bone_loss_percent: number | null;
  smoking: SmokingStatus;
  smoking_cigs_per_day?: number | null;
  systemic: SystemicFactor;
  hba1c?: number | null;
  /** Entry items shown for this chart; null = all. */
  visible_items: PerioItem[] | null;
  /** Set when this chart was saved as a sync conflict copy of another chart. */
  conflict_of_id?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface PatientDetail {
  id: string;
  record_no: string;
  name: string;
  gender: Gender;
  birth_date: string;
  phone: string;
  id_card: string;
  /** Basic-info optimistic-lock version (chart saves do not bump it). */
  version: number;
  created_at: string;
  updated_at: string;
  charts: ChartSummary[];
}

export interface ChartDetail extends ChartSummary {
  patient_name: string;
  patient_record_no: string;
  data: ChartData;
}

export interface PatientPayload {
  name: string;
  gender: Gender;
  birth_date: string;
  record_no: string;
  phone?: string;
  id_card?: string;
}

export interface PatientUpdatePayload extends PatientPayload {
  expected_version?: number;
  lock_holder_id?: string;
}

export type PatientImportConflictStrategy = 'skip' | 'overwrite' | 'rename';

export interface PackageAuditMeta {
  export_format?: 'perio-pkg-v1' | 'perio-dsl-v2';
  import_format?: string;
  package_sha256?: string;
  compressed?: boolean;
  pii_encrypted?: boolean;
}

export interface PatientExportPackage {
  format: 'perio-chart-patient-export';
  /** v1: charts only. v2: charts carry `export_id`, patients may carry
   * `merged_views` referencing those package-local ids. v3: adds optional
   * KTW/SUP fields on ToothData. v4: explicit null unexamined states for
   * BOP/SUP (single-side) and PI (per-site). Export produces v4; import accepts v1..v4. */
  schema_version: 1 | 2 | 3 | 4;
  exported_at?: string;
  patients: Array<{
    record_no: string;
    name: string;
    gender: Gender;
    birth_date: string;
    phone?: string;
  id_card?: string;
    charts: Array<{
      /** Package-local reference (v2), only valid inside this patient. */
      export_id?: string;
      chart_date: string;
      data: ChartData;
      bone_loss_percent: number | null;
      smoking: SmokingStatus;
      smoking_cigs_per_day?: number | null;
      systemic: SystemicFactor;
      hba1c?: number | null;
      visible_items?: PerioItem[] | null;
    }>;
    /** Merged-view rules (v2); no collapsed, no derived snapshot. */
    merged_views?: Array<{
      source_refs: string[];
      display_date: string;
      strategy: 'worst' | 'latest' | 'earliest';
      resolutions: Record<string, string>;
    }>;
  }>;
}

export interface PatientBatchImportResult {
  imported: number;
  overwritten: number;
  renamed: number;
  skipped: number;
  charts: number;
  details: Array<{
    record_no: string;
    status: string;
    saved_record_no?: string;
    charts?: number;
    message?: string;
  }>;
}

export interface DslAuditExtensionItem {
  id: string;
  version: string;
  package_sha256?: string;
  impact: 'none' | 'derived' | 'synthetic';
  patch_count: number;
}

export interface DslAuditMeta {
  dsl_version: number;
  dsl_source?: 'manual' | 'llm' | 'voice';
  patch_count?: number;
  dsl_sha256?: string;
  extensions_used?: DslAuditExtensionItem[];
  synthetic_data?: boolean;
}

export interface ChartPayload {
  chart_date: string;
  data?: ChartData;
  copy_from_chart_id?: string;
  inherit_tooth_types?: boolean;
  bone_loss_percent?: number | null;
  smoking?: SmokingStatus;
  smoking_cigs_per_day?: number | null;
  systemic?: SystemicFactor;
  hba1c?: number | null;
  visible_items?: PerioItem[] | null;
  audit_source?: string;
  dsl_meta?: DslAuditMeta;
  lock_holder_id?: string;
}

export interface ChartUpdatePayload {
  chart_date?: string;
  data?: ChartData;
  bone_loss_percent?: number | null;
  smoking?: SmokingStatus;
  smoking_cigs_per_day?: number | null;
  systemic?: SystemicFactor;
  hba1c?: number | null;
  visible_items?: PerioItem[] | null;
  expected_version?: number;
  lock_holder_id?: string;
  audit_source?: string;
  dsl_meta?: DslAuditMeta;
  force_overwrite?: boolean;
}

export interface AuditChange {
  path: string;
  label: string;
  old: unknown;
  new: unknown;
}

export interface AuditEventItem {
  id: string;
  occurred_at: string;
  actor_name: string;
  actor_role: string;
  patient_id: string | null;
  chart_id: string | null;
  entity_type: string;
  action: string;
  summary: string;
  changes: AuditChange[];
  metadata: Record<string, unknown>;
  base_version: number | null;
  new_version: number | null;
  snapshot_id: string | null;
}

export interface AdminAuditEventItem extends AuditEventItem {
  owner_id: string;
  actor_user_id: string | null;
  ip: string | null;
  user_agent: string | null;
}

export interface AdminAuditPage {
  items: AdminAuditEventItem[];
  next_cursor: { cursor_at: string; cursor_id: string } | null;
}

export interface AccountAuditItem {
  id: string;
  user_id: string | null;
  event: string;
  ip: string | null;
  device_name: string | null;
  meta: unknown;
  created_at: string;
}

export interface PatientLockState {
  locked: boolean;
  holder_id?: string;
  expires_at?: string;
  ttl_seconds?: number;
  took_over?: boolean;
  forced?: boolean;
}

export interface PatientPage {
  items: PatientSummary[];
  total: number;
  hasMore: boolean;
}

export interface AuthConfig {
  authMode: 'none' | 'local';
  allowRegister: boolean;
  requireApproval: boolean;
  emailCodeRequired?: boolean;
  emailCodeAvailable?: boolean;
  /** Server-side Web ASR relay availability (D9A: hides Web voice entry when false). */
  voiceAsrAvailable?: boolean;
  /** Desktop main-process runtime voice switch (PERIO_VOICE_ENABLED). Default false. */
  voiceEnabled?: boolean;
  /** Desktop local multi-user accounts (Electron only). */
  desktop?: boolean;
  hasUser?: boolean;
  dbPath?: string;
}

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  is_admin: boolean;
  is_active: boolean;
  approval_status: 'pending' | 'approved' | 'rejected';
  full_name?: string | null;
  institution?: string | null;
  gender?: string | null;
  birth_year_month?: string | null;
  password_set?: boolean;
  /** Desktop local user: whether a password is set (empty = click login). */
  has_password?: boolean;
}

/** One entry on the desktop startup user list. */
export interface DesktopLocalUser {
  id: string;
  username: string;
  hasPassword: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AdminSettings {
  requireApproval: boolean;
  allowRegister: boolean;
}

export interface SsoStatus {
  enabled: boolean;
  provider_name: string;
}

export interface SsoBindRequired {
  status: 'bind_required';
  bind_ticket: string;
  expires_in: number;
  identity: { email: string; name: string; email_verified: boolean };
  email_match: boolean;
  has_email_conflict: boolean;
}

export type SsoFinishResult =
  | { status: 'ok'; access_token: string; token_type: string }
  | { status: 'bound'; bound: boolean }
  | SsoBindRequired;

export type SsoBindResult =
  | { status: 'ok'; access_token: string; token_type: string }
  | { status: 'pending'; user: AuthUser };

const impl = typeof window !== 'undefined' && window.perioApi ? desktop : http;

export function genderLabel(gender: string): string {
  if (gender === 'male') return '男';
  if (gender === 'female') return '女';
  return '未知';
}

export function formatAge(birthDate: string): string | null {
  if (!birthDate) return null;
  const birth = new Date(`${birthDate}T00:00:00`);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const monthDiff = now.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < birth.getDate())) {
    age -= 1;
  }
  return age >= 0 ? `${age}岁` : null;
}

export async function fetchPatients(q = ''): Promise<PatientSummary[]> {
  const page = await impl.fetchPatientsPage(q, 100, 0);
  return page.items || [];
}

/** Paged patient list (newest first); q is a substring match on name/record_no. */
export function fetchPatientsPage(
  q: string,
  limit: number,
  offset: number,
  signal?: AbortSignal
): Promise<PatientPage> {
  return impl === http
    ? http.fetchPatientsPage(q, limit, offset, signal)
    : desktop.fetchPatientsPage(q, limit, offset);
}

export const fetchPatient = impl.fetchPatient;
export const createPatient = impl.createPatient;
export const updatePatient = impl.updatePatient;
export const deletePatient = impl.deletePatient;
export const exportPatients = impl.exportPatients;
export const importPatients = impl.importPatients;
export const deletePatientsBatch = impl.deletePatientsBatch;
export const createPatientChart = impl.createPatientChart;
export const fetchChart = impl.fetchChart;
export const updateChart = impl.updateChart;
export const deleteChart = impl.deleteChart;
// Merged views (persisted derivation rules; see mergeCharts.ts for the
// record/payload contract). HTTP: GET/POST /patients/{id}/merged-views,
// PATCH/DELETE /merged-views/{id}; desktop: window.perioApi same names.
export type {
  MergedViewCreatePayload,
  MergedViewDeletePayload,
  MergedViewRecord,
  MergedViewUpdatePayload,
} from '../mergeCharts';
export const fetchMergedViews = impl.fetchMergedViews;
export const createMergedView = impl.createMergedView;
export const updateMergedView = impl.updateMergedView;
export const deleteMergedView = impl.deleteMergedView;
export const acquirePatientLock = impl.acquirePatientLock;
export const heartbeatPatientLock = impl.heartbeatPatientLock;
export const releasePatientLock = impl.releasePatientLock;
export const fetchPatientAudit = impl.fetchPatientAudit;
export const consumePendingHospitalOpen = impl.consumePendingHospitalOpen;
export const onHospitalOpenPatient = impl.onHospitalOpenPatient;
export type {
  HospitalOpenRequest,
  SyncAccountInfo,
  SyncBindingState,
  SyncConfirmPrepare,
  SyncConflictItem,
  SyncDataChangedInfo,
  SyncEngineStatus,
  SyncEntityCounts,
  SyncFailedItem,
  SyncInventoryCounts,
  SyncLoginIntent,
  SyncLoginResult,
  SyncPendingRebindSummary,
  SyncPreflightChoice,
  SyncPreflightSummary,
  SyncRebindPrepare,
  SyncSettingKey,
  SyncStatus,
  SyncUserSettingRow,
} from './desktop';
import type {
  SyncBindingState,
  SyncConflictItem,
  SyncDataChangedInfo,
  SyncEngineStatus,
  SyncLoginIntent,
  SyncLoginResult,
  SyncPreflightChoice,
  SyncSettingKey,
  SyncUserSettingRow,
} from './desktop';
export const syncStatus = impl.syncStatus;
export function syncLogin(intent?: SyncLoginIntent): Promise<SyncLoginResult> {
  return impl === desktop ? desktop.syncLogin(intent) : http.syncLogin();
}
export const syncCancelLogin = impl.syncCancelLogin;
export const syncLogout = impl.syncLogout;
export const syncGetServerUrl = impl.syncGetServerUrl;
export function syncSetServerUrl(url: string): Promise<string> {
  return impl === desktop ? desktop.syncSetServerUrl(url) : http.syncSetServerUrl();
}
export const syncDiscardRebind = impl.syncDiscardRebind;
export function syncGetSetting<T = unknown>(
  key: SyncSettingKey
): Promise<SyncUserSettingRow<T> | null> {
  return impl === desktop ? desktop.syncGetSetting<T>(key) : Promise.resolve(null);
}
export function syncSetSetting<T = unknown>(
  key: SyncSettingKey,
  value: T
): Promise<SyncUserSettingRow<T> | null> {
  return impl === desktop ? desktop.syncSetSetting<T>(key, value) : Promise.resolve(null);
}
export const syncNow = impl.syncNow;
export const syncEngineStatus = impl.syncEngineStatus;
export function syncConflicts(options?: {
  unreadOnly?: boolean;
  limit?: number;
}): Promise<SyncConflictItem[]> {
  return impl === desktop ? desktop.syncConflicts(options) : Promise.resolve([]);
}
export function syncMarkConflictRead(id?: string): Promise<{ ok: boolean; updated: number }> {
  return impl === desktop ? desktop.syncMarkConflictRead(id) : http.syncMarkConflictRead();
}
export function syncRetryFailed(id?: string): Promise<{ ok: boolean; retried: number }> {
  return impl === desktop ? desktop.syncRetryFailed(id) : http.syncRetryFailed();
}
export function syncDiscardFailed(id?: string): Promise<{ ok: boolean; discarded: number }> {
  return impl === desktop ? desktop.syncDiscardFailed(id) : http.syncDiscardFailed();
}
export const syncPreflight = impl.syncPreflight;
export const syncPreparePreflightReset = impl.syncPreparePreflightReset;
export function syncResolvePreflight(
  choice: SyncPreflightChoice,
  options?: { token?: string; confirmText?: string }
): Promise<{ ok: boolean; state: SyncBindingState }> {
  return impl === desktop
    ? desktop.syncResolvePreflight(choice, options)
    : http.syncResolvePreflight();
}
export const syncPrepareRebind = impl.syncPrepareRebind;
export function syncConfirmRebind(
  token: string,
  confirmText: string
): Promise<{ ok: boolean; state: SyncBindingState; bindingEpoch: number }> {
  return impl === desktop
    ? desktop.syncConfirmRebind(token, confirmText)
    : http.syncConfirmRebind();
}
export function onSyncStatus(callback: (status: SyncEngineStatus) => void): () => void {
  return impl === desktop ? desktop.onSyncStatus(callback) : http.onSyncStatus();
}
export function onSyncDataChanged(callback: (info: SyncDataChangedInfo) => void): () => void {
  return impl === desktop ? desktop.onSyncDataChanged(callback) : http.onSyncDataChanged();
}
export const fetchChartAudit = impl.fetchChartAudit;
export const recordChartAuditEvent = impl.recordChartAuditEvent;

/** Best-effort lock release on page close; no-op on desktop. */
export function releasePatientLockBeacon(id: string, holderId: string): void {
  if (impl === http) http.releasePatientLockBeacon(id, holderId);
}

export const fetchAuthConfig = impl.fetchAuthConfig;
export type { WebVoiceStatus } from './http';
export function fetchVoiceStatus(): Promise<import('./http').WebVoiceStatus> {
  return impl === http
    ? http.fetchVoiceStatus()
    : Promise.resolve({
        available: false,
        relayEnabled: false,
        keyConfigured: false,
        whitelisted: false,
        reason: '',
        dailyLimitSeconds: 0,
        dailyUsedSeconds: 0,
        dailyRemainingSeconds: 0,
        maxSessionSeconds: 0,
        idleTimeoutSeconds: 0,
      });
}
export const fetchMe = impl.fetchMe;
export const login = impl.login;
export const fetchCaptcha = impl.fetchCaptcha;
export const sendRegisterCode = impl.sendRegisterCode;
export const register = impl.register;
export const logout = impl.logout;
export const changePassword = impl.changePassword;
export const fetchDesktopUsers = impl.fetchDesktopUsers;
export const createDesktopUser = impl.createDesktopUser;
export const loginDesktopUser = impl.loginDesktopUser;
export const deleteDesktopUser = impl.deleteDesktopUser;
export const fetchAdminUsers = impl.fetchAdminUsers;
export const adminApproveUser = impl.adminApproveUser;
export const adminRejectUser = impl.adminRejectUser;
export const adminPatchUser = impl.adminPatchUser;
export const adminResetPassword = impl.adminResetPassword;
export const fetchAdminSettings = impl.fetchAdminSettings;
export const updateAdminSettings = impl.updateAdminSettings;
export const fetchAdminAudit = impl.fetchAdminAudit;
export const purgeAdminAudit = impl.purgeAdminAudit;
export const fetchAccountAuditLogs = impl.fetchAccountAuditLogs;
export const fetchSsoStatus = impl.fetchSsoStatus;
export const ssoStart = impl.ssoStart;
export const ssoFinish = impl.ssoFinish;
export const ssoBindExisting = impl.ssoBindExisting;
export const ssoCreateAccount = impl.ssoCreateAccount;

/** Desktop (Electron) has no SSO this phase; AuthGate also guards on it. */
export const isDesktopApp = typeof window !== 'undefined' && !!window.perioApi;

/** Whether a local Bearer token exists (portal ?sso=auto gate). */
export function hasAuthToken(): boolean {
  return !isDesktopApp && !!http.getToken();
}
