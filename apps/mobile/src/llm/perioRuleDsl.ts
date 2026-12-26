import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  buildChartData,
  createDefaultChartData,
  createDefaultToothData,
  isMolar,
  isUpperMolar,
  normalizeBoolTriple,
  normalizePlaque,
  type BoolTriple,
  type ChartData,
  type PlaqueQuad,
  type ToothData,
  type ToothType,
} from '@kqstone/perio-chart';
import { normalizeVoiceText } from './voiceNormalize';

// ============================================================================
// 1. Single-source constants, types, and REC/GM sign contract
// ============================================================================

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

// Display names used in prompts/UI; internal field keys stay unchanged.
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

const VALID_FDI_SET = new Set<number>(ALL_FDI_TEETH);
const NON_PROBABLE_TYPES = new Set<ToothType>(['missing', 'bridge', 'removable']);

/**
 * Single source of truth for REC / GM sign semantics, aligned with
 * `@kqstone/perio-chart` (`CAL = PD + GM`, stored in `recession_*`):
 * - positive (+): gingival margin is apical to CEJ (recession / 退缩)
 * - negative (-): gingival margin is coronal to CEJ (overgrowth / 冠方)
 * - 0: gingival margin is at CEJ (齐釉牙骨质界)
 *
 * Both the parser/executor and `buildPerioLlmSystemPrompt` read from here.
 */
export const GM_SIGN_CONTRACT = {
  formula: 'CAL = PD + GM',
  positiveLabel: '正值(+)表示龈缘位于釉牙骨质界根方（退缩）',
  negativeLabel: '负值(-)表示龈缘位于釉牙骨质界冠方（增生/覆盖）',
  zeroLabel: '0 表示龈缘位于釉牙骨质界（齐 CEJ）',
  minMm: -19,
  maxMm: 20,
} as const;

export const PD_LIMITS = {
  minMm: 0,
  maxMm: 20,
  /** Positive integer > 20 in PD/GM is treated as likely glued digits (e.g. 34 for 3,4). */
  gluedThreshold: 20,
} as const;

export const GRADE_LIMITS = {
  min: 0,
  max: 3,
} as const;

export const SITE_ORDER_SPEC = {
  buccal: ['MB', 'B_MID', 'DB'] as const,
  lingual: ['ML', 'L_MID', 'DL'] as const,
  plaque: ['M', 'B', 'D', 'L'] as const,
  furcationUpperLingual: ['ML', 'DL'] as const,
  furcationLowerLingual: ['L'] as const,
} as const;

/** Canonical tooth groups shared by parser and system prompt. */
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

export const RANDOM_MODE_DOCS: Readonly<Record<DslRandomMode, string>> = {
  s: '~s 按位点稳定哈希（增删其他牙规则不漂移）',
  t: '~t 逐牙一致随机（同牙位点同值）',
  adj: '~adj 邻牙平滑相关（同颌相邻牙位趋势接近）',
};

const ARCH_POS_MAP = new Map<number, { jaw: 0 | 1; pos: number }>();
UPPER_TEETH_LEFT_TO_RIGHT.forEach((fdi, pos) => ARCH_POS_MAP.set(fdi, { jaw: 0, pos }));
LOWER_TEETH_LEFT_TO_RIGHT.forEach((fdi, pos) => ARCH_POS_MAP.set(fdi, { jaw: 1, pos }));

/** Single-source helper describing REC/GM sign rules for prompts. */
export function formatGmSignPromptRule(): string {
  return `GM 符号契约（${GM_SIGN_CONTRACT.formula}）：${GM_SIGN_CONTRACT.positiveLabel}；${GM_SIGN_CONTRACT.negativeLabel}；${GM_SIGN_CONTRACT.zeroLabel}；范围 ${GM_SIGN_CONTRACT.minMm}~${GM_SIGN_CONTRACT.maxMm}mm`;
}

/** Normalize a parsed GM numeric value against the shared sign contract. */
export function normalizeGmValue(val: number): number {
  const rounded = Math.round(val);
  return rounded === 0 ? 0 : rounded;
}

// ============================================================================
// 2. Structured diagnostics
// ============================================================================

export type DslDiagnosticSeverity = 'error' | 'warning' | 'info';

export type DslDiagnosticCode =
  | 'INVALID_LINE'
  | 'UNKNOWN_COMMAND'
  | 'MISSING_EQUALS'
  | 'INVALID_TOOTH'
  | 'CROSS_QUADRANT_RANGE'
  | 'EMPTY_TOOTH_SET'
  | 'UNKNOWN_SITE'
  | 'UNKNOWN_FIELD'
  | 'UNKNOWN_TOOTH_TYPE'
  | 'INVALID_VALUE'
  | 'VALUE_OUT_OF_RANGE'
  | 'DECIMAL_ROUNDED'
  | 'CM_SCALE_BLOCKED'
  | 'GLUED_DIGITS_BLOCKED'
  | 'IMPLANT_FI_CLEARED'
  | 'SINGLE_ROOT_FI_BLOCKED'
  | 'NON_PROBABLE_IGNORED'
  | 'OUT_OF_SCOPE'
  | 'KEEP_SKIPPED'
  | 'MISSING_CLEARED'
  | 'DELTA_NO_BASE';

export interface DslDiagnostic {
  code: DslDiagnosticCode;
  severity: DslDiagnosticSeverity;
  line: number;
  tooth?: number;
  message: string;
  hint?: string;
}

function pushDiagnostic(
  diagnostics: DslDiagnostic[],
  warnings: string[],
  diag: DslDiagnostic,
): void {
  diagnostics.push(diag);
  if (diag.severity === 'error' || diag.severity === 'warning') {
    warnings.push(diag.message);
  }
}

/** Format diagnostics into a compact prompt snippet for LLM repair. */
export function formatDiagnosticsForRepair(diagnostics: readonly DslDiagnostic[]): string {
  return diagnostics
    .map((d) => {
      const toothPart = d.tooth != null ? ` tooth=${d.tooth}` : '';
      const hintPart = d.hint ? `（建议：${d.hint}）` : '';
      return `[L${d.line} ${d.severity.toUpperCase()} ${d.code}${toothPart}] ${d.message}${hintPart}`;
    })
    .join('\n');
}

// ============================================================================
// 3. Public AST, options, and result interfaces
// ============================================================================

export interface SiteCoord {
  side: 'buccal' | 'lingual';
  index: 0 | 1 | 2;
}

export interface IntRange {
  min: number;
  max: number;
  randomMode?: DslRandomMode;
}

export type DepthRuleValue =
  | { kind: 'range'; min: number; max: number; randomMode?: DslRandomMode }
  | { kind: 'triple'; side: 'buccal' | 'lingual'; values: [number | null, number | null, number | null] }
  | {
      kind: 'six';
      buccal: [number | null, number | null, number | null];
      lingual: [number | null, number | null, number | null];
    }
  | { kind: 'clear' }
  | {
      kind: 'delta';
      /** +1 = increase existing values, -1 = decrease existing values. */
      sign: 1 | -1;
      min: number;
      max: number;
      randomMode?: DslRandomMode;
    };

export interface FlagOp {
  sites: SiteCoord[];
  plaque: Array<0 | 1 | 2 | 3>;
  value: boolean;
  isClear?: boolean;
}

export interface ParsedDslProgram {
  rawText: string;
  normalizedLines: string[];
  scopeTeeth: number[] | null;
  scopeFields: PerioDslField[] | null;
  defaultPdRange: IntRange | null;
  missingTeeth: number[];
  toothTypes: Array<{ teeth: number[]; toothType: ToothType; mode?: DslWriteMode; line?: number }>;
  skipRules: Array<{ teeth: number[]; fields: PerioDslField[]; line?: number }>;
  pdRules: Array<{
    teeth: number[];
    siteSpec: string;
    sites: SiteCoord[];
    value: DepthRuleValue;
    mode?: DslWriteMode;
    line?: number;
  }>;
  recRules: Array<{
    teeth: number[];
    sites: SiteCoord[];
    value: DepthRuleValue;
    mode?: DslWriteMode;
    line?: number;
  }>;
  bopRules: Array<{
    teeth: number[];
    sites: SiteCoord[];
    ops?: FlagOp[];
    mode?: DslWriteMode;
    line?: number;
  }>;
  plqRules: Array<{
    teeth: number[];
    plaqueIndices: Array<0 | 1 | 2 | 3>;
    ops?: FlagOp[];
    mode?: DslWriteMode;
    line?: number;
  }>;
  tmRules: Array<{
    teeth: number[];
    grade: number | null;
    isClear?: boolean;
    mode?: DslWriteMode;
    line?: number;
  }>;
  fiRules: Array<{
    teeth: number[];
    target: 'B' | 'L' | 'ML' | 'DL' | 'ALL';
    grade: number | null;
    isClear?: boolean;
    mode?: DslWriteMode;
    line?: number;
  }>;
  ktwRules: Array<{
    teeth: number[];
    value: number | null;
    isClear?: boolean;
    mode?: DslWriteMode;
    line?: number;
  }>;
  supRules: Array<{
    teeth: number[];
    sites: SiteCoord[];
    ops?: FlagOp[];
    isAllNegative?: boolean;
    isClear?: boolean;
    mode?: DslWriteMode;
    line?: number;
  }>;
  warnings: string[];
  diagnostics?: DslDiagnostic[];
}

export interface ApplyDslOptions {
  baseChart?: ChartData;
  /**
   * A: fill unmentioned, still-empty teeth with healthy defaults for the
   * indices involved in this entry. Default false.
   */
  autoFillUnmentionedTeeth?: boolean;
  /**
   * B: fill unmentioned empty sites on mentioned teeth, for the indices
   * recorded on that tooth in this entry. Default true.
   */
  autoFillMentionedSites?: boolean;
  /** PD range used by A/B fills. Default 1-3mm. */
  defaultPdRange?: IntRange;
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
  /** When true (default), resets in-scope fields on in-scope teeth before applying rules. */
  resetScopedFields?: boolean;
  /**
   * Default rule write mode when a line does not specify @KEEP or @OVR.
   * Defaults to 'keep' in incremental mode (baseChart provided && resetScopedFields === false),
   * and 'ovr' otherwise (empty/reset mode).
   */
  defaultWriteMode?: DslWriteMode;
  /** Optional integer seed for reproducible random generation. If omitted, hashed from rawText. */
  seed?: number;
}

export interface ApplyDslResult {
  chartData: ChartData;
  program: ParsedDslProgram;
  affectedTeeth: number[];
  effectiveScopeTeeth: number[];
  effectiveScopeFields: PerioDslField[];
  summaryLines: string[];
  warnings: string[];
  diagnostics?: DslDiagnostic[];
}

export interface ChartTypeSummary {
  missing: number[];
  implant: number[];
  bridge: number[];
  removable: number[];
  crown: number[];
}

// ============================================================================
// 4. Deterministic hashing and controllable RNG
// ============================================================================

/** Deterministic FNV-1a 32-bit hash returning a positive uint32 seed. */
export function hashStringToSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) || 1;
}

function mixSeed(...nums: number[]): number {
  let h = 0x811c9dc5;
  for (const n of nums) {
    h ^= n >>> 0;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || 1;
}

function createRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (lo === hi) return lo;
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function hashUnit(seed: number): number {
  return createRng(seed)();
}

function sampleRangeValue(
  range: IntRange,
  baseSeed: number,
  legacyRng: () => number,
  fdi: number,
  side: 'buccal' | 'lingual',
  siteIndex: 0 | 1 | 2,
  fieldTag: number,
): number {
  const lo = Math.min(range.min, range.max);
  const hi = Math.max(range.min, range.max);
  if (lo === hi) return lo;

  const mode = range.randomMode;
  if (!mode) {
    return randInt(legacyRng, lo, hi);
  }

  const sideTag = side === 'buccal' ? 1 : 2;
  if (mode === 's') {
    const s = mixSeed(baseSeed, 0x53, fieldTag, fdi, sideTag, siteIndex);
    return randInt(createRng(s), lo, hi);
  }

  if (mode === 't') {
    const s = mixSeed(baseSeed, 0x54, fieldTag, fdi);
    return randInt(createRng(s), lo, hi);
  }

  // mode === 'adj': piecewise-anchor interpolation along each dental arch
  // so adjacent teeth share smooth, order-independent correlated values.
  const arch = ARCH_POS_MAP.get(fdi);
  if (!arch) {
    const s = mixSeed(baseSeed, 0x41, fieldTag, fdi);
    return randInt(createRng(s), lo, hi);
  }
  const stride = 2;
  const leftAnchorPos = Math.floor(arch.pos / stride) * stride;
  const rightAnchorPos = Math.min(15, leftAnchorPos + stride);
  const uLeft = hashUnit(mixSeed(baseSeed, 0x41444a, fieldTag, arch.jaw, leftAnchorPos));
  const uRight = hashUnit(mixSeed(baseSeed, 0x41444a, fieldTag, arch.jaw, rightAnchorPos));
  const t = rightAnchorPos === leftAnchorPos ? 0 : (arch.pos - leftAnchorPos) / (rightAnchorPos - leftAnchorPos);
  const baseUnit = uLeft + (uRight - uLeft) * t;
  const anchorVal = lo + Math.round(baseUnit * (hi - lo));
  return Math.min(hi, Math.max(lo, anchorVal));
}

// ============================================================================
// 5. Line preprocessing (preserving line numbers & random suffixes)
// ============================================================================

interface PreprocessedLine {
  line: number; // 1-based original line index
  text: string;
}

function preprocessLines(raw: string): PreprocessedLine[] {
  let inFence = false;
  const out: PreprocessedLine[] = [];
  const rawLines = raw.split(/\r?\n/);

  for (let i = 0; i < rawLines.length; i += 1) {
    const trimmedFence = rawLines[i].trim();
    if (trimmedFence.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    void inFence;

    const normalized = rawLines[i]
      .replace(/[：]/g, ':')
      .replace(/[，、]/g, ',')
      .replace(/[；]/g, ';')
      .replace(/[！]/g, '!')
      .replace(/[＝]/g, '=')
      .replace(/[＋]/g, '+')
      .replace(/[－]/g, '-')
      // Only convert range tildes between digits so ~s/~t/~adj stay intact.
      .replace(/(\d)\s*[～~]\s*(?=-?\d)/g, '$1-')
      .replace(/\s+#.*$/, '')
      .trim();

    if (normalized) {
      out.push({ line: i + 1, text: normalized });
    }
  }
  return out;
}

// ============================================================================
// 6. Tooth, field, site, and value parsers
// ============================================================================

const FIELD_ALIAS: Record<string, PerioDslField> = {
  PD: 'PD',
  PROBING: 'PD',
  PROBING_DEPTH: 'PD',
  REC: 'REC',
  GM: 'REC',
  GINGIVAL_MARGIN: 'REC',
  RECESSION: 'REC',
  BOP: 'BOP',
  BLEEDING: 'BOP',
  PLQ: 'PLQ',
  PI: 'PLQ',
  PLAQUE: 'PLQ',
  PCR: 'PLQ',
  TM: 'TM',
  MOB: 'TM',
  MOBILITY: 'TM',
  FI: 'FI',
  FURC: 'FI',
  FURCATION: 'FI',
  KTW: 'KTW',
  KMW: 'KTW',
  KERATINIZED: 'KTW',
  SUP: 'SUP',
  SUPPURATION: 'SUP',
  TYPE: 'TYPE',
  MISSING: 'TYPE',
};

const TOOTH_TYPE_MAP: Record<string, ToothType> = {
  NATURAL: 'natural',
  IMPLANT: 'implant',
  CROWN: 'crown',
  BRIDGE: 'bridge',
  REMOVABLE: 'removable',
  MISSING: 'missing',
};

const TOP_LEVEL_COMMANDS = new Set<string>([
  'SCOPE_TEETH',
  'SCOPE_FIELDS',
  'MISSING',
  'TYPE',
  'PD_DEFAULT',
  'PD',
  'REC',
  'GM',
  'BOP',
  'PLQ',
  'PI',
  'PLAQUE',
  'TM',
  'MOB',
  'FI',
  'FURC',
  'KTW',
  'KMW',
  'SUP',
  'SUPPURATION',
  'SKIP',
]);

const CLEAR_TOKENS = new Set<string>(['_', 'CLR', 'CLEAR', 'NULL']);

function isClearToken(raw: string): boolean {
  return CLEAR_TOKENS.has(raw.trim().toUpperCase());
}

function expandToothAtom(
  atom: string,
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  add: (fdi: number) => void,
): void {
  const token = atom.trim().toUpperCase();
  if (!token) return;
  if (token === '全口') {
    ALL_FDI_TEETH.forEach(add);
    return;
  }
  const group = TOOTH_GROUPS[token];
  if (group) {
    group.forEach(add);
    return;
  }
  const rangeMatch = token.match(/^(\d{2})-(\d{2})$/);
  if (rangeMatch) {
    const start = Number(rangeMatch[1]);
    const end = Number(rangeMatch[2]);
    if (!VALID_FDI_SET.has(start) || !VALID_FDI_SET.has(end)) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'INVALID_TOOTH',
        severity: 'error',
        line,
        message: `忽略无效牙位区间: ${token}`,
        hint: 'FDI 牙位范围为 11-18, 21-28, 31-38, 41-48',
      });
      return;
    }
    const qStart = Math.floor(start / 10);
    const qEnd = Math.floor(end / 10);
    if (qStart !== qEnd) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'CROSS_QUADRANT_RANGE',
        severity: 'error',
        line,
        message: `跨象限区间不可自动展开，已忽略: ${token}`,
        hint: '请拆分为同象限区间，例如 11-17, 21-22',
      });
      return;
    }
    const lo = Math.min(start, end);
    const hi = Math.max(start, end);
    for (let fdi = lo; fdi <= hi; fdi += 1) {
      add(fdi);
    }
    return;
  }
  if (/^\d{2}$/.test(token)) {
    const fdi = Number(token);
    if (!VALID_FDI_SET.has(fdi)) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'INVALID_TOOTH',
        severity: 'error',
        line,
        tooth: fdi,
        message: `忽略无效牙位编号: ${fdi}`,
        hint: 'FDI 牙位范围为 11-18, 21-28, 31-38, 41-48',
      });
      return;
    }
    add(fdi);
    return;
  }
  pushDiagnostic(diagnostics, warnings, {
    code: 'INVALID_TOOTH',
    severity: 'error',
    line,
    message: `无法识别的牙位表达式: ${token}`,
    hint: '可使用 FDI 牙位、同象限区间或语义组（如 ALL!WISDOM、MOLARS）',
  });
}

