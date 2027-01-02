import type { ChartData } from '../types';
import type { PerioItem } from '../visibleItems';
import type { ChartMeta, DslDiagnosticCode } from '../dsl/types';

export type PerioPackageGender = 'male' | 'female' | '';
export type PerioPackageSmoking = '' | 'none' | 'light' | 'heavy';
export type PerioPackageSystemic = '' | 'none' | 'present';
export type PerioPackageMergeStrategy = 'worst' | 'latest' | 'earliest';

export interface PerioPackageChart {
  export_id?: string;
  chart_date: string;
  data: ChartData;
  bone_loss_percent: number | null;
  smoking: PerioPackageSmoking;
  smoking_cigs_per_day?: number | null;
  systemic: PerioPackageSystemic;
  hba1c?: number | null;
  visible_items?: PerioItem[] | null;
}

export interface PerioPackageMergedView {
  source_refs: string[];
  display_date: string;
  strategy: PerioPackageMergeStrategy;
  resolutions: Record<string, string>;
}

export interface PerioPackagePatient {
  record_no: string;
  name: string;
  gender: PerioPackageGender;
  birth_date: string;
  phone?: string;
  id_card?: string;
  charts: PerioPackageChart[];
  merged_views?: PerioPackageMergedView[];
}

export interface PerioPatientExportPackage {
  format: 'perio-chart-patient-export';
  schema_version: 1 | 2 | 3 | 4;
  exported_at?: string;
  patients: PerioPackagePatient[];
}

export type PerioPackageDiagnosticSeverity = 'error' | 'warning' | 'info';

export interface PerioPackageDiagnostic {
  fileName?: string;
  severity: PerioPackageDiagnosticSeverity;
  code: string;
  /** 1-based absolute line number in the .perio file. */
  fileLine: number;
  column?: number;
  patientRecordNo?: string;
  chartExportId?: string;
  /** 1-based line number relative to the chart DSL block body. */
  chartLocalLine?: number;
  dslCode?: DslDiagnosticCode;
  message: string;
  fixSuggestion?: string;
}

export interface PerioPackageLimits {
  maxTextBytes: number;
  maxGzipBytes: number;
  maxDecompressedBytes: number;
  maxCompressionRatio: number;
  maxPatients: number;
  maxChartsPerPatient: number;
  maxMergedViewsPerPatient: number;
}

export const DEFAULT_PERIO_PACKAGE_LIMITS: PerioPackageLimits = {
  maxTextBytes: 10 * 1024 * 1024,
  maxGzipBytes: 2 * 1024 * 1024,
  maxDecompressedBytes: 20 * 1024 * 1024,
  maxCompressionRatio: 50,
  maxPatients: 500,
  maxChartsPerPatient: 1000,
  maxMergedViewsPerPatient: 1000,
};

export interface PiiEncryptionHeader {
  version: 'v1';
  kdf: 'pbkdf2-sha256';
  iter: number;
  salt: string;
  alg: 'aes-256-gcm';
}

export const DEFAULT_KDF_ITERATIONS = 210_000;
export const MIN_KDF_ITERATIONS = 10_000;
export const MAX_KDF_ITERATIONS = 5_000_000;

export const PII_ENCRYPTED_FIELDS = [
  'record_no',
  'name',
  'birth_date',
  'phone',
  'id_card',
] as const;

export type PiiEncryptedField = (typeof PII_ENCRYPTED_FIELDS)[number];

export interface EncodePerioPackageOptions {
  /** Use Compact Canonical PerioDSL 2.0 inside chart blocks. Default true. */
  compact?: boolean;
  /** Optional source tag, e.g. 'perio-chart/web'. */
  source?: string;
  /** Deterministic ISO-8601 UTC timestamp; defaults to `new Date().toISOString()`. */
  exportedAt?: string;
  /** When non-empty, encrypts only PII keys (record_no, name, birth_date, phone, id_card). */
  passphrase?: string;
  /** PBKDF2-SHA256 iterations (10_000..5_000_000). Default 210_000. */
  kdfIterations?: number;
  /** Emit gzip-compressed `.perio.gz` bytes. Default false. */
  compress?: boolean;
}

export interface EncodePerioPackageResult {
  text: string;
  bytes: Uint8Array;
  sha256: string;
  encrypted: boolean;
  compressed: boolean;
}

export interface DecodePerioPackageOptions {
  passphrase?: string;
  fileName?: string;
  limits?: Partial<PerioPackageLimits>;
}

export interface PerioPackageHeaderInfo {
  majorVersion?: number;
  exportedAt?: string;
  source?: string;
  compact?: boolean;
  piiEnc?: PiiEncryptionHeader;
}

export interface DecodePerioPackageResult {
  ok: boolean;
  package: PerioPatientExportPackage | null;
  diagnostics: PerioPackageDiagnostic[];
  requiresPassphrase: boolean;
  encrypted: boolean;
  compressed: boolean;
  sha256: string | null;
  header: PerioPackageHeaderInfo;
}

export type SniffedPerioFormat = 'perio-pkg-v1' | 'perio-dsl-v2' | 'json' | 'unknown';

export interface SniffPerioFormatResult {
  format: SniffedPerioFormat;
  majorVersion?: number;
  compressed: boolean;
  error?: string;
}

export interface DecodeSingleChartPerioResult {
  ok: boolean;
  chartData: ChartData | null;
  meta: ChartMeta;
  diagnostics: PerioPackageDiagnostic[];
}

export interface AuditDslPatchResult {
  dslPatch: string;
  truncated: boolean;
  hasChanges: boolean;
  sha256?: string;
}
