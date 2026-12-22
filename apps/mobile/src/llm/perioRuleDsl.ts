import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
  buildChartData,
  createDefaultChartData,
  createDefaultToothData,
  isMolar,
  isUpperMolar,
  normalizePlaque,
  type ChartData,
  type ToothData,
  type ToothType,
} from '@kqstone/perio-chart';

export type PerioDslField = 'PD' | 'REC' | 'BOP' | 'PLQ' | 'TM' | 'FI' | 'TYPE';

export const ALL_PERIO_DSL_FIELDS: readonly PerioDslField[] = [
  'PD',
  'REC',
  'BOP',
  'PLQ',
  'TM',
  'FI',
  'TYPE',
];

export const ALL_FDI_TEETH: readonly number[] = [
  ...UPPER_TEETH_LEFT_TO_RIGHT,
  ...LOWER_TEETH_LEFT_TO_RIGHT,
];

const VALID_FDI_SET = new Set<number>(ALL_FDI_TEETH);

const NON_PROBABLE_TYPES = new Set<ToothType>(['missing', 'bridge', 'removable']);

export interface SiteCoord {
  side: 'buccal' | 'lingual';
  index: 0 | 1 | 2;
}

export interface IntRange {
  min: number;
  max: number;
}

export interface ParsedDslProgram {
  rawText: string;
  normalizedLines: string[];
  scopeTeeth: number[] | null;
  scopeFields: PerioDslField[] | null;
  defaultPdRange: IntRange | null;
  missingTeeth: number[];
  toothTypes: Array<{ teeth: number[]; toothType: ToothType }>;
  pdRules: Array<{
    teeth: number[];
    siteSpec: string;
    sites: SiteCoord[];
    value: { kind: 'range'; min: number; max: number } | { kind: 'triple'; side: 'buccal' | 'lingual'; values: [number, number, number] } | { kind: 'six'; buccal: [number, number, number]; lingual: [number, number, number] };
  }>;
  recRules: Array<{
    teeth: number[];
    sites: SiteCoord[];
    value: { kind: 'range'; min: number; max: number } | { kind: 'triple'; side: 'buccal' | 'lingual'; values: [number, number, number] } | { kind: 'six'; buccal: [number, number, number]; lingual: [number, number, number] };
  }>;
  bopRules: Array<{ teeth: number[]; sites: SiteCoord[] }>;
  plqRules: Array<{ teeth: number[]; plaqueIndices: Array<0 | 1 | 2 | 3> }>;
  tmRules: Array<{ teeth: number[]; grade: number }>;
  fiRules: Array<{ teeth: number[]; target: 'B' | 'L' | 'ML' | 'DL' | 'ALL'; grade: number }>;
  warnings: string[];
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
  /** When true (default), resets in-scope fields on in-scope teeth before applying rules so omitted negatives/zeros apply cleanly. */
  resetScopedFields?: boolean;
  /** Optional integer seed for reproducible random generation. */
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
}

const QUADRANT_TEETH: Record<string, number[]> = {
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
  ALL: [...ALL_FDI_TEETH],
};

function createRng(seed?: number): () => number {
  if (seed == null || !Number.isFinite(seed)) {
    return () => Math.random();
  }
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

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(val)));
}

function stripFencesAndComments(raw: string): string[] {
  const cleaned = raw
    .replace(/```[a-zA-Z]*\r?\n?/g, '')
    .replace(/```/g, '')
    .replace(/[：]/g, ':')
    .replace(/[，、]/g, ',')
    .replace(/[；]/g, ';')
    .replace(/[～~]/g, '-');

  const lines: string[] = [];
  for (const rawLine of cleaned.split(/\r?\n|;/)) {
    const noComment = rawLine.replace(/\s+#.*$/, '').trim();
    if (noComment) {
      lines.push(noComment);
    }
  }
  return lines;
}

export function parseToothSpec(spec: string, warnings: string[]): number[] {
  const trimmed = spec.trim().toUpperCase();
  if (!trimmed) return [];
  if (trimmed === 'ALL' || trimmed === '全口') {
    return [...ALL_FDI_TEETH];
  }

  const out: number[] = [];
  const seen = new Set<number>();
  const addTooth = (fdi: number) => {
    if (!VALID_FDI_SET.has(fdi)) {
      warnings.push(`忽略无效牙位编号: ${fdi}`);
      return;
    }
    if (!seen.has(fdi)) {
      seen.add(fdi);
      out.push(fdi);
    }
  };

  const tokens = trimmed.split(/[\s,/]+/).filter(Boolean);
  for (const token of tokens) {
    if (QUADRANT_TEETH[token]) {
      QUADRANT_TEETH[token].forEach(addTooth);
      continue;
    }
    const rangeMatch = token.match(/^(\d{2})-(\d{2})$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (!VALID_FDI_SET.has(start) || !VALID_FDI_SET.has(end)) {
        warnings.push(`忽略无效牙位区间: ${token}`);
        continue;
      }
      const qStart = Math.floor(start / 10);
      const qEnd = Math.floor(end / 10);
      if (qStart !== qEnd) {
        warnings.push(`跨象限区间不可自动展开，已忽略: ${token}`);
        continue;
      }
      const lo = Math.min(start, end);
      const hi = Math.max(start, end);
      for (let fdi = lo; fdi <= hi; fdi += 1) {
        addTooth(fdi);
      }
      continue;
    }

    if (/^\d{2}$/.test(token)) {
      addTooth(Number(token));
      continue;
    }

    warnings.push(`无法识别的牙位表达式: ${token}`);
  }

  return out;
}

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
  TYPE: 'TYPE',
  MISSING: 'TYPE',
};