function parseToothSpecInternal(
  spec: string,
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
): number[] {
  const trimmed = spec.trim().toUpperCase();
  if (!trimmed) return [];
  if (trimmed === 'ALL' || trimmed === '全口') {
    return [...ALL_FDI_TEETH];
  }

  // Collapse whitespace around `!` so `ALL ! WISDOM` becomes `ALL!WISDOM`.
  const normalized = trimmed.replace(/\s*!\s*/g, '!');
  const parts = normalized.split(/[\s/]+/).filter(Boolean);

  const out: number[] = [];
  const outSet = new Set<number>();
  const addIncluded = (fdi: number) => {
    if (!outSet.has(fdi)) {
      outSet.add(fdi);
      out.push(fdi);
    }
  };
  const removeExcluded = (fdi: number) => {
    if (outSet.has(fdi)) {
      outSet.delete(fdi);
      const idx = out.indexOf(fdi);
      if (idx !== -1) out.splice(idx, 1);
    }
  };

  let hadExclusion = false;

  for (const part of parts) {
    // Strip trailing comma left from `Q1!18, 21`
    const cleanedPart = part.replace(/^,+|,+$/g, '');
    if (!cleanedPart) continue;

    if (cleanedPart.startsWith('!')) {
      hadExclusion = true;
      const exclSegments = cleanedPart.slice(1).split('!').filter(Boolean);
      for (const seg of exclSegments) {
        const inner = seg.replace(/^\(|\)$/g, '');
        for (const atom of inner.split(',').filter(Boolean)) {
          expandToothAtom(atom, diagnostics, warnings, line, removeExcluded);
        }
      }
      continue;
    }

    if (cleanedPart.includes('!')) {
      hadExclusion = true;
      const [baseExpr, ...exclExprs] = cleanedPart.split('!');
      const localList: number[] = [];
      const localSet = new Set<number>();
      for (const atom of baseExpr.split(',').filter(Boolean)) {
        expandToothAtom(atom, diagnostics, warnings, line, (fdi) => {
          if (!localSet.has(fdi)) {
            localSet.add(fdi);
            localList.push(fdi);
          }
        });
      }
      for (const excl of exclExprs) {
        const inner = excl.replace(/^\(|\)$/g, '');
        for (const atom of inner.split(',').filter(Boolean)) {
          expandToothAtom(atom, diagnostics, warnings, line, (fdi) => {
            localSet.delete(fdi);
          });
        }
      }
      for (const fdi of localList) {
        if (localSet.has(fdi)) addIncluded(fdi);
      }
      continue;
    }

    for (const atom of cleanedPart.split(',').filter(Boolean)) {
      expandToothAtom(atom, diagnostics, warnings, line, addIncluded);
    }
  }

  if (hadExclusion && out.length === 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'EMPTY_TOOTH_SET',
      severity: 'warning',
      line,
      message: `牙位表达式排除后为空: ${spec.trim()}`,
    });
  }

  return out;
}

export function parseToothSpec(spec: string, warnings: string[]): number[] {
  const diagnostics: DslDiagnostic[] = [];
  return parseToothSpecInternal(spec, diagnostics, warnings, 1);
}

function parseFieldScopeSpecInternal(
  spec: string,
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
): PerioDslField[] {
  const upper = spec.trim().toUpperCase();
  if (!upper || upper === 'ALL' || upper === '全部') {
    return [...ALL_PERIO_DSL_FIELDS];
  }
  const fields: PerioDslField[] = [];
  const seen = new Set<PerioDslField>();
  for (const token of upper.split(/[\s,/]+/).filter(Boolean)) {
    const mapped = FIELD_ALIAS[token];
    if (!mapped) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'UNKNOWN_FIELD',
        severity: 'warning',
        line,
        message: `忽略未知指数作用域: ${token}`,
        hint: `允许值: ${ALL_PERIO_DSL_FIELDS.map((f) => FIELD_DISPLAY_NAME[f]).join(', ')}`,
      });
      continue;
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      fields.push(mapped);
    }
  }
  return fields;
}

export function parseFieldScopeSpec(spec: string, warnings: string[]): PerioDslField[] {
  const diagnostics: DslDiagnostic[] = [];
  return parseFieldScopeSpecInternal(spec, diagnostics, warnings, 1);
}

const SITE_MAP: Record<string, { sites: SiteCoord[]; plaque: Array<0 | 1 | 2 | 3> }> = {
  PROX: {
    sites: [
      { side: 'buccal', index: 0 },
      { side: 'buccal', index: 2 },
      { side: 'lingual', index: 0 },
      { side: 'lingual', index: 2 },
    ],
    plaque: [0, 2],
  },
  PROXIMAL: {
    sites: [
      { side: 'buccal', index: 0 },
      { side: 'buccal', index: 2 },
      { side: 'lingual', index: 0 },
      { side: 'lingual', index: 2 },
    ],
    plaque: [0, 2],
  },
  ALL: {
    sites: [
      { side: 'buccal', index: 0 },
      { side: 'buccal', index: 1 },
      { side: 'buccal', index: 2 },
      { side: 'lingual', index: 0 },
      { side: 'lingual', index: 1 },
      { side: 'lingual', index: 2 },
    ],
    plaque: [0, 1, 2, 3],
  },
  B: {
    sites: [
      { side: 'buccal', index: 0 },
      { side: 'buccal', index: 1 },
      { side: 'buccal', index: 2 },
    ],
    plaque: [0, 1, 2],
  },
  BUCCAL: {
    sites: [
      { side: 'buccal', index: 0 },
      { side: 'buccal', index: 1 },
      { side: 'buccal', index: 2 },
    ],
    plaque: [0, 1, 2],
  },
  L: {
    sites: [
      { side: 'lingual', index: 0 },
      { side: 'lingual', index: 1 },
      { side: 'lingual', index: 2 },
    ],
    plaque: [3],
  },
  P: {
    sites: [
      { side: 'lingual', index: 0 },
      { side: 'lingual', index: 1 },
      { side: 'lingual', index: 2 },
    ],
    plaque: [3],
  },
  LINGUAL: {
    sites: [
      { side: 'lingual', index: 0 },
      { side: 'lingual', index: 1 },
      { side: 'lingual', index: 2 },
    ],
    plaque: [3],
  },
  PALATAL: {
    sites: [
      { side: 'lingual', index: 0 },
      { side: 'lingual', index: 1 },
      { side: 'lingual', index: 2 },
    ],
    plaque: [3],
  },
  M: {
    sites: [
      { side: 'buccal', index: 0 },
      { side: 'lingual', index: 0 },
    ],
    plaque: [0],
  },
  MESIAL: {
    sites: [
      { side: 'buccal', index: 0 },
      { side: 'lingual', index: 0 },
    ],
    plaque: [0],
  },
  D: {
    sites: [
      { side: 'buccal', index: 2 },
      { side: 'lingual', index: 2 },
    ],
    plaque: [2],
  },
  DISTAL: {
    sites: [
      { side: 'buccal', index: 2 },
      { side: 'lingual', index: 2 },
    ],
    plaque: [2],
  },
  MID: {
    sites: [
      { side: 'buccal', index: 1 },
      { side: 'lingual', index: 1 },
    ],
    plaque: [1, 3],
  },
  MB: { sites: [{ side: 'buccal', index: 0 }], plaque: [0] },
  BM: { sites: [{ side: 'buccal', index: 0 }], plaque: [0] },
  B_MID: { sites: [{ side: 'buccal', index: 1 }], plaque: [1] },
  BMID: { sites: [{ side: 'buccal', index: 1 }], plaque: [1] },
  DB: { sites: [{ side: 'buccal', index: 2 }], plaque: [2] },
  BD: { sites: [{ side: 'buccal', index: 2 }], plaque: [2] },
  ML: { sites: [{ side: 'lingual', index: 0 }], plaque: [0] },
  LM: { sites: [{ side: 'lingual', index: 0 }], plaque: [0] },
  MP: { sites: [{ side: 'lingual', index: 0 }], plaque: [0] },
  L_MID: { sites: [{ side: 'lingual', index: 1 }], plaque: [3] },
  LMID: { sites: [{ side: 'lingual', index: 1 }], plaque: [3] },
  P_MID: { sites: [{ side: 'lingual', index: 1 }], plaque: [3] },
  DL: { sites: [{ side: 'lingual', index: 2 }], plaque: [2] },
  LD: { sites: [{ side: 'lingual', index: 2 }], plaque: [2] },
  DP: { sites: [{ side: 'lingual', index: 2 }], plaque: [2] },
};

function parseSiteSpecInternal(
  spec: string,
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): {
  sites: SiteCoord[];
  plaque: Array<0 | 1 | 2 | 3>;
  validCount: number;
} {
  const upper = spec.trim().toUpperCase();
  if (!upper) {
    return { ...SITE_MAP.ALL, validCount: 1 };
  }
  const sites: SiteCoord[] = [];
  const siteSeen = new Set<string>();
  const plaque = new Set<0 | 1 | 2 | 3>();
  let validCount = 0;

  for (const token of upper.split(/[\s,]+/).filter(Boolean)) {
    const entry = SITE_MAP[token];
    if (!entry) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'UNKNOWN_SITE',
        severity: 'warning',
        line,
        tooth,
        message: `未识别位点关键词 "${token}"，已跳过`,
        hint: '常用位点: ALL, PROX, B, L, M, D, MB, B_MID, DB, ML, L_MID, DL',
      });
      continue;
    }
    validCount += 1;
    for (const s of entry.sites) {
      const key = `${s.side}.${s.index}`;
      if (!siteSeen.has(key)) {
        siteSeen.add(key);
        sites.push(s);
      }
    }
    for (const p of entry.plaque) {
      plaque.add(p);
    }
  }

  return {
    sites: sites.length > 0 ? sites : SITE_MAP.ALL.sites,
    plaque: plaque.size > 0 ? [...plaque] : SITE_MAP.ALL.plaque,
    validCount,
  };
}

function hasCmUnit(raw: string): boolean {
  return /(?:cm|厘米|公分)/i.test(raw);
}

function extractRandomSuffix(raw: string): { cleaned: string; randomMode?: DslRandomMode } {
  const match = raw.match(/~\s*(adj|s|t)\s*$/i);
  if (!match) return { cleaned: raw.trim() };
  const mode = match[1].toLowerCase() as DslRandomMode;
  return {
    cleaned: raw.slice(0, match.index).trim(),
    randomMode: mode,
  };
}

function parseValidatedMmNumber(
  rawToken: string,
  field: 'PD' | 'REC',
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): number | null {
  const trimmed = rawToken.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `无法解析数值 "${rawToken}"`,
    });
    return null;
  }

  const rawNum = Number(trimmed);
  if (!Number.isFinite(rawNum)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `无效数值 "${rawToken}"`,
    });
    return null;
  }

  const isDecimal = trimmed.includes('.');
  const rounded = isDecimal ? Math.round(rawNum) : rawNum;
  const val = rounded === 0 ? 0 : rounded;

  const minAllowed = field === 'REC' ? GM_SIGN_CONTRACT.minMm : PD_LIMITS.minMm;
  const maxAllowed = field === 'REC' ? GM_SIGN_CONTRACT.maxMm : PD_LIMITS.maxMm;

  // Glued digits guard: e.g. "34" or "345" for PD (or positive >20 for GM)
  if (/^\d{2,}$/.test(trimmed) && rawNum > PD_LIMITS.gluedThreshold) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'GLUED_DIGITS_BLOCKED',
      severity: 'error',
      line,
      tooth,
      message: `${field === 'REC' ? 'GM' : 'PD'} 数值 ${trimmed} 超出合理范围，疑似数字粘连已拦截`,
      hint: '若是多位点连续数值（如 3,4），请用逗号分隔',
    });
    return null;
  }

  if (val < minAllowed || val > maxAllowed) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'VALUE_OUT_OF_RANGE',
      severity: 'error',
      line,
      tooth,
      message: `${field === 'REC' ? 'GM' : 'PD'} 数值 ${trimmed} 超出允许范围 [${minAllowed}, ${maxAllowed}]，已拦截`,
      hint: `请输入 ${minAllowed} 至 ${maxAllowed} mm 之间的数值`,
    });
    return null;
  }

  if (isDecimal) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'DECIMAL_ROUNDED',
      severity: 'warning',
      line,
      tooth,
      message: `小数 ${trimmed} 已四舍五入为 ${val}`,
    });
  }

  return field === 'REC' ? normalizeGmValue(val) : val;
}

