/**
 * Pure import-compatibility core shared by web and desktop frontends.
 *
 * Pipeline:
 *   content detection -> format adapter (own v1/v2, external periochart.flat.v3)
 *   -> intermediate patient/chart entries (with warnings & unmapped raw fields)
 *   -> batch clustering, same-day dedup/coexistence, v2 export_id remapping
 *   -> unified PatientExportPackage (schema_version: 2) + per-file report.
 *
 * Keeping this pure (no DOM / API / package-interface changes) lets both the
 * browser and Electron reuse the exact same logic and makes unit testing direct.
 */
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  createDefaultChartData,
  isMolar,
  isUpperMolar,
  type BoolSiteValue,
  type BoolTriple,
  type ChartData,
  type PlaqueQuad,
  type SiteTriple,
  type ToothData,
  type ToothType,
} from '@kqstone/perio-chart';
import {
  decodePerioPackage,
  decodeSingleChartPerio,
  sniffPerioFormat,
  type PerioPackageDiagnostic,
} from '@kqstone/perio-chart/package';
import type { Gender, PatientExportPackage } from './api';
import {
  validatePatientExportPackage,
  type PatientExportMergedView,
} from './mergedViewPersistence';

export type DetectedImportFormat =
  | 'perio-pkg-v1'
  | 'perio-dsl-v2'
  | 'perio-chart-v1'
  | 'perio-chart-v2'
  | 'perio-chart-v3'
  | 'perio-chart-v4'
  | 'periochart.flat.v3'
  | 'unknown';

export type ImportWarningSeverity = 'info' | 'warn';

export interface ImportWarning {
  fileName: string;
  code: string;
  message: string;
  severity: ImportWarningSeverity;
  detail?: string;
}

export interface ImportSourceFile {
  name: string;
  text: string;
  /** Optional raw file bytes for binary `.perio.gz` decompression. */
  bytes?: Uint8Array;
  /** Optional file-level read failure passed from the UI shell. */
  readError?: string;
}

export interface SingleChartImportDraft {
  fileName: string;
  chartDate: string;
  record_no: string;
  name: string;
  gender: Gender;
  birth_date: string;
}

export interface ImportFileReport {
  fileName: string;
  status: 'ok' | 'error';
  format: DetectedImportFormat;
  patientCount: number;
  chartCount: number;
  mergedViewCount: number;
  warnings: ImportWarning[];
  unmapped: Record<string, string>;
  error?: string;
  diagnostics?: PerioPackageDiagnostic[];
  requiresPassphrase?: boolean;
  encrypted?: boolean;
  compressed?: boolean;
  sha256?: string | null;
}

export interface ImportBatchPlan {
  /** Unified package ready for importPatients(), or null when zero valid patients exist. */
  package: PatientExportPackage | null;
  files: ImportFileReport[];
  failedFiles: ImportFileReport[];
  warnings: ImportWarning[];
  /** True when at least one selected `.perio` archive needs a passphrase to decrypt PII. */
  requiresPassphrase?: boolean;
  /** Valid single-chart `@perio 2` files awaiting patient info (record_no/name). */
  singleChartDrafts?: SingleChartImportDraft[];
  /** Sanitized audit metadata passed to `importPatients()`. */
  auditMeta?: {
    import_format: string;
    package_sha256?: string;
    compressed: boolean;
    pii_encrypted: boolean;
  };
  summary: {
    totalFiles: number;
    succeededFiles: number;
    failedFiles: number;
    patientCount: number;
    chartCount: number;
    mergedViewCount: number;
    deduplicatedChartCount: number;
    sameDayCoexistCount: number;
  };
}

export interface PlanImportBatchOptions {
  passphrase?: string;
  singleChartPatients?: Record<
    string,
    { record_no: string; name: string; gender?: Gender; birth_date?: string }
  >;
}

type ExportPatient = PatientExportPackage['patients'][number];
type ExportChart = ExportPatient['charts'][number];

interface InternalPatientChunk {
  sourceFile: string;
  sourceFormat: Exclude<DetectedImportFormat, 'unknown'>;
  record_no: string;
  name: string;
  gender: Gender;
  birth_date: string;
  phone?: string;
  id_card?: string;
  charts: ExportChart[];
  merged_views: PatientExportMergedView[];
}

interface ParsedFileResult {
  format: DetectedImportFormat;
  patients: InternalPatientChunk[];
  warnings: ImportWarning[];
  unmapped: Record<string, string>;
  error?: string;
  diagnostics?: PerioPackageDiagnostic[];
  requiresPassphrase?: boolean;
  encrypted?: boolean;
  compressed?: boolean;
  sha256?: string | null;
  singleChartDraft?: SingleChartImportDraft;
}

const ALL_FDI_TEETH: readonly number[] = [
  ...UPPER_TEETH_LEFT_TO_RIGHT,
  ...LOWER_TEETH_LEFT_TO_RIGHT,
];

const MAX_RECORD_NO_LEN = 64;
const MAX_NAME_LEN = 128;
const MAX_EXPORT_ID_LEN = 64;
const MAX_BIRTH_DATE_LEN = 32;

const FLAT_KNOWN_META_KEYS = new Set([
  'schema',
  'date',
  'date_saved',
  'patient_id',
  'patient_last_name',
  'patient_first_name',
  'patient_dob',
]);

const FLAT_FURC_KEY_RE = /^furcation_(\d{2})_([a-z0-9]+)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asTrimmedString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function isUpperTooth(fdi: number): boolean {
  const quadrant = Math.floor(fdi / 10);
  return quadrant === 1 || quadrant === 2;
}

/** Validate calendar date YYYY-MM-DD and return normalized string or null. */
function normalizeDateString(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let y: number;
  let m: number;
  let d: number;

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/.exec(trimmed);
  if (isoMatch) {
    y = Number(isoMatch[1]);
    m = Number(isoMatch[2]);
    d = Number(isoMatch[3]);
  } else {
    const sepMatch = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})(?:[T\s].*)?$/.exec(trimmed);
    if (!sepMatch) return null;
    y = Number(sepMatch[1]);
    m = Number(sepMatch[2]);
    d = Number(sepMatch[3]);
  }

  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function formatPatientName(last: string, first: string): string {
  const l = last.trim();
  const f = first.trim();
  if (!l && !f) return '';
  if (!l) return f;
  if (!f) return l;
  const asciiOnly = /^[A-Za-z0-9'.,-]+$/.test(l) && /^[A-Za-z0-9'.,-]+$/.test(f);
  return asciiOnly ? `${l} ${f}` : `${l}${f}`;
}

function pushWarning(
  list: ImportWarning[],
  fileName: string,
  code: string,
  message: string,
  severity: ImportWarningSeverity = 'warn',
  detail?: string,
): void {
  list.push(detail !== undefined ? { fileName, code, message, severity, detail } : { fileName, code, message, severity });
}

function detectFormat(parsed: unknown): DetectedImportFormat {
  if (!isRecord(parsed)) return 'unknown';
  if (parsed.format === 'perio-chart-patient-export') {
    if (parsed.schema_version === 1) return 'perio-chart-v1';
    if (parsed.schema_version === 2) return 'perio-chart-v2';
    if (parsed.schema_version === 3) return 'perio-chart-v3';
    if (parsed.schema_version === 4) return 'perio-chart-v4';
    return 'unknown';
  }
  if (parsed.schema === 'periochart.flat.v3') {
    return 'periochart.flat.v3';
  }
  return 'unknown';
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalizeValue(value[key]);
    }
    return out;
  }
  return value === undefined ? null : value;
}