// Display names used in prompts/UI; internal field keys stay unchanged.
const FIELD_DISPLAY_NAME: Record<string, string> = {
  PD: 'PD', REC: 'GM', BOP: 'BOP', PLQ: 'PI', TM: 'MOB', FI: 'FURC', TYPE: 'TYPE',
};

export function parseFieldScopeSpec(spec: string, warnings: string[]): PerioDslField[] {
  const upper = spec.trim().toUpperCase();
  if (!upper || upper === 'ALL' || upper === '全部') {
    return [...ALL_PERIO_DSL_FIELDS];
  }
  const fields: PerioDslField[] = [];
  const seen = new Set<PerioDslField>();
  for (const token of upper.split(/[\s,/]+/).filter(Boolean)) {
    const mapped = FIELD_ALIAS[token];
    if (!mapped) {
      warnings.push(`忽略未知指数作用域: ${token}`);
      continue;
    }
    if (!seen.has(mapped)) {
      seen.add(mapped);
      fields.push(mapped);
    }
  }
  return fields;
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

function parseSiteSpec(spec: string, warnings: string[]): {
  sites: SiteCoord[];
  plaque: Array<0 | 1 | 2 | 3>;
} {
  const upper = spec.trim().toUpperCase();
  if (!upper) {
    return SITE_MAP.ALL;
  }
  const sites: SiteCoord[] = [];
  const siteSeen = new Set<string>();
  const plaque = new Set<0 | 1 | 2 | 3>();

  for (const token of upper.split(/[\s,]+/).filter(Boolean)) {
    const entry = SITE_MAP[token];
    if (!entry) {
      warnings.push(`未识别位点关键词 "${token}"，已跳过`);
      continue;
    }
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
  };
}

function parseRangeOrSingleValue(rawValue: string, minAllowed: number, maxAllowed: number): IntRange | null {
  const cleaned = rawValue.trim().replace(/mm$/i, '').trim();
  const rangeMatch = cleaned.match(/^(-?\d+)\s*-\s*(-?\d+)$/);
  if (rangeMatch) {
    const a = clamp(Number(rangeMatch[1]), minAllowed, maxAllowed);
    const b = clamp(Number(rangeMatch[2]), minAllowed, maxAllowed);
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  if (/^-?\d+$/.test(cleaned)) {
    const v = clamp(Number(cleaned), minAllowed, maxAllowed);
    return { min: v, max: v };
  }
  return null;
}

function parseDepthValue(
  rawValue: string,
  siteToken: string,
  minAllowed: number,
  maxAllowed: number,
  warnings: string[],
): ParsedDslProgram['pdRules'][number]['value'] | null {
  const cleaned = rawValue.trim().replace(/mm$/i, '').trim();

  // Six-site sequence: "6,3,5/5,3,6" or "6 3 5 / 5 3 6"
  if (cleaned.includes('/')) {
    const halves = cleaned.split('/').map((part) => part.trim());
    if (halves.length === 2) {
      const bNums = halves[0].split(/[\s,]+/).filter(Boolean).map(Number);
      const lNums = halves[1].split(/[\s,]+/).filter(Boolean).map(Number);
      if (bNums.length === 3 && lNums.length === 3 && [...bNums, ...lNums].every((n) => Number.isFinite(n))) {
        return {
          kind: 'six',
          buccal: bNums.map((n) => clamp(n, minAllowed, maxAllowed)) as [number, number, number],
          lingual: lNums.map((n) => clamp(n, minAllowed, maxAllowed)) as [number, number, number],
        };
      }
    }
  }

  // Three-site sequence for B or L
  const tripleParts = cleaned.split(/[\s,]+/).filter(Boolean);
  if (tripleParts.length === 3 && tripleParts.every((p) => /^-?\d+$/.test(p))) {
    const sideUpper = siteToken.trim().toUpperCase();
    const side: 'buccal' | 'lingual' = sideUpper === 'L' || sideUpper === 'P' || sideUpper === 'LINGUAL' || sideUpper === 'PALATAL' ? 'lingual' : 'buccal';
    return {
      kind: 'triple',
      side,
      values: tripleParts.map((n) => clamp(Number(n), minAllowed, maxAllowed)) as [number, number, number],
    };
  }

  const range = parseRangeOrSingleValue(cleaned, minAllowed, maxAllowed);
  if (range) {
    return { kind: 'range', min: range.min, max: range.max };
  }

  warnings.push(`无法解析数值 "${rawValue}"`);
  return null;
}

const TOOTH_TYPE_MAP: Record<string, ToothType> = {
  NATURAL: 'natural',
  IMPLANT: 'implant',
  CROWN: 'crown',
  BRIDGE: 'bridge',
  REMOVABLE: 'removable',
  MISSING: 'missing',
};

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

/** Parse compact cloud DSL text into structured periodontal rules. */
export function parsePerioRuleDsl(rawText: string): ParsedDslProgram {
  const lines = stripFencesAndComments(rawText);
  const warnings: string[] = [];

  const program: ParsedDslProgram = {
    rawText,
    normalizedLines: lines,
    scopeTeeth: null,
    scopeFields: null,
    defaultPdRange: null,
    missingTeeth: [],
    toothTypes: [],
    pdRules: [],
    recRules: [],
    bopRules: [],
    plqRules: [],
    tmRules: [],
    fiRules: [],
    warnings,
  };

  for (const line of lines) {
    const typeCmdMatch = line.match(/^TYPE\s*:\s*([A-Z_]+)\s*:\s*(.+)$/i);
    if (typeCmdMatch) {
      const kind = TOOTH_TYPE_MAP[typeCmdMatch[1].trim().toUpperCase()];
      const teeth = parseToothSpec(typeCmdMatch[2], warnings);
      if (!kind) {
        warnings.push(`不支持的牙型: ${typeCmdMatch[1]}`);
      } else if (teeth.length > 0) {
        program.toothTypes.push({ teeth, toothType: kind });
      }
      continue;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) {
      warnings.push(`忽略非指令行: ${line}`);
      continue;
    }

    const cmd = line.slice(0, colonIdx).trim().toUpperCase();
    const body = line.slice(colonIdx + 1).trim();

    switch (cmd) {
      case 'SCOPE_TEETH': {
        const parsed = parseToothSpec(body, warnings);
        if (parsed.length > 0) {
          program.scopeTeeth = parsed;
        }
        break;
      }
      case 'SCOPE_FIELDS': {
        const parsed = parseFieldScopeSpec(body, warnings);
        if (parsed.length > 0) {
          program.scopeFields = parsed;
        }
        break;
      }
      case 'MISSING': {
        const teeth = parseToothSpec(body, warnings);
        program.missingTeeth.push(...teeth);
        break;
      }
      case 'PD_DEFAULT': {
        const range = parseRangeOrSingleValue(body, 0, 20);
        if (range) {
          program.defaultPdRange = range;
        } else {
          warnings.push(`无效的 PD_DEFAULT 范围: ${body}`);
        }
        break;
      }
      case 'PD':
      case 'REC':
      case 'GM': {
        const eqIdx = body.indexOf('=');
        if (eqIdx === -1) {
          warnings.push(`${cmd} 指令缺少 "=": ${line}`);
          break;
        }
        const lhs = body.slice(0, eqIdx).trim();
        const rhs = body.slice(eqIdx + 1).trim();
        const { toothSpec, siteSpec } = splitTargetAndSites(lhs);
        const teeth = parseToothSpec(toothSpec, warnings);
        const { sites } = parseSiteSpec(siteSpec, warnings);
        const isRec = cmd === 'REC' || cmd === 'GM';
        const val = parseDepthValue(rhs, siteSpec, isRec ? -19 : 0, 20, warnings);
        if (teeth.length > 0 && val) {
          if (isRec) {
            program.recRules.push({ teeth, sites, value: val });
          } else {
            program.pdRules.push({ teeth, siteSpec, sites, value: val });
          }
        }
        break;
      }
      case 'BOP': {
        const { toothSpec, siteSpec } = splitTargetAndSites(body);
        const teeth = parseToothSpec(toothSpec, warnings);
        const { sites } = parseSiteSpec(siteSpec, warnings);
        if (teeth.length > 0) {
          program.bopRules.push({ teeth, sites });
        }
        break;
      }
      case 'PLQ':
      case 'PI':
      case 'PLAQUE': {
        const { toothSpec, siteSpec } = splitTargetAndSites(body);
        const teeth = parseToothSpec(toothSpec, warnings);
        const { plaque } = parseSiteSpec(siteSpec, warnings);
        if (teeth.length > 0) {
          program.plqRules.push({ teeth, plaqueIndices: plaque });
        }
        break;
      }
      case 'TM':
      case 'MOB': {
        const eqIdx = body.indexOf('=');
        if (eqIdx === -1) {
          warnings.push(`${cmd} 指令缺少 "=": ${line}`);
          break;
        }
        const teeth = parseToothSpec(body.slice(0, eqIdx), warnings);
        const grade = clamp(Number(body.slice(eqIdx + 1).trim()), 0, 3);
        if (teeth.length > 0 && Number.isFinite(grade)) {
          program.tmRules.push({ teeth, grade });
        }
        break;
      }
      case 'FI':
      case 'FURC': {
        const eqIdx = body.indexOf('=');
        if (eqIdx === -1) {
          warnings.push(`${cmd} 指令缺少 "=": ${line}`);
          break;
        }
        const lhs = body.slice(0, eqIdx).trim();
        const grade = clamp(Number(body.slice(eqIdx + 1).trim()), 0, 3);
        const tokens = lhs.split(/\s+/).filter(Boolean);
        let target: 'B' | 'L' | 'ML' | 'DL' | 'ALL' = 'ALL';
        let toothSpec = lhs;
        const last = tokens[tokens.length - 1]?.toUpperCase();
        if (last === 'B' || last === 'L' || last === 'ML' || last === 'DL' || last === 'ALL') {
          target = last;
          toothSpec = tokens.slice(0, -1).join(' ');
        }
        const teeth = parseToothSpec(toothSpec, warnings);
        if (teeth.length > 0 && Number.isFinite(grade)) {
          program.fiRules.push({ teeth, target, grade });
        }
        break;
      }
      default:
        warnings.push(`未知指令 "${cmd}" 已忽略`);
    }
  }

  return program;
}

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
      bleeding_buccal: [...src.bleeding_buccal] as [boolean, boolean, boolean],
      bleeding_lingual: [...src.bleeding_lingual] as [boolean, boolean, boolean],
      recession_buccal: [...src.recession_buccal],
      recession_lingual: [...src.recession_lingual],
      furcation_buccal: src.furcation_buccal ? [...src.furcation_buccal] : null,
      furcation_lingual: src.furcation_lingual ? [...src.furcation_lingual] : null,
      plaque: [...normalizePlaque(src.plaque)] as [boolean, boolean, boolean, boolean],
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
      tooth.bleeding_buccal = [false, false, false];
      tooth.bleeding_lingual = [false, false, false];
      break;
    case 'PLQ':
      tooth.plaque = [false, false, false, false];
      break;
    case 'TM':
      tooth.mobility = null;
      break;
    case 'FI':
      tooth.furcation_buccal = null;
      tooth.furcation_lingual = null;
      break;
    case 'TYPE':
      tooth.tooth_type = 'natural';
      break;
  }
}

