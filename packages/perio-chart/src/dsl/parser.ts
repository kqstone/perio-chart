import type { ToothType } from '../types';
import {
  ALL_FDI_TEETH,
  ALL_PERIO_DSL_FIELDS,
  FIELD_DISPLAY_NAME,
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  HEALTH_DEFAULTS,
  KTW_LIMITS,
  MOB_LIMITS,
  PD_LIMITS,
  TOOTH_GROUPS,
  VALID_FDI_SET,
  normalizeGmValue,
  type DslWriteMode,
  type PerioDslField,
} from './constants';
import type {
  DefaultRules,
  DepthRuleValue,
  DslCompareOp,
  DslDefaultValue,
  DslDiagnostic,
  DslExtension,
  DslWhereClause,
  DslWhereCondition,
  FlagOp,
  HealthRules,
  ParseDslOptions,
  ParsedDslProgram,
  SiteCoord,
} from './types';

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

interface PreprocessedLine {
  line: number;
  text: string;
}

function preprocessLines(raw: string): PreprocessedLine[] {
  const out: PreprocessedLine[] = [];
  const rawLines = raw.split(/\r?\n/);

  for (let i = 0; i < rawLines.length; i += 1) {
    const trimmedFence = rawLines[i].trim();
    if (trimmedFence.startsWith('```')) continue;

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

export const FIELD_ALIAS: Readonly<Record<string, PerioDslField>> = {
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

const TOOTH_TYPE_MAP: Readonly<Record<string, ToothType>> = {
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
  'GM_DEFAULT',
  'REC_DEFAULT',
  'BOP_DEFAULT',
  'SUP_DEFAULT',
  'PI_DEFAULT',
  'PLQ_DEFAULT',
  'MOB_DEFAULT',
  'TM_DEFAULT',
  'FURC_DEFAULT',
  'FI_DEFAULT',
  'KTW_DEFAULT',
  'HEALTH',
  'PD_HEALTH',
  'GM_HEALTH',
  'REC_HEALTH',
  'BOP_HEALTH',
  'SUP_HEALTH',
  'PI_HEALTH',
  'PLQ_HEALTH',
  'MOB_HEALTH',
  'TM_HEALTH',
  'FURC_HEALTH',
  'FI_HEALTH',
  'SEQ',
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

function hasCmUnit(raw: string): boolean {
  return /(?:cm|厘米|公分)/i.test(raw);
}

function looksLikeRandomOrRange(raw: string): boolean {
  const trimmed = raw.trim();
  if (/~\s*(?:adj|s|t)\s*$/i.test(trimmed)) return true;
  const withoutUnit = trimmed.replace(/~\s*(?:adj|s|t)\s*$/i, '').replace(/mm$/i, '').trim();
  return /^-?\d+(?:\.\d+)?\s*-\s*-?\d+(?:\.\d+)?$/.test(withoutUnit);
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
    // Preserve direction for SEQ when user writes e.g. 18-11; normal sets iterate ascending.
    const step = start <= end ? 1 : -1;
    for (let fdi = start; step > 0 ? fdi <= end : fdi >= end; fdi += step) {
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

export const SITE_MAP: Readonly<Record<string, { sites: SiteCoord[]; plaque: Array<0 | 1 | 2 | 3> }>> = {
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
): { sites: SiteCoord[]; plaque: Array<0 | 1 | 2 | 3>; validCount: number } {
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
    for (const p of entry.plaque) plaque.add(p);
  }

  return {
    sites: sites.length > 0 ? sites : SITE_MAP.ALL.sites,
    plaque: plaque.size > 0 ? [...plaque] : SITE_MAP.ALL.plaque,
    validCount,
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

  // Per-field glued digits guard (e.g. "34" or "345" for PD/GM > maxAllowed).
  if (/^\d{2,}$/.test(trimmed) && rawNum > maxAllowed) {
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
  if (isClearToken(trimmed)) return { kind: 'clear' };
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
  const limits = cmdLabel === 'FI' ? FURC_LIMITS : MOB_LIMITS;
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `无法解析 ${cmdLabel} 分度 "${trimmed}"`,
      hint: `允许值: ${limits.min}~${limits.max} 或 _ / CLR 置空`,
    });
    return null;
  }
  const rawNum = Number(trimmed);
  const isDecimal = trimmed.includes('.');
  const grade = isDecimal ? Math.round(rawNum) : rawNum;
  if (grade < limits.min || grade > limits.max) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'VALUE_OUT_OF_RANGE',
      severity: 'error',
      line,
      tooth,
      message: `${cmdLabel} 分度 ${trimmed} 超出允许范围 [${limits.min}, ${limits.max}]，已拦截`,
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

function parseBoolDefault(raw: string): boolean | null {
  const u = raw.trim().toUpperCase();
  if (u === '+' || u === 'TRUE' || u === '1' || u === 'POS' || u === 'YES') return true;
  if (u === '-' || u === 'FALSE' || u === '0' || u === 'NEG' || u === 'NONE' || u === 'NO') return false;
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
  if (isClearToken(cleaned)) return { ok: true, value: null };
  const num = parseValidatedMmNumber(cleaned, field, diagnostics, warnings, line, tooth);
  if (num == null) return { ok: false };
  return { ok: true, value: num };
}

function emitRandomDisabled(
  raw: string,
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): void {
  pushDiagnostic(diagnostics, warnings, {
    code: 'RANDOM_DISABLED_IN_CLINICAL',
    severity: 'error',
    line,
    tooth,
    message: `临床模式禁用区间随机与 ~s/~t/~adj: "${raw.trim()}"`,
    hint: '请输入确定数值（如 3 或 PD_DEFAULT: 2）；如需随机功能请显式接入 random 扩展',
  });
}

function parseDepthValue(
  rawValue: string,
  siteToken: string,
  field: 'PD' | 'REC',
  extensions: readonly DslExtension[],
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): DepthRuleValue | null {
  const trimmed = rawValue.trim();
  if (isClearToken(trimmed)) return { kind: 'clear' };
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

  // Allow opt-in extensions (e.g. random range / ~s / ~t / ~adj) to claim the value.
  for (const ext of extensions) {
    if (!ext.parseDepthValue) continue;
    const res = ext.parseDepthValue({
      raw: trimmed,
      field,
      line,
      tooth,
      emitDiagnostic: (d) => pushDiagnostic(diagnostics, warnings, d),
    });
    if (res.handled) return res.value;
  }

  // Clinical mode: reject ranges and random suffixes explicitly.
  if (looksLikeRandomOrRange(trimmed)) {
    emitRandomDisabled(trimmed, diagnostics, warnings, line, tooth);
    return null;
  }

  const cleaned = trimmed.replace(/mm$/i, '').trim();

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

  // Three-site sequence for B or L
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

  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    const val = parseValidatedMmNumber(cleaned, field, diagnostics, warnings, line, tooth);
    if (val == null) return null;
    return { kind: 'exact', value: val };
  }

  pushDiagnostic(diagnostics, warnings, {
    code: 'INVALID_VALUE',
    severity: 'error',
    line,
    tooth,
    message: `无法解析数值 "${rawValue}"`,
    hint: '临床模式支持单值、3/6位点序列或 _ / CLR 置空',
  });
  return null;
}

function parseDeltaValue(
  rawValue: string,
  sign: 1 | -1,
  field: 'PD' | 'REC',
  extensions: readonly DslExtension[],
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
  tooth?: number,
): DepthRuleValue | null {
  const trimmed = rawValue.trim();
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

  for (const ext of extensions) {
    if (!ext.parseDeltaValue) continue;
    const res = ext.parseDeltaValue({
      raw: trimmed,
      sign,
      field,
      line,
      tooth,
      emitDiagnostic: (d) => pushDiagnostic(diagnostics, warnings, d),
    });
    if (res.handled) return res.value;
  }

  if (looksLikeRandomOrRange(trimmed)) {
    emitRandomDisabled(trimmed, diagnostics, warnings, line, tooth);
    return null;
  }

  const cleaned = trimmed.replace(/mm$/i, '').trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `无法解析相对增减量 "${trimmed}"`,
      hint: '示例: PD: 11 ALL -= 1 或 PD: 11 ALL += 2',
    });
    return null;
  }
  const num = parseValidatedMmNumber(cleaned, field, diagnostics, warnings, line, tooth);
  if (num == null) return null;
  if (num < 0) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth,
      message: `相对增减量不能为负数 "${trimmed}"，方向由 += / -= 决定`,
      hint: '示例: PD: 11 ALL -= 1',
    });
    return null;
  }
  return { kind: 'delta', sign, amount: num };
}

