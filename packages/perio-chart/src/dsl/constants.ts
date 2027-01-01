import {
  FURC_MAX,
  FURC_MIN,
  GM_MAX,
  GM_MIN,
  KTW_MAX,
  KTW_MIN,
  LOWER_TEETH_LEFT_TO_RIGHT,
  MOB_MAX,
  MOB_MIN,
  PD_MAX,
  PD_MIN,
  UPPER_TEETH_LEFT_TO_RIGHT,
  type ToothType,
} from '../types';

export type PerioDslField = 'PD' | 'GM' | 'BOP' | 'PI' | 'MOB' | 'FURC' | 'KTW' | 'SUP' | 'TYPE';
export type PerioMetricField = Exclude<PerioDslField, 'TYPE'>;
export type DslWriteMode = 'keep' | 'ovr';
export type DslSeqDirection = 'm2d' | 'd2m' | 'flow';

export const DSL_MAJOR_VERSION = 2;

/** Extension API major version (evolves independently from DSL syntax version). */
export const DSL_EXTENSION_API_VERSION = 1;

/** All capabilities supported by this core host. Unknown capabilities fail closed. */
export const KNOWN_DSL_EXTENSION_CAPABILITIES = [
  'value_expr',
  'delta_expr',
  'default_expr',
  'custom_statement',
  'post_diagnostic',
  'autofill_provider',
] as const;

export const ALL_PERIO_DSL_FIELDS: readonly PerioDslField[] = [
  'PD',
  'GM',
  'BOP',
  'PI',
  'MOB',
  'FURC',
  'KTW',
  'SUP',
  'TYPE',
];

export const ALL_METRIC_FIELDS: readonly PerioMetricField[] = [
  'PD',
  'GM',
  'BOP',
  'SUP',
  'PI',
  'MOB',
  'FURC',
  'KTW',
];

/** Display names (canonical PerioDSL 2.0 uppercase identifiers). */
export const FIELD_DISPLAY_NAME: Readonly<Record<PerioDslField, string>> = {
  PD: 'PD',
  GM: 'GM',
  BOP: 'BOP',
  PI: 'PI',
  MOB: 'MOB',
  FURC: 'FURC',
  KTW: 'KTW',
  SUP: 'SUP',
  TYPE: 'TYPE',
};

/**
 * Legacy field aliases removed in PerioDSL 2.0 (Decision 2B).
 * Rejected in BOTH strict and lenient modes with replacement suggestions.
 */
export const LEGACY_FIELD_ALIASES: Readonly<Record<string, PerioMetricField>> = {
  REC: 'GM',
  PLQ: 'PI',
  PCR: 'PI',
  PLAQUE: 'PI',
  TM: 'MOB',
  FI: 'FURC',
  KMW: 'KTW',
};

export const ALL_FDI_TEETH: readonly number[] = [
  ...UPPER_TEETH_LEFT_TO_RIGHT,
  ...LOWER_TEETH_LEFT_TO_RIGHT,
];

/** Deterministic FDI display order used by both Flat and Compact serializers. */
export const FDI_DISPLAY_ORDER: readonly number[] = ALL_FDI_TEETH;

export const FDI_DISPLAY_INDEX: ReadonlyMap<number, number> = new Map(
  FDI_DISPLAY_ORDER.map((fdi, index) => [fdi, index]),
);

export const VALID_FDI_SET = new Set<number>(ALL_FDI_TEETH);
export const NON_PROBABLE_TYPES = new Set<ToothType>(['missing', 'bridge', 'removable']);
export const VALID_TOOTH_TYPES = new Set<ToothType>([
  'natural',
  'implant',
  'crown',
  'bridge',
  'removable',
  'missing',
]);

/**
 * Compact Canonical default-extraction threshold:
 * a field is extracted to `default ...` only when zero eligible teeth have
 * any `null` value AND the mode strictly exceeds 50% (count >= 2, eligible >= 2).
 */
export const COMPACT_DEFAULT_MIN_FRACTION = 0.5;

/** Hard security bounds enforced before/during parsing and execution. */
export const DEFAULT_DSL_LIMITS = {
  maxBytes: 65536,
  maxLines: 1000,
  maxStatements: 2000,
  maxPatchOps: 5000,
} as const;

export const ALLOWED_META_KEYS = new Set<string>([
  'date',
  'bl',
  'smoking',
  'cigs',
  'systemic',
  'hba1c',
  'items',
]);

export const CIGS_LIMITS = {
  min: 0,
  max: 200,
} as const;

export const HBA1C_LIMITS = {
  min: 3.0,
  max: 20.0,
} as const;

/** Fold exact daily cigarette count into legacy 3-tier smoking classification. */
export function smokingTierFromCigs(cigs: number): 'none' | 'light' | 'heavy' {
  if (cigs <= 0) return 'none';
  if (cigs < 20) return 'light';
  return 'heavy';
}
export const UNPERSISTED_META_KEYS = new Set<string>(['examiner']);
export const FORBIDDEN_META_PII_KEYS = new Set<string>([
  'name',
  'patient',
  'patient_name',
  'record_no',
  'id_card',
  'phone',
  'mobile',
  'tel',
  'birth',
  'birth_date',
  'dob',
  'age',
  'gender',
  'sex',
  'address',
  'email',
  'ssn',
  'id',
  '身份证',
  '姓名',
  '病历号',
  '电话',
  '手机',
  '出生日期',
]);