function chartContentSignature(chart: ExportChart): string {
  return JSON.stringify(
    canonicalizeValue({
      chart_date: chart.chart_date,
      bone_loss_percent: chart.bone_loss_percent ?? null,
      smoking: chart.smoking ?? '',
      smoking_cigs_per_day: chart.smoking_cigs_per_day ?? null,
      systemic: chart.systemic ?? '',
      hba1c: chart.hba1c ?? null,
      visible_items: chart.visible_items ?? null,
      data: chart.data ?? {},
    }),
  );
}

function truncateId(base: string, maxLen: number): string {
  return base.length <= maxLen ? base : base.slice(0, maxLen);
}

function allocateExportId(
  preferred: string | undefined,
  used: Set<string>,
  fallbackPrefix: string,
): { id: string; renamed: boolean } {
  const cleaned = typeof preferred === 'string' && preferred.trim() ? preferred.trim() : '';
  if (cleaned) {
    const base = truncateId(cleaned, MAX_EXPORT_ID_LEN);
    if (!used.has(base)) {
      used.add(base);
      return { id: base, renamed: base !== cleaned };
    }
    let seq = 2;
    while (seq < 1_000_000) {
      const suffix = `-${seq}`;
      const candidate = `${truncateId(base, MAX_EXPORT_ID_LEN - suffix.length)}${suffix}`;
      if (!used.has(candidate)) {
        used.add(candidate);
        return { id: candidate, renamed: true };
      }
      seq += 1;
    }
  }
  let seq = 1;
  while (seq < 1_000_000) {
    const candidate = truncateId(`${fallbackPrefix}-${seq}`, MAX_EXPORT_ID_LEN);
    if (!used.has(candidate)) {
      used.add(candidate);
      return { id: candidate, renamed: cleaned !== '' };
    }
    seq += 1;
  }
  // Unreachable in practice for real chart batches.
  const emergency = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  used.add(emergency);
  return { id: emergency, renamed: true };
}

// ---- Adapter: own v1 / v2 package -----------------------------------------

function parseOwnPackage(
  fileName: string,
  parsed: Record<string, unknown>,
  format: 'perio-chart-v1' | 'perio-chart-v2' | 'perio-chart-v3' | 'perio-chart-v4',
): ParsedFileResult {
  const warnings: ImportWarning[] = [];
  const invalid = validatePatientExportPackage(parsed);
  if (invalid) {
    return {
      format,
      patients: [],
      warnings,
      unmapped: {},
      error: invalid,
    };
  }

  const pkg = parsed as unknown as PatientExportPackage;
  const patients: InternalPatientChunk[] = [];

  for (let pIdx = 0; pIdx < pkg.patients.length; pIdx += 1) {
    const rawPatient = pkg.patients[pIdx];
    const recordNo = asTrimmedString(rawPatient.record_no);
    if (!recordNo) {
      return {
        format,
        patients: [],
        warnings,
        unmapped: {},
        error: `第 ${pIdx + 1} 位患者缺少病历号（record_no）`,
      };
    }
    const name = asTrimmedString(rawPatient.name);
    if (!name) {
      return {
        format,
        patients: [],
        warnings,
        unmapped: {},
        error: `患者 ${recordNo} 缺少姓名（name）`,
      };
    }

    const charts: ExportChart[] = [];
    const rawCharts = Array.isArray(rawPatient.charts) ? rawPatient.charts : [];
    for (let cIdx = 0; cIdx < rawCharts.length; cIdx += 1) {
      const c = rawCharts[cIdx];
      const normalizedDate = normalizeDateString(asTrimmedString(c.chart_date));
      if (!normalizedDate) {
        return {
          format,
          patients: [],
          warnings,
          unmapped: {},
          error: `患者 ${recordNo} 第 ${cIdx + 1} 张检查表的日期无效：${String(c.chart_date ?? '')}`,
        };
      }
      charts.push({
        ...(c.export_id !== undefined ? { export_id: c.export_id } : {}),
        chart_date: normalizedDate,
        data: c.data ?? {},
        bone_loss_percent: c.bone_loss_percent ?? null,
        smoking: c.smoking ?? '',
        ...(c.smoking_cigs_per_day !== undefined ? { smoking_cigs_per_day: c.smoking_cigs_per_day } : {}),
        systemic: c.systemic ?? '',
        ...(c.hba1c !== undefined ? { hba1c: c.hba1c } : {}),
        ...(c.visible_items !== undefined ? { visible_items: c.visible_items } : {}),
      });
    }

    const mergedViews: PatientExportMergedView[] =
      (format === 'perio-chart-v2' || format === 'perio-chart-v3' || format === 'perio-chart-v4') && Array.isArray(rawPatient.merged_views)
        ? rawPatient.merged_views.map((view) => ({
            source_refs: [...view.source_refs],
            display_date: normalizeDateString(asTrimmedString(view.display_date)) ?? view.display_date,
            strategy: view.strategy,
            resolutions: { ...view.resolutions },
          }))
        : [];

    patients.push({
      sourceFile: fileName,
      sourceFormat: format,
      record_no: truncateId(recordNo, MAX_RECORD_NO_LEN),
      name: truncateId(name, MAX_NAME_LEN),
      gender: rawPatient.gender === 'male' || rawPatient.gender === 'female' ? rawPatient.gender : '',
      birth_date: truncateId(asTrimmedString(rawPatient.birth_date), MAX_BIRTH_DATE_LEN),
      ...(rawPatient.phone !== undefined ? { phone: asTrimmedString(rawPatient.phone) } : {}),
      ...(rawPatient.id_card !== undefined ? { id_card: asTrimmedString(rawPatient.id_card) } : {}),
      charts,
      merged_views: mergedViews,
    });
  }

  return { format, patients, warnings, unmapped: {} };
}

// ---- Adapter: external periochart.flat.v3 ---------------------------------

function parseFlatPd(
  raw: string,
  tooth: number,
  suffix: string,
  fileName: string,
  warnings: ImportWarning[],
): { value: number | null; wasZero: boolean } {
  if (!raw) return { value: null, wasZero: false };
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    pushWarning(
      warnings,
      fileName,
      'invalid_pd',
      `牙位 ${tooth} pd_${tooth}_${suffix} 值无法解析，已按未录入处理`,
      'warn',
      `pd_${tooth}_${suffix}=${raw}`,
    );
    return { value: null, wasZero: false };
  }
  if (num === 0) return { value: null, wasZero: true };
  return { value: num, wasZero: false };
}

function parseFlatGm(
  raw: string,
  tooth: number,
  suffix: string,
  fileName: string,
  warnings: ImportWarning[],
): { value: number | null; wasNegative: boolean; wasPositive: boolean } {
  if (!raw) return { value: null, wasNegative: false, wasPositive: false };
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    pushWarning(
      warnings,
      fileName,
      'invalid_gm',
      `牙位 ${tooth} gm_${tooth}_${suffix} 值无法解析，已按未录入处理`,
      'warn',
      `gm_${tooth}_${suffix}=${raw}`,
    );
    return { value: null, wasNegative: false, wasPositive: false };
  }
  // External GM uses negative numbers for recession; internal uses positive (CAL = PD + GM).
  const negated = num === 0 ? 0 : -num;
  return {
    value: negated,
    wasNegative: num < 0,
    wasPositive: num > 0,
  };
}