function parseDefaultDepthValue(
  rawValue: string,
  field: 'PD' | 'REC',
  extensions: readonly DslExtension[],
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
): DslDefaultValue | null {
  const trimmed = rawValue.trim();
  if (hasCmUnit(trimmed)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'CM_SCALE_BLOCKED',
      severity: 'error',
      line,
      message: `${field === 'REC' ? 'GM' : 'PD'}_DEFAULT 检测到厘米单位 "${trimmed}"，已拦截`,
      hint: '牙周检查单位为毫米（mm）',
    });
    return null;
  }

  for (const ext of extensions) {
    if (!ext.parseDefaultRange) continue;
    const res = ext.parseDefaultRange({
      raw: trimmed,
      field,
      line,
      emitDiagnostic: (d) => pushDiagnostic(diagnostics, warnings, d),
    });
    if (res.handled) return res.value;
  }

  if (looksLikeRandomOrRange(trimmed)) {
    emitRandomDisabled(trimmed, diagnostics, warnings, line);
    return null;
  }

  const cleaned = trimmed.replace(/mm$/i, '').trim();
  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    const val = parseValidatedMmNumber(cleaned, field, diagnostics, warnings, line);
    if (val == null) return null;
    return { kind: 'exact', value: val };
  }

  pushDiagnostic(diagnostics, warnings, {
    code: 'INVALID_VALUE',
    severity: 'error',
    line,
    message: `无效的 ${field === 'REC' ? 'GM' : 'PD'}_DEFAULT 值: ${rawValue}`,
    hint: `临床模式支持确定性整数，如 ${field === 'REC' ? 'GM_DEFAULT: 0' : 'PD_DEFAULT: 2'}`,
  });
  return null;
}