function parseValidatedGrade(
  rawValue: string,
  cmdLabel: 'TM' | 'FI',
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): { kind: 'clear' } | { kind: 'grade'; grade: number } | null {
  const trimmed = rawValue.trim();
  if (isClearToken(trimmed)) {
    return { kind: 'clear' };
  }
  if (hasCmUnit(trimmed)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'CM_SCALE_BLOCKED',
      severity: 'error',
      line,
      tooth,
      message: `${cmdLabel} 不接受厘米单位 "${trimmed}"，已拦截`,
    });
    return null;
  }
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `无法解析 ${cmdLabel} 分度 "${trimmed}"`,
      hint: '允许值: 0, 1, 2, 3 或 _ / CLR 置空',
    });
    return null;
  }
  const rawNum = Number(trimmed);
  const isDecimal = trimmed.includes('.');
  const grade = isDecimal ? Math.round(rawNum) : rawNum;
  if (grade < GRADE_LIMITS.min || grade > GRADE_LIMITS.max) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'VALUE_OUT_OF_RANGE',
      severity: 'error',
      line,
      tooth,
      message: `${cmdLabel} 分度 ${trimmed} 超出允许范围 [${GRADE_LIMITS.min}, ${GRADE_LIMITS.max}]，已拦截`,
    });
    return null;
  }
  if (isDecimal) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'DECIMAL_ROUNDED',
      severity: 'warning',
      line,
      tooth,
      message: `${cmdLabel} 小数 ${trimmed} 已四舍五入为 ${grade}`,
    });
  }
  return { kind: 'grade', grade: grade === 0 ? 0 : grade };
}

function parseRangeValue(
  rawValue: string,
  field: 'PD' | 'REC',
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): IntRange | null {
  if (hasCmUnit(rawValue)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'CM_SCALE_BLOCKED',
      severity: 'error',
      line,
      tooth,
      message: `${field === 'REC' ? 'GM' : 'PD'} 检测到厘米单位 "${rawValue.trim()}"，已拦截`,
      hint: '牙周检查单位为毫米（mm），请确认是否误写为厘米',
    });
    return null;
  }

  const { cleaned: withoutSuffix, randomMode } = extractRandomSuffix(rawValue);
  const cleaned = withoutSuffix.replace(/mm$/i, '').trim();
  const { cleaned: innerCleaned, randomMode: innerMode } = extractRandomSuffix(cleaned);
  const finalMode = randomMode ?? innerMode;

  const rangeMatch = innerCleaned.match(/^(-?\d+(?:\.\d+)?)\s*-\s*(-?\d+(?:\.\d+)?)$/);
  if (rangeMatch) {
    const a = parseValidatedMmNumber(rangeMatch[1], field, diagnostics, warnings, line, tooth);
    const b = parseValidatedMmNumber(rangeMatch[2], field, diagnostics, warnings, line, tooth);
    if (a == null || b == null) return null;
    return finalMode
      ? { min: Math.min(a, b), max: Math.max(a, b), randomMode: finalMode }
      : { min: Math.min(a, b), max: Math.max(a, b) };
  }

  if (/^-?\d+(?:\.\d+)?$/.test(innerCleaned)) {
    const v = parseValidatedMmNumber(innerCleaned, field, diagnostics, warnings, line, tooth);
    if (v == null) return null;
    return finalMode ? { min: v, max: v, randomMode: finalMode } : { min: v, max: v };
  }

  return null;
}

function parseSequenceItem(
  token: string,
  field: 'PD' | 'REC',
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): { ok: true; value: number | null } | { ok: false } {
  const cleaned = token.trim().replace(/mm$/i, '').trim();
  if (isClearToken(cleaned)) {
    return { ok: true, value: null };
  }
  const num = parseValidatedMmNumber(cleaned, field, diagnostics, warnings, line, tooth);
  if (num == null) return { ok: false };
  return { ok: true, value: num };
}

function parseDepthValue(
  rawValue: string,
  siteToken: string,
  field: 'PD' | 'REC',
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): DepthRuleValue | null {
  const trimmed = rawValue.trim();
  if (isClearToken(trimmed)) {
    return { kind: 'clear' };
  }
  if (hasCmUnit(trimmed)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'CM_SCALE_BLOCKED',
      severity: 'error',
      line,
      tooth,
      message: `${field === 'REC' ? 'GM' : 'PD'} 检测到厘米单位 "${trimmed}"，已拦截`,
      hint: '牙周检查单位为毫米（mm），请确认是否误写为厘米',
    });
    return null;
  }

  const { cleaned: withoutSuffix } = extractRandomSuffix(trimmed);
  const cleaned = withoutSuffix.replace(/mm$/i, '').trim();

  // Six-site sequence: "6,3,5/5,3,6" or "4,_,5/3,0,_"
  if (cleaned.includes('/')) {
    const halves = cleaned.split('/').map((part) => part.trim());
    if (halves.length === 2) {
      const bParts = halves[0].split(/[\s,]+/).filter(Boolean);
      const lParts = halves[1].split(/[\s,]+/).filter(Boolean);
      if (bParts.length === 3 && lParts.length === 3) {
        const buccal: Array<number | null> = [];
        const lingual: Array<number | null> = [];
        for (const p of bParts) {
          const parsed = parseSequenceItem(p, field, diagnostics, warnings, line, tooth);
          if (!parsed.ok) return null;
          buccal.push(parsed.value);
        }
        for (const p of lParts) {
          const parsed = parseSequenceItem(p, field, diagnostics, warnings, line, tooth);
          if (!parsed.ok) return null;
          lingual.push(parsed.value);
        }
        return {
          kind: 'six',
          buccal: buccal as [number | null, number | null, number | null],
          lingual: lingual as [number | null, number | null, number | null],
        };
      }
    }
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `无法解析六位点序列 "${rawValue}"`,
      hint: '六位点格式为 颊3点/舌3点，例如 4,3,5/5,3,4',
    });
    return null;
  }

  // Three-site sequence for B or L (supports `_`/`CLR` inside sequence)
  const tripleParts = cleaned.split(/[\s,]+/).filter(Boolean);
  if (tripleParts.length === 3 && tripleParts.every((p) => isClearToken(p) || /^-?\d+(?:\.\d+)?$/.test(p))) {
    const sideUpper = siteToken.trim().toUpperCase();
    const side: 'buccal' | 'lingual' =
      sideUpper === 'L' || sideUpper === 'P' || sideUpper === 'LINGUAL' || sideUpper === 'PALATAL'
        ? 'lingual'
        : 'buccal';
    const values: Array<number | null> = [];
    for (const p of tripleParts) {
      const parsed = parseSequenceItem(p, field, diagnostics, warnings, line, tooth);
      if (!parsed.ok) return null;
      values.push(parsed.value);
    }
    return {
      kind: 'triple',
      side,
      values: values as [number | null, number | null, number | null],
    };
  }

  const beforeRangeCount = diagnostics.length;
  const range = parseRangeValue(rawValue, field, diagnostics, warnings, line, tooth);
  if (range) {
    return {
      kind: 'range',
      min: range.min,
      max: range.max,
      ...(range.randomMode ? { randomMode: range.randomMode } : {}),
    };
  }

  // Avoid duplicate INVALID_VALUE when parseRangeValue already emitted a specific error
  const hadSpecificError = diagnostics.slice(beforeRangeCount).some(
    (d) =>
      d.severity === 'error' &&
      (d.code === 'CM_SCALE_BLOCKED' ||
        d.code === 'GLUED_DIGITS_BLOCKED' ||
        d.code === 'VALUE_OUT_OF_RANGE'),
  );
  if (!hadSpecificError) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `无法解析数值 "${rawValue}"`,
      hint: '支持单值、区间（如 5-8 或 5-8~s）、3/6位点序列或 _ / CLR 置空',
    });
  }
  return null;
}

/**
 * Parse a relative delta magnitude (`-= 1-4~s` / `+= 2`): the amount each
 * already-recorded site moves, sampled per site when a range is given.
 * Magnitude is always non-negative; direction comes from the operator.
 */
function parseDeltaValue(
  rawValue: string,
  sign: 1 | -1,
  field: 'PD' | 'REC',
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): DepthRuleValue | null {
  const range = parseRangeValue(rawValue, field, diagnostics, warnings, line, tooth);
  if (!range) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `无法解析相对增减量 "${rawValue.trim()}"`,
      hint: '相对增减示例: PD: 11 ALL -= 1-4~s（在原值上随机减少1-4mm）或 PD: 11 ALL += 2',
    });
    return null;
  }
  if (range.min < 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `相对增减量不能为负数 "${rawValue.trim()}"，方向由 += / -= 决定`,
      hint: '示例: PD: 11 ALL -= 1-4~s',
    });
    return null;
  }
  return {
    kind: 'delta',
    sign,
    min: range.min,
    max: range.max,
    ...(range.randomMode ? { randomMode: range.randomMode } : {}),
  };
}

/** Split `lhs -= rhs` / `lhs += rhs`; returns null when no delta operator. */
function splitDeltaOperator(
  text: string,
): { lhs: string; sign: 1 | -1; rhs: string } | null {
  const match = text.match(/^(.*?)\s*(\+=|-=)\s*(.+)$/);
  if (!match) return null;
  return { lhs: match[1].trim(), sign: match[2] === '+=' ? 1 : -1, rhs: match[3].trim() };
}

function splitTargetAndSites(lhs: string): { toothSpec: string; siteSpec: string } {
  const tokens = lhs.trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) {
    return { toothSpec: lhs.trim(), siteSpec: 'ALL' };
  }
  const last = tokens[tokens.length - 1].toUpperCase();
  const isSiteList = last.split(',').every((part) => Boolean(SITE_MAP[part]));
  if (isSiteList) {
    return {
      toothSpec: tokens.slice(0, -1).join(' '),
      siteSpec: last,
    };
  }
  return { toothSpec: lhs.trim(), siteSpec: 'ALL' };
}

const PLAQUE_SIGNED_MAP: Readonly<Record<string, Array<0 | 1 | 2 | 3>>> = {
  M: [0],
  MESIAL: [0],
  B: [1],
  BUCCAL: [1],
  B_MID: [1],
  BMID: [1],
  D: [2],
  DISTAL: [2],
  L: [3],
  P: [3],
  LINGUAL: [3],
  PALATAL: [3],
  L_MID: [3],
  LMID: [3],
  P_MID: [3],
  MB: [0],
  BM: [0],
  ML: [0],
  LM: [0],
  MP: [0],
  DB: [2],
  BD: [2],
  DL: [2],
  LD: [2],
  DP: [2],
  PROX: [0, 2],
  PROXIMAL: [0, 2],
  MID: [1, 3],
  ALL: [0, 1, 2, 3],
};

function parseSignedFlagTokens(
  spec: string,
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
  isPlaque = false,
): FlagOp[] | null {
  const trimmed = spec.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();

  if (upper === 'NONE' || upper === 'NEG' || upper === '-') {
    return [{ sites: SITE_MAP.ALL.sites, plaque: SITE_MAP.ALL.plaque, value: false }];
  }
  if (isClearToken(upper)) {
    return [{ sites: SITE_MAP.ALL.sites, plaque: SITE_MAP.ALL.plaque, value: false, isClear: true }];
  }

  const tokens = upper.split(/[\s,]+/).filter(Boolean);
  if (tokens.length === 0) return null;
  const hasSigned = tokens.some((t) => t.startsWith('+') || t.startsWith('-'));
  if (!hasSigned) return null;

  const ops: FlagOp[] = [];
  for (const tok of tokens) {
    const sign = tok[0];
    if (sign !== '+' && sign !== '-') {
      pushDiagnostic(diagnostics, warnings, {
        code: 'UNKNOWN_SITE',
        severity: 'error',
        line,
        tooth,
        message: `混合位点标记缺少 +/- 前缀: "${tok}"`,
        hint: '示例: +MB,-DB',
      });
      continue;
    }
    const siteKey = tok.slice(1).trim();
    const entry = SITE_MAP[siteKey];
    if (!entry) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'UNKNOWN_SITE',
        severity: 'error',
        line,
        tooth,
        message: `未识别位点关键词 "${siteKey}"，已跳过`,
      });
      continue;
    }
    const plaqueIndices = isPlaque ? (PLAQUE_SIGNED_MAP[siteKey] ?? entry.plaque) : entry.plaque;
    ops.push({ sites: entry.sites, plaque: plaqueIndices, value: sign === '+' });
  }
  return ops.length > 0 ? ops : null;
}

function parseFlagCommandBody(
  body: string,
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  isPlaque = false,
): { teeth: number[]; ops: FlagOp[]; sites: SiteCoord[]; plaque: Array<0 | 1 | 2 | 3> } | null {
  const eqIdx = body.indexOf('=');
  if (eqIdx !== -1) {
    const lhs = body.slice(0, eqIdx).trim();
    const rhs = body.slice(eqIdx + 1).trim();
    const { toothSpec, siteSpec } = splitTargetAndSites(lhs);
    const teeth = parseToothSpecInternal(toothSpec, diagnostics, warnings, line);
    if (teeth.length === 0) return null;
    const singleTooth = teeth.length === 1 ? teeth[0] : undefined;

    const rhsUpper = rhs.toUpperCase();
    if (rhsUpper === 'NONE' || rhsUpper === 'NEG' || isClearToken(rhsUpper)) {
      const parsedSites = parseSiteSpecInternal(siteSpec, diagnostics, warnings, line, singleTooth);
      const isClear = isClearToken(rhsUpper);
      return {
        teeth,
        sites: parsedSites.sites,
        plaque: parsedSites.plaque,
        ops: [{ sites: parsedSites.sites, plaque: parsedSites.plaque, value: false, isClear }],
      };
    }

    const signedOps = parseSignedFlagTokens(rhs, diagnostics, warnings, line, singleTooth, isPlaque);
    if (signedOps) {
      return {
        teeth,
        sites: signedOps.flatMap((o) => o.sites),
        plaque: [...new Set(signedOps.flatMap((o) => o.plaque))],
        ops: signedOps,
      };
    }

    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth: singleTooth,
      message: `无法解析阴阳性位点表达式 "${rhs}"`,
      hint: '支持 +MB,-DB / NONE / _ / CLR',
    });
    return null;
  }

  // No `=`: inspect trailing tokens for NONE / CLR / _ / +MB,-DB
  const tokens = body.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const firstFlagIdx = tokens.findIndex((tok) => {
    const u = tok.toUpperCase();
    return (
      u === 'NONE' ||
      u === 'NEG' ||
      isClearToken(u) ||
      u.startsWith('+') ||
      u.startsWith('-') ||
      u.split(',').every((p) => p.startsWith('+') || p.startsWith('-'))
    );
  });

  if (firstFlagIdx > 0) {
    const beforeFlag = tokens.slice(0, firstFlagIdx).join(' ');
    const flagPart = tokens.slice(firstFlagIdx).join(' ');
    const { toothSpec, siteSpec } = splitTargetAndSites(beforeFlag);
    const teeth = parseToothSpecInternal(toothSpec, diagnostics, warnings, line);
    if (teeth.length === 0) return null;
    const singleTooth = teeth.length === 1 ? teeth[0] : undefined;

    const upperFlag = flagPart.trim().toUpperCase();
    if (upperFlag === 'NONE' || upperFlag === 'NEG' || isClearToken(upperFlag)) {
      const parsedSites = parseSiteSpecInternal(siteSpec, diagnostics, warnings, line, singleTooth);
      return {
        teeth,
        sites: parsedSites.sites,
        plaque: parsedSites.plaque,
        ops: [
          {
            sites: parsedSites.sites,
            plaque: parsedSites.plaque,
            value: false,
            isClear: isClearToken(upperFlag),
          },
        ],
      };
    }

    const signedOps = parseSignedFlagTokens(flagPart, diagnostics, warnings, line, singleTooth, isPlaque);
    if (signedOps) {
      return {
        teeth,
        sites: signedOps.flatMap((o) => o.sites),
        plaque: [...new Set(signedOps.flatMap((o) => o.plaque))],
        ops: signedOps,
      };
    }
    return null;
  }

  // Legacy form: `BOP: 16 B` or `PI: 16 ALL`
  const { toothSpec, siteSpec } = splitTargetAndSites(body);
  const teeth = parseToothSpecInternal(toothSpec, diagnostics, warnings, line);
  if (teeth.length === 0) return null;
  const singleTooth = teeth.length === 1 ? teeth[0] : undefined;
  const parsedSites = parseSiteSpecInternal(siteSpec, diagnostics, warnings, line, singleTooth);
  return {
    teeth,
    sites: parsedSites.sites,
    plaque: parsedSites.plaque,
    ops: [{ sites: parsedSites.sites, plaque: parsedSites.plaque, value: true }],
  };
}