function parseFlatBool(
  raw: string,
  key: string,
  fileName: string,
  warnings: ImportWarning[],
): { value: BoolSiteValue; wasBlank: boolean } {
  if (!raw) return { value: null, wasBlank: true };
  if (raw === '1') return { value: true, wasBlank: false };
  if (raw === '0') return { value: false, wasBlank: false };
  pushWarning(
    warnings,
    fileName,
    'invalid_flag',
    `位点布尔值 ${key} 非 0/1，已按 false 处理`,
    'warn',
    `${key}=${raw}`,
  );
  return { value: false, wasBlank: false };
}

function combineFlatPiPair(a: BoolSiteValue, b: BoolSiteValue): BoolSiteValue {
  if (a === true || b === true) return true;
  if (a === null && b === null) return null;
  return false;
}

function parseFlatNumericKeepZero(
  raw: string,
  key: string,
  fileName: string,
  warnings: ImportWarning[],
  maxExpected?: number,
): number | null {
  if (!raw) return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    pushWarning(
      warnings,
      fileName,
      'invalid_numeric',
      `字段 ${key} 值无法解析，已按未录入处理`,
      'warn',
      `${key}=${raw}`,
    );
    return null;
  }
  if (maxExpected !== undefined && (num < 0 || num > maxExpected)) {
    pushWarning(
      warnings,
      fileName,
      'numeric_out_of_range',
      `字段 ${key} 值 ${raw} 超出常见范围 0-${maxExpected}，已原样保留请核对`,
      'warn',
      `${key}=${raw}`,
    );
  }
  return num;
}

function maxNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function createMissingToothData(): ToothData {
  return {
    tooth_type: 'missing',
    mobility: null,
    probing_depth_buccal: [null, null, null],
    bleeding_buccal: null,
    recession_buccal: [null, null, null],
    probing_depth_lingual: [null, null, null],
    bleeding_lingual: null,
    recession_lingual: [null, null, null],
    furcation_buccal: null,
    furcation_lingual: null,
    plaque: [null, null, null, null],
    keratinized_tissue_width: null,
    suppuration_buccal: null,
    suppuration_lingual: null,
  };
}