function parseHealthDepthValue(
  rawValue: string,
  field: 'PD' | 'REC',
  extensions: readonly DslExtension[],
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
): DslDefaultValue | null {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return {
      kind: 'triple',
      values: field === 'REC' ? [...HEALTH_DEFAULTS.gm] : [...HEALTH_DEFAULTS.pd],
    };
  }
  const label = field === 'REC' ? 'GM_HEALTH' : 'PD_HEALTH';
  if (hasCmUnit(trimmed)) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'CM_SCALE_BLOCKED',
      severity: 'error',
      line,
      message: `${label} 检测到厘米单位 "${trimmed}"，已拦截`,
      hint: '牙周检查单位为毫米（mm）',
    });
    return null;
  }

  const cleaned = trimmed.replace(/mm$/i, '').trim();

  // Six-site form: "3,2,3/3,2,3" or "-3,-2,-3/-3,-2,-3"
  if (cleaned.includes('/')) {
    const halves = cleaned.split('/').map((part) => part.trim());
    if (halves.length === 2) {
      const bParts = halves[0].split(/[\s,]+/).filter(Boolean);
      const lParts = halves[1].split(/[\s,]+/).filter(Boolean);
      if (bParts.length === 3 && lParts.length === 3) {
        const buccal: number[] = [];
        const lingual: number[] = [];
        for (const p of bParts) {
          if (isClearToken(p)) {
            pushDiagnostic(diagnostics, warnings, {
              code: 'INVALID_VALUE',
              severity: 'error',
              line,
              message: `${label} 不支持置空符 "${p}"`,
              hint: `示例: ${label}: ${field === 'REC' ? '-3,-2,-3' : '3,2,3'}`,
            });
            return null;
          }
          const num = parseValidatedMmNumber(p, field, diagnostics, warnings, line);
          if (num == null) return null;
          buccal.push(num);
        }
        for (const p of lParts) {
          if (isClearToken(p)) {
            pushDiagnostic(diagnostics, warnings, {
              code: 'INVALID_VALUE',
              severity: 'error',
              line,
              message: `${label} 不支持置空符 "${p}"`,
              hint: `示例: ${label}: ${field === 'REC' ? '-3,-2,-3' : '3,2,3'}`,
            });
            return null;
          }
          const num = parseValidatedMmNumber(p, field, diagnostics, warnings, line);
          if (num == null) return null;
          lingual.push(num);
        }
        return {
          kind: 'six',
          buccal: buccal as [number, number, number],
          lingual: lingual as [number, number, number],
        };
      }
    }
    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      message: `无法解析 ${label} 六位点序列 "${rawValue}"`,
      hint: `示例: ${label}: ${field === 'REC' ? '-3,-2,-3/-3,-2,-3' : '3,2,3/3,2,3'}`,
    });
    return null;
  }

  // Three-site triple: "3,2,3" or "-3,-2,-3"
  const tripleParts = cleaned.split(/[\s,]+/).filter(Boolean);
  if (tripleParts.length === 3 && !looksLikeRandomOrRange(cleaned)) {
    const values: number[] = [];
    for (const p of tripleParts) {
      if (isClearToken(p)) {
        pushDiagnostic(diagnostics, warnings, {
          code: 'INVALID_VALUE',
          severity: 'error',
          line,
          message: `${label} 不支持置空符 "${p}"`,
          hint: `示例: ${label}: ${field === 'REC' ? '-3,-2,-3' : '3,2,3'}`,
        });
        return null;
      }
      const num = parseValidatedMmNumber(p, field, diagnostics, warnings, line);
      if (num == null) return null;
      values.push(num);
    }
    return {
      kind: 'triple',
      values: values as [number, number, number],
    };
  }

  return parseDefaultDepthValue(rawValue, field, extensions, diagnostics, warnings, line);
}

function splitDeltaOperator(text: string): { lhs: string; sign: 1 | -1; rhs: string } | null {
  const match = text.match(/^(.*?)\s*(\+=|-=)\s*(.+)$/);
  if (!match) return null;
  return { lhs: match[1].trim(), sign: match[2] === '+=' ? 1 : -1, rhs: match[3].trim() };
}

function extractWhereClause(
  text: string,
  diagnostics: DslDiagnostic[],
  warnings: string[],
  line: number,
): { body: string; where?: DslWhereClause } {
  const whereMatch = text.match(/^(.*?)\s+WHERE\s+(.+)$/i);
  if (!whereMatch) return { body: text };
  // Handle `PD: ALL WHERE PD>=4 = +` vs `PD: ALL = 5 WHERE PD>=4`
  const before = whereMatch[1].trim();
  const afterWhere = whereMatch[2].trim();

  // If `=` follows the condition (e.g. `BOP: ALL WHERE PD>=4 = +`), keep RHS outside WHERE.
  let condPart = afterWhere;
  let trailingRhs = '';
  const eqAfterMatch = afterWhere.match(/^(.+?)\s+(?<![<>!=])(\+=|-=|=(?!=))\s*(.+)$/);
  if (eqAfterMatch) {
    condPart = eqAfterMatch[1].trim();
    trailingRhs = ` ${eqAfterMatch[2]} ${eqAfterMatch[3].trim()}`;
  }

  const rawConds = condPart
    .split(/\s+(?:AND|&&)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const conditions: DslWhereCondition[] = [];

  for (const cond of rawConds) {
    const m = cond.match(/^(PD|GM|REC|KTW|KMW|MOB|TM|FURC|FI|BOP|SUP|PI|PLQ)\s*(>=|<=|!=|==|=|>|<)\s*(.+)$/i);
    if (!m) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'WHERE_INVALID',
        severity: 'error',
        line,
        message: `无法解析 WHERE 条件: "${cond}"`,
        hint: '示例: WHERE PD>=4 或 WHERE PD>=5 AND BOP==+',
      });
      return { body: `${before}${trailingRhs}` };
    }
    const rawField = m[1].toUpperCase();
    const mappedField =
      rawField === 'REC'
        ? 'GM'
        : rawField === 'KMW'
          ? 'KTW'
          : rawField === 'TM'
            ? 'MOB'
            : rawField === 'FI'
              ? 'FURC'
              : rawField === 'PLQ'
                ? 'PI'
                : (rawField as DslWhereCondition['field']);
    const op: DslCompareOp = m[2] === '=' ? '==' : (m[2] as DslCompareOp);
    const valStr = m[3].trim();

    if (mappedField === 'BOP' || mappedField === 'SUP' || mappedField === 'PI') {
      const boolVal = parseBoolDefault(valStr);
      if (boolVal === null) {
        pushDiagnostic(diagnostics, warnings, {
          code: 'WHERE_INVALID',
          severity: 'error',
          line,
          message: `WHERE 布尔字段 ${mappedField} 值无效: "${valStr}"`,
        });
        return { body: `${before}${trailingRhs}` };
      }
      conditions.push({ field: mappedField, op, value: boolVal });
    } else {
      if (!/^-?\d+(?:\.\d+)?$/.test(valStr)) {
        pushDiagnostic(diagnostics, warnings, {
          code: 'WHERE_INVALID',
          severity: 'error',
          line,
          message: `WHERE 数值字段 ${mappedField} 值无效: "${valStr}"`,
        });
        return { body: `${before}${trailingRhs}` };
      }
      conditions.push({ field: mappedField, op, value: Number(valStr) });
    }
  }

  return {
    body: `${before}${trailingRhs}`,
    where: conditions.length > 0 ? { conditions } : undefined,
  };
}