function peelModePrefix(text: string): { mode?: DslWriteMode; rest: string } {
  const match = text.match(/^@(OVR|KEEP)(?:\s+|$)(.*)$/i);
  if (!match) return { rest: text };
  return {
    mode: match[1].toUpperCase() === 'OVR' ? 'ovr' : 'keep',
    rest: match[2].trim(),
  };
}

function isCompoundLineCandidate(text: string): { toothPrefix: string; tail: string; leadingMode?: DslWriteMode } | null {
  const { mode: leadingMode, rest } = peelModePrefix(text);
  if (!rest) return null;

  // Standalone top-level commands like `PD: 16 B = 5` or `TYPE: IMPLANT: 16` are NOT compound lines.
  const firstWordMatch = rest.match(/^([A-Z_]+)\s*:/i);
  if (firstWordMatch && TOP_LEVEL_COMMANDS.has(firstWordMatch[1].toUpperCase())) {
    return null;
  }

  // Compound form: `<toothSpec> [@OVR|@KEEP] <clause1>[; <clause2>...]`
  // Note: clause1 starts with a known field keyword followed by `:` / `=`, or `SKIP`.
  const match = rest.match(
    /^([^\s:;]+(?:\s+[^\s:;]+)*?)\s+((?:@(?:OVR|KEEP)\s+)?(?:(?:PD|REC|GM|BOP|PLQ|PI|PLAQUE|TM|MOB|FI|FURC|KTW|KMW|SUP|SUPPURATION|TYPE)\s*[:=]|SKIP(?:\s*:|\s*;|\s*$)).*)$/i,
  );
  if (!match) return null;

  const toothPrefix = match[1].trim();
  const tail = match[2].trim();
  if (/^@(?:OVR|KEEP)$/i.test(toothPrefix)) return null;
  return { toothPrefix, tail, leadingMode };
}

function parseSkipFields(
  rawFields: string,
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): PerioDslField[] {
  const upper = rawFields.trim().toUpperCase();
  if (!upper || upper === 'ALL') return [...ALL_PERIO_DSL_FIELDS];
  const fields: PerioDslField[] = [];
  const seen = new Set<PerioDslField>();
  for (const tok of upper.split(/[\s,/]+/).filter(Boolean)) {
    const mapped = FIELD_ALIAS[tok];
    if (!mapped) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'UNKNOWN_FIELD',
        severity: 'warning',
        line,
        tooth,
        message: `SKIP 忽略未知指数: ${tok}`,
      });
      continue;
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      fields.push(mapped);
    }
  }
  return fields.length > 0 ? fields : [...ALL_PERIO_DSL_FIELDS];
}

// ============================================================================
// 7. Rule parser (`parsePerioRuleDsl`)
// ============================================================================