function parseFlatV3(fileName: string, parsed: Record<string, unknown>): ParsedFileResult {
  const warnings: ImportWarning[] = [];
  const unmapped: Record<string, string> = {};
  const consumedKeys = new Set<string>(FLAT_KNOWN_META_KEYS);

  const getRaw = (key: string): string => {
    consumedKeys.add(key);
    return asTrimmedString(parsed[key]);
  };

  // --- Meta ---
  const rawDate = getRaw('date');
  const rawDateSaved = getRaw('date_saved');
  let chartDate = normalizeDateString(rawDate);
  if (!chartDate) {
    const fallbackDate = normalizeDateString(rawDateSaved);
    if (fallbackDate) {
      chartDate = fallbackDate;
      pushWarning(
        warnings,
        fileName,
        'date_saved_fallback',
        rawDate
          ? `检查日期 date="${rawDate}" 无效，已改用保存日期 date_saved="${rawDateSaved}"（${fallbackDate}）`
          : `缺少检查日期（date），已改用保存日期 date_saved="${rawDateSaved}"（${fallbackDate}）`,
        'warn',
      );
    } else {
      return {
        format: 'periochart.flat.v3',
        patients: [],
        warnings,
        unmapped,
        error: 'flat.v3 文件缺少有效的检查日期（date）与保存日期（date_saved）',
      };
    }
  }

  const rawPatientId = getRaw('patient_id');
  const rawLastName = getRaw('patient_last_name');
  const rawFirstName = getRaw('patient_first_name');
  const rawDob = getRaw('patient_dob');

  let recordNo = rawPatientId;
  if (!recordNo) {
    const stem = fileName.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'unknown';
    recordNo = `ext-${stem}`;
    pushWarning(
      warnings,
      fileName,
      'missing_patient_id',
      `缺少 patient_id，已临时生成病历号 ${recordNo}，请导入后核对`,
      'warn',
    );
  } else {
    if (recordNo.length > MAX_RECORD_NO_LEN) {
      const truncated = truncateId(recordNo, MAX_RECORD_NO_LEN);
      pushWarning(
        warnings,
        fileName,
        'record_no_truncated',
        `外部编号 patient_id 超过 ${MAX_RECORD_NO_LEN} 字符，已截断为 ${truncated}`,
        'warn',
        `patient_id=${recordNo}`,
      );
      recordNo = truncated;
    }
    pushWarning(
      warnings,
      fileName,
      'external_record_no',
      `外部编号（patient_id=${recordNo}）直接用作病历号，请核对是否与库内已有病历号撞号`,
      'warn',
    );
  }

  let name = formatPatientName(rawLastName, rawFirstName);
  if (!name) {
    name = recordNo;
    pushWarning(
      warnings,
      fileName,
      'missing_patient_name',
      `患者姓名为空，已暂用 ${name} 作为姓名，请导入后补全`,
      'warn',
    );
  } else if (name.length > MAX_NAME_LEN) {
    name = truncateId(name, MAX_NAME_LEN);
  }

  let birthDate = rawDob;
  if (rawDob) {
    const normalizedDob = normalizeDateString(rawDob);
    if (normalizedDob) {
      birthDate = normalizedDob;
    } else {
      pushWarning(
        warnings,
        fileName,
        'unparsed_dob',
        `出生日期 patient_dob="${rawDob}" 非标准 YYYY-MM-DD 格式，已原样保留`,
        'warn',
      );
    }
    if (birthDate.length > MAX_BIRTH_DATE_LEN) {
      birthDate = truncateId(birthDate, MAX_BIRTH_DATE_LEN);
    }
  }

  // Group any extra furcation keys by tooth before processing teeth.
  const extraFurcByTooth = new Map<number, Array<{ key: string; suffix: string; raw: string }>>();
  for (const [key, value] of Object.entries(parsed)) {
    const match = FLAT_FURC_KEY_RE.exec(key);
    if (!match) continue;
    const fdi = Number(match[1]);
    const suffix = match[2].toLowerCase();
    const raw = asTrimmedString(value);
    if (!raw) continue;
    const list = extraFurcByTooth.get(fdi) ?? [];
    list.push({ key, suffix, raw });
    extraFurcByTooth.set(fdi, list);
  }

  // --- Teeth ---
  const chartData: ChartData = createDefaultChartData();
  let pdZeroCount = 0;
  let gmNegativeCount = 0;
  let gmPositiveCount = 0;
  let blankBopCount = 0;
  let blankPiCount = 0;

  for (const fdi of ALL_FDI_TEETH) {
    const nn = String(fdi);
    const upper = isUpperTooth(fdi);
    const buccalSuffixes = ['mb', 'b', 'db'] as const;
    const lingualSuffixes = upper
      ? (['mp', 'p', 'dp'] as const)
      : (['ml', 'l', 'dl'] as const);

    const rawTooth = getRaw(`tooth_${nn}`);
    const rawImplant = getRaw(`implant_${nn}`);
    const rawCrown = getRaw(`crown_${nn}`);
    const rawCrownRec = getRaw(`crown_recorded_${nn}`);
    const rawRoot = getRaw(`root_remnant_${nn}`);
    const rawRootRec = getRaw(`root_remnant_recorded_${nn}`);
    const rawMobility = getRaw(`mobility_${nn}`);
    const rawNote = getRaw(`note_${nn}`);

    if (rawNote) {
      unmapped[`note_${nn}`] = rawNote;
      pushWarning(
        warnings,
        fileName,
        'unmapped_note',
        `未映射牙位备注（${nn}）：${rawNote}`,
        'warn',
        `note_${nn}=${rawNote}`,
      );
    }

    // Consume standard site keys even for missing teeth so they aren't double-reported as unknown.
    const rawPdBuccal = buccalSuffixes.map((s) => getRaw(`pd_${nn}_${s}`));
    const rawPdLingual = lingualSuffixes.map((s) => getRaw(`pd_${nn}_${s}`));
    const rawGmBuccal = buccalSuffixes.map((s) => getRaw(`gm_${nn}_${s}`));
    const rawGmLingual = lingualSuffixes.map((s) => getRaw(`gm_${nn}_${s}`));
    const rawBopBuccal = buccalSuffixes.map((s) => getRaw(`bop_${nn}_${s}`));
    const rawBopLingual = lingualSuffixes.map((s) => getRaw(`bop_${nn}_${s}`));
    const rawPiBuccal = buccalSuffixes.map((s) => getRaw(`pi_${nn}_${s}`));
    const rawPiLingual = lingualSuffixes.map((s) => getRaw(`pi_${nn}_${s}`));

    const standardFurcKeys = new Set<string>();
    if (isUpperMolar(fdi)) {
      standardFurcKeys.add(`furcation_${nn}_b`);
      standardFurcKeys.add(`furcation_${nn}_mp`);
      standardFurcKeys.add(`furcation_${nn}_dp`);
    } else if (isMolar(fdi)) {
      standardFurcKeys.add(`furcation_${nn}_b`);
      standardFurcKeys.add(`furcation_${nn}_l`);
    }
    const rawFurcB = isMolar(fdi) ? getRaw(`furcation_${nn}_b`) : '';
    const rawFurcMp = isUpperMolar(fdi) ? getRaw(`furcation_${nn}_mp`) : '';
    const rawFurcDp = isUpperMolar(fdi) ? getRaw(`furcation_${nn}_dp`) : '';
    const rawFurcL = isMolar(fdi) && !isUpperMolar(fdi) ? getRaw(`furcation_${nn}_l`) : '';

    const toothExtraFurcs = (extraFurcByTooth.get(fdi) ?? []).filter((entry) => {
      if (standardFurcKeys.has(entry.key)) return false;
      consumedKeys.add(entry.key);
      return true;
    });

    // Missing tooth: all sites blanked.
    if (rawTooth === '0') {
      const nonZeroRaw = [
        ...rawPdBuccal,
        ...rawPdLingual,
        ...rawGmBuccal,
        ...rawGmLingual,
        ...rawBopBuccal,
        ...rawBopLingual,
        ...rawPiBuccal,
        ...rawPiLingual,
        rawMobility,
        rawFurcB,
        rawFurcMp,
        rawFurcDp,
        rawFurcL,
        ...toothExtraFurcs.map((e) => e.raw),
      ].some((v) => v !== '' && v !== '0');
      if (nonZeroRaw) {
        pushWarning(
          warnings,
          fileName,
          'missing_tooth_cleared',
          `缺失牙位 ${nn} 含非零记录，已按缺失牙清空全部位点`,
          'warn',
        );
      }
      chartData[nn] = createMissingToothData();
      continue;
    }

    // Tooth type priority: implant > crown (recorded && 1) > natural.
    const hasCrownRecorded = rawCrownRec === '1' && rawCrown === '1';
    const hasRootRecorded = rawRootRec === '1' && rawRoot === '1';
    let toothType: ToothType = 'natural';

    if (rawImplant === '1') {
      toothType = 'implant';
      if (hasCrownRecorded) {
        pushWarning(
          warnings,
          fileName,
          'tooth_type_priority',
          `牙位 ${nn} 同时标记种植体与冠修复，已按种植体优先映射`,
          'warn',
          `implant_${nn}=${rawImplant}, crown_${nn}=${rawCrown}, crown_recorded_${nn}=${rawCrownRec}`,
        );
      }
      if (hasRootRecorded) {
        pushWarning(
          warnings,
          fileName,
          'tooth_type_priority',
          `牙位 ${nn} 同时标记种植体与残根，已按种植体优先映射`,
          'warn',
          `implant_${nn}=${rawImplant}, root_remnant_${nn}=${rawRoot}, root_remnant_recorded_${nn}=${rawRootRec}`,
        );
      }
    } else if (hasCrownRecorded) {
      toothType = 'crown';
      if (hasRootRecorded) {
        pushWarning(
          warnings,
          fileName,
          'tooth_type_priority',
          `牙位 ${nn} 同时标记冠修复与残根，已按冠修复优先映射`,
          'warn',
          `crown_${nn}=${rawCrown}, root_remnant_${nn}=${rawRoot}`,
        );
      }
    } else {
      if (hasRootRecorded) {
        pushWarning(
          warnings,
          fileName,
          'root_remnant_unmapped',
          `牙位 ${nn} 标记残根（root_remnant=1），内部暂无对应牙态，已保留为天然牙`,
          'warn',
          `root_remnant_${nn}=${rawRoot}, root_remnant_recorded_${nn}=${rawRootRec}`,
        );
      }
      if (rawCrown === '1' && rawCrownRec !== '1') {
        pushWarning(
          warnings,
          fileName,
          'crown_unrecorded',
          `牙位 ${nn} crown_${nn}=1 但 crown_recorded_${nn}="${rawCrownRec}"，已保留为天然牙请核对`,
          'warn',
        );
      }
    }

    // PD (0 -> null per user decision).
    const pdBuccal = rawPdBuccal.map((raw, i) => {
      const res = parseFlatPd(raw, fdi, buccalSuffixes[i], fileName, warnings);
      if (res.wasZero) pdZeroCount += 1;
      return res.value;
    }) as SiteTriple;
    const pdLingual = rawPdLingual.map((raw, i) => {
      const res = parseFlatPd(raw, fdi, lingualSuffixes[i], fileName, warnings);
      if (res.wasZero) pdZeroCount += 1;
      return res.value;
    }) as SiteTriple;

    // GM (sign-negated; 0 preserved as 0).
    const gmBuccal = rawGmBuccal.map((raw, i) => {
      const res = parseFlatGm(raw, fdi, buccalSuffixes[i], fileName, warnings);
      if (res.wasNegative) gmNegativeCount += 1;
      if (res.wasPositive) gmPositiveCount += 1;
      return res.value;
    }) as SiteTriple;
    const gmLingual = rawGmLingual.map((raw, i) => {
      const res = parseFlatGm(raw, fdi, lingualSuffixes[i], fileName, warnings);
      if (res.wasNegative) gmNegativeCount += 1;
      if (res.wasPositive) gmPositiveCount += 1;
      return res.value;
    }) as SiteTriple;

    // BOP: all-blank side stays null (unexamined); partially examined side coerces blanks to false.
    const bopBRaw = rawBopBuccal.map((raw, i) =>
      parseFlatBool(raw, `bop_${nn}_${buccalSuffixes[i]}`, fileName, warnings),
    );
    let bopBuccal: BoolTriple | null = null;
    if (bopBRaw.some((r) => r.value !== null)) {
      bopBuccal = bopBRaw.map((r) => {
        if (r.value === null) {
          blankBopCount += 1;
          return false;
        }
        return r.value;
      }) as BoolTriple;
    }
    const bopLRaw = rawBopLingual.map((raw, i) =>
      parseFlatBool(raw, `bop_${nn}_${lingualSuffixes[i]}`, fileName, warnings),
    );
    let bopLingual: BoolTriple | null = null;
    if (bopLRaw.some((r) => r.value !== null)) {
      bopLingual = bopLRaw.map((r) => {
        if (r.value === null) {
          blankBopCount += 1;
          return false;
        }
        return r.value;
      }) as BoolTriple;
    }

    // PI: 6 sites -> 4 independent sites [mesial, buccal, distal, lingual]; blanks stay null.
    const piB = rawPiBuccal.map((raw, i) => {
      const res = parseFlatBool(raw, `pi_${nn}_${buccalSuffixes[i]}`, fileName, warnings);
      if (res.wasBlank) blankPiCount += 1;
      return res.value;
    });
    const piL = rawPiLingual.map((raw, i) => {
      const res = parseFlatBool(raw, `pi_${nn}_${lingualSuffixes[i]}`, fileName, warnings);
      if (res.wasBlank) blankPiCount += 1;
      return res.value;
    });
    const plaque: PlaqueQuad = [
      combineFlatPiPair(piB[0], piL[0]),
      piB[1],
      combineFlatPiPair(piB[2], piL[2]),
      piL[1],
    ];

    // Mobility: preserve 0 on present teeth.
    const mobility = parseFlatNumericKeepZero(rawMobility, `mobility_${nn}`, fileName, warnings, 3);

    // Furcation: cleared on implants; preserved (including 0) on present molars.
    let furcationBuccal: Array<number | null> | null = null;
    let furcationLingual: Array<number | null> | null = null;

    if (toothType === 'implant') {
      const anyRawFurc = [rawFurcB, rawFurcMp, rawFurcDp, rawFurcL, ...toothExtraFurcs.map((e) => e.raw)].some(
        (v) => v !== '',
      );
      if (anyRawFurc) {
        const detail = [
          rawFurcB ? `b=${rawFurcB}` : '',
          rawFurcMp ? `mp=${rawFurcMp}` : '',
          rawFurcDp ? `dp=${rawFurcDp}` : '',
          rawFurcL ? `l=${rawFurcL}` : '',
          ...toothExtraFurcs.map((e) => `${e.suffix}=${e.raw}`),
        ]
          .filter(Boolean)
          .join(', ');
        pushWarning(
          warnings,
          fileName,
          'implant_furcation_cleared',
          `种植体牙位 ${nn} 已清空根分叉记录（原始：${detail}）`,
          'warn',
          detail,
        );
      }
      furcationBuccal = null;
      furcationLingual = null;
    } else if (isUpperMolar(fdi)) {
      furcationBuccal = [parseFlatNumericKeepZero(rawFurcB, `furcation_${nn}_b`, fileName, warnings, 4)];
      furcationLingual = [
        parseFlatNumericKeepZero(rawFurcMp, `furcation_${nn}_mp`, fileName, warnings, 4),
        parseFlatNumericKeepZero(rawFurcDp, `furcation_${nn}_dp`, fileName, warnings, 4),
      ];
      // Reduce any unexpected extra furcation entrances by worst (max) and warn with detail.
      if (toothExtraFurcs.length > 0) {
        const detail = toothExtraFurcs.map((e) => `${e.key}=${e.raw}`).join(', ');
        for (const extra of toothExtraFurcs) {
          const val = parseFlatNumericKeepZero(extra.raw, extra.key, fileName, warnings, 4);
          if (val === null) continue;
          if (extra.suffix === 'mb' || extra.suffix === 'db' || extra.suffix === 'b') {
            furcationBuccal[0] = maxNullable(furcationBuccal[0], val);
          } else if (extra.suffix === 'ml' || extra.suffix === 'mp') {
            furcationLingual[0] = maxNullable(furcationLingual[0], val);
          } else if (extra.suffix === 'dl' || extra.suffix === 'dp') {
            furcationLingual[1] = maxNullable(furcationLingual[1], val);
          } else {
            // Neutral side (e.g. m/d/l/p): reduce to worst lingual entrance.
            furcationLingual[0] = maxNullable(furcationLingual[0], val);
            furcationLingual[1] = maxNullable(furcationLingual[1], val);
          }
        }
        pushWarning(
          warnings,
          fileName,
          'furcation_reduced',
          `上颌磨牙 ${nn} 含额外根分叉入口，已按取重降维并保留原始明细`,
          'warn',
          detail,
        );
      }
    } else if (isMolar(fdi)) {
      furcationBuccal = [parseFlatNumericKeepZero(rawFurcB, `furcation_${nn}_b`, fileName, warnings, 4)];
      furcationLingual = [parseFlatNumericKeepZero(rawFurcL, `furcation_${nn}_l`, fileName, warnings, 4)];
      if (toothExtraFurcs.length > 0) {
        const detail = toothExtraFurcs.map((e) => `${e.key}=${e.raw}`).join(', ');
        for (const extra of toothExtraFurcs) {
          const val = parseFlatNumericKeepZero(extra.raw, extra.key, fileName, warnings, 4);
          if (val === null) continue;
          if (extra.suffix === 'mb' || extra.suffix === 'db' || extra.suffix === 'b') {
            furcationBuccal[0] = maxNullable(furcationBuccal[0], val);
          } else {
            furcationLingual[0] = maxNullable(furcationLingual[0], val);
          }
        }
        pushWarning(
          warnings,
          fileName,
          'furcation_reduced',
          `下颌磨牙 ${nn} 含额外根分叉入口，已按取重降维并保留原始明细`,
          'warn',
          detail,
        );
      }
    } else if (toothExtraFurcs.length > 0) {
      const detail = toothExtraFurcs.map((e) => `${e.key}=${e.raw}`).join(', ');
      toothExtraFurcs.forEach((e) => {
        unmapped[e.key] = e.raw;
      });
      pushWarning(
        warnings,
        fileName,
        'furcation_non_molar',
        `非磨牙 ${nn} 含根分叉记录，内部模型不展示非磨牙根分叉，原始明细已保留`,
        'warn',
        detail,
      );
    }

    if (furcationBuccal && furcationBuccal.every((v) => v === null)) {
      furcationBuccal = null;
    }
    if (furcationLingual && furcationLingual.every((v) => v === null)) {
      furcationLingual = null;
    }

    chartData[nn] = {
      tooth_type: toothType,
      mobility,
      probing_depth_buccal: pdBuccal,
      bleeding_buccal: bopBuccal,
      recession_buccal: gmBuccal,
      probing_depth_lingual: pdLingual,
      bleeding_lingual: bopLingual,
      recession_lingual: gmLingual,
      furcation_buccal: furcationBuccal,
      furcation_lingual: furcationLingual,
      plaque,
    };
  }

  // Summary warnings for format-level semantic conversions.
  if (pdZeroCount > 0) {
    pushWarning(
      warnings,
      fileName,
      'pd_zero_to_null',
      `已将 ${pdZeroCount} 处 PD=0 按未录入转为 null`,
      'info',
    );
  }
  if (gmNegativeCount > 0 || gmPositiveCount > 0) {
    pushWarning(
      warnings,
      fileName,
      'gm_sign_negated',
      `外部 GM 已全部取反号以符合内部约定（正数=退缩，CAL=PD+GM）：转换负值 ${gmNegativeCount} 处${gmPositiveCount > 0 ? `、正值 ${gmPositiveCount} 处` : ''}`,
      'warn',
    );
  }
  if (blankBopCount > 0) {
    pushWarning(
      warnings,
      fileName,
      'bool_blank_coerced',
      `已检查牙面中部分空白 BOP 位点已按阴性（false）处理（${blankBopCount} 处）`,
      'info',
    );
  }
  void blankPiCount;

  // Capture all unmapped non-empty fields (clinician, initial_exam, reevaluation, unknown keys, etc.).
  for (const [key, value] of Object.entries(parsed)) {
    if (consumedKeys.has(key)) continue;
    const raw = asTrimmedString(value);
    if (!raw) continue;
    unmapped[key] = raw;
    pushWarning(
      warnings,
      fileName,
      'unmapped_field',
      `未映射字段 ${key}="${raw}"（已保留在告警信息中）`,
      'warn',
      `${key}=${raw}`,
    );
  }

  return {
    format: 'periochart.flat.v3',
    patients: [
      {
        sourceFile: fileName,
        sourceFormat: 'periochart.flat.v3',
        record_no: recordNo,
        name,
        gender: '',
        birth_date: birthDate,
        charts: [
          {
            chart_date: chartDate,
            data: chartData,
            bone_loss_percent: null,
            smoking: '',
            systemic: '',
          },
        ],
        merged_views: [],
      },
    ],
    warnings,
    unmapped,
  };
}

