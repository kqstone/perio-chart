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
  PatientBatchImportResult,
  PatientExportPackage,
  PatientImportConflictStrategy,
  PatientPayload,
  PatientUpdatePayload,
  SsoBindResult,
  SsoFinishResult,
  SsoStatus,
} from './index';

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
  consumePendingOpen(): Promise<HospitalOpenRequest | null>;
  onOpenPatient(callback: (request: HospitalOpenRequest) => void): () => void;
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