/** Parse compact cloud DSL text into structured periodontal rules. */
export function parsePerioRuleDsl(rawText: string): ParsedDslProgram {
  const preprocessed = preprocessLines(rawText);
  const warnings: string[] = [];
  const diagnostics: DslDiagnostic[] = [];

  const program: ParsedDslProgram = {
    rawText,
    normalizedLines: preprocessed.map((l) => l.text),
    scopeTeeth: null,
    scopeFields: null,
    defaultPdRange: null,
    missingTeeth: [],
    toothTypes: [],
    skipRules: [],
    pdRules: [],
    recRules: [],
    bopRules: [],
    plqRules: [],
    tmRules: [],
    fiRules: [],
    ktwRules: [],
    supRules: [],
    warnings,
    diagnostics,
  };

  let stickyMode: DslWriteMode | undefined;

  const parseCompoundLine = (
    toothPrefix: string,
    tail: string,
    leadingMode: DslWriteMode | undefined,
    line: number,
  ) => {
    const peeled = peelModePrefix(toothPrefix);
    const toothSpec = peeled.mode ? peeled.rest : toothPrefix;
    // Handle `16 @OVR PD:B=4,3,5;...`
    const teethTokens = toothSpec.split(/\s+/).filter(Boolean);
    let afterToothMode: DslWriteMode | undefined;
    if (teethTokens.length > 1 && /^@(?:OVR|KEEP)$/i.test(teethTokens[teethTokens.length - 1])) {
      afterToothMode = teethTokens.pop()!.toUpperCase() === '@OVR' ? 'ovr' : 'keep';
    }
    const teeth = parseToothSpecInternal(teethTokens.join(' '), diagnostics, warnings, line);
    if (teeth.length === 0) return;

    const singleTooth = teeth.length === 1 ? teeth[0] : undefined;
    const baseMode = leadingMode ?? afterToothMode ?? peeled.mode ?? stickyMode;
    const clauses = tail.split(';').map((c) => c.trim()).filter(Boolean);

    for (const rawClause of clauses) {
      const { mode: clauseMode, rest: clause } = peelModePrefix(rawClause);
      const mode = clauseMode ?? baseMode;
      if (!clause) continue;

      if (/^SKIP$/i.test(clause)) {
        program.skipRules.push({ teeth, fields: [...ALL_PERIO_DSL_FIELDS], line });
        continue;
      }
      const skipMatch = clause.match(/^SKIP\s*:\s*(.+)$/i);
      if (skipMatch) {
        const fields = parseSkipFields(skipMatch[1], diagnostics, warnings, line, singleTooth);
        program.skipRules.push({ teeth, fields, line });
        continue;
      }

      const sepMatch = clause.match(/^([A-Z_]+)\s*(\+=|-=|[:=])\s*(.*)$/i);
      if (!sepMatch) {
        pushDiagnostic(diagnostics, warnings, {
          code: 'INVALID_LINE',
          severity: 'error',
          line,
          tooth: singleTooth,
          message: `复合行子句无法识别: "${clause}"`,
          hint: '示例: 16 PD:B=4,3,5;REC:B=1,0,2;BOP:+DB;TM:1;FI:B=2',
        });
        continue;
      }

      const cmd = sepMatch[1].toUpperCase();
      const sep = sepMatch[2];
      const rhsRaw = sepMatch[3].trim();

      switch (cmd) {
        case 'TYPE': {
          const kind = TOOTH_TYPE_MAP[rhsRaw.toUpperCase()];
          if (!kind) {
            pushDiagnostic(diagnostics, warnings, {
              code: 'UNKNOWN_TOOTH_TYPE',
              severity: 'error',
              line,
              tooth: singleTooth,
              message: `不支持的牙型: ${rhsRaw}`,
            });
          } else {
            program.toothTypes.push({ teeth, toothType: kind, mode, line });
          }
          break;
        }
        case 'PD':
        case 'REC':
        case 'GM': {
          const isRec = cmd === 'REC' || cmd === 'GM';
          const fieldKey = isRec ? 'REC' : 'PD';
          let siteSpec = 'ALL';
          let valStr = rhsRaw;
          let deltaSign: 1 | -1 | null = sep === '+=' ? 1 : sep === '-=' ? -1 : null;
          if (sep === ':') {
            const delta = splitDeltaOperator(rhsRaw);
            if (delta) {
              siteSpec = delta.lhs || 'ALL';
              valStr = delta.rhs;
              deltaSign = delta.sign;
            } else {
              const eqIdx = rhsRaw.indexOf('=');
              if (eqIdx !== -1) {
                siteSpec = rhsRaw.slice(0, eqIdx).trim() || 'ALL';
                valStr = rhsRaw.slice(eqIdx + 1).trim();
              }
            }
          }
          const parsedSites = parseSiteSpecInternal(siteSpec, diagnostics, warnings, line, singleTooth);
          const val =
            deltaSign !== null
              ? parseDeltaValue(valStr, deltaSign, fieldKey, diagnostics, warnings, line, singleTooth)
              : parseDepthValue(valStr, siteSpec, fieldKey, diagnostics, warnings, line, singleTooth);
          if (val) {
            if (isRec) {
              program.recRules.push({ teeth, sites: parsedSites.sites, value: val, mode, line });
            } else {
              program.pdRules.push({ teeth, siteSpec, sites: parsedSites.sites, value: val, mode, line });
            }
          }
          break;
        }
        case 'BOP':
        case 'PLQ':
        case 'PI':
        case 'PLAQUE': {
          const isBop = cmd === 'BOP';
          const eqIdx = rhsRaw.indexOf('=');
          let ops: FlagOp[] | null = null;
          let sites: SiteCoord[] = SITE_MAP.ALL.sites;
          let plaque: Array<0 | 1 | 2 | 3> = SITE_MAP.ALL.plaque;

          if (sep === ':' && eqIdx !== -1) {
            const sPart = rhsRaw.slice(0, eqIdx).trim() || 'ALL';
            const vPart = rhsRaw.slice(eqIdx + 1).trim();
            const vUpper = vPart.toUpperCase();
            if (vUpper === 'NONE' || vUpper === 'NEG' || isClearToken(vUpper)) {
              const p = parseSiteSpecInternal(sPart, diagnostics, warnings, line, singleTooth);
              sites = p.sites;
              plaque = p.plaque;
              ops = [{ sites: p.sites, plaque: p.plaque, value: false, isClear: isClearToken(vUpper) }];
            } else {
              ops = parseSignedFlagTokens(vPart, diagnostics, warnings, line, singleTooth, !isBop);
            }
          } else {
            const signed = parseSignedFlagTokens(rhsRaw, diagnostics, warnings, line, singleTooth, !isBop);
            if (signed) {
              ops = signed;
              sites = signed.flatMap((o) => o.sites);
              plaque = [...new Set(signed.flatMap((o) => o.plaque))];
            } else if (rhsRaw) {
              const p = parseSiteSpecInternal(rhsRaw, diagnostics, warnings, line, singleTooth);
              if (p.validCount > 0) {
                sites = p.sites;
                plaque = p.plaque;
                ops = [{ sites: p.sites, plaque: p.plaque, value: true }];
              }
            }
          }

          if (ops) {
            if (isBop) {
              program.bopRules.push({ teeth, sites, ops, mode, line });
            } else {
              program.plqRules.push({ teeth, plaqueIndices: plaque, ops, mode, line });
            }
          }
          break;
        }
        case 'KTW':
        case 'KMW': {
          const valRaw = rhsRaw.trim();
          const valUpper = valRaw.toUpperCase();
          if (valRaw === '-' || isClearToken(valUpper)) {
            program.ktwRules.push({ teeth, value: null, isClear: true, mode, line });
          } else if (/^\d+$/.test(valRaw)) {
            const num = Number(valRaw);
            if (num < 0 || num > 15) {
              pushDiagnostic(diagnostics, warnings, {
                code: 'VALUE_OUT_OF_RANGE',
                severity: 'error',
                line,
                tooth: singleTooth,
                message: `KTW 值超出 0–15 mm 范围: ${valRaw}`,
              });
            } else {
              program.ktwRules.push({ teeth, value: num, mode, line });
            }
          } else {
            pushDiagnostic(diagnostics, warnings, {
              code: 'INVALID_VALUE',
              severity: 'error',
              line,
              tooth: singleTooth,
              message: `KTW 须为 0–15 的整数或清空符(-/_): ${valRaw}`,
            });
          }
          break;
        }
        case 'SUP':
        case 'SUPPURATION': {
          const eqIdx = rhsRaw.indexOf('=');
          const vPart = (sep === ':' && eqIdx !== -1 ? rhsRaw.slice(eqIdx + 1) : rhsRaw).trim();
          const vUpper = vPart.toUpperCase();
          if (isClearToken(vUpper)) {
            program.supRules.push({ teeth, sites: SITE_MAP.ALL.sites, isClear: true, mode, line });
          } else if (vUpper === 'NONE' || vUpper === 'NEG' || vUpper === '0') {
            program.supRules.push({
              teeth,
              sites: SITE_MAP.ALL.sites,
              isAllNegative: true,
              ops: [{ sites: SITE_MAP.ALL.sites, plaque: [], value: false }],
              mode,
              line,
            });
          } else {
            let ops: FlagOp[] | null = null;
            let sites: SiteCoord[] = SITE_MAP.ALL.sites;
            const signed = parseSignedFlagTokens(vPart, diagnostics, warnings, line, singleTooth, false);
            if (signed) {
              ops = signed;
              sites = signed.flatMap((o) => o.sites);
            } else if (vPart) {
              const p = parseSiteSpecInternal(vPart, diagnostics, warnings, line, singleTooth);
              if (p.validCount > 0) {
                sites = p.sites;
                ops = [{ sites: p.sites, plaque: [], value: true }];
              }
            }
            if (ops) {
              program.supRules.push({ teeth, sites, ops, mode, line });
            }
          }
          break;
        }
        case 'TM':
        case 'MOB': {
          const parsed = parseValidatedGrade(rhsRaw, 'TM', diagnostics, warnings, line, singleTooth);
          if (parsed) {
            if (parsed.kind === 'clear') {
              program.tmRules.push({ teeth, grade: null, isClear: true, mode, line });
            } else {
              program.tmRules.push({ teeth, grade: parsed.grade, mode, line });
            }
          }
          break;
        }
        case 'FI':
        case 'FURC': {
          let target: 'B' | 'L' | 'ML' | 'DL' | 'ALL' = 'ALL';
          let gradeStr = rhsRaw;
          if (sep === ':') {
            const eqIdx = rhsRaw.indexOf('=');
            if (eqIdx !== -1) {
              const candTarget = rhsRaw.slice(0, eqIdx).trim().toUpperCase();
              if (
                candTarget === 'B' ||
                candTarget === 'L' ||
                candTarget === 'ML' ||
                candTarget === 'DL' ||
                candTarget === 'ALL'
              ) {
                target = candTarget;
              } else {
                pushDiagnostic(diagnostics, warnings, {
                  code: 'UNKNOWN_SITE',
                  severity: 'warning',
                  line,
                  tooth: singleTooth,
                  message: `根分叉位点 "${candTarget}" 不可识别，已按 ALL 解析`,
                });
              }
              gradeStr = rhsRaw.slice(eqIdx + 1).trim();
            }
          }
          const parsed = parseValidatedGrade(gradeStr, 'FI', diagnostics, warnings, line, singleTooth);
          if (parsed) {
            if (parsed.kind === 'clear') {
              program.fiRules.push({ teeth, target, grade: null, isClear: true, mode, line });
            } else {
              program.fiRules.push({ teeth, target, grade: parsed.grade, mode, line });
            }
          }
          break;
        }
        default:
          pushDiagnostic(diagnostics, warnings, {
            code: 'UNKNOWN_COMMAND',
            severity: 'error',
            line,
            tooth: singleTooth,
            message: `复合行未知指令 "${cmd}" 已忽略`,
          });
      }
    }
  };

  const parseStandaloneStatement = (rawStmt: string, line: number) => {
    const trimmed = rawStmt.trim();
    if (!trimmed) return;

    // Standalone sticky mode line: `@OVR` or `@KEEP`
    if (/^@(?:OVR|KEEP)$/i.test(trimmed)) {
      stickyMode = trimmed.toUpperCase() === '@OVR' ? 'ovr' : 'keep';
      return;
    }

    const { mode: prefixMode, rest: stmt } = peelModePrefix(trimmed);
    const mode = prefixMode ?? stickyMode;
    if (!stmt) return;

    const typeCmdMatch = stmt.match(/^TYPE\s*:\s*([A-Z_]+)\s*:\s*(.+)$/i);
    if (typeCmdMatch) {
      const kind = TOOTH_TYPE_MAP[typeCmdMatch[1].trim().toUpperCase()];
      const teeth = parseToothSpecInternal(typeCmdMatch[2], diagnostics, warnings, line);
      if (!kind) {
        pushDiagnostic(diagnostics, warnings, {
          code: 'UNKNOWN_TOOTH_TYPE',
          severity: 'error',
          line,
          message: `不支持的牙型: ${typeCmdMatch[1]}`,
        });
      } else if (teeth.length > 0) {
        program.toothTypes.push({ teeth, toothType: kind, mode, line });
      }
      return;
    }

    const colonIdx = stmt.indexOf(':');
    if (colonIdx === -1) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'INVALID_LINE',
        severity: 'error',
        line,
        message: `忽略非指令行: ${stmt}`,
        hint: '指令格式例如 PD: 16 PROX = 5-8 或复合行 16 PD:B=4,3,5;TM:1',
      });
      return;
    }

    const cmd = stmt.slice(0, colonIdx).trim().toUpperCase();
    const body = stmt.slice(colonIdx + 1).trim();

    switch (cmd) {
      case 'SCOPE_TEETH': {
        const parsed = parseToothSpecInternal(body, diagnostics, warnings, line);
        if (parsed.length > 0) {
          program.scopeTeeth = parsed;
        }
        break;
      }
      case 'SCOPE_FIELDS': {
        const parsed = parseFieldScopeSpecInternal(body, diagnostics, warnings, line);
        if (parsed.length > 0) {
          program.scopeFields = parsed;
        }
        break;
      }
      case 'MISSING': {
        const teeth = parseToothSpecInternal(body, diagnostics, warnings, line);
        program.missingTeeth.push(...teeth);
        break;
      }
      case 'SKIP': {
        const tokens = body.split(/\s+/).filter(Boolean);
        let fieldPart = '';
        let toothPart = body;
        if (tokens.length > 1) {
          const last = tokens[tokens.length - 1].toUpperCase();
          if (last.split(',').every((p) => Boolean(FIELD_ALIAS[p]) || p === 'ALL')) {
            fieldPart = last;
            toothPart = tokens.slice(0, -1).join(' ');
          }
        }
        const teeth = parseToothSpecInternal(toothPart, diagnostics, warnings, line);
        if (teeth.length > 0) {
          const fields = fieldPart
            ? parseSkipFields(fieldPart, diagnostics, warnings, line, teeth.length === 1 ? teeth[0] : undefined)
            : [...ALL_PERIO_DSL_FIELDS];
          program.skipRules.push({ teeth, fields, line });
        }
        break;
      }
      case 'PD_DEFAULT': {
        const beforeDefaultCount = diagnostics.length;
        const range = parseRangeValue(body, 'PD', diagnostics, warnings, line);
        if (range) {
          program.defaultPdRange = range;
        } else {
          const hadSpecific = diagnostics.slice(beforeDefaultCount).some(
            (d) =>
              d.severity === 'error' &&
              (d.code === 'CM_SCALE_BLOCKED' ||
                d.code === 'GLUED_DIGITS_BLOCKED' ||
                d.code === 'VALUE_OUT_OF_RANGE'),
          );
          if (!hadSpecific) {
            pushDiagnostic(diagnostics, warnings, {
              code: 'INVALID_VALUE',
              severity: 'error',
              line,
              message: `无效的 PD_DEFAULT 范围: ${body}`,
            });
          }
        }
        break;
      }
      case 'PD':
      case 'REC':
      case 'GM': {
        const delta = splitDeltaOperator(body);
        const eqIdx = body.indexOf('=');
        if (!delta && eqIdx === -1) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'MISSING_EQUALS',
            severity: 'error',
            line,
            message: `${cmd} 指令缺少 "=": ${stmt}`,
            hint: `示例: ${cmd}: 16 PROX = 5-8；相对增减: ${cmd}: 11 ALL -= 1-4~s`,
          });
          break;
        }
        const lhs = delta ? delta.lhs : body.slice(0, eqIdx).trim();
        const rhs = delta ? delta.rhs : body.slice(eqIdx + 1).trim();
        const { toothSpec, siteSpec } = splitTargetAndSites(lhs);
        const teeth = parseToothSpecInternal(toothSpec, diagnostics, warnings, line);
        const singleTooth = teeth.length === 1 ? teeth[0] : undefined;
        const { sites } = parseSiteSpecInternal(siteSpec, diagnostics, warnings, line, singleTooth);
        const isRec = cmd === 'REC' || cmd === 'GM';
        const val = delta
          ? parseDeltaValue(rhs, delta.sign, isRec ? 'REC' : 'PD', diagnostics, warnings, line, singleTooth)
          : parseDepthValue(
              rhs,
              siteSpec,
              isRec ? 'REC' : 'PD',
              diagnostics,
              warnings,
              line,
              singleTooth,
            );
        if (teeth.length > 0 && val) {
          if (isRec) {
            program.recRules.push({ teeth, sites, value: val, mode, line });
          } else {
            program.pdRules.push({ teeth, siteSpec, sites, value: val, mode, line });
          }
        }
        break;
      }
      case 'BOP': {
        const parsed = parseFlagCommandBody(body, diagnostics, warnings, line);
        if (parsed) {
          program.bopRules.push({
            teeth: parsed.teeth,
            sites: parsed.sites,
            ops: parsed.ops,
            mode,
            line,
          });
        }
        break;
      }
      case 'PLQ':
      case 'PI':
      case 'PLAQUE': {
        const parsed = parseFlagCommandBody(body, diagnostics, warnings, line, true);
        if (parsed) {
          program.plqRules.push({
            teeth: parsed.teeth,
            plaqueIndices: parsed.plaque,
            ops: parsed.ops,
            mode,
            line,
          });
        }
        break;
      }
      case 'KTW':
      case 'KMW': {
        const eqIdx = body.indexOf('=');
        if (eqIdx === -1) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'MISSING_EQUALS',
            severity: 'error',
            line,
            message: `${cmd} 指令缺少 "=": ${stmt}`,
            hint: `示例: ${cmd}: 16 = 3`,
          });
          break;
        }
        const teeth = parseToothSpecInternal(body.slice(0, eqIdx), diagnostics, warnings, line);
        const singleTooth = teeth.length === 1 ? teeth[0] : undefined;
        const valRaw = body.slice(eqIdx + 1).trim();
        const valUpper = valRaw.toUpperCase();
        if (teeth.length > 0) {
          if (valRaw === '-' || isClearToken(valUpper)) {
            program.ktwRules.push({ teeth, value: null, isClear: true, mode, line });
          } else if (/^\d+$/.test(valRaw)) {
            const num = Number(valRaw);
            if (num < 0 || num > 15) {
              pushDiagnostic(diagnostics, warnings, {
                code: 'VALUE_OUT_OF_RANGE',
                severity: 'error',
                line,
                tooth: singleTooth,
                message: `KTW 值超出 0–15 mm 范围: ${valRaw}`,
              });
            } else {
              program.ktwRules.push({ teeth, value: num, mode, line });
            }
          } else {
            pushDiagnostic(diagnostics, warnings, {
              code: 'INVALID_VALUE',
              severity: 'error',
              line,
              tooth: singleTooth,
              message: `KTW 须为 0–15 的整数或清空符(-/_): ${valRaw}`,
            });
          }
        }
        break;
      }
      case 'SUP':
      case 'SUPPURATION': {
        const eqIdx = body.indexOf('=');
        const teethPart = eqIdx !== -1 ? body.slice(0, eqIdx).trim() : body.trim().split(/\s+/)[0] ?? '';
        const valPart = eqIdx !== -1 ? body.slice(eqIdx + 1).trim() : body.trim().slice(teethPart.length).trim();
        const valUpper = valPart.toUpperCase();
        const teeth = parseToothSpecInternal(teethPart, diagnostics, warnings, line);
        const singleTooth = teeth.length === 1 ? teeth[0] : undefined;
        if (teeth.length > 0) {
          if (isClearToken(valUpper)) {
            program.supRules.push({ teeth, sites: SITE_MAP.ALL.sites, isClear: true, mode, line });
          } else if (valUpper === 'NONE' || valUpper === 'NEG' || valUpper === '0') {
            program.supRules.push({
              teeth,
              sites: SITE_MAP.ALL.sites,
              isAllNegative: true,
              ops: [{ sites: SITE_MAP.ALL.sites, plaque: [], value: false }],
              mode,
              line,
            });
          } else {
            const signed = parseSignedFlagTokens(valPart, diagnostics, warnings, line, singleTooth, false);
            if (signed) {
              program.supRules.push({
                teeth,
                sites: signed.flatMap((o) => o.sites),
                ops: signed,
                mode,
                line,
              });
            } else if (valPart) {
              const p = parseSiteSpecInternal(valPart, diagnostics, warnings, line, singleTooth);
              if (p.validCount > 0) {
                program.supRules.push({
                  teeth,
                  sites: p.sites,
                  ops: [{ sites: p.sites, plaque: [], value: true }],
                  mode,
                  line,
                });
              }
            }
          }
        }
        break;
      }
      case 'TM':
      case 'MOB': {
        const eqIdx = body.indexOf('=');
        if (eqIdx === -1) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'MISSING_EQUALS',
            severity: 'error',
            line,
            message: `${cmd} 指令缺少 "=": ${stmt}`,
            hint: `示例: ${cmd}: 46 = 1`,
          });
          break;
        }
        const teeth = parseToothSpecInternal(body.slice(0, eqIdx), diagnostics, warnings, line);
        const singleTooth = teeth.length === 1 ? teeth[0] : undefined;
        const parsed = parseValidatedGrade(body.slice(eqIdx + 1), 'TM', diagnostics, warnings, line, singleTooth);
        if (teeth.length > 0 && parsed) {
          if (parsed.kind === 'clear') {
            program.tmRules.push({ teeth, grade: null, isClear: true, mode, line });
          } else {
            program.tmRules.push({ teeth, grade: parsed.grade, mode, line });
          }
        }
        break;
      }
      case 'FI':
      case 'FURC': {
        const eqIdx = body.indexOf('=');
        if (eqIdx === -1) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'MISSING_EQUALS',
            severity: 'error',
            line,
            message: `${cmd} 指令缺少 "=": ${stmt}`,
            hint: `示例: ${cmd}: 46 B = 2`,
          });
          break;
        }
        const lhs = body.slice(0, eqIdx).trim();
        const tokens = lhs.split(/\s+/).filter(Boolean);
        let target: 'B' | 'L' | 'ML' | 'DL' | 'ALL' = 'ALL';
        let toothSpec = lhs;
        const last = tokens[tokens.length - 1]?.toUpperCase();
        if (last === 'B' || last === 'L' || last === 'ML' || last === 'DL' || last === 'ALL') {
          target = last;
          toothSpec = tokens.slice(0, -1).join(' ');
        }
        const teeth = parseToothSpecInternal(toothSpec, diagnostics, warnings, line);
        const singleTooth = teeth.length === 1 ? teeth[0] : undefined;
        const parsed = parseValidatedGrade(body.slice(eqIdx + 1), 'FI', diagnostics, warnings, line, singleTooth);
        if (teeth.length > 0 && parsed) {
          if (parsed.kind === 'clear') {
            program.fiRules.push({ teeth, target, grade: null, isClear: true, mode, line });
          } else {
            program.fiRules.push({ teeth, target, grade: parsed.grade, mode, line });
          }
        }
        break;
      }
      default:
        pushDiagnostic(diagnostics, warnings, {
          code: 'UNKNOWN_COMMAND',
          severity: 'error',
          line,
          message: `未知指令 "${cmd}" 已忽略`,
        });
    }
  };

  for (const { line, text } of preprocessed) {
    const compound = isCompoundLineCandidate(text);
    if (compound) {
      parseCompoundLine(compound.toothPrefix, compound.tail, compound.leadingMode, line);
      continue;
    }

    // Non-compound line may still separate standalone commands with `;`.
    const parts = text.split(';').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      parseStandaloneStatement(part, line);
    }
  }

  return program;
}

// ============================================================================
// 8. Chart helpers & emptiness / type summary
// ============================================================================

function cloneChartData(chart: ChartData): ChartData {
  const next = createDefaultChartData();
  for (const fdi of ALL_FDI_TEETH) {
    const key = String(fdi);
    const src = chart[key];
    if (!src) continue;
    next[key] = {
      ...createDefaultToothData(),
      ...src,
      probing_depth_buccal: [...src.probing_depth_buccal],
      probing_depth_lingual: [...src.probing_depth_lingual],
      bleeding_buccal: Array.isArray(src.bleeding_buccal) ? ([...src.bleeding_buccal] as BoolTriple) : null,
      bleeding_lingual: Array.isArray(src.bleeding_lingual) ? ([...src.bleeding_lingual] as BoolTriple) : null,
      recession_buccal: [...src.recession_buccal],
      recession_lingual: [...src.recession_lingual],
      furcation_buccal: src.furcation_buccal ? [...src.furcation_buccal] : null,
      furcation_lingual: src.furcation_lingual ? [...src.furcation_lingual] : null,
      plaque: [...normalizePlaque(src.plaque)] as PlaqueQuad,
      suppuration_buccal: Array.isArray(src.suppuration_buccal) ? ([...src.suppuration_buccal] as BoolTriple) : null,
      suppuration_lingual: Array.isArray(src.suppuration_lingual) ? ([...src.suppuration_lingual] as BoolTriple) : null,
    };
  }
  return next;
}

function resetToothField(tooth: ToothData, field: PerioDslField): void {
  switch (field) {
    case 'PD':
      tooth.probing_depth_buccal = [null, null, null];
      tooth.probing_depth_lingual = [null, null, null];
      break;
    case 'REC':
      tooth.recession_buccal = [null, null, null];
      tooth.recession_lingual = [null, null, null];
      break;
    case 'BOP':
      tooth.bleeding_buccal = null;
      tooth.bleeding_lingual = null;
      break;
    case 'PLQ':
      tooth.plaque = [null, null, null, null];
      break;
    case 'TM':
      tooth.mobility = null;
      break;
    case 'FI':
      tooth.furcation_buccal = null;
      tooth.furcation_lingual = null;
      break;
    case 'KTW':
      tooth.keratinized_tissue_width = null;
      break;
    case 'SUP':
      tooth.suppuration_buccal = null;
      tooth.suppuration_lingual = null;
      break;
    case 'TYPE':
      tooth.tooth_type = 'natural';
      break;
  }
}