function splitTargetAndSites(lhs: string): { toothSpec: string; siteSpec: string } {
  const tokens = lhs.trim().split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) return { toothSpec: lhs.trim(), siteSpec: 'ALL' };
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

  if (upper === '+' || upper === 'POS') {
    return [{ sites: SITE_MAP.ALL.sites, plaque: SITE_MAP.ALL.plaque, value: true }];
  }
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
    if (rhsUpper === '+' || rhsUpper === 'POS') {
      const parsedSites = parseSiteSpecInternal(siteSpec, diagnostics, warnings, line, singleTooth);
      return {
        teeth,
        sites: parsedSites.sites,
        plaque: parsedSites.plaque,
        ops: [{ sites: parsedSites.sites, plaque: parsedSites.plaque, value: true }],
      };
    }
    if (rhsUpper === '-' || rhsUpper === 'NONE' || rhsUpper === 'NEG' || isClearToken(rhsUpper)) {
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

    const unsignedParts = rhsUpper.split(/[\s,]+/).filter(Boolean);
    if (unsignedParts.length > 0 && unsignedParts.every((p) => Boolean(SITE_MAP[p]))) {
      const parsedSites = parseSiteSpecInternal(rhs, diagnostics, warnings, line, singleTooth);
      const plaqueIndices = isPlaque
        ? [...new Set(unsignedParts.flatMap((p) => PLAQUE_SIGNED_MAP[p] ?? SITE_MAP[p].plaque))]
        : parsedSites.plaque;
      return {
        teeth,
        sites: parsedSites.sites,
        plaque: plaqueIndices,
        ops: [{ sites: parsedSites.sites, plaque: plaqueIndices, value: true }],
      };
    }

    pushDiagnostic(diagnostics, warnings, {
      code: 'INVALID_VALUE',
      severity: 'error',
      line,
      tooth: singleTooth,
      message: `无法解析阴阳性位点表达式 "${rhs}"`,
      hint: '支持 +MB,-DB / + / - / NONE / _ / CLR',
    });
    return null;
  }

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
    if (upperFlag === 'NONE' || upperFlag === 'NEG' || upperFlag === '-' || isClearToken(upperFlag)) {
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

function isCompoundLineCandidate(
  text: string,
): { toothPrefix: string; tail: string; leadingMode?: DslWriteMode } | null {
  const { mode: leadingMode, rest } = peelModePrefix(text);
  if (!rest) return null;

  const firstWordMatch = rest.match(/^([A-Z_]+)\s*:/i);
  if (firstWordMatch && TOP_LEVEL_COMMANDS.has(firstWordMatch[1].toUpperCase())) {
    return null;
  }

  // Matches `:` / `=` / `+=` / `-=` on the first compound clause (fixes bug #3).
  const match = rest.match(
    /^([^\s:;]+(?:\s+[^\s:;]+)*?)\s+((?:@(?:OVR|KEEP)\s+)?(?:(?:PD|REC|GM|BOP|PLQ|PI|PLAQUE|TM|MOB|FI|FURC|KTW|KMW|SUP|SUPPURATION|TYPE)\s*(?:\+=|-=|[:=])|SKIP(?:\s*:|\s*;|\s*$)).*)$/i,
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

function parseKtwRhs(
  valRaw: string,
  sep: string,
  teeth: number[],
  mode: DslWriteMode | undefined,
  where: DslWhereClause | undefined,
  line: number,
  program: ParsedDslProgram,
  diagnostics: DslDiagnostic[],
  warnings: string[],
): void {
  const singleTooth = teeth.length === 1 ? teeth[0] : undefined;
  const trimmed = valRaw.trim();
  if (sep === '+=' || sep === '-=') {
    if (!/^\d+$/.test(trimmed)) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'INVALID_VALUE',
        severity: 'error',
        line,
        tooth: singleTooth,
        message: `KTW 相对增减量须为非负整数: ${trimmed}`,
      });
      return;
    }
    program.ktwRules.push({
      teeth,
      value: null,
      delta: { sign: sep === '+=' ? 1 : -1, amount: Number(trimmed) },
      where,
      mode,
      line,
    });
    return;
  }

  const valUpper = trimmed.toUpperCase();
  if (trimmed === '-' || isClearToken(valUpper)) {
    program.ktwRules.push({ teeth, value: null, isClear: true, where, mode, line });
    return;
  }
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (num < KTW_LIMITS.minMm || num > KTW_LIMITS.maxMm) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'VALUE_OUT_OF_RANGE',
        severity: 'error',
        line,
        tooth: singleTooth,
        message: `KTW 值超出 ${KTW_LIMITS.minMm}–${KTW_LIMITS.maxMm} mm 范围: ${trimmed}`,
      });
      return;
    }
    program.ktwRules.push({ teeth, value: num, where, mode, line });
    return;
  }
  pushDiagnostic(diagnostics, warnings, {
    code: 'INVALID_VALUE',
    severity: 'error',
    line,
    tooth: singleTooth,
    message: `KTW 须为 ${KTW_LIMITS.minMm}–${KTW_LIMITS.maxMm} 的整数或清空符(_/CLR/-): ${trimmed}`,
  });
}

function emptyDefaults(): DefaultRules {
  return {
    pd: null,
    gm: null,
    bop: null,
    sup: null,
    pi: null,
    mob: null,
    furc: null,
    ktw: null,
  };
}

