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

export type PerioDslField = 'PD' | 'REC' | 'BOP' | 'PLQ' | 'TM' | 'FI' | 'KTW' | 'SUP' | 'TYPE';
export type DslWriteMode = 'keep' | 'ovr';
export type DslRandomMode = 's' | 't' | 'adj';

export const ALL_PERIO_DSL_FIELDS: readonly PerioDslField[] = [
  'PD',
  'REC',
  'BOP',
  'PLQ',
  'TM',
  'FI',
  'KTW',
  'SUP',
  'TYPE',
];

/** Display names used in UI/prompts; internal field keys remain stable. */
export const FIELD_DISPLAY_NAME: Readonly<Record<PerioDslField, string>> = {
  PD: 'PD',
  REC: 'GM',
  BOP: 'BOP',
  PLQ: 'PI',
  TM: 'MOB',
  FI: 'FURC',
  KTW: 'KTW',
  SUP: 'SUP',
  TYPE: 'TYPE',
};

export const ALL_FDI_TEETH: readonly number[] = [
  ...UPPER_TEETH_LEFT_TO_RIGHT,
  ...LOWER_TEETH_LEFT_TO_RIGHT,
];

export const VALID_FDI_SET = new Set<number>(ALL_FDI_TEETH);
export const NON_PROBABLE_TYPES = new Set<ToothType>(['missing', 'bridge', 'removable']);

/**
 * Single source of truth for REC / GM sign semantics, aligned with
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
 * Clinical healthy baseline defaults used by `HEALTH` and `*_HEALTH` DSL
 * commands. Aligns with `CAL = PD + GM` so `[3,2,3] + [-3,-2,-3] = [0,0,0]`.
 * KTW is intentionally excluded because it has no universal fixed healthy value.
 */
export const HEALTH_DEFAULTS = {
  pd: [3, 2, 3] as const,
  gm: [-3, -2, -3] as const,
  bop: false,
  sup: false,
  pi: false,
  mob: 0,
  furc: 0,
} as const;

export const SITE_ORDER_SPEC = {
  buccal: ['MB', 'B_MID', 'DB'] as const,
  lingual: ['ML', 'L_MID', 'DL'] as const,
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

/** Single-source helper describing REC/GM sign rules for prompts. */
export function formatGmSignPromptRule(): string {
  return `GM 符号契约（${GM_SIGN_CONTRACT.formula}）：${GM_SIGN_CONTRACT.positiveLabel}；${GM_SIGN_CONTRACT.negativeLabel}；${GM_SIGN_CONTRACT.zeroLabel}；范围 ${GM_SIGN_CONTRACT.minMm}~${GM_SIGN_CONTRACT.maxMm}mm`;
}

/** Normalize a parsed GM numeric value against the shared sign contract (no -0). */
export function normalizeGmValue(val: number): number {
  const rounded = Math.round(val);
  return rounded === 0 ? 0 : rounded;
}