/** True when a tooth carries no recorded index values yet (type aside). */
export function isToothEmpty(tooth: ToothData): boolean {
  const plaque = normalizePlaque(tooth.plaque);
  return (
    tooth.mobility == null &&
    tooth.probing_depth_buccal.every((v) => v == null) &&
    tooth.probing_depth_lingual.every((v) => v == null) &&
    tooth.recession_buccal.every((v) => v == null) &&
    tooth.recession_lingual.every((v) => v == null) &&
    !Array.isArray(tooth.bleeding_buccal) &&
    !Array.isArray(tooth.bleeding_lingual) &&
    plaque.every((v) => v === null) &&
    (tooth.furcation_buccal ?? []).every((v) => v == null) &&
    (tooth.furcation_lingual ?? []).every((v) => v == null) &&
    tooth.keratinized_tissue_width == null &&
    !Array.isArray(tooth.suppuration_buccal) &&
    !Array.isArray(tooth.suppuration_lingual)
  );
}

/** True when every tooth is still at its default values. */
export function isChartEmpty(chartData: ChartData): boolean {
  const normalized = buildChartData(chartData);
  return Object.values(normalized).every(
    (tooth) => tooth.tooth_type === 'natural' && isToothEmpty(tooth),
  );
}

/** Extract non-natural tooth groups from a chart for compact LLM context. */
export function extractChartTypeSummary(chartData?: ChartData): ChartTypeSummary {
  const summary: ChartTypeSummary = {
    missing: [],
    implant: [],
    bridge: [],
    removable: [],
    crown: [],
  };
  if (!chartData) return summary;
  const normalized = buildChartData(chartData);
  for (const fdi of ALL_FDI_TEETH) {
    const type = normalized[String(fdi)]?.tooth_type;
    if (type && type !== 'natural') {
      summary[type].push(fdi);
    }
  }
  return summary;
}

/** Format chart tooth types into compact Chinese lines for the system prompt. */
export function formatChartTypeSummary(input?: string | ChartTypeSummary | ChartData): string {
  if (!input) return '';
  if (typeof input === 'string') return input.trim();
  const isSummary =
    Array.isArray((input as ChartTypeSummary).missing) &&
    Array.isArray((input as ChartTypeSummary).implant);
  const summary = isSummary ? (input as ChartTypeSummary) : extractChartTypeSummary(input as ChartData);
  const lines: string[] = [];
  if (summary.missing.length > 0) {
    lines.push(`- 缺失牙：${summary.missing.join(', ')}（不可探诊，勿输出 PD/GM/BOP/PI/FI）`);
  }
  if (summary.implant.length > 0) {
    lines.push(`- 种植体：${summary.implant.join(', ')}（无根分叉，勿输出 FURC）`);
  }
  if (summary.bridge.length > 0) {
    lines.push(`- 桥体：${summary.bridge.join(', ')}（不可探诊）`);
  }
  if (summary.removable.length > 0) {
    lines.push(`- 活动义齿：${summary.removable.join(', ')}（不可探诊）`);
  }
  if (summary.crown.length > 0) {
    lines.push(`- 冠修复：${summary.crown.join(', ')}`);
  }
  return lines.join('\n');
}

// ============================================================================
// 9. Executor & clinical safety gates (`applyPerioRuleDsl`)
// ============================================================================