function emptyHealthRules(): HealthRules {
  return {
    teeth: null,
    pd: null,
    gm: null,
    bop: null,
    sup: null,
    pi: null,
    mob: null,
    furc: null,
  };
}

function mergeHealthTeeth(health: HealthRules, teeth: number[]): void {
  if (teeth.length === 0) return;
  if (!health.teeth) {
    health.teeth = [...new Set(teeth)];
    return;
  }
  const merged = new Set(health.teeth);
  for (const fdi of teeth) merged.add(fdi);
  health.teeth = [...merged];
}

/** Parse compact periodontal DSL text into a structured AST. Pure & extension-gated. */
export function parsePerioRuleDsl(rawText: string, options: ParseDslOptions = {}): ParsedDslProgram {
  const extensions = options.extensions ?? [];
  const preprocessed = preprocessLines(rawText);
  const warnings: string[] = [];
  const diagnostics: DslDiagnostic[] = [];

  const program: ParsedDslProgram = {
    rawText,
    normalizedLines: preprocessed.map((l) => l.text),
    scopeTeeth: null,
    scopeFields: null,
    defaults: emptyDefaults(),
    health: emptyHealthRules(),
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
    seqRules: [],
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
          hint: '示例: 16 PD:B=4,3,5;GM:B=1,0,2;BOP:+DB;MOB:1;FURC:B=2',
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
              ? parseDeltaValue(valStr, deltaSign, fieldKey, extensions, diagnostics, warnings, line, singleTooth)
              : parseDepthValue(valStr, siteSpec, fieldKey, extensions, diagnostics, warnings, line, singleTooth);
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
            if (vUpper === 'NONE' || vUpper === 'NEG' || vUpper === '-' || isClearToken(vUpper)) {
              const p = parseSiteSpecInternal(sPart, diagnostics, warnings, line, singleTooth);
              sites = p.sites;
              plaque = p.plaque;
              ops = [{ sites: p.sites, plaque: p.plaque, value: false, isClear: isClearToken(vUpper) }];
            } else if (vUpper === '+' || vUpper === 'POS') {
              const p = parseSiteSpecInternal(sPart, diagnostics, warnings, line, singleTooth);
              sites = p.sites;
              plaque = p.plaque;
              ops = [{ sites: p.sites, plaque: p.plaque, value: true }];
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
            if (isBop) program.bopRules.push({ teeth, sites, ops, mode, line });
            else program.plqRules.push({ teeth, plaqueIndices: plaque, ops, mode, line });
          }
          break;
        }
        case 'KTW':
        case 'KMW': {
          let effectiveSep = sep;
          let ktwVal = rhsRaw;
          if (sep === ':') {
            const delta = splitDeltaOperator(rhsRaw);
            if (delta) {
              effectiveSep = delta.sign === 1 ? '+=' : '-=';
              ktwVal = delta.rhs;
            }
          }
          parseKtwRhs(ktwVal, effectiveSep, teeth, mode, undefined, line, program, diagnostics, warnings);
          break;
        }
        case 'SUP':
        case 'SUPPURATION': {
          const eqIdx = rhsRaw.indexOf('=');
          if (sep === ':' && eqIdx !== -1) {
            const sPart = rhsRaw.slice(0, eqIdx).trim() || 'ALL';
            const vPart = rhsRaw.slice(eqIdx + 1).trim();
            const vUpper = vPart.toUpperCase();
            if (isClearToken(vUpper)) {
              const p = parseSiteSpecInternal(sPart, diagnostics, warnings, line, singleTooth);
              if (p.validCount > 0) {
                program.supRules.push({ teeth, sites: p.sites, isClear: true, mode, line });
              }
            } else if (vUpper === 'NONE' || vUpper === 'NEG' || vUpper === '0' || vUpper === '-') {
              const p = parseSiteSpecInternal(sPart, diagnostics, warnings, line, singleTooth);
              if (p.validCount > 0) {
                program.supRules.push({
                  teeth,
                  sites: p.sites,
                  isAllNegative: true,
                  ops: [{ sites: p.sites, plaque: [], value: false }],
                  mode,
                  line,
                });
              }
            } else if (vUpper === '+' || vUpper === 'POS') {
              const p = parseSiteSpecInternal(sPart, diagnostics, warnings, line, singleTooth);
              if (p.validCount > 0) {
                program.supRules.push({
                  teeth,
                  sites: p.sites,
                  ops: [{ sites: p.sites, plaque: [], value: true }],
                  mode,
                  line,
                });
              }
            } else {
              const signed = parseSignedFlagTokens(vPart, diagnostics, warnings, line, singleTooth, false);
              if (signed) {
                program.supRules.push({
                  teeth,
                  sites: signed.flatMap((o) => o.sites),
                  ops: signed,
                  mode,
                  line,
                });
              } else if (vPart) {
                const p = parseSiteSpecInternal(vPart, diagnostics, warnings, line, singleTooth);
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
          } else {
            const vPart = rhsRaw.trim();
            const vUpper = vPart.toUpperCase();
            if (isClearToken(vUpper)) {
              program.supRules.push({ teeth, sites: SITE_MAP.ALL.sites, isClear: true, mode, line });
            } else if (vUpper === 'NONE' || vUpper === 'NEG' || vUpper === '0' || vUpper === '-') {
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
              if (ops) program.supRules.push({ teeth, sites, ops, mode, line });
            }
          }
          break;
        }
        case 'TM':
        case 'MOB': {
          const parsed = parseValidatedGrade(rhsRaw, 'TM', diagnostics, warnings, line, singleTooth);
          if (parsed) {
            program.tmRules.push(
              parsed.kind === 'clear'
                ? { teeth, grade: null, isClear: true, mode, line }
                : { teeth, grade: parsed.grade, mode, line },
            );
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
              if (candTarget === 'B' || candTarget === 'L' || candTarget === 'ML' || candTarget === 'DL' || candTarget === 'ALL') {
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
            program.fiRules.push(
              parsed.kind === 'clear'
                ? { teeth, target, grade: null, isClear: true, mode, line }
                : { teeth, target, grade: parsed.grade, mode, line },
            );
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

    // SEQ shorthand: `SEQ PD 18-11 B: 323 434 ...` or `SEQ GM 16,17 B: 0,1,0 1,0,0`
    const seqMatch = stmt.match(/^SEQ\s+(PD|GM|REC)\s+([^:]+?)\s*:\s*(.+)$/i);
    if (seqMatch) {
      const field = seqMatch[1].toUpperCase() === 'PD' ? 'PD' : 'REC';
      const targetTokens = seqMatch[2].trim().split(/\s+/).filter(Boolean);
      let side: 'buccal' | 'lingual' | 'both' = 'both';
      let toothSpec = seqMatch[2].trim();
      const last = targetTokens[targetTokens.length - 1]?.toUpperCase();
      if (last === 'B' || last === 'BUCCAL') {
        side = 'buccal';
        toothSpec = targetTokens.slice(0, -1).join(' ');
      } else if (last === 'L' || last === 'P' || last === 'LINGUAL' || last === 'PALATAL') {
        side = 'lingual';
        toothSpec = targetTokens.slice(0, -1).join(' ');
      }
      const teeth = parseToothSpecInternal(toothSpec, diagnostics, warnings, line);
      if (teeth.length === 0) return;

      const rawGroups = seqMatch[3].trim().split(/\s+/).filter(Boolean);
      const values: Array<number | null> = [];
      let badToken = false;
      for (const grp of rawGroups) {
        if (grp.includes(',') || grp.includes('/')) {
          const items = grp.split(/[,/]/).filter((s) => s.length > 0);
          for (const item of items) {
            const parsed = parseSequenceItem(item, field, diagnostics, warnings, line);
            if (!parsed.ok) badToken = true;
            else values.push(parsed.value);
          }
        } else if (isClearToken(grp)) {
          values.push(null);
        } else if (/^[0-9_]+$/.test(grp) && grp.length % 3 === 0) {
          // Compact digit triplets like `323 434 2_3` for PD/GM 0..9
          for (const ch of grp) {
            if (ch === '_') values.push(null);
            else {
              const num = parseValidatedMmNumber(ch, field, diagnostics, warnings, line);
              if (num == null) badToken = true;
              else values.push(num);
            }
          }
        } else {
          const parsed = parseSequenceItem(grp, field, diagnostics, warnings, line);
          if (!parsed.ok) badToken = true;
          else values.push(parsed.value);
        }
      }
      if (!badToken && values.length > 0) {
        const expected = teeth.length * (side === 'both' ? 6 : 3);
        if (values.length !== expected) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'SEQ_LENGTH_MISMATCH',
            severity: 'warning',
            line,
            message: `SEQ 位点数量 (${values.length}) 与目标牙位期望 (${expected}) 不一致，按实际位点数依次填入`,
          });
        }
        program.seqRules.push({ field, teeth, side, values, mode, line });
      }
      return;
    }

    const colonIdx = stmt.indexOf(':');
    if (colonIdx === -1) {
      const bareCmd = stmt.toUpperCase();
      switch (bareCmd) {
        case 'HEALTH':
          mergeHealthTeeth(program.health, [...ALL_FDI_TEETH]);
          return;
        case 'PD_HEALTH':
          program.health.pd = { kind: 'triple', values: [...HEALTH_DEFAULTS.pd] };
          return;
        case 'GM_HEALTH':
        case 'REC_HEALTH':
          program.health.gm = { kind: 'triple', values: [...HEALTH_DEFAULTS.gm] };
          return;
        case 'BOP_HEALTH':
          program.health.bop = HEALTH_DEFAULTS.bop;
          return;
        case 'SUP_HEALTH':
          program.health.sup = HEALTH_DEFAULTS.sup;
          return;
        case 'PI_HEALTH':
        case 'PLQ_HEALTH':
          program.health.pi = HEALTH_DEFAULTS.pi;
          return;
        case 'MOB_HEALTH':
        case 'TM_HEALTH':
          program.health.mob = HEALTH_DEFAULTS.mob;
          return;
        case 'FURC_HEALTH':
        case 'FI_HEALTH':
          program.health.furc = HEALTH_DEFAULTS.furc;
          return;
        default:
          pushDiagnostic(diagnostics, warnings, {
            code: 'INVALID_LINE',
            severity: 'error',
            line,
            message: `忽略非指令行: ${stmt}`,
            hint: '指令格式例如 PD: 16 B = 5、HEALTH 或复合行 16 PD:B=4,3,5;MOB:1',
          });
          return;
      }
    }

    const cmd = stmt.slice(0, colonIdx).trim().toUpperCase();
    const rawBody = stmt.slice(colonIdx + 1).trim();

    switch (cmd) {
      case 'SCOPE_TEETH': {
        const parsed = parseToothSpecInternal(rawBody, diagnostics, warnings, line);
        if (parsed.length > 0) program.scopeTeeth = parsed;
        break;
      }
      case 'SCOPE_FIELDS': {
        const parsed = parseFieldScopeSpecInternal(rawBody, diagnostics, warnings, line);
        if (parsed.length > 0) program.scopeFields = parsed;
        break;
      }
      case 'MISSING': {
        const teeth = parseToothSpecInternal(rawBody, diagnostics, warnings, line);
        if (teeth.length > 0) program.missingTeeth.push({ teeth, mode, line });
        break;
      }
      case 'SKIP': {
        const tokens = rawBody.split(/\s+/).filter(Boolean);
        let fieldPart = '';
        let toothPart = rawBody;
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
        const val = parseDefaultDepthValue(rawBody, 'PD', extensions, diagnostics, warnings, line);
        if (val) program.defaults.pd = val;
        break;
      }
      case 'GM_DEFAULT':
      case 'REC_DEFAULT': {
        const val = parseDefaultDepthValue(rawBody, 'REC', extensions, diagnostics, warnings, line);
        if (val) program.defaults.gm = val;
        break;
      }
      case 'BOP_DEFAULT':
      case 'SUP_DEFAULT':
      case 'PI_DEFAULT':
      case 'PLQ_DEFAULT': {
        const val = parseBoolDefault(rawBody);
        if (val === null) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'INVALID_VALUE',
            severity: 'error',
            line,
            message: `无效的 ${cmd} 值: ${rawBody}`,
            hint: '允许值: + / - / NONE / TRUE / FALSE',
          });
        } else if (cmd === 'BOP_DEFAULT') program.defaults.bop = val;
        else if (cmd === 'SUP_DEFAULT') program.defaults.sup = val;
        else program.defaults.pi = val;
        break;
      }
      case 'MOB_DEFAULT':
      case 'TM_DEFAULT': {
        const parsed = parseValidatedGrade(rawBody, 'TM', diagnostics, warnings, line);
        if (parsed && parsed.kind === 'grade') program.defaults.mob = parsed.grade;
        break;
      }
      case 'FURC_DEFAULT':
      case 'FI_DEFAULT': {
        const parsed = parseValidatedGrade(rawBody, 'FI', diagnostics, warnings, line);
        if (parsed && parsed.kind === 'grade') program.defaults.furc = parsed.grade;
        break;
      }
      case 'KTW_DEFAULT': {
        const trimmedVal = rawBody.trim().replace(/mm$/i, '').trim();
        if (!/^\d+$/.test(trimmedVal)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'INVALID_VALUE',
            severity: 'error',
            line,
            message: `KTW_DEFAULT 须为 ${KTW_LIMITS.minMm}–${KTW_LIMITS.maxMm} 整数: ${rawBody}`,
          });
        } else {
          const n = Number(trimmedVal);
          if (n < KTW_LIMITS.minMm || n > KTW_LIMITS.maxMm) {
            pushDiagnostic(diagnostics, warnings, {
              code: 'VALUE_OUT_OF_RANGE',
              severity: 'error',
              line,
              message: `KTW_DEFAULT 超出 ${KTW_LIMITS.minMm}–${KTW_LIMITS.maxMm} 范围: ${rawBody}`,
            });
          } else {
            program.defaults.ktw = n;
          }
        }
        break;
      }
      case 'HEALTH': {
        if (!rawBody) {
          mergeHealthTeeth(program.health, [...ALL_FDI_TEETH]);
        } else {
          const teeth = parseToothSpecInternal(rawBody, diagnostics, warnings, line);
          if (teeth.length > 0) mergeHealthTeeth(program.health, teeth);
        }
        break;
      }
      case 'PD_HEALTH': {
        const val = parseHealthDepthValue(rawBody, 'PD', extensions, diagnostics, warnings, line);
        if (val) program.health.pd = val;
        break;
      }
      case 'GM_HEALTH':
      case 'REC_HEALTH': {
        const val = parseHealthDepthValue(rawBody, 'REC', extensions, diagnostics, warnings, line);
        if (val) program.health.gm = val;
        break;
      }
      case 'BOP_HEALTH':
      case 'SUP_HEALTH':
      case 'PI_HEALTH':
      case 'PLQ_HEALTH': {
        const defaultVal =
          cmd === 'BOP_HEALTH'
            ? HEALTH_DEFAULTS.bop
            : cmd === 'SUP_HEALTH'
              ? HEALTH_DEFAULTS.sup
              : HEALTH_DEFAULTS.pi;
        const val = rawBody ? parseBoolDefault(rawBody) : defaultVal;
        if (val === null) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'INVALID_VALUE',
            severity: 'error',
            line,
            message: `无效的 ${cmd} 值: ${rawBody}`,
            hint: '允许值: + / - / NONE / TRUE / FALSE',
          });
        } else if (cmd === 'BOP_HEALTH') program.health.bop = val;
        else if (cmd === 'SUP_HEALTH') program.health.sup = val;
        else program.health.pi = val;
        break;
      }
      case 'MOB_HEALTH':
      case 'TM_HEALTH': {
        if (!rawBody) {
          program.health.mob = HEALTH_DEFAULTS.mob;
        } else {
          const parsed = parseValidatedGrade(rawBody, 'TM', diagnostics, warnings, line);
          if (parsed && parsed.kind === 'grade') program.health.mob = parsed.grade;
        }
        break;
      }
      case 'FURC_HEALTH':
      case 'FI_HEALTH': {
        if (!rawBody) {
          program.health.furc = HEALTH_DEFAULTS.furc;
        } else {
          const parsed = parseValidatedGrade(rawBody, 'FI', diagnostics, warnings, line);
          if (parsed && parsed.kind === 'grade') program.health.furc = parsed.grade;
        }
        break;
      }
      case 'PD':
      case 'REC':
      case 'GM': {
        const { body, where } = extractWhereClause(rawBody, diagnostics, warnings, line);
        const delta = splitDeltaOperator(body);
        const eqIdx = body.indexOf('=');
        if (!delta && eqIdx === -1) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'MISSING_EQUALS',
            severity: 'error',
            line,
            message: `${cmd} 指令缺少 "=": ${stmt}`,
            hint: `示例: ${cmd}: 16 PROX = 5；相对增减: ${cmd}: 11 ALL -= 1`,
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
          ? parseDeltaValue(rhs, delta.sign, isRec ? 'REC' : 'PD', extensions, diagnostics, warnings, line, singleTooth)
          : parseDepthValue(rhs, siteSpec, isRec ? 'REC' : 'PD', extensions, diagnostics, warnings, line, singleTooth);
        if (teeth.length > 0 && val) {
          if (isRec) program.recRules.push({ teeth, sites, value: val, where, mode, line });
          else program.pdRules.push({ teeth, siteSpec, sites, value: val, where, mode, line });
        }
        break;
      }
      case 'BOP': {
        const { body, where } = extractWhereClause(rawBody, diagnostics, warnings, line);
        const parsed = parseFlagCommandBody(body, diagnostics, warnings, line);
        if (parsed) {
          program.bopRules.push({ teeth: parsed.teeth, sites: parsed.sites, ops: parsed.ops, where, mode, line });
        }
        break;
      }
      case 'PLQ':
      case 'PI':
      case 'PLAQUE': {
        const { body, where } = extractWhereClause(rawBody, diagnostics, warnings, line);
        const parsed = parseFlagCommandBody(body, diagnostics, warnings, line, true);
        if (parsed) {
          program.plqRules.push({
            teeth: parsed.teeth,
            plaqueIndices: parsed.plaque,
            ops: parsed.ops,
            where,
            mode,
            line,
          });
        }
        break;
      }
      case 'KTW':
      case 'KMW': {
        const { body, where } = extractWhereClause(rawBody, diagnostics, warnings, line);
        const delta = splitDeltaOperator(body);
        const eqIdx = body.indexOf('=');
        if (!delta && eqIdx === -1) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'MISSING_EQUALS',
            severity: 'error',
            line,
            message: `${cmd} 指令缺少 "=": ${stmt}`,
            hint: `示例: ${cmd}: 16 = 3 或 ${cmd}: 16 += 1`,
          });
          break;
        }
        const lhs = delta ? delta.lhs : body.slice(0, eqIdx);
        const rhs = delta ? delta.rhs : body.slice(eqIdx + 1);
        const teeth = parseToothSpecInternal(lhs, diagnostics, warnings, line);
        if (teeth.length > 0) {
          parseKtwRhs(rhs, delta ? (delta.sign === 1 ? '+=' : '-=') : '=', teeth, mode, where, line, program, diagnostics, warnings);
        }
        break;
      }
      case 'SUP':
      case 'SUPPURATION': {
        const { body, where } = extractWhereClause(rawBody, diagnostics, warnings, line);
        const eqIdx = body.indexOf('=');
        let teethPart: string;
        let sitePart: string;
        let valPart: string;
        if (eqIdx !== -1) {
          const lhs = body.slice(0, eqIdx).trim();
          const split = splitTargetAndSites(lhs);
          teethPart = split.toothSpec;
          sitePart = split.siteSpec;
          valPart = body.slice(eqIdx + 1).trim();
        } else {
          teethPart = body.trim().split(/\s+/)[0] ?? '';
          sitePart = '';
          valPart = body.trim().slice(teethPart.length).trim();
        }
        const valUpper = valPart.toUpperCase();
        const teeth = parseToothSpecInternal(teethPart, diagnostics, warnings, line);
        const singleTooth = teeth.length === 1 ? teeth[0] : undefined;
        if (teeth.length > 0) {
          if (isClearToken(valUpper)) {
            const p = sitePart
              ? parseSiteSpecInternal(sitePart, diagnostics, warnings, line, singleTooth)
              : { sites: SITE_MAP.ALL.sites, validCount: 1 };
            if (p.validCount > 0) {
              program.supRules.push({ teeth, sites: p.sites, isClear: true, where, mode, line });
            }
          } else if (valUpper === 'NONE' || valUpper === 'NEG' || valUpper === '0' || valUpper === '-') {
            const p = sitePart
              ? parseSiteSpecInternal(sitePart, diagnostics, warnings, line, singleTooth)
              : { sites: SITE_MAP.ALL.sites, validCount: 1 };
            if (p.validCount > 0) {
              program.supRules.push({
                teeth,
                sites: p.sites,
                isAllNegative: true,
                ops: [{ sites: p.sites, plaque: [], value: false }],
                where,
                mode,
                line,
              });
            }
          } else if (valUpper === '+' || valUpper === 'POS') {
            const p = sitePart
              ? parseSiteSpecInternal(sitePart, diagnostics, warnings, line, singleTooth)
              : { sites: SITE_MAP.ALL.sites, validCount: 1 };
            if (p.validCount > 0) {
              program.supRules.push({
                teeth,
                sites: p.sites,
                ops: [{ sites: p.sites, plaque: [], value: true }],
                where,
                mode,
                line,
              });
            }
          } else {
            const signed = parseSignedFlagTokens(valPart, diagnostics, warnings, line, singleTooth, false);
            if (signed) {
              program.supRules.push({ teeth, sites: signed.flatMap((o) => o.sites), ops: signed, where, mode, line });
            } else if (valPart) {
              const p = parseSiteSpecInternal(valPart, diagnostics, warnings, line, singleTooth);
              if (p.validCount > 0) {
                program.supRules.push({
                  teeth,
                  sites: p.sites,
                  ops: [{ sites: p.sites, plaque: [], value: true }],
                  where,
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
        const { body, where } = extractWhereClause(rawBody, diagnostics, warnings, line);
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
          program.tmRules.push(
            parsed.kind === 'clear'
              ? { teeth, grade: null, isClear: true, where, mode, line }
              : { teeth, grade: parsed.grade, where, mode, line },
          );
        }
        break;
      }
      case 'FI':
      case 'FURC': {
        const { body, where } = extractWhereClause(rawBody, diagnostics, warnings, line);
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
          program.fiRules.push(
            parsed.kind === 'clear'
              ? { teeth, target, grade: null, isClear: true, where, mode, line }
              : { teeth, target, grade: parsed.grade, where, mode, line },
          );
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
    const parts = text.split(';').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      parseStandaloneStatement(part, line);
    }
  }

  return program;
}