/**
 * True when every tooth is still at its default values. Used to decide
 * first fill (empty chart, full generation) vs incremental entry on the
 * same chart (only mentioned teeth/indices may change).
 */
/** True when a tooth carries no recorded index values yet (type aside). */
export function isToothEmpty(tooth: ToothData): boolean {
  const plaque = normalizePlaque(tooth.plaque);
  return (
    !tooth.mobility &&
    tooth.probing_depth_buccal.every((v) => v == null) &&
    tooth.probing_depth_lingual.every((v) => v == null) &&
    tooth.recession_buccal.every((v) => v == null) &&
    tooth.recession_lingual.every((v) => v == null) &&
    tooth.bleeding_buccal.every((v) => !v) &&
    tooth.bleeding_lingual.every((v) => !v) &&
    plaque.every((v) => !v) &&
    (tooth.furcation_buccal ?? []).every((v) => v == null || v === 0) &&
    (tooth.furcation_lingual ?? []).every((v) => v == null || v === 0)
  );
}

export function isChartEmpty(chartData: ChartData): boolean {
  const normalized = buildChartData(chartData);
  return Object.values(normalized).every(
    (tooth) => tooth.tooth_type === 'natural' && isToothEmpty(tooth),
  );
}

/** Resolve and apply a compact DSL text onto a base ChartData with strict scope enforcement. */
export function applyPerioRuleDsl(rawText: string, options: ApplyDslOptions = {}): ApplyDslResult {
  const program = parsePerioRuleDsl(rawText);
  const warnings = [...program.warnings];
  const rng = createRng(options.seed);

  const effectiveTeethList = options.uiScopeTeeth && options.uiScopeTeeth.length > 0
    ? options.uiScopeTeeth.filter((fdi) => VALID_FDI_SET.has(fdi))
    : program.scopeTeeth && program.scopeTeeth.length > 0
      ? program.scopeTeeth
      : [...ALL_FDI_TEETH];

  const effectiveFieldsList: PerioDslField[] = options.uiScopeFields && options.uiScopeFields.length > 0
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

  const affectedTeethSet = new Set<number>();

  // 1. Tooth types & missing teeth
  if (scopeFieldsSet.has('TYPE')) {
    for (const fdi of program.missingTeeth) {
      if (!scopeTeethSet.has(fdi)) continue;
      chartData[String(fdi)] = {
        ...createDefaultToothData(),
        tooth_type: 'missing',
      };
      affectedTeethSet.add(fdi);
    }
    for (const rule of program.toothTypes) {
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        if (rule.toothType === 'missing') {
          chartData[String(fdi)] = {
            ...createDefaultToothData(),
            tooth_type: 'missing',
          };
        } else {
          chartData[String(fdi)].tooth_type = rule.toothType;
          if (rule.toothType === 'implant') {
            chartData[String(fdi)].furcation_buccal = null;
            chartData[String(fdi)].furcation_lingual = null;
          }
        }
        affectedTeethSet.add(fdi);
      }
    }
  } else if (program.missingTeeth.length > 0 || program.toothTypes.length > 0) {
    warnings.push('本次作用域未包含牙型/缺失（TYPE），相关牙型指令已忽略');
  }

  // 2. Probing depth (PD)
  const assignedPdSites = new Set<string>();
  if (scopeFieldsSet.has('PD')) {
    for (const rule of program.pdRules) {
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;

        if (rule.value.kind === 'six') {
          tooth.probing_depth_buccal = [...rule.value.buccal];
          tooth.probing_depth_lingual = [...rule.value.lingual];
          for (const side of ['buccal', 'lingual'] as const) {
            for (const idx of [0, 1, 2] as const) {
              assignedPdSites.add(`${fdi}.${side}.${idx}`);
            }
          }
        } else if (rule.value.kind === 'triple') {
          if (rule.value.side === 'buccal') {
            tooth.probing_depth_buccal = [...rule.value.values];
          } else {
            tooth.probing_depth_lingual = [...rule.value.values];
          }
          for (const idx of [0, 1, 2] as const) {
            assignedPdSites.add(`${fdi}.${rule.value.side}.${idx}`);
          }
        } else {
          for (const site of rule.sites) {
            const val = randInt(rng, rule.value.min, rule.value.max);
            if (site.side === 'buccal') {
              tooth.probing_depth_buccal[site.index] = val;
            } else {
              tooth.probing_depth_lingual[site.index] = val;
            }
            assignedPdSites.add(`${fdi}.${site.side}.${site.index}`);
          }
        }
        affectedTeethSet.add(fdi);
      }
    }

  } else if (program.pdRules.length > 0 || program.defaultPdRange !== null) {
    warnings.push('本次作用域未包含 PD，探诊深度指令已忽略');
  }

  // 3. Recession (REC)
  if (scopeFieldsSet.has('REC')) {
    for (const rule of program.recRules) {
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;
        if (rule.value.kind === 'six') {
          tooth.recession_buccal = [...rule.value.buccal];
          tooth.recession_lingual = [...rule.value.lingual];
        } else if (rule.value.kind === 'triple') {
          if (rule.value.side === 'buccal') {
            tooth.recession_buccal = [...rule.value.values];
          } else {
            tooth.recession_lingual = [...rule.value.values];
          }
        } else {
          for (const site of rule.sites) {
            const val = randInt(rng, rule.value.min, rule.value.max);
            if (site.side === 'buccal') {
              tooth.recession_buccal[site.index] = val;
            } else {
              tooth.recession_lingual[site.index] = val;
            }
          }
        }
        affectedTeethSet.add(fdi);
      }
    }
  } else if (program.recRules.length > 0) {
    warnings.push('本次作用域未包含 GM，龈缘指令已忽略');
  }

  // 4. BOP
  if (scopeFieldsSet.has('BOP')) {
    for (const rule of program.bopRules) {
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;
        for (const site of rule.sites) {
          if (site.side === 'buccal') {
            tooth.bleeding_buccal[site.index] = true;
          } else {
            tooth.bleeding_lingual[site.index] = true;
          }
        }
        affectedTeethSet.add(fdi);
      }
    }
  } else if (program.bopRules.length > 0) {
    warnings.push('本次作用域未包含 BOP，出血指令已忽略');
  }

  // 5. Plaque (PLQ)
  if (scopeFieldsSet.has('PLQ')) {
    for (const rule of program.plqRules) {
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;
        const nextPlaque = [...normalizePlaque(tooth.plaque)] as [boolean, boolean, boolean, boolean];
        for (const idx of rule.plaqueIndices) {
          nextPlaque[idx] = true;
        }
        tooth.plaque = nextPlaque;
        affectedTeethSet.add(fdi);
      }
    }
  } else if (program.plqRules.length > 0) {
    warnings.push('本次作用域未包含 PI，菌斑指令已忽略');
  }

  // 6. Mobility (TM)
  if (scopeFieldsSet.has('TM')) {
    for (const rule of program.tmRules) {
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth || tooth.tooth_type === 'missing') continue;
        tooth.mobility = rule.grade;
        affectedTeethSet.add(fdi);
      }
    }
  } else if (program.tmRules.length > 0) {
    warnings.push('本次作用域未包含 MOB，松动度指令已忽略');
  }

  // 7. Furcation (FI)
  if (scopeFieldsSet.has('FI')) {
    for (const rule of program.fiRules) {
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi) || !isMolar(fdi)) continue;
        const tooth = chartData[String(fdi)];
        if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type) || tooth.tooth_type === 'implant') continue;
        const upper = isUpperMolar(fdi);
        // Only the mentioned side/entrance is written; unmentioned
        // entrances stay blank (null), never default to 0.
        if (rule.target === 'B' || rule.target === 'ALL') {
          tooth.furcation_buccal = [rule.grade];
        }
        if (rule.target === 'L' || rule.target === 'ALL') {
          tooth.furcation_lingual = upper ? [rule.grade, rule.grade] : [rule.grade];
        }
        if (rule.target === 'ML') {
          tooth.furcation_lingual = upper
            ? [rule.grade, tooth.furcation_lingual?.[1] ?? null]
            : [rule.grade];
        }
        if (rule.target === 'DL' && upper) {
          tooth.furcation_lingual = [tooth.furcation_lingual?.[0] ?? null, rule.grade];
        }
        affectedTeethSet.add(fdi);
      }
    }
  } else if (program.fiRules.length > 0) {
    warnings.push('本次作用域未包含 FURC，根分叉指令已忽略');
  }

  // 8. Default fills, in priority order: explicit rules (above) >
  // dictated PD_DEFAULT （余牙） > B (mentioned teeth, unmentioned sites) >
  // A (unmentioned empty teeth). Fills only ever touch empty sites/teeth;
  // existing records are never overwritten.
  const healthyPdRange = options.defaultPdRange ?? { min: 1, max: 3 };

  const fillEmptyPdSites = (fdi: number, range: IntRange): number => {
    const tooth = chartData[String(fdi)];
    if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) return 0;
    let filled = 0;
    for (const side of ['buccal', 'lingual'] as const) {
      for (const idx of [0, 1, 2] as const) {
        const key = `${fdi}.${side}.${idx}`;
        if (assignedPdSites.has(key)) continue;
        const current = side === 'buccal' ? tooth.probing_depth_buccal[idx] : tooth.probing_depth_lingual[idx];
        if (current != null) continue; // measured 0 is not overwritten
        const val = randInt(rng, range.min, range.max);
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

  // TM/FI default is blank: A/B still trigger and count as before, but
  // the filled value is empty (null), never 0.
  const furcationHasBlankEntrance = (fdi: number): boolean => {
    const tooth = chartData[String(fdi)];
    if (!tooth || !isMolar(fdi)) return false;
    if (NON_PROBABLE_TYPES.has(tooth.tooth_type) || tooth.tooth_type === 'implant') return false;
    const buccalBlank = !tooth.furcation_buccal || tooth.furcation_buccal.some((v) => v == null);
    const lingualBlank =
      !tooth.furcation_lingual || tooth.furcation_lingual.some((v) => v == null);
    return buccalBlank || lingualBlank;
  };

  // Mentioned teeth and, per tooth, the indices recorded on it this entry.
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

  // Indices involved in this entry as a whole (PD_DEFAULT counts as PD).
  const involvedFields = new Set<PerioDslField>();
  for (const fields of mentionedFieldsByTooth.values()) {
    for (const field of fields) involvedFields.add(field);
  }
  if (program.defaultPdRange !== null && scopeFieldsSet.has('PD')) {
    involvedFields.add('PD');
  }

  // Dictated remaining-teeth PD range fills every empty unassigned PD site.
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

  // B: mentioned teeth, unmentioned empty sites of the indices recorded
  // on that tooth. REC/BOP/PLQ healthy values (0/negative) are the same
  // state as empty, so only PD and FI visibly change.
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

  // A: unmentioned, still-empty teeth get healthy defaults for every
  // index involved in this entry.
  let unmentionedTeethFilled = 0;
  if (options.autoFillUnmentionedTeeth === true && involvedFields.size > 0) {
    for (const fdi of scopeTeethSet) {
      if (mentionedFieldsByTooth.has(fdi)) continue;
      const tooth = chartData[String(fdi)];
      if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;
      if (!isToothEmpty(tooth)) continue;
      let filled = 0;
      if (involvedFields.has('PD')) filled += fillEmptyPdSites(fdi, healthyPdRange);
      if (involvedFields.has('TM') && tooth.mobility == null) {
        filled += 1;
      }
      if (involvedFields.has('FI') && furcationHasBlankEntrance(fdi)) filled += 1;
      // REC/BOP/PLQ healthy defaults stay blank.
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
    summaryLines.push(`异常 PD 规则：${program.pdRules.length} 条`);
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

  return {
    chartData,
    program,
    affectedTeeth: [...affectedTeethSet].sort((a, b) => a - b),
    effectiveScopeTeeth: effectiveTeethList,
    effectiveScopeFields: effectiveFieldsList,
    summaryLines,
    warnings,
  };
}

const ASR_TERM_FIXES: Array<[RegExp, string]> = [
  [/牙周带/g, '牙周袋'],
  [/林面/g, '邻面'],
  [/夹侧/g, '颊侧'],
  [/蛇侧/g, '舌侧'],
  [/军斑/g, '菌斑'],
  [/根分插/g, '根分叉'],
  [/探针深度/g, '探诊深度'],
  [/深度度/g, '深度'],
];

/** Deterministic cleanup of common ASR homophone/repetition errors before LLM conversion. */
export function normalizeAsrText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of ASR_TERM_FIXES) {
    out = out.replace(pattern, replacement);
  }
  // Collapse 3+ repeated identical characters (streaming stutter), keep legit doubles.
  out = out.replace(/(.)\1{2,}/g, '$1');
  return out;
}

/** Build the system prompt instructing the cloud LLM to output only compact DSL lines. */
export function buildPerioLlmSystemPrompt(options?: {
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
}): string {
  const constraints: string[] = [];
  if (options?.uiScopeTeeth && options.uiScopeTeeth.length > 0) {
    constraints.push(`- 前端已锁定修改牙位作用域：${options.uiScopeTeeth.join(',')}，请输出 SCOPE_TEETH 并只针对这些牙位生成规则。`);
  }
  if (options?.uiScopeFields && options.uiScopeFields.length > 0) {
    const displayFields = options.uiScopeFields.map((f) => FIELD_DISPLAY_NAME[f] ?? f);
    constraints.push(`- 前端已锁定修改指数作用域：${displayFields.join(',')}，请输出 SCOPE_FIELDS 并只生成这些指数的规则。`);
  }

  return [
    '你是口腔牙周检查表结构化指令转换器。请把用户的语音口述或文字记录转换为高度规则化的纯文本指令，禁止输出 Markdown 代码块、解释文字或 JSON。',
    '',
    '【语音识别纠错（重要）】',
    '- 输入可能来自语音识别，含同音错字、重复字、数字与汉字混排。先按牙周检查语境纠正再转换，不要把错字当新概念。',
    '- 常见误识示例：“左上一到期”=左上1到7；“压压住在在深深深度度五到八”=牙周袋深度5到8；“林面”=邻面；“夹侧”=颊侧；“蛇侧”=舌侧；“军斑”=菌斑；“根分插”=根分叉。',
    '- 术语范围：左上/右上/左下/右下、邻面/颊侧/舌侧/近中/远中、牙周袋/探诊深度、出血/菌斑/松动/根分叉/退缩/缺失/余牙。',
    '- 实在无法确定的片段宁可忽略，不要编造牙位或数值。',
    '',
    '【牙位编码规范（FDI）】',
    '- 右上 1~8 => 11~18；左上 1~8 => 21~28；左下 1~8 => 31~38；右下 1~8 => 41~48',
    '- 支持逗号与同象限连续区间，例如 11, 13-16（表示 11,13,14,15,16）。严禁跨象限写区间。',
    '',
    '【省略正常默认值原则（极其重要）】',
    '- 本地 App 会自动填充正常默认值，因此以下常规项目必须省略、不要输出：',
    '  * PD 在 1-3mm 以内的正常探诊深度（除非用户明确说了“余牙/余位点 X-Ymm”，此时输出 PD_DEFAULT: X-Y；用户明确说 PD 为 0 时输出 PD 规则 = 0）',
    '  * GM 未提及（用户明确说龈缘位于釉牙骨质界/GM为0时输出 GM 规则 = 0；GM 负值表示龈缘位于釉牙骨质界冠方，如 GM: 11 ALL = -2）',
    '  * BOP 为阴性 (-)',
    '  * PI 为阴性 (-)',
    '  * 松动度 MOB 为 0',
    '  * 根分叉 FURC 为 0',
    '',
    '【局部修改作用域原则】',
    '- 当用户只针对特定牙位修改（如“修改右上1-7”），首行输出 SCOPE_TEETH: 11-17。',
    '- 当用户只针对特定指数修改（如“只改PD”或“修改PD和BOP”），输出 SCOPE_FIELDS: PD（或 PD,BOP）。',
    ...constraints,
    '',
    '【允许的指令格式（每行一条）】',
    'SCOPE_TEETH: <ALL | FDI列表/区间>',
    'SCOPE_FIELDS: <ALL | PD,GM,BOP,PI,MOB,FURC,TYPE>',
    'MISSING: <FDI列表/区间>',
    'TYPE:<IMPLANT|CROWN|BRIDGE|REMOVABLE>: <FDI列表/区间>',
    'PD_DEFAULT: <min>-<max>',
    'PD: <FDI列表/区间> <PROX|ALL|B|L|M|D|MID|MB|B_MID|DB|ML|L_MID|DL> = <单值 | min-max | 颊3点/舌3点>',
    'GM: <FDI列表/区间> <位点> = <单值 | min-max>',
    'BOP: <FDI列表/区间> <位点>',
    'PI: <FDI列表/区间> <位点>',
    'MOB: <FDI列表/区间> = <1|2|3>',
    'FURC: <FDI列表/区间> [B|L|ML|DL] = <1|2|3>',
    '',
    '其中 PROX 表示邻面（近中+远中颊舌4个邻面位点）。',
    '',
    '【示例 1】',
    '输入：右上1、3到6邻面牙周袋5-8mm，左上4/6/7邻面5-9mm，余牙及余位点2-4mm，右上8、2缺失',
    '输出：',
    'MISSING: 18, 12',
    'PD: 11, 13-16 PROX = 5-8',
    'PD: 24, 26, 27 PROX = 5-9',
    'PD_DEFAULT: 2-4',
    '',
    '【示例 2】',
    '输入：修改右上1-7的PD，3到6邻面5-8mm，其余2-4mm',
    '输出：',
    'SCOPE_TEETH: 11-17',
    'SCOPE_FIELDS: PD',
    'PD: 13-16 PROX = 5-8',
    'PD_DEFAULT: 2-4',
    '',
    '【示例 3】',
    '输入：13到17邻面PD 5到8毫米，16颊侧出血，46一度松动颊侧II度根分叉',
    '输出：',
    'PD: 13-17 PROX = 5-8',
    'BOP: 16 B',
    'MOB: 46 = 1',
    'FURC: 46 B = 2',
  ].join('\n');
}