/** Resolve and apply a compact DSL text onto a base ChartData with strict scope & safety gates. */
export function applyPerioRuleDsl(rawText: string, options: ApplyDslOptions = {}): ApplyDslResult {
  const program = parsePerioRuleDsl(rawText);
  const diagnostics: DslDiagnostic[] = [...(program.diagnostics ?? [])];
  const warnings: string[] = [...program.warnings];

  const baseSeed =
    options.seed != null && Number.isFinite(options.seed)
      ? options.seed >>> 0 || 1
      : hashStringToSeed(rawText);
  const legacyRng = createRng(baseSeed);

  const isIncrementalDefault =
    options.defaultWriteMode ?? (options.baseChart && options.resetScopedFields === false ? 'keep' : 'ovr');

  const resolveMode = (ruleMode?: DslWriteMode): DslWriteMode => ruleMode ?? isIncrementalDefault;

  const effectiveTeethList =
    options.uiScopeTeeth && options.uiScopeTeeth.length > 0
      ? options.uiScopeTeeth.filter((fdi) => VALID_FDI_SET.has(fdi))
      : program.scopeTeeth && program.scopeTeeth.length > 0
        ? program.scopeTeeth
        : [...ALL_FDI_TEETH];

  const effectiveFieldsList: PerioDslField[] =
    options.uiScopeFields && options.uiScopeFields.length > 0
      ? options.uiScopeFields
      : program.scopeFields && program.scopeFields.length > 0
        ? program.scopeFields
        : [...ALL_PERIO_DSL_FIELDS];

  const scopeTeethSet = new Set(effectiveTeethList);
  const scopeFieldsSet = new Set(effectiveFieldsList);

  const chartData = options.baseChart
    ? cloneChartData(buildChartData(options.baseChart))
    : createDefaultChartData();

  if (options.resetScopedFields !== false) {
    for (const fdi of scopeTeethSet) {
      const tooth = chartData[String(fdi)];
      if (!tooth) continue;
      for (const field of scopeFieldsSet) {
        resetToothField(tooth, field);
      }
    }
  }

  // Track SKIPped (tooth, field) pairs so auto-fill A/B and PD_DEFAULT leave them alone.
  const skippedFieldKeys = new Set<string>();
  for (const rule of program.skipRules) {
    for (const fdi of rule.teeth) {
      if (!scopeTeethSet.has(fdi)) continue;
      for (const f of rule.fields) {
        skippedFieldKeys.add(`${fdi}.${f}`);
      }
    }
  }

  const isSkipped = (fdi: number, field: PerioDslField): boolean => skippedFieldKeys.has(`${fdi}.${field}`);

  const affectedTeethSet = new Set<number>();
  let keepSkippedCount = 0;
  let deltaAppliedSites = 0;
  let deltaSkippedEmptySites = 0;

  const noteKeepSkipped = (line: number, fdi: number, label: string) => {
    keepSkippedCount += 1;
    pushDiagnostic(diagnostics, warnings, {
      code: 'KEEP_SKIPPED',
      severity: 'warning',
      line,
      tooth: fdi,
      message: `${fdi} ${label} 已有记录，按 @KEEP 保留原值（如需覆盖请加 @OVR）`,
    });
  };

  // 1. Tooth types & missing teeth (cascading cleanup is idempotent)
  if (scopeFieldsSet.has('TYPE')) {
    const clearMissingTooth = (fdi: number, line: number) => {
      const current = chartData[String(fdi)];
      const hadData = !isToothEmpty(current);
      chartData[String(fdi)] = {
        ...createDefaultToothData(),
        tooth_type: 'missing',
      };
      if (hadData) {
        pushDiagnostic(diagnostics, warnings, {
          code: 'MISSING_CLEARED',
          severity: 'info',
          line,
          tooth: fdi,
          message: `缺失牙 ${fdi} 已连带清空原检查记录`,
        });
      }
      affectedTeethSet.add(fdi);
    };

    for (const fdi of program.missingTeeth) {
      if (!scopeTeethSet.has(fdi)) continue;
      clearMissingTooth(fdi, 1);
    }

    for (const rule of program.toothTypes) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (mode === 'keep' && tooth.tooth_type !== 'natural' && tooth.tooth_type !== rule.toothType) {
          noteKeepSkipped(line, fdi, '牙型');
          continue;
        }
        if (rule.toothType === 'missing') {
          clearMissingTooth(fdi, line);
        } else {
          tooth.tooth_type = rule.toothType;
          if (rule.toothType === 'implant') {
            const hadFi =
              (tooth.furcation_buccal ?? []).some((v) => v != null) ||
              (tooth.furcation_lingual ?? []).some((v) => v != null);
            tooth.furcation_buccal = null;
            tooth.furcation_lingual = null;
            if (hadFi) {
              pushDiagnostic(diagnostics, warnings, {
                code: 'IMPLANT_FI_CLEARED',
                severity: 'warning',
                line,
                tooth: fdi,
                message: `种植体 ${fdi} 无根分叉，已清除原根分叉记录`,
              });
            }
          }
          affectedTeethSet.add(fdi);
        }
      }
    }
  } else if (program.missingTeeth.length > 0 || program.toothTypes.length > 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含牙型/缺失（TYPE），相关牙型指令已忽略',
    });
  }

  // 2. Probing depth (PD)
  const assignedPdSites = new Set<string>();
  const writeDepthSite = (
    tooth: ToothData,
    fdi: number,
    field: 'PD' | 'REC',
    side: 'buccal' | 'lingual',
    idx: 0 | 1 | 2,
    val: number | null,
    mode: DslWriteMode,
    line: number,
  ): boolean => {
    const arr =
      field === 'PD'
        ? side === 'buccal'
          ? tooth.probing_depth_buccal
          : tooth.probing_depth_lingual
        : side === 'buccal'
          ? tooth.recession_buccal
          : tooth.recession_lingual;

    // Explicit clear (`_` / `CLR`) always writes null and blocks auto-fill.
    if (val === null) {
      arr[idx] = null;
      return true;
    }

    if (mode === 'keep' && arr[idx] != null) {
      if (arr[idx] !== val) {
        noteKeepSkipped(line, fdi, `${field === 'REC' ? 'GM' : 'PD'}`);
      }
      return false;
    }

    arr[idx] = val;
    return true;
  };

  /**
   * Relative delta (`-= 1-4~s`): move each already-recorded site by a sampled
   * amount, clamped to the field range. Empty (null) sites stay empty — a
   * delta never fabricates a base value. Delta inherently modifies existing
   * records, so @KEEP does not block it.
   */
  const applyDeltaSite = (
    tooth: ToothData,
    fdi: number,
    field: 'PD' | 'REC',
    site: SiteCoord,
    value: Extract<DepthRuleValue, { kind: 'delta' }>,
    line: number,
  ): boolean => {
    const arr =
      field === 'PD'
        ? site.side === 'buccal'
          ? tooth.probing_depth_buccal
          : tooth.probing_depth_lingual
        : site.side === 'buccal'
          ? tooth.recession_buccal
          : tooth.recession_lingual;
    const current = arr[site.index];
    if (current == null) {
      deltaSkippedEmptySites += 1;
      return false;
    }
    const amount = sampleRangeValue(
      value,
      baseSeed,
      legacyRng,
      fdi,
      site.side,
      site.index,
      field === 'PD' ? 1 : 2,
    );
    const minAllowed = field === 'REC' ? GM_SIGN_CONTRACT.minMm : PD_LIMITS.minMm;
    const maxAllowed = field === 'REC' ? GM_SIGN_CONTRACT.maxMm : PD_LIMITS.maxMm;
    const next = Math.min(maxAllowed, Math.max(minAllowed, current + value.sign * amount));
    arr[site.index] = next === 0 ? 0 : next;
    deltaAppliedSites += 1;
    void line;
    return true;
  };

  const noteDeltaNoBase = (line: number, fdi: number, label: string) => {
    pushDiagnostic(diagnostics, warnings, {
      code: 'DELTA_NO_BASE',
      severity: 'warning',
      line,
      tooth: fdi,
      message: `${fdi} ${label} 无已录入位点，相对增减无原值可改，已跳过`,
      hint: '先录入该牙数值，再说增加/减少；或直接说改成具体数值',
    });
  };

  if (scopeFieldsSet.has('PD')) {
    for (const rule of program.pdRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth) continue;
        if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'NON_PROBABLE_IGNORED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `${fdi} 为不可探诊牙型（${tooth.tooth_type}），已忽略 PD 指令`,
          });
          continue;
        }

        let changed = false;
        if (rule.value.kind === 'delta') {
          let applied = 0;
          for (const site of rule.sites) {
            if (applyDeltaSite(tooth, fdi, 'PD', site, rule.value, line)) applied += 1;
            assignedPdSites.add(`${fdi}.${site.side}.${site.index}`);
          }
          if (applied === 0) noteDeltaNoBase(line, fdi, 'PD');
          changed = applied > 0;
        } else if (rule.value.kind === 'clear') {
          for (const site of rule.sites) {
            writeDepthSite(tooth, fdi, 'PD', site.side, site.index, null, 'ovr', line);
            assignedPdSites.add(`${fdi}.${site.side}.${site.index}`);
            changed = true;
          }
        } else if (rule.value.kind === 'six') {
          for (const idx of [0, 1, 2] as const) {
            if (writeDepthSite(tooth, fdi, 'PD', 'buccal', idx, rule.value.buccal[idx], mode, line)) {
              changed = true;
            }
            assignedPdSites.add(`${fdi}.buccal.${idx}`);
            if (writeDepthSite(tooth, fdi, 'PD', 'lingual', idx, rule.value.lingual[idx], mode, line)) {
              changed = true;
            }
            assignedPdSites.add(`${fdi}.lingual.${idx}`);
          }
        } else if (rule.value.kind === 'triple') {
          for (const idx of [0, 1, 2] as const) {
            if (writeDepthSite(tooth, fdi, 'PD', rule.value.side, idx, rule.value.values[idx], mode, line)) {
              changed = true;
            }
            assignedPdSites.add(`${fdi}.${rule.value.side}.${idx}`);
          }
        } else {
          for (const site of rule.sites) {
            const val = sampleRangeValue(
              rule.value,
              baseSeed,
              legacyRng,
              fdi,
              site.side,
              site.index,
              1,
            );
            if (writeDepthSite(tooth, fdi, 'PD', site.side, site.index, val, mode, line)) {
              changed = true;
            }
            assignedPdSites.add(`${fdi}.${site.side}.${site.index}`);
          }
        }
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.pdRules.length > 0 || program.defaultPdRange !== null) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 PD，探诊深度指令已忽略',
    });
  }

  // 3. Recession / Gingival Margin (REC / GM)
  if (scopeFieldsSet.has('REC')) {
    for (const rule of program.recRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth) continue;
        if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'NON_PROBABLE_IGNORED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `${fdi} 为不可探诊牙型（${tooth.tooth_type}），已忽略 GM 指令`,
          });
          continue;
        }

        let changed = false;
        if (rule.value.kind === 'delta') {
          let applied = 0;
          for (const site of rule.sites) {
            if (applyDeltaSite(tooth, fdi, 'REC', site, rule.value, line)) applied += 1;
          }
          if (applied === 0) noteDeltaNoBase(line, fdi, 'GM');
          changed = applied > 0;
        } else if (rule.value.kind === 'clear') {
          for (const site of rule.sites) {
            writeDepthSite(tooth, fdi, 'REC', site.side, site.index, null, 'ovr', line);
            changed = true;
          }
        } else if (rule.value.kind === 'six') {
          for (const idx of [0, 1, 2] as const) {
            if (writeDepthSite(tooth, fdi, 'REC', 'buccal', idx, rule.value.buccal[idx], mode, line)) {
              changed = true;
            }
            if (writeDepthSite(tooth, fdi, 'REC', 'lingual', idx, rule.value.lingual[idx], mode, line)) {
              changed = true;
            }
          }
        } else if (rule.value.kind === 'triple') {
          for (const idx of [0, 1, 2] as const) {
            if (writeDepthSite(tooth, fdi, 'REC', rule.value.side, idx, rule.value.values[idx], mode, line)) {
              changed = true;
            }
          }
        } else {
          for (const site of rule.sites) {
            const val = sampleRangeValue(
              rule.value,
              baseSeed,
              legacyRng,
              fdi,
              site.side,
              site.index,
              2,
            );
            if (writeDepthSite(tooth, fdi, 'REC', site.side, site.index, val, mode, line)) {
              changed = true;
            }
          }
        }
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.recRules.length > 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 GM，龈缘指令已忽略',
    });
  }

  // 4. BOP (2-state boolean schema kept intact per user decision #2)
  if (scopeFieldsSet.has('BOP')) {
    for (const rule of program.bopRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      const ops: FlagOp[] = rule.ops ?? [{ sites: rule.sites, plaque: [], value: true }];
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth) continue;
        if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'NON_PROBABLE_IGNORED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `${fdi} 为不可探诊牙型（${tooth.tooth_type}），已忽略 BOP 指令`,
          });
          continue;
        }
        let changed = false;
        for (const op of ops) {
          if (op.isClear) {
            const sidesToClear = new Set(op.sites.map((s) => s.side));
            if (sidesToClear.has('buccal')) {
              tooth.bleeding_buccal = null;
              changed = true;
            }
            if (sidesToClear.has('lingual')) {
              tooth.bleeding_lingual = null;
              changed = true;
            }
            continue;
          }
          for (const site of op.sites) {
            const field = site.side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual';
            const cur = normalizeBoolTriple(tooth[field]);
            const arr = (cur ? [...cur] : [false, false, false]) as BoolTriple;
            if (!op.value && mode === 'keep' && arr[site.index]) {
              noteKeepSkipped(line, fdi, 'BOP');
            } else {
              arr[site.index] = op.value;
              tooth[field] = arr;
              changed = true;
            }
          }
        }
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.bopRules.length > 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 BOP，出血指令已忽略',
    });
  }

  // 5. Plaque (PLQ / PI) (2-state boolean schema kept intact per user decision #2)
  if (scopeFieldsSet.has('PLQ')) {
    for (const rule of program.plqRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      const ops: FlagOp[] = rule.ops ?? [{ sites: [], plaque: rule.plaqueIndices, value: true }];
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth) continue;
        if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'NON_PROBABLE_IGNORED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `${fdi} 为不可探诊牙型（${tooth.tooth_type}），已忽略 PI 指令`,
          });
          continue;
        }
        const nextPlaque = [...normalizePlaque(tooth.plaque)] as PlaqueQuad;
        let changed = false;
        for (const op of ops) {
          for (const idx of op.plaque) {
            if (op.isClear) {
              nextPlaque[idx] = null;
              changed = true;
            } else if (!op.value && mode === 'keep' && nextPlaque[idx] === true) {
              noteKeepSkipped(line, fdi, 'PI');
            } else {
              nextPlaque[idx] = op.value;
              changed = true;
            }
          }
        }
        tooth.plaque = nextPlaque;
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.plqRules.length > 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 PI，菌斑指令已忽略',
    });
  }

  // 6. Mobility (TM / MOB) — no special implant TM high-risk warning per user decision #5
  if (scopeFieldsSet.has('TM')) {
    for (const rule of program.tmRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth || tooth.tooth_type === 'missing') {
          if (tooth?.tooth_type === 'missing') {
            pushDiagnostic(diagnostics, warnings, {
              code: 'NON_PROBABLE_IGNORED',
              severity: 'warning',
              line,
              tooth: fdi,
              message: `缺失牙 ${fdi} 已忽略 MOB 指令`,
            });
          }
          continue;
        }
        if (rule.isClear) {
          tooth.mobility = null;
          affectedTeethSet.add(fdi);
          continue;
        }
        if (mode === 'keep' && tooth.mobility != null) {
          if (tooth.mobility !== rule.grade) {
            noteKeepSkipped(line, fdi, 'MOB');
          }
          continue;
        }
        tooth.mobility = rule.grade;
        affectedTeethSet.add(fdi);
      }
    }
  } else if (program.tmRules.length > 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 MOB，松动度指令已忽略',
    });
  }

  // 7. Furcation (FI / FURC) — standard isMolar gate only; no 14/24 or wisdom policy per user decision #4
  if (scopeFieldsSet.has('FI')) {
    for (const rule of program.fiRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth) continue;
        if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'NON_PROBABLE_IGNORED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `${fdi} 为不可探诊牙型（${tooth.tooth_type}），已忽略 FURC 指令`,
          });
          continue;
        }
        if (tooth.tooth_type === 'implant') {
          tooth.furcation_buccal = null;
          tooth.furcation_lingual = null;
          pushDiagnostic(diagnostics, warnings, {
            code: 'IMPLANT_FI_CLEARED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `种植体 ${fdi} 无根分叉，已拦截并清空 FURC 指令`,
          });
          continue;
        }
        if (!isMolar(fdi)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'SINGLE_ROOT_FI_BLOCKED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `${fdi} 非磨牙，已拦截根分叉（FURC）指令`,
            hint: '仅磨牙（6-8）记录根分叉',
          });
          continue;
        }

        const upper = isUpperMolar(fdi);
        let changed = false;

        const writeBuccalFi = (val: number | null) => {
          const cur = tooth.furcation_buccal?.[0] ?? null;
          if (rule.isClear) {
            tooth.furcation_buccal = null;
            changed = true;
            return;
          }
          if (mode === 'keep' && cur != null) {
            if (cur !== val) noteKeepSkipped(line, fdi, 'FURC B');
            return;
          }
          tooth.furcation_buccal = [val];
          changed = true;
        };

        const writeLingualFi = (idx: 0 | 1, val: number | null) => {
          const arr = tooth.furcation_lingual
            ? [...tooth.furcation_lingual]
            : upper
              ? [null, null]
              : [null];
          const cur = arr[idx] ?? null;
          if (rule.isClear) {
            arr[idx] = null;
            tooth.furcation_lingual = arr.every((v) => v == null) ? null : arr;
            changed = true;
            return;
          }
          if (mode === 'keep' && cur != null) {
            if (cur !== val) noteKeepSkipped(line, fdi, idx === 0 ? 'FURC ML/L' : 'FURC DL');
            return;
          }
          arr[idx] = val;
          tooth.furcation_lingual = arr;
          changed = true;
        };

        if (rule.target === 'B' || rule.target === 'ALL') {
          writeBuccalFi(rule.grade);
        }
        if (rule.target === 'L' || rule.target === 'ALL') {
          writeLingualFi(0, rule.grade);
          if (upper) writeLingualFi(1, rule.grade);
        }
        if (rule.target === 'ML') {
          writeLingualFi(0, rule.grade);
        }
        if (rule.target === 'DL' && upper) {
          writeLingualFi(1, rule.grade);
        }
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.fiRules.length > 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 FURC，根分叉指令已忽略',
    });
  }

  // 7b. KTW (buccal single integer 0..15, null != 0; preserved on implants, ignored on missing/non-probable)
  if (scopeFieldsSet.has('KTW')) {
    for (const rule of program.ktwRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi) || isSkipped(fdi, 'KTW')) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth) continue;
        if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'NON_PROBABLE_IGNORED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `${fdi} 为不可探诊牙型（${tooth.tooth_type}），已忽略 KTW 指令`,
          });
          continue;
        }
        if (rule.isClear) {
          tooth.keratinized_tissue_width = null;
          affectedTeethSet.add(fdi);
        } else if (mode === 'keep' && tooth.keratinized_tissue_width != null) {
          noteKeepSkipped(line, fdi, 'KTW');
        } else {
          tooth.keratinized_tissue_width = rule.value;
          affectedTeethSet.add(fdi);
        }
      }
    }
  } else if (program.ktwRules.length > 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 KTW，角化组织宽度指令已忽略',
    });
  }

  // 7c. SUP (6-site boolean; NONE/NEG/0 sets examined all-false, CLEAR removes to undefined unexamined)
  if (scopeFieldsSet.has('SUP')) {
    for (const rule of program.supRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi) || isSkipped(fdi, 'SUP')) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth) continue;
        if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'NON_PROBABLE_IGNORED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `${fdi} 为不可探诊牙型（${tooth.tooth_type}），已忽略 SUP 指令`,
          });
          continue;
        }
        if (rule.isClear) {
          tooth.suppuration_buccal = null;
          tooth.suppuration_lingual = null;
          affectedTeethSet.add(fdi);
          continue;
        }
        if (rule.isAllNegative) {
          if (
            mode === 'keep'
            && (Array.isArray(tooth.suppuration_buccal) || Array.isArray(tooth.suppuration_lingual))
          ) {
            noteKeepSkipped(line, fdi, 'SUP');
            continue;
          }
          tooth.suppuration_buccal = [false, false, false];
          tooth.suppuration_lingual = [false, false, false];
          affectedTeethSet.add(fdi);
          continue;
        }
        // Strictly single-side initialization: only initialize the side(s)
        // explicitly targeted by this rule's ops; leave the opposite side null.
        const ops: FlagOp[] = rule.ops ?? [{ sites: rule.sites, plaque: [], value: true }];
        let changed = false;
        for (const op of ops) {
          for (const site of op.sites) {
            const field = site.side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual';
            const cur = normalizeBoolTriple(tooth[field]);
            const arr = (cur ? [...cur] : [false, false, false]) as BoolTriple;
            if (!op.value && mode === 'keep' && arr[site.index]) {
              noteKeepSkipped(line, fdi, 'SUP');
            } else {
              arr[site.index] = op.value;
              tooth[field] = arr;
              changed = true;
            }
          }
        }
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.supRules.length > 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 SUP，溢脓指令已忽略',
    });
  }

  // 8. Default fills: explicit rules > PD_DEFAULT > B (mentioned teeth) > A (unmentioned empty teeth).
  // Fills never touch SKIPped fields, explicitly cleared sites, or existing non-null values (incl. 0).
  const healthyPdRange = options.defaultPdRange ?? { min: 1, max: 3 };

  const fillEmptyPdSites = (fdi: number, range: IntRange): number => {
    if (isSkipped(fdi, 'PD')) return 0;
    const tooth = chartData[String(fdi)];
    if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) return 0;
    let filled = 0;
    for (const side of ['buccal', 'lingual'] as const) {
      for (const idx of [0, 1, 2] as const) {
        const key = `${fdi}.${side}.${idx}`;
        if (assignedPdSites.has(key)) continue;
        const current = side === 'buccal' ? tooth.probing_depth_buccal[idx] : tooth.probing_depth_lingual[idx];
        if (current != null) continue;
        const val = sampleRangeValue(range, baseSeed, legacyRng, fdi, side, idx, 3);
        if (side === 'buccal') {
          tooth.probing_depth_buccal[idx] = val;
        } else {
          tooth.probing_depth_lingual[idx] = val;
        }
        assignedPdSites.add(key);
        filled += 1;
      }
    }
    return filled;
  };

  const furcationHasBlankEntrance = (fdi: number): boolean => {
    if (isSkipped(fdi, 'FI')) return false;
    const tooth = chartData[String(fdi)];
    if (!tooth || !isMolar(fdi)) return false;
    if (NON_PROBABLE_TYPES.has(tooth.tooth_type) || tooth.tooth_type === 'implant') return false;
    const buccalBlank = !tooth.furcation_buccal || tooth.furcation_buccal.some((v) => v == null);
    const lingualBlank = !tooth.furcation_lingual || tooth.furcation_lingual.some((v) => v == null);
    return buccalBlank || lingualBlank;
  };

  const mentionedFieldsByTooth = new Map<number, Set<PerioDslField>>();
  const noteMentioned = (teeth: number[], field: PerioDslField) => {
    if (!scopeFieldsSet.has(field)) return;
    for (const fdi of teeth) {
      if (!scopeTeethSet.has(fdi)) continue;
      let fields = mentionedFieldsByTooth.get(fdi);
      if (!fields) {
        fields = new Set();
        mentionedFieldsByTooth.set(fdi, fields);
      }
      fields.add(field);
    }
  };
  for (const rule of program.pdRules) noteMentioned(rule.teeth, 'PD');
  for (const rule of program.recRules) noteMentioned(rule.teeth, 'REC');
  for (const rule of program.bopRules) noteMentioned(rule.teeth, 'BOP');
  for (const rule of program.plqRules) noteMentioned(rule.teeth, 'PLQ');
  for (const rule of program.tmRules) noteMentioned(rule.teeth, 'TM');
  for (const rule of program.fiRules) noteMentioned(rule.teeth, 'FI');
  for (const rule of program.ktwRules) noteMentioned(rule.teeth, 'KTW');
  for (const rule of program.supRules) noteMentioned(rule.teeth, 'SUP');

  const involvedFields = new Set<PerioDslField>();
  for (const fields of mentionedFieldsByTooth.values()) {
    for (const field of fields) involvedFields.add(field);
  }
  if (program.defaultPdRange !== null && scopeFieldsSet.has('PD')) {
    involvedFields.add('PD');
  }

  let pdDefaultFilledSites = 0;
  if (program.defaultPdRange !== null && scopeFieldsSet.has('PD')) {
    for (const fdi of scopeTeethSet) {
      const filled = fillEmptyPdSites(fdi, program.defaultPdRange);
      if (filled > 0) {
        pdDefaultFilledSites += filled;
        affectedTeethSet.add(fdi);
      }
    }
  }

  let mentionedSitesFilled = 0;
  if (options.autoFillMentionedSites !== false) {
    for (const [fdi, fields] of mentionedFieldsByTooth) {
      const tooth = chartData[String(fdi)];
      if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;
      let filled = 0;
      if (fields.has('PD')) filled += fillEmptyPdSites(fdi, healthyPdRange);
      if (fields.has('FI') && furcationHasBlankEntrance(fdi)) filled += 1;
      if (filled > 0) {
        mentionedSitesFilled += filled;
        affectedTeethSet.add(fdi);
      }
    }
  }

  let unmentionedTeethFilled = 0;
  if (options.autoFillUnmentionedTeeth === true && involvedFields.size > 0) {
    for (const fdi of scopeTeethSet) {
      if (mentionedFieldsByTooth.has(fdi)) continue;
      const tooth = chartData[String(fdi)];
      if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;
      if (!isToothEmpty(tooth)) continue;
      let filled = 0;
      if (involvedFields.has('PD')) filled += fillEmptyPdSites(fdi, healthyPdRange);
      if (involvedFields.has('TM') && !isSkipped(fdi, 'TM') && tooth.mobility == null) {
        filled += 1;
      }
      if (involvedFields.has('FI') && furcationHasBlankEntrance(fdi)) filled += 1;
      if (filled > 0) {
        unmentionedTeethFilled += 1;
        affectedTeethSet.add(fdi);
      }
    }
  }

  const summaryLines: string[] = [];
  if (effectiveTeethList.length < ALL_FDI_TEETH.length) {
    summaryLines.push(`作用域牙位：${effectiveTeethList.join(', ')}`);
  }
  if (effectiveFieldsList.length < ALL_PERIO_DSL_FIELDS.length) {
    summaryLines.push(`作用域指数：${effectiveFieldsList.join(', ')}`);
  }
  if (program.missingTeeth.length > 0 && scopeFieldsSet.has('TYPE')) {
    summaryLines.push(`缺失牙：${program.missingTeeth.filter((t) => scopeTeethSet.has(t)).join(', ')}`);
  }
  if (scopeFieldsSet.has('PD') && program.pdRules.length > 0) {
    summaryLines.push(`PD 规则：${program.pdRules.length} 条`);
  }
  if (program.defaultPdRange !== null && pdDefaultFilledSites > 0) {
    summaryLines.push(
      `余牙位点 PD：随机填入 ${program.defaultPdRange.min}-${program.defaultPdRange.max}mm（${pdDefaultFilledSites} 个位点）`,
    );
  }
  if (mentionedSitesFilled > 0) {
    summaryLines.push(`提及牙未提及位点：按健康默认补 ${mentionedSitesFilled} 个位点`);
  }
  if (unmentionedTeethFilled > 0) {
    summaryLines.push(
      `未提及牙：${unmentionedTeethFilled} 颗按健康默认填（${[...involvedFields].join('/')}）`,
    );
  }
  if (deltaAppliedSites > 0) {
    summaryLines.push(`相对增减已应用 ${deltaAppliedSites} 个位点`);
  }
  if (deltaSkippedEmptySites > 0 && deltaAppliedSites === 0) {
    summaryLines.push(`相对增减跳过 ${deltaSkippedEmptySites} 个未录入位点（无原值）`);
  }
  if (keepSkippedCount > 0) {
    summaryLines.push(`按 @KEEP 保留原值：${keepSkippedCount} 处`);
  }
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  if (errorCount > 0) {
    summaryLines.push(`跳过异常行/子句：${errorCount} 处`);
  }

  return {
    chartData,
    program: { ...program, warnings: [...warnings], diagnostics: [...diagnostics] },
    affectedTeeth: [...affectedTeethSet].sort((a, b) => a - b),
    effectiveScopeTeeth: effectiveTeethList,
    effectiveScopeFields: effectiveFieldsList,
    summaryLines,
    warnings,
    diagnostics,
  };
}