/**
 * Single source of truth for GM sign semantics, aligned with
 * `@kqstone/perio-chart` (`CAL = PD + GM`, stored in `recession_*`).
 */
export const GM_SIGN_CONTRACT = {
  formula: 'CAL = PD + GM',
  positiveLabel: '正值(+)表示龈缘位于釉牙骨质界根方（退缩）',
  negativeLabel: '负值(-)表示龈缘位于釉牙骨质界冠方（增生/覆盖）',
  zeroLabel: '0 表示龈缘位于釉牙骨质界（齐 CEJ）',
  minMm: GM_MIN,
  maxMm: GM_MAX,
} as const;

export const PD_LIMITS = {
  minMm: PD_MIN,
  maxMm: PD_MAX,
} as const;

export const MOB_LIMITS = {
  min: MOB_MIN,
  max: MOB_MAX,
} as const;

export const FURC_LIMITS = {
  min: FURC_MIN,
  max: FURC_MAX,
} as const;

export const KTW_LIMITS = {
  minMm: KTW_MIN,
  maxMm: KTW_MAX,
} as const;

/**
 * Clinical normal baseline defaults used by `preset normal`.
 * Aligns with `CAL = PD + GM` so `[2,1,2] + [-2,-1,-2] = [0,0,0]`.
 * KTW is intentionally excluded because it has no universal fixed normal value.
 */
export const NORMAL_DEFAULTS = {
  pd: [2, 1, 2] as const,
  gm: [-2, -1, -2] as const,
  bop: false,
  sup: false,
  pi: false,
  mob: 0,
  furc: 0,
} as const;

export const SITE_ORDER_SPEC = {
  buccal: ['MB', 'BC', 'DB'] as const,
  lingual: ['ML', 'LC', 'DL'] as const,
  plaque: ['M', 'B', 'D', 'L'] as const,
  furcationUpperLingual: ['ML', 'DL'] as const,
  furcationLowerLingual: ['L'] as const,
} as const;

/** Canonical tooth groups shared by parser, serializer, and host prompts. */
export const TOOTH_GROUPS: Readonly<Record<string, readonly number[]>> = {
  UR: [11, 12, 13, 14, 15, 16, 17, 18],
  Q1: [11, 12, 13, 14, 15, 16, 17, 18],
  UL: [21, 22, 23, 24, 25, 26, 27, 28],
  Q2: [21, 22, 23, 24, 25, 26, 27, 28],
  LL: [31, 32, 33, 34, 35, 36, 37, 38],
  Q3: [31, 32, 33, 34, 35, 36, 37, 38],
  LR: [41, 42, 43, 44, 45, 46, 47, 48],
  Q4: [41, 42, 43, 44, 45, 46, 47, 48],
  UPPER: UPPER_TEETH_LEFT_TO_RIGHT,
  LOWER: LOWER_TEETH_LEFT_TO_RIGHT,
  ALL: ALL_FDI_TEETH,
  WISDOM: [18, 28, 38, 48],
  EIGHTHS: [18, 28, 38, 48],
  M3: [18, 28, 38, 48],
  MOLARS: [16, 17, 18, 26, 27, 28, 36, 37, 38, 46, 47, 48],
  MOLAR: [16, 17, 18, 26, 27, 28, 36, 37, 38, 46, 47, 48],
  PREMOLARS: [14, 15, 24, 25, 34, 35, 44, 45],
  PREMOLAR: [14, 15, 24, 25, 34, 35, 44, 45],
  ANTERIOR: [11, 12, 13, 21, 22, 23, 31, 32, 33, 41, 42, 43],
  ANT: [11, 12, 13, 21, 22, 23, 31, 32, 33, 41, 42, 43],
  POSTERIOR: [14, 15, 16, 17, 18, 24, 25, 26, 27, 28, 34, 35, 36, 37, 38, 44, 45, 46, 47, 48],
  POST: [14, 15, 16, 17, 18, 24, 25, 26, 27, 28, 34, 35, 36, 37, 38, 44, 45, 46, 47, 48],
  INCISORS: [11, 12, 21, 22, 31, 32, 41, 42],
  CANINES: [13, 23, 33, 43],
  UPPER_MOLARS: [16, 17, 18, 26, 27, 28],
  LOWER_MOLARS: [36, 37, 38, 46, 47, 48],
  UPPER_ANTERIOR: [11, 12, 13, 21, 22, 23],
  LOWER_ANTERIOR: [31, 32, 33, 41, 42, 43],
  UPPER_POSTERIOR: [14, 15, 16, 17, 18, 24, 25, 26, 27, 28],
  LOWER_POSTERIOR: [34, 35, 36, 37, 38, 44, 45, 46, 47, 48],
};

/** Single-source helper describing GM sign rules for prompts. */
export function formatGmSignPromptRule(): string {
  return `GM 符号契约（${GM_SIGN_CONTRACT.formula}）：${GM_SIGN_CONTRACT.positiveLabel}；${GM_SIGN_CONTRACT.negativeLabel}；${GM_SIGN_CONTRACT.zeroLabel}；范围 ${GM_SIGN_CONTRACT.minMm}~${GM_SIGN_CONTRACT.maxMm}mm`;
}

/** Normalize a parsed GM numeric value against the shared sign contract (no -0). */
export function normalizeGmValue(val: number): number {
  const rounded = Math.round(val);
  return rounded === 0 ? 0 : rounded;
}
