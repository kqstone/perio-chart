// Data layer: one interface, two transports. In the Electron desktop app
// window.perioApi exists and calls go over IPC to local SQLite; in the
// browser they go over HTTP to the FastAPI backend.
import type { ChartData } from '@kqstone/perio-chart';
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
  systemic: SystemicFactor;
  created_at: string;
  updated_at: string;
}

export interface PatientDetail {
  id: string;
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

export interface ChartPayload {
  chart_date: string;
  data?: ChartData;
  copy_from_chart_id?: string;
  bone_loss_percent?: number | null;
  smoking?: SmokingStatus;
  systemic?: SystemicFactor;
}

export interface ChartUpdatePayload {
  chart_date?: string;
  data?: ChartData;
  bone_loss_percent?: number | null;
  smoking?: SmokingStatus;
  systemic?: SystemicFactor;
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
  emailCodeAvailable?: boolean;
}

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  is_admin: boolean;
  is_active: boolean;
  approval_status: 'pending' | 'approved' | 'rejected';
}

export interface AdminSettings {
  requireApproval: boolean;
  allowRegister: boolean;
}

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
export const createPatientChart = impl.createPatientChart;
export const fetchChart = impl.fetchChart;
export const updateChart = impl.updateChart;
export const deleteChart = impl.deleteChart;

export const fetchAuthConfig = impl.fetchAuthConfig;
export const fetchMe = impl.fetchMe;
export const login = impl.login;
export const fetchCaptcha = impl.fetchCaptcha;
export const sendRegisterCode = impl.sendRegisterCode;
export const register = impl.register;
export const logout = impl.logout;
export const changePassword = impl.changePassword;
export const fetchAdminUsers = impl.fetchAdminUsers;
export const adminApproveUser = impl.adminApproveUser;
export const adminRejectUser = impl.adminRejectUser;
export const adminPatchUser = impl.adminPatchUser;
export const adminResetPassword = impl.adminResetPassword;
export const fetchAdminSettings = impl.fetchAdminSettings;
export const updateAdminSettings = impl.updateAdminSettings;
