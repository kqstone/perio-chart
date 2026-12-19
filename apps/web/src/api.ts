import type { ChartData } from '@kqstone/perio-chart';
import type { SmokingStatus, SystemicFactor } from './pra';

export type { SmokingStatus, SystemicFactor };

export type Gender = 'male' | 'female' | '';

export interface PatientSummary {
  id: number;
  record_no: string;
  name: string;
  gender: Gender;
  birth_date: string;
  created_at: string;
  updated_at: string;
  chart_count: number;
  last_chart_date: string | null;
}

export interface ChartSummary {
  id: number;
  patient_id: number;
  chart_date: string;
  bone_loss_percent: number | null;
  smoking: SmokingStatus;
  systemic: SystemicFactor;
  created_at: string;
  updated_at: string;
}

export interface PatientDetail {
  id: number;
  record_no: string;
  name: string;
  gender: Gender;
  birth_date: string;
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
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/auth/')) {
      window.dispatchEvent(new Event('perio:unauthorized'));
    }
    throw new Error(body?.error || `请求失败 (${res.status})`);
  }
  return body as T;
}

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

export interface PatientPage {
  items: PatientSummary[];
  total: number;
  hasMore: boolean;
}

export async function fetchPatients(q = ''): Promise<PatientSummary[]> {
  const params = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  const data = await requestJson<PatientPage>(`/api/patients${params}`);
  return data.items || [];
}

/** Paged patient list (newest first); q is a substring match on name/record_no. */
export function fetchPatientsPage(
  q: string,
  limit: number,
  offset: number,
  signal?: AbortSignal
): Promise<PatientPage> {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  if (q.trim()) params.set('q', q.trim());
  return requestJson<PatientPage>(`/api/patients?${params.toString()}`, { signal });
}

export function fetchPatient(id: number): Promise<PatientDetail> {
  return requestJson<PatientDetail>(`/api/patients/${id}`);
}

export function createPatient(payload: PatientPayload): Promise<PatientDetail> {
  return requestJson<PatientDetail>('/api/patients', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function updatePatient(id: number, payload: PatientPayload): Promise<PatientDetail> {
  return requestJson<PatientDetail>(`/api/patients/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function deletePatient(id: number): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/api/patients/${id}`, {
    method: 'DELETE',
  });
}

export function createPatientChart(
  patientId: number,
  payload: {
    chart_date: string;
    data?: ChartData;
    copy_from_chart_id?: number;
    bone_loss_percent?: number | null;
    smoking?: SmokingStatus;
    systemic?: SystemicFactor;
  }
): Promise<ChartDetail> {
  return requestJson<ChartDetail>(`/api/patients/${patientId}/charts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function fetchChart(id: number): Promise<ChartDetail> {
  return requestJson<ChartDetail>(`/api/charts/${id}`);
}

export function updateChart(
  id: number,
  payload: {
    chart_date?: string;
    data?: ChartData;
    bone_loss_percent?: number | null;
    smoking?: SmokingStatus;
    systemic?: SystemicFactor;
  }
): Promise<ChartDetail> {
  return requestJson<ChartDetail>(`/api/charts/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function deleteChart(id: number): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/api/charts/${id}`, {
    method: 'DELETE',
  });
}

// ---- auth (Docker multi-user mode; desktop reports authMode "none") ----

export interface AuthConfig {
  authMode: 'none' | 'local';
  allowRegister: boolean;
  requireApproval: boolean;
}

export interface AuthUser {
  id: number;
  username: string;
  email: string;
  is_admin: boolean;
  is_active: boolean;
  approval_status: 'pending' | 'approved' | 'rejected';
  approved_at: string | null;
  created_at: string;
  last_login_at: string | null;
}

export function fetchAuthConfig(): Promise<AuthConfig> {
  return requestJson<AuthConfig>('/api/config');
}

export function fetchMe(): Promise<{ authMode: string; user: AuthUser | null }> {
  return requestJson('/api/auth/me');
}

export function login(username: string, password: string): Promise<{ user: AuthUser }> {
  return requestJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
}

export function register(
  username: string,
  email: string,
  password: string
): Promise<{ user: AuthUser; pending: boolean; message?: string }> {
  return requestJson('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, email, password }),
  });
}

export function logout(): Promise<{ ok: boolean }> {
  return requestJson('/api/auth/logout', { method: 'POST' });
}

export function changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
  return requestJson('/api/auth/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

export function fetchAdminUsers(status: string): Promise<{ items: AuthUser[] }> {
  return requestJson(`/api/admin/users?status=${encodeURIComponent(status)}`);
}

export function adminApproveUser(id: number): Promise<{ user: AuthUser }> {
  return requestJson(`/api/admin/users/${id}/approve`, { method: 'POST' });
}

export function adminRejectUser(id: number): Promise<{ user: AuthUser }> {
  return requestJson(`/api/admin/users/${id}/reject`, { method: 'POST' });
}

export function adminPatchUser(
  id: number,
  patch: { is_active?: boolean; is_admin?: boolean }
): Promise<{ user: AuthUser }> {
  return requestJson(`/api/admin/users/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function adminResetPassword(id: number, password: string): Promise<{ user: AuthUser }> {
  return requestJson(`/api/admin/users/${id}/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
}

export interface AdminSettings {
  requireApproval: boolean;
  allowRegister: boolean;
}

export function fetchAdminSettings(): Promise<AdminSettings> {
  return requestJson('/api/admin/settings');
}

export function updateAdminSettings(settings: Partial<AdminSettings>): Promise<AdminSettings> {
  return requestJson('/api/admin/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
}
