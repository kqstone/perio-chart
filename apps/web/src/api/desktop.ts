// Desktop implementation: Electron preload exposes window.perioApi, which
// talks to the main-process SQLite store over IPC. No login on desktop.
import type {
  AdminSettings,
  AuditEventItem,
  AuthConfig,
  AuthUser,
  ChartDetail,
  ChartLockState,
  ChartPayload,
  ChartUpdatePayload,
  PatientDetail,
  PatientPage,
  PatientBatchImportResult,
  PatientExportPackage,
  PatientImportConflictStrategy,
  PatientPayload,
  SsoBindResult,
  SsoFinishResult,
  SsoStatus,
} from './index';

export interface PerioDesktopApi {
  configGet(): Promise<AuthConfig>;
  patientsList(q: string, limit: number, offset: number): Promise<PatientPage>;
  patientsGet(id: string): Promise<PatientDetail>;
  patientsCreate(payload: PatientPayload): Promise<PatientDetail>;
  patientsUpdate(id: string, payload: PatientPayload): Promise<PatientDetail>;
  patientsDelete(id: string): Promise<{ deleted: boolean }>;
  patientsBatchExport(ids: string[]): Promise<PatientExportPackage>;
  patientsBatchImport(payload: {
    package: PatientExportPackage;
    conflict_strategy: PatientImportConflictStrategy;
  }): Promise<PatientBatchImportResult>;
  patientsBatchDelete(ids: string[]): Promise<{ deleted: number; charts: number }>;
  chartsCreate(patientId: string, payload: ChartPayload): Promise<ChartDetail>;
  chartsGet(id: string): Promise<ChartDetail>;
  chartsUpdate(id: string, payload: ChartUpdatePayload): Promise<ChartDetail>;
  chartsDelete(id: string): Promise<{ deleted: boolean }>;
  auditPatient(id: string, limit: number): Promise<{ items: AuditEventItem[] }>;
  auditChart(id: string, limit: number): Promise<{ items: AuditEventItem[] }>;
  auditRecord(id: string, action: string): Promise<{ recorded: boolean }>;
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

export function updatePatient(id: string, payload: PatientPayload): Promise<PatientDetail> {
  return api().patientsUpdate(id, payload);
}

export function deletePatient(id: string): Promise<{ deleted: boolean }> {
  return api().patientsDelete(id);
}

export function exportPatients(ids: string[]): Promise<PatientExportPackage> {
  return api().patientsBatchExport(ids);
}

export function importPatients(
  pkg: PatientExportPackage,
  conflictStrategy: PatientImportConflictStrategy
): Promise<PatientBatchImportResult> {
  return api().patientsBatchImport({ package: pkg, conflict_strategy: conflictStrategy });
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

export function fetchPatientAudit(id: string): Promise<{ items: AuditEventItem[] }> {
  return api().auditPatient(id, 100);
}

export function fetchChartAudit(id: string): Promise<{ items: AuditEventItem[] }> {
  return api().auditChart(id, 100);
}

export function recordChartAuditEvent(
  id: string,
  action: 'export.qr' | 'print'
): Promise<{ recorded: boolean }> {
  return api().auditRecord(id, action);
}

// Desktop is single-user local: no edit lock, always the editor.
export function acquireChartLock(_id: string, holderId: string): Promise<ChartLockState> {
  return Promise.resolve({ locked: true, holder_id: holderId });
}

export function heartbeatChartLock(_id: string, holderId: string): Promise<ChartLockState> {
  return Promise.resolve({ locked: true, holder_id: holderId });
}

export function releaseChartLock(): Promise<ChartLockState> {
  return Promise.resolve({ locked: false });
}

export function fetchAuthConfig(): Promise<AuthConfig> {
  return api().configGet();
}

export function fetchMe(): Promise<{ authMode: string; user: AuthUser | null }> {
  return Promise.resolve({ authMode: 'none', user: null });
}

export function login(): Promise<{ user: AuthUser }> {
  return unsupported();
}

export function fetchCaptcha(): Promise<{ captcha_id: string; image_base64: string }> {
  return unsupported();
}

export function sendRegisterCode(): Promise<{ cooldown?: number }> {
  return unsupported();
}

export function register(): Promise<{ user: AuthUser; pending: boolean }> {
  return unsupported();
}

export function logout(): Promise<{ ok: boolean }> {
  return Promise.resolve({ ok: true });
}

export function changePassword(): Promise<{ ok: boolean }> {
  return unsupported();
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