// ============================================================================
// 10. ASR normalization & single-source system prompt builder
// ============================================================================

/** Deterministic cleanup of common ASR homophone/repetition errors before LLM conversion. */
export function normalizeAsrText(text: string): string {
  return normalizeVoiceText(text);
}

/** Build the system prompt instructing the cloud LLM to output only compact DSL lines. */
export function buildPerioLlmSystemPrompt(options?: {
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
  currentChart?: ChartData;
  chartSummary?: string | ChartTypeSummary;
  incremental?: boolean;
}): string {
  const constraints: string[] = [];
  if (options?.uiScopeTeeth && options.uiScopeTeeth.length > 0) {
    constraints.push(`- 前端已锁定修改牙位作用域：${options.uiScopeTeeth.join(',')}，请输出 SCOPE_TEETH 并只针对这些牙位生成规则。`);
  }
  if (options?.uiScopeFields && options.uiScopeFields.length > 0) {
    const displayFields = options.uiScopeFields.map((f) => FIELD_DISPLAY_NAME[f] ?? f);
    constraints.push(`- 前端已锁定修改指数作用域：${displayFields.join(',')}，请输出 SCOPE_FIELDS 并只生成这些指数的规则。`);
  }

  const displayAllFields = ALL_PERIO_DSL_FIELDS.map((f) => FIELD_DISPLAY_NAME[f]).join(',');
  const chartSummaryText = formatChartTypeSummary(options?.chartSummary ?? options?.currentChart);

  const chartContextSection = chartSummaryText
    ? ['', '【当前检查表牙型摘要】', chartSummaryText]
    : [];

  const incrementalSection = options?.incremental
    ? [
        '',
        '【当前为增量录入模式】',
        '- 增量默认采用 @KEEP（仅填空，不覆盖已有非空记录）。',
        '- 只有用户明确说“修改/重测/改成/更正已有值”时，才在该行前加 @OVR。',
      ]
    : [];

  return [
    '你是口腔牙周检查表结构化指令转换器。请把用户的语音口述或文字记录转换为高度规则化的纯文本指令，禁止输出 Markdown 代码块、解释文字或 JSON。',
    '',
    '【语音识别纠错与改口消化（重要）】',
    '- 输入可能来自语音识别，含同音错字、重复字、数字与汉字混排。先按牙周检查语境纠正再转换，不要把错字当新概念。',
    '- 常见误识示例：“左上一到期”=左上1到7；“压压住在在深深深度度五到八”=牙周袋深度5到8；“林面”=邻面；“夹侧”=颊侧；“蛇侧”=舌侧；“军斑”=菌斑；“根分插”=根分叉。',
    '- 术语范围：左上/右上/左下/右下、邻面/颊侧/舌侧/腭侧/近中/远中、牙周袋/探诊深度/探诊出血/牙龈退缩、阳性/阴性、出血/菌斑/松动度/根分叉/退缩/种植体/缺失/缺牙/余牙。',
    '- 纠错改口：若口述中出现自我修正/改口（例如“4毫米，不对，5毫米”），请直接消化并只输出最终值；DSL 不支持 UNDO/撤回指令。',
    '- 实在无法确定的片段宁可忽略，不要编造牙位或数值。',
    '',
    '【牙位编码、语义组与排除（单源常量）】',
    '- 右上 1~8 => 11~18；左上 1~8 => 21~28；左下 1~8 => 31~38；右下 1~8 => 41~48',
    '- 支持逗号与同象限连续区间，例如 11, 13-16。严禁跨象限写区间。',
    `- 语义组：WISDOM=${TOOTH_GROUPS.WISDOM.join(',')}；MOLARS(6-8)；PREMOLARS(4-5)；ANTERIOR(1-3)；POSTERIOR(4-8)；UPPER/LOWER/ALL/Q1~Q4。`,
    '- 支持 ! 排除语法，如 ALL!WISDOM、MOLARS!WISDOM、ALL!18,28。',
    '',
    '【位点顺序与数值契约（单源常量）】',
    `- 颊侧3位点顺序：${SITE_ORDER_SPEC.buccal.join(', ')}；舌/腭侧3位点顺序：${SITE_ORDER_SPEC.lingual.join(', ')}；菌斑4位点：${SITE_ORDER_SPEC.plaque.join(', ')}。`,
    `- PD 值域：${PD_LIMITS.minMm}~${PD_LIMITS.maxMm}mm（整数；真 0 保留为 0，勿改空；禁用 cm 单位，多位点请用逗号分隔避免粘连如 34）。`,
    `- ${GM_SIGN_CONTRACT.formula}。${formatGmSignPromptRule()}。`,
    `- 置空与清零区分：_ 或 CLR 表示置空（PD/GM/MOB/FURC 变 null，BOP/PI 变 false）；0 表示实测真 0。`,
    `- 随机可控后缀：${RANDOM_MODE_DOCS.s}；${RANDOM_MODE_DOCS.t}；${RANDOM_MODE_DOCS.adj}。`,
    '',
    '【省略正常默认值原则】',
    '- 本地 App 会自动填充正常默认值，因此以下常规项目必须省略、不要输出：',
    '  * PD 在 1-3mm 以内的正常探诊深度（除非用户明确说了“余牙/余位点 X-Ymm”，此时输出 PD_DEFAULT: X-Y；用户明确说 PD 为 0 时输出 PD 规则 = 0）',
    '  * GM 未提及（用户明确说龈缘位于釉牙骨质界/GM为0时输出 GM 规则 = 0）',
    '  * BOP 为阴性 (-)（除非用户明确要求清除/记阴性，可用 -DB 或 NONE）',
    '  * PI 为阴性 (-)（同上）',
    '  * 松动度 MOB 为 0',
    '  * 根分叉 FURC 为 0',
    '',
    '【局部修改作用域与覆盖语义】',
    '- 增量录入默认 @KEEP（只填空白位点，不覆盖已有记录）；只有用户明确说修改/重测已有值时，才在对应行前加 @OVR（或独立行写 @OVR）。',
    '- 当用户只针对特定牙位修改（如“修改右上1-7”），首行输出 SCOPE_TEETH: 11-17。',
    '- 当用户只针对特定指数修改（如“只改PD”），输出 SCOPE_FIELDS: PD。',
    '- 相对增减（重要）：用户说“减少/降低/加深/增加 X mm”“随机减少1-4mm”这类在原值上增减的，必须用相对增减语法 @OVR PD: 11 ALL -= 1-4~s，本地会按每个位点的原值逐点计算。严禁自行猜测原值并换算成绝对值区间（如把“减少1-4”写成 = 2-5）；你不知道各位点原值。未录入位点本地会自动跳过。',
    ...constraints,
    ...chartContextSection,
    ...incrementalSection,
    '',
    '【允许的指令格式（每行一条）】',
    'SCOPE_TEETH: <ALL | FDI列表/区间/语义组/排除>',
    `SCOPE_FIELDS: <ALL | ${displayAllFields}>`,
    'MISSING: <FDI列表/区间/语义组>',
    'TYPE:<IMPLANT|CROWN|BRIDGE|REMOVABLE|MISSING|NATURAL>: <FDI列表/区间>',
    'SKIP: <FDI列表/区间> [PD,GM,BOP,PI,MOB,FURC]',
    'PD_DEFAULT: <min>-<max>[~s|~t|~adj]',
    '[@OVR|@KEEP] PD: <牙位> <位点> = <单值 | min-max[~s|~t|~adj] | 颊3点/舌3点 | _ | CLR>',
    '[@OVR|@KEEP] GM: <牙位> <位点> = <单值 | min-max[~s|~t|~adj] | 颊3点/舌3点 | _ | CLR>',
    '相对增减: @OVR PD: <牙位> <位点> -= <单值 | min-max[~s|~t|~adj]>（在已录入原值上减少；增加用 +=；GM 同理）',
    '[@OVR|@KEEP] BOP: <牙位> <位点 | +MB,-DB | NONE | _ | CLR>',
    '[@OVR|@KEEP] PI: <牙位> <位点 | +M,-D | NONE | _ | CLR>',
    '[@OVR|@KEEP] MOB: <牙位> = <0|1|2|3 | _ | CLR>',
    '[@OVR|@KEEP] FURC: <牙位> [B|L|ML|DL] = <0|1|2|3 | _ | CLR>',
    '单牙复合行: [@OVR|@KEEP] <牙位> PD:B=4,3,5;GM:B=1,0,2;BOP:+DB;MOB:1;FURC:B=2',
    '',
    '其中 PROX 表示邻面（近中+远中颊舌4个邻面位点）。',
    '',
    '【示例 1（基础与余牙）】',
    '输入：右上1、3到6邻面牙周袋5-8mm，左上4/6/7邻面5-9mm，余牙及余位点2-4mm，右上8、2缺失',
    '输出：',
    'MISSING: 18, 12',
    'PD: 11, 13-16 PROX = 5-8~s',
    'PD: 24, 26, 27 PROX = 5-9~s',
    'PD_DEFAULT: 2-4~adj',
    '',
    '【示例 2（局部作用域）】',
    '输入：修改右上1-7的PD，3到6邻面5-8mm，其余2-4mm',
    '输出：',
    'SCOPE_TEETH: 11-17',
    'SCOPE_FIELDS: PD',
    '@OVR PD: 13-16 PROX = 5-8',
    'PD_DEFAULT: 2-4',
    '',
    '【示例 3（复合行与逐位点阴阳性）】',
    '输入：16颊侧PD 4、3、5，龈缘退缩1、0、2，远颊出血，近颊不出血，一度松动，颊侧二度根分叉',
    '输出：',
    '16 PD:B=4,3,5;GM:B=1,0,2;BOP:+DB,-MB;MOB:1;FURC:B=2',
    '',
    '【示例 4（语义组排除、SKIP、置空与重测覆盖）】',
    '输入：除了智齿全口PD 2到3mm，26未测跳过，46远颊重测改成6mm，11颊侧PD清空',
    '输出：',
    'PD: ALL!WISDOM ALL = 2-3~t',
    'SKIP: 26',
    '@OVR PD: 46 DB = 6',
    'PD: 11 B = _',
    '',
    '【示例 5（旧语法兼容示意与常规单行）】',
    '输入：13到17邻面PD 5到8毫米，16颊侧出血，46一度松动颊侧II度根分叉，21全部不出血',
    '输出：',
    'PD: 13-17 PROX = 5-8',
    'BOP: 16 B',
    'MOB: 46 = 1',
    'FURC: 46 B = 2',
    'BOP: 21 NONE',
    '',
    '【示例 6（相对增减，禁止换算成绝对值）】',
    '输入：11的PD随机减少1-4mm，46颊侧PD加深2mm',
    '输出：',
    '@OVR PD: 11 ALL -= 1-4~s',
    '@OVR PD: 46 B += 2',
  ].join('\n');
}

const SUP_BUCCAL_CODES = ['MB', 'B_MID', 'DB'] as const;
const SUP_LINGUAL_CODES = ['ML', 'L_MID', 'DL'] as const;

/**
 * Serialize KTW/SUP (plus tooth_type when non-natural) into lossless DSL lines.
 * - KTW `null` is omitted; `0` emits `KTW: <fdi> = 0` (strictly distinct).
 * - SUP `null` (unexamined) is omitted per side:
 *   both sides examined all-`false` emits `SUP: <fdi> = NONE`;
 *   single-side examined emits positive site codes and/or `-B` / `-L` so the
 *   opposite unexamined side stays `null` on roundtrip.
 */
export function serializeKtwSupToDsl(chartData: ChartData): string {
  const lines: string[] = [];
  for (const fdi of ALL_FDI_TEETH) {
    const tooth = chartData[String(fdi)];
    if (!tooth) continue;
    if (tooth.tooth_type !== 'natural') {
      lines.push(`TYPE:${tooth.tooth_type.toUpperCase()}: ${fdi}`);
    }
    if (tooth.tooth_type === 'missing') continue;
    if (tooth.keratinized_tissue_width != null && Number.isInteger(tooth.keratinized_tissue_width)) {
      lines.push(`KTW: ${fdi} = ${tooth.keratinized_tissue_width}`);
    }
    const hasB = Array.isArray(tooth.suppuration_buccal);
    const hasL = Array.isArray(tooth.suppuration_lingual);
    if (hasB || hasL) {
      const bPos: string[] = [];
      const lPos: string[] = [];
      if (hasB && tooth.suppuration_buccal) {
        for (let i = 0; i < 3; i += 1) {
          if (tooth.suppuration_buccal[i]) bPos.push(SUP_BUCCAL_CODES[i]);
        }
      }
      if (hasL && tooth.suppuration_lingual) {
        for (let i = 0; i < 3; i += 1) {
          if (tooth.suppuration_lingual[i]) lPos.push(SUP_LINGUAL_CODES[i]);
        }
      }
      if (hasB && hasL && bPos.length === 0 && lPos.length === 0) {
        lines.push(`SUP: ${fdi} = NONE`);
      } else {
        const hasNegSide = (hasB && bPos.length === 0) || (hasL && lPos.length === 0);
        const posPrefix = hasNegSide ? '+' : '';
        const tokens: string[] = [];
        if (hasB) tokens.push(...(bPos.length > 0 ? bPos.map((c) => `${posPrefix}${c}`) : ['-B']));
        if (hasL) tokens.push(...(lPos.length > 0 ? lPos.map((c) => `${posPrefix}${c}`) : ['-L']));
        lines.push(`SUP: ${fdi} = ${tokens.join(',')}`);
      }
    }
  }
  return lines.join('\n');
}