function parseSingleFile(file: ImportSourceFile): ParsedFileResult {
  if (file.readError) {
    return {
      format: 'unknown',
      patients: [],
      warnings: [],
      unmapped: {},
      error: `读取文件失败：${file.readError}`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(file.text);
  } catch (err) {
    return {
      format: 'unknown',
      patients: [],
      warnings: [],
      unmapped: {},
      error: `JSON 解析失败：${err instanceof Error ? err.message : '语法错误'}`,
    };
  }

  const format = detectFormat(parsed);
  if (format === 'unknown') {
    return {
      format: 'unknown',
      patients: [],
      warnings: [],
      unmapped: {},
      error: '无法识别的文件格式（支持 .perio / .perio.gz / perio-chart JSON v1–v4 / periochart.flat.v3）',
    };
  }

  if (format === 'periochart.flat.v3') {
    return parseFlatV3(file.name, parsed as Record<string, unknown>);
  }
  if (format === 'perio-pkg-v1' || format === 'perio-dsl-v2') {
    return {
      format,
      patients: [],
      warnings: [],
      unmapped: {},
      error: '内部格式路由错误：请使用异步导入入口解析 .perio 文件',
    };
  }

  return parseOwnPackage(file.name, parsed as Record<string, unknown>, format);
}

async function parseSingleFileAsync(
  file: ImportSourceFile,
  options: PlanImportBatchOptions = {},
): Promise<ParsedFileResult> {
  if (file.readError) {
    return {
      format: 'unknown',
      patients: [],
      warnings: [],
      unmapped: {},
      error: `读取文件失败：${file.readError}`,
    };
  }

  const input = file.bytes && file.bytes.byteLength > 0 ? file.bytes : file.text;
  const sniff = sniffPerioFormat(input);

  if (sniff.error) {
    return {
      format: 'unknown',
      patients: [],
      warnings: [],
      unmapped: {},
      error: sniff.error,
      compressed: sniff.compressed,
    };
  }

  if (sniff.format === 'perio-pkg-v1') {
    const decoded = await decodePerioPackage(input, {
      fileName: file.name,
      passphrase: options.passphrase,
    });
    const warnings: ImportWarning[] = [];
    for (const d of decoded.diagnostics) {
      if (d.severity === 'warning') {
        pushWarning(warnings, file.name, d.code, d.message, 'warn', `L${d.fileLine}`);
      } else if (d.severity === 'info') {
        pushWarning(warnings, file.name, d.code, d.message, 'info', `L${d.fileLine}`);
      }
    }
    if (!decoded.ok || !decoded.package) {
      const firstErr = decoded.diagnostics.find((d) => d.severity === 'error');
      const errMsg = firstErr
        ? `${firstErr.message}${firstErr.fileLine ? `（第 ${firstErr.fileLine} 行` : ''}${firstErr.chartExportId ? `，检查 ${firstErr.chartExportId}` : ''}${firstErr.fileLine ? '）' : ''}`
        : '解析 .perio 档案包失败';
      return {
        format: 'perio-pkg-v1',
        patients: [],
        warnings,
        unmapped: {},
        error: errMsg,
        diagnostics: decoded.diagnostics,
        requiresPassphrase: decoded.requiresPassphrase,
        encrypted: decoded.encrypted,
        compressed: decoded.compressed,
        sha256: decoded.sha256,
      };
    }

    const patients: InternalPatientChunk[] = decoded.package.patients.map((p) => ({
      sourceFile: file.name,
      sourceFormat: 'perio-pkg-v1',
      record_no: p.record_no,
      name: p.name,
      gender: p.gender,
      birth_date: p.birth_date,
      ...(p.phone !== undefined ? { phone: p.phone } : {}),
      ...(p.id_card !== undefined ? { id_card: p.id_card } : {}),
      charts: p.charts.map((c) => ({
        ...(c.export_id !== undefined ? { export_id: c.export_id } : {}),
        chart_date: c.chart_date,
        data: c.data,
        bone_loss_percent: c.bone_loss_percent,
        smoking: c.smoking,
        ...(c.smoking_cigs_per_day !== undefined ? { smoking_cigs_per_day: c.smoking_cigs_per_day } : {}),
        systemic: c.systemic,
        ...(c.hba1c !== undefined ? { hba1c: c.hba1c } : {}),
        ...(c.visible_items !== undefined ? { visible_items: c.visible_items } : {}),
      })),
      merged_views: (p.merged_views ?? []).map((v) => ({
        source_refs: [...v.source_refs],
        display_date: v.display_date,
        strategy: v.strategy,
        resolutions: { ...v.resolutions },
      })),
    }));

    return {
      format: 'perio-pkg-v1',
      patients,
      warnings,
      unmapped: {},
      diagnostics: decoded.diagnostics,
      requiresPassphrase: false,
      encrypted: decoded.encrypted,
      compressed: decoded.compressed,
      sha256: decoded.sha256,
    };
  }

  if (sniff.format === 'perio-dsl-v2') {
    const decoded = decodeSingleChartPerio(input, { fileName: file.name });
    const warnings: ImportWarning[] = [];
    for (const d of decoded.diagnostics) {
      if (d.severity === 'warning') {
        pushWarning(warnings, file.name, d.code, d.message, 'warn', `L${d.fileLine}`);
      }
    }
    if (!decoded.ok || !decoded.chartData) {
      const firstErr = decoded.diagnostics.find((d) => d.severity === 'error');
      return {
        format: 'perio-dsl-v2',
        patients: [],
        warnings,
        unmapped: {},
        error: firstErr ? `${firstErr.message}（第 ${firstErr.fileLine} 行）` : '解析单表 .perio 失败',
        diagnostics: decoded.diagnostics,
      };
    }

    const chartDate = decoded.meta.date || new Date().toISOString().slice(0, 10);
    const supplied = options.singleChartPatients?.[file.name];
    const recNo = supplied?.record_no?.trim() ?? '';
    const name = supplied?.name?.trim() ?? '';
    if (!recNo || !name) {
      pushWarning(
        warnings,
        file.name,
        'single_chart_needs_patient',
        '单表 .perio 不含患者身份信息，请在预览中补充病历号与姓名后导入',
        'info',
      );
      return {
        format: 'perio-dsl-v2',
        patients: [],
        warnings,
        unmapped: {},
        diagnostics: decoded.diagnostics,
        singleChartDraft: {
          fileName: file.name,
          chartDate,
          record_no: recNo,
          name,
          gender: supplied?.gender ?? '',
          birth_date: supplied?.birth_date ?? '',
        },
      };
    }

    return {
      format: 'perio-dsl-v2',
      patients: [
        {
          sourceFile: file.name,
          sourceFormat: 'perio-dsl-v2',
          record_no: truncateId(recNo, MAX_RECORD_NO_LEN),
          name: truncateId(name, MAX_NAME_LEN),
          gender: supplied?.gender ?? '',
          birth_date: truncateId((supplied?.birth_date ?? '').trim(), MAX_BIRTH_DATE_LEN),
          charts: [
            {
              chart_date: chartDate,
              data: decoded.chartData,
              bone_loss_percent: decoded.meta.bl ?? null,
              smoking: (decoded.meta.smoking ?? '') as ExportChart['smoking'],
              smoking_cigs_per_day: decoded.meta.cigs ?? null,
              systemic: (decoded.meta.systemic ?? '') as ExportChart['systemic'],
              hba1c: decoded.meta.hba1c ?? null,
              visible_items: decoded.meta.items ? [...decoded.meta.items] : null,
            },
          ],
          merged_views: [],
        },
      ],
      warnings,
      unmapped: {},
      diagnostics: decoded.diagnostics,
    };
  }

  // Fallback to legacy JSON parser (permanent compatibility per Decision 4C).
  return parseSingleFile(file);
}

// ---- Batch clustering, dedup, and export_id remapping ---------------------

interface PatientCluster {
  record_no: string;
  name: string;
  gender: Gender;
  birth_date: string;
  phone?: string;
  id_card?: string;
  formats: Set<Exclude<DetectedImportFormat, 'unknown'>>;
  charts: ExportChart[];
  /** Signature -> list of indices in `charts`. */
  chartsBySignature: Map<string, number[]>;
  usedExportIds: Set<string>;
  /** Export ids currently referenced by any accepted merged_view in this cluster. */
  claimedExportIds: Set<string>;
  mergedViews: PatientExportMergedView[];
}

function assembleImportBatch(
  files: ImportSourceFile[],
  parsedResults: ParsedFileResult[],
): ImportBatchPlan {
  const reports: ImportFileReport[] = [];
  const allWarnings: ImportWarning[] = [];
  const clusters = new Map<string, PatientCluster>();
  const singleChartDrafts: SingleChartImportDraft[] = [];
  let deduplicatedChartCount = 0;

  for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
    const file = files[fileIndex];
    const parsed = parsedResults[fileIndex];

    if (parsed.singleChartDraft) {
      singleChartDrafts.push(parsed.singleChartDraft);
    }

    if (parsed.error) {
      const report: ImportFileReport = {
        fileName: file.name,
        status: 'error',
        format: parsed.format,
        patientCount: 0,
        chartCount: 0,
        mergedViewCount: 0,
        warnings: parsed.warnings,
        unmapped: parsed.unmapped,
        error: parsed.error,
        ...(parsed.diagnostics ? { diagnostics: parsed.diagnostics } : {}),
        ...(parsed.requiresPassphrase !== undefined ? { requiresPassphrase: parsed.requiresPassphrase } : {}),
        ...(parsed.encrypted !== undefined ? { encrypted: parsed.encrypted } : {}),
        ...(parsed.compressed !== undefined ? { compressed: parsed.compressed } : {}),
        ...(parsed.sha256 !== undefined ? { sha256: parsed.sha256 } : {}),
      };
      reports.push(report);
      allWarnings.push(...parsed.warnings);
      continue;
    }

    const fileWarnings = [...parsed.warnings];
    let fileChartCount = 0;
    let fileMergedViewCount = 0;

    for (let pIdx = 0; pIdx < parsed.patients.length; pIdx += 1) {
      const chunk = parsed.patients[pIdx];
      fileChartCount += chunk.charts.length;
      fileMergedViewCount += chunk.merged_views.length;

      let cluster = clusters.get(chunk.record_no);
      if (!cluster) {
        cluster = {
          record_no: chunk.record_no,
          name: chunk.name,
          gender: chunk.gender,
          birth_date: chunk.birth_date,
          ...(chunk.phone !== undefined ? { phone: chunk.phone } : {}),
          ...(chunk.id_card !== undefined ? { id_card: chunk.id_card } : {}),
          formats: new Set([chunk.sourceFormat]),
          charts: [],
          chartsBySignature: new Map(),
          usedExportIds: new Set(),
          claimedExportIds: new Set(),
          mergedViews: [],
        };
        clusters.set(chunk.record_no, cluster);
      } else {
        if (!cluster.formats.has(chunk.sourceFormat)) {
          const involvesFlat =
            chunk.sourceFormat === 'periochart.flat.v3' ||
            cluster.formats.has('periochart.flat.v3');
          if (involvesFlat) {
            pushWarning(
              fileWarnings,
              file.name,
              'cross_format_merge',
              `外部 patient_id 与自有导出包病历号 ${chunk.record_no} 相同，已按同一患者合并，请核对`,
              'warn',
            );
          }
          cluster.formats.add(chunk.sourceFormat);
        }
        if (chunk.name && cluster.name && chunk.name !== cluster.name) {
          pushWarning(
            fileWarnings,
            file.name,
            'patient_name_mismatch',
            `病历号 ${chunk.record_no} 姓名不一致（保留 "${cluster.name}"，当前文件 "${chunk.name}"）`,
            'warn',
          );
        } else if (!cluster.name && chunk.name) {
          cluster.name = chunk.name;
        }
        if (chunk.birth_date && cluster.birth_date && chunk.birth_date !== cluster.birth_date) {
          pushWarning(
            fileWarnings,
            file.name,
            'patient_dob_mismatch',
            `病历号 ${chunk.record_no} 出生日期不一致（保留 "${cluster.birth_date}"，当前文件 "${chunk.birth_date}"）`,
            'warn',
          );
        } else if (!cluster.birth_date && chunk.birth_date) {
          cluster.birth_date = chunk.birth_date;
        }
        if (!cluster.gender && chunk.gender) {
          cluster.gender = chunk.gender;
        }
        if (!cluster.phone && chunk.phone) {
          cluster.phone = chunk.phone;
        }
        if (!cluster.id_card && chunk.id_card) {
          cluster.id_card = chunk.id_card;
        }
      }

      // Which original export_ids in this chunk are referenced by merged_views?
      const chunkReferencedIds = new Set<string>();
      for (const view of chunk.merged_views) {
        for (const ref of view.source_refs) {
          chunkReferencedIds.add(ref);
        }
      }

      const localIdMap = new Map<string, string>();
      const renamedIds: Array<[string, string]> = [];

      for (let cIdx = 0; cIdx < chunk.charts.length; cIdx += 1) {
        const chart = chunk.charts[cIdx];
        const origId = typeof chart.export_id === 'string' && chart.export_id.trim()
          ? chart.export_id.trim()
          : undefined;
        const sig = chartContentSignature(chart);
        const existingIndices = cluster.chartsBySignature.get(sig) ?? [];

        // Can we deduplicate against an existing identical chart on the same day?
        let dedupTargetId: string | null = null;
        if (existingIndices.length > 0) {
          const isRefByChunkView = origId !== undefined && chunkReferencedIds.has(origId);
          for (const idx of existingIndices) {
            const candidate = cluster.charts[idx];
            if (!candidate.export_id) continue;
            // Avoid letting two merged_views claim the same chart export_id.
            if (isRefByChunkView && cluster.claimedExportIds.has(candidate.export_id)) {
              continue;
            }
            dedupTargetId = candidate.export_id;
            break;
          }
          if (dedupTargetId === null && isRefByChunkView) {
            pushWarning(
              fileWarnings,
              file.name,
              'dedup_skipped_for_merged_view',
              `患者 ${chunk.record_no} 在 ${chart.chart_date} 存在重复检查，但因被合并视图引用已保留独立副本`,
              'warn',
            );
          }
        }

        if (dedupTargetId !== null) {
          if (origId) localIdMap.set(origId, dedupTargetId);
          deduplicatedChartCount += 1;
          pushWarning(
            fileWarnings,
            file.name,
            'duplicate_chart_deduped',
            `患者 ${chunk.record_no} 在 ${chart.chart_date} 存在内容完全相同的重复检查，已自动去重`,
            'warn',
          );
          continue;
        }

        const { id: finalId, renamed } = allocateExportId(
          origId,
          cluster.usedExportIds,
          `f${fileIndex + 1}p${pIdx + 1}c${cIdx + 1}`,
        );
        if (origId) {
          localIdMap.set(origId, finalId);
          if (renamed) {
            renamedIds.push([origId, finalId]);
          }
        }

        const chartCopy: ExportChart = {
          ...chart,
          export_id: finalId,
        };
        const newIdx = cluster.charts.length;
        cluster.charts.push(chartCopy);
        existingIndices.push(newIdx);
        cluster.chartsBySignature.set(sig, existingIndices);
      }

      if (renamedIds.length > 0) {
        const preview = renamedIds.slice(0, 5).map(([a, b]) => `${a}->${b}`).join(', ');
        pushWarning(
          fileWarnings,
          file.name,
          'export_id_remapped',
          `患者 ${chunk.record_no} 合并时检测到 ${renamedIds.length} 个 export_id 冲突，已重命名并同步更新合并视图引用`,
          'info',
          renamedIds.length > 5 ? `${preview} ...` : preview,
        );
      }

      const activeCluster = cluster;
      // Remap merged_views references and resolutions using localIdMap.
      for (const view of chunk.merged_views) {
        const remappedRefs: string[] = [];
        const seen = new Set<string>();
        for (const ref of view.source_refs) {
          const mapped = localIdMap.get(ref) ?? ref;
          if (!seen.has(mapped)) {
            seen.add(mapped);
            remappedRefs.push(mapped);
          }
        }
        const remappedResolutions: Record<string, string> = {};
        for (const [key, val] of Object.entries(view.resolutions)) {
          remappedResolutions[key] = localIdMap.get(val) ?? val;
        }
        remappedRefs.forEach((r) => activeCluster.claimedExportIds.add(r));
        activeCluster.mergedViews.push({
          source_refs: remappedRefs,
          display_date: view.display_date,
          strategy: view.strategy,
          resolutions: remappedResolutions,
        });
      }
    }

    const report: ImportFileReport = {
      fileName: file.name,
      status: 'ok',
      format: parsed.format,
      patientCount: parsed.patients.length,
      chartCount: fileChartCount,
      mergedViewCount: fileMergedViewCount,
      warnings: fileWarnings,
      unmapped: parsed.unmapped,
      ...(parsed.diagnostics ? { diagnostics: parsed.diagnostics } : {}),
      ...(parsed.requiresPassphrase !== undefined ? { requiresPassphrase: parsed.requiresPassphrase } : {}),
      ...(parsed.encrypted !== undefined ? { encrypted: parsed.encrypted } : {}),
      ...(parsed.compressed !== undefined ? { compressed: parsed.compressed } : {}),
      ...(parsed.sha256 !== undefined ? { sha256: parsed.sha256 } : {}),
    };
    reports.push(report);
    allWarnings.push(...fileWarnings);
  }

  // Assemble unified v2 PatientExportPackage and detect same-day coexisting charts.
  let sameDayCoexistCount = 0;
  let totalCharts = 0;
  let totalMergedViews = 0;

  const patients: ExportPatient[] = [];
  for (const cluster of clusters.values()) {
    const byDate = new Map<string, number>();
    for (const chart of cluster.charts) {
      byDate.set(chart.chart_date, (byDate.get(chart.chart_date) ?? 0) + 1);
    }
    for (const [date, count] of byDate.entries()) {
      if (count > 1) {
        sameDayCoexistCount += count - 1;
        pushWarning(
          allWarnings,
          '批内合并',
          'same_day_coexist',
          `患者 ${cluster.record_no} 在 ${date} 有 ${count} 张内容不同的检查，已按同日并存保留`,
          'info',
        );
      }
    }

    totalCharts += cluster.charts.length;
    totalMergedViews += cluster.mergedViews.length;
    patients.push({
      record_no: cluster.record_no,
      name: cluster.name,
      gender: cluster.gender,
      birth_date: cluster.birth_date,
      ...(cluster.phone !== undefined ? { phone: cluster.phone } : {}),
      ...(cluster.id_card !== undefined ? { id_card: cluster.id_card } : {}),
      charts: cluster.charts,
      ...(cluster.mergedViews.length > 0 ? { merged_views: cluster.mergedViews } : {}),
    });
  }

  let pkg: PatientExportPackage | null = null;
  if (patients.length > 0) {
    const assembled: PatientExportPackage = {
      format: 'perio-chart-patient-export',
      schema_version: 4,
      exported_at: new Date().toISOString(),
      patients,
    };
    const invalid = validatePatientExportPackage(assembled);
    if (invalid) {
      pushWarning(
        allWarnings,
        '批内合并',
        'assembled_package_invalid',
        `合并后的导出包未通过校验：${invalid}`,
        'warn',
      );
      pkg = null;
    } else {
      pkg = assembled;
    }
  }

  const failedFiles = reports.filter((r) => r.status === 'error');
  const requiresPassphrase = reports.some((r) => r.requiresPassphrase === true);
  const okReports = reports.filter((r) => r.status === 'ok');
  const uniqueFormats = [...new Set(okReports.map((r) => r.format))];
  const importFormatLabel =
    uniqueFormats.length === 0
      ? 'unknown'
      : uniqueFormats.length === 1
        ? uniqueFormats[0]
        : 'mixed';
  const singleSha =
    okReports.length === 1 && okReports[0].sha256 ? okReports[0].sha256 : undefined;
  return {
    package: pkg,
    files: reports,
    failedFiles,
    warnings: allWarnings,
    requiresPassphrase,
    singleChartDrafts,
    auditMeta: {
      import_format: importFormatLabel,
      ...(singleSha ? { package_sha256: singleSha } : {}),
      compressed: okReports.some((r) => r.compressed === true),
      pii_encrypted: okReports.some((r) => r.encrypted === true),
    },
    summary: {
      totalFiles: files.length,
      succeededFiles: reports.length - failedFiles.length,
      failedFiles: failedFiles.length,
      patientCount: pkg ? pkg.patients.length : 0,
      chartCount: pkg ? totalCharts : 0,
      mergedViewCount: pkg ? totalMergedViews : 0,
      deduplicatedChartCount,
      sameDayCoexistCount,
    },
  };
}

/** Synchronous JSON-only batch planner kept for legacy callers & unit tests. */
export function planImportBatch(files: ImportSourceFile[]): ImportBatchPlan {
  return assembleImportBatch(files, files.map((file) => parseSingleFile(file)));
}

/** Unified async batch planner supporting `.perio`, `.perio.gz`, single-chart `@perio 2`, and legacy JSON. */
export async function planImportBatchAsync(
  files: ImportSourceFile[],
  options: PlanImportBatchOptions = {},
): Promise<ImportBatchPlan> {
  const parsedList = await Promise.all(files.map((file) => parseSingleFileAsync(file, options)));
  return assembleImportBatch(files, parsedList);
}
