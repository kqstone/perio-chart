import {
  ALL_PERIO_DSL_FIELDS,
  ALLOWED_META_KEYS,
  CIGS_LIMITS,
  DEFAULT_DSL_LIMITS,
  DSL_MAJOR_VERSION,
  FORBIDDEN_META_PII_KEYS,
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  HBA1C_LIMITS,
  KTW_LIMITS,
  LEGACY_FIELD_ALIASES,
  MOB_LIMITS,
  NORMAL_DEFAULTS,
  PD_LIMITS,
  TOOTH_GROUPS,
  UNPERSISTED_META_KEYS,
  VALID_FDI_SET,
  VALID_TOOTH_TYPES,
  normalizeGmValue,
  smokingTierFromCigs,
  type DslSeqDirection,
  type DslWriteMode,
  type PerioDslField,
  type PerioMetricField,
} from './constants';
import {
  type BoolSideAssignValue,
  type DefaultAssignment,
  type DefaultStmtNode,
  type FurcAssignValue,
  type FurcTarget,
  type MetaStmtNode,
  type MetricListEntry,
  type MetricListStmtNode,
  type ModeStmtNode,
  type PerioDslAst,
  type PiAssignValue,
  type PresetNormalStmtNode,
  type ScopeStmtNode,
  type SeqStmtNode,
  type SeqTokenValue,
  type SeqToothEntry,
  type SkipStmtNode,
  type ToothAction,
  type ToothStmtNode,
} from './ast';
import { lexPerioDsl, type LexToken } from './lexer';
import type {
  ChartMeta,
  DepthRuleValue,
  DepthTripleValue,
  DslCompareOp,
  DslDefaultDepthValue,
  DslDiagnostic,
  DslDiagnosticCode,
  DslExtDeltaNode,
  DslExtStatementNode,
  DslExtValueNode,
  DslExtension,
  DslParseMode,
  DslWhereClause,
  DslWhereCondition,
  ParseDslOptions,
  SiteCoord,
} from './types';
import { ALL_PERIO_ITEMS, type PerioItem } from '../visibleItems';

const VALID_PERIO_ITEM_SET = new Set<string>(ALL_PERIO_ITEMS);
const METRIC_FIELDS_SET = new Set<string>(['PD', 'GM', 'BOP', 'SUP', 'PI', 'MOB', 'FURC', 'KTW']);
const DIRECTIONAL_SEQ_METRICS = new Set<PerioMetricField>(['PD', 'GM', 'BOP', 'SUP']);

/** Canonical 6-site selector map (buccal [MB,BC,DB], lingual/palatal [ML,LC,DL]). */
export const SITE_MAP: Readonly<Record<string, SiteCoord[]>> = {
  MB: [{ side: 'buccal', index: 0 }],
  BC: [{ side: 'buccal', index: 1 }],
  DB: [{ side: 'buccal', index: 2 }],
  ML: [{ side: 'lingual', index: 0 }],
  MP: [{ side: 'lingual', index: 0 }],
  LC: [{ side: 'lingual', index: 1 }],
  PC: [{ side: 'lingual', index: 1 }],
  DL: [{ side: 'lingual', index: 2 }],
  DP: [{ side: 'lingual', index: 2 }],
  B: [
    { side: 'buccal', index: 0 },
    { side: 'buccal', index: 1 },
    { side: 'buccal', index: 2 },
  ],
  L: [
    { side: 'lingual', index: 0 },
    { side: 'lingual', index: 1 },
    { side: 'lingual', index: 2 },
  ],
  P: [
    { side: 'lingual', index: 0 },
    { side: 'lingual', index: 1 },
    { side: 'lingual', index: 2 },
  ],
  M: [
    { side: 'buccal', index: 0 },
    { side: 'lingual', index: 0 },
  ],
  D: [
    { side: 'buccal', index: 2 },
    { side: 'lingual', index: 2 },
  ],
  C: [
    { side: 'buccal', index: 1 },
    { side: 'lingual', index: 1 },
  ],
  MID: [
    { side: 'buccal', index: 1 },
    { side: 'lingual', index: 1 },
  ],
  PROX: [
    { side: 'buccal', index: 0 },
    { side: 'buccal', index: 2 },
    { side: 'lingual', index: 0 },
    { side: 'lingual', index: 2 },
  ],
  ALL: [
    { side: 'buccal', index: 0 },
    { side: 'buccal', index: 1 },
    { side: 'buccal', index: 2 },
    { side: 'lingual', index: 0 },
    { side: 'lingual', index: 1 },
    { side: 'lingual', index: 2 },
  ],
};

const PI_SITE_MAP: Readonly<Record<string, Array<0 | 1 | 2 | 3>>> = {
  M: [0],
  B: [1],
  D: [2],
  L: [3],
  P: [3],
  PROX: [0, 2],
  ALL: [0, 1, 2, 3],
};

const SINGLE_SITE_6 = new Set(['MB', 'BC', 'DB', 'ML', 'MP', 'LC', 'PC', 'DL', 'DP']);
const CM_UNIT_RE = /(?:cm|厘米|公分)/i;
const EXT_STMT_HEAD_RE = /^@ext\.([a-z0-9][a-z0-9-]{2,47})(?:\.([a-z0-9_-]+))?$/i;
const SIGNED_NUM_RE = /^-?\d+(?:\.\d+)?$/;
const UINT_RE = /^\d+$/;
const COMPACT_TRIPLE_RE = /^[0-9_]{3}$/;
const BOOL3_MASK_RE = /^[+-]{3}$/;
const PI4_MASK_RE = /^[+-_]{4}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function getLegacyReplacement(name: string): PerioMetricField | null {
  const upper = name.toUpperCase();
  return hasOwn(LEGACY_FIELD_ALIASES, upper) ? LEGACY_FIELD_ALIASES[upper] : null;
}

function isValidIsoCalendarDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const parts = value.split('-').map(Number);
  const [y, m, d] = parts;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function findEqualOperator(text: string): { idx: number; op: '=' | '+=' | '-=' } | null {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if ((ch === '+' || ch === '-') && text[i + 1] === '=') {
      return { idx: i, op: ch === '+' ? '+=' : '-=' };
    }
    if (ch === '=') {
      return { idx: i, op: '=' };
    }
  }
  return null;
}

function isIntInRange(n: number, min: number, max: number): boolean {
  return Number.isInteger(n) && n >= min && n <= max;
}

function getBounds(field: PerioMetricField): { min: number; max: number; label: string } {
  switch (field) {
    case 'PD':
      return { min: PD_LIMITS.minMm, max: PD_LIMITS.maxMm, label: 'PD' };
    case 'GM':
      return { min: GM_SIGN_CONTRACT.minMm, max: GM_SIGN_CONTRACT.maxMm, label: 'GM' };
    case 'MOB':
      return { min: MOB_LIMITS.min, max: MOB_LIMITS.max, label: 'MOB' };
    case 'FURC':
      return { min: FURC_LIMITS.min, max: FURC_LIMITS.max, label: 'FURC' };
    case 'KTW':
      return { min: KTW_LIMITS.minMm, max: KTW_LIMITS.maxMm, label: 'KTW' };
    default:
      return { min: 0, max: 0, label: field };
  }
}

interface ParserCtx {
  mode: DslParseMode;
  allowDecimalRounding: boolean;
  extensions: readonly DslExtension[];
  diagnostics: DslDiagnostic[];
}

function emit(
  ctx: ParserCtx,
  code: DslDiagnosticCode,
  severity: 'error' | 'warning' | 'info',
  line: number,
  column: number,
  message: string,
  extra?: Partial<Pick<DslDiagnostic, 'endColumn' | 'tooth' | 'field' | 'extensionId' | 'expected' | 'actual' | 'fixSuggestion'>>,
): void {
  ctx.diagnostics.push({
    code,
    severity,
    line,
    column,
    message,
    ...extra,
  });
}

function emitLegacyAlias(
  ctx: ParserCtx,
  rawName: string,
  replacement: PerioMetricField,
  line: number,
  column: number,
  endColumn?: number,
): void {
  emit(
    ctx,
    'LEGACY_ALIAS_REJECTED',
    'error',
    line,
    column,
    `旧指标名 "${rawName}" 已在 PerioDSL 2.0 移除，请改用规范名 "${replacement}"`,
    {
      endColumn,
      field: replacement,
      expected: replacement,
      actual: rawName,
      fixSuggestion: `将 "${rawName}" 替换为 "${replacement}"`,
    },
  );
}

function parseFieldName(
  ctx: ParserCtx,
  raw: string,
  line: number,
  column: number,
  allowType: boolean,
): PerioDslField | null {
  const upper = raw.trim().toUpperCase();
  const legacy = getLegacyReplacement(upper);
  if (legacy) {
    emitLegacyAlias(ctx, raw.trim(), legacy, line, column, column + raw.trim().length);
    return null;
  }
  if (upper === 'TYPE' && allowType) return 'TYPE';
  if (METRIC_FIELDS_SET.has(upper)) return upper as PerioMetricField;
  emit(ctx, 'UNKNOWN_FIELD', 'error', line, column, `未知指标名 "${raw.trim()}"`, {
    endColumn: column + raw.trim().length,
    expected: allowType ? 'pd | gm | bop | sup | pi | mob | furc | ktw | type' : 'pd | gm | bop | sup | pi | mob | furc | ktw',
    actual: raw.trim(),
    fixSuggestion: '使用规范小写指标名：pd、gm、bop、sup、pi、mob、furc、ktw',
  });
  return null;
}

function parseToothAtomList(
  rawSpec: string,
  line: number,
  column: number,
  preserveOrder: boolean,
  onDiag: (diag: DslDiagnostic) => void,
): { entries: SeqToothEntry[]; hasDescendingRange: boolean; hadError: boolean } {
  const entries: SeqToothEntry[] = [];
  const seen = new Set<number>();
  let hasDescendingRange = false;
  let hadError = false;

  const pushTooth = (fdi: number, descending: boolean) => {
    if (preserveOrder) {
      entries.push({ fdi, descending });
    } else if (!seen.has(fdi)) {
      seen.add(fdi);
      entries.push({ fdi, descending });
    }
  };

  const parts = rawSpec.split(',');
  let offset = 0;
  for (const rawPart of parts) {
    const part = rawPart.trim();
    const partCol = column + offset + (rawPart.length - rawPart.trimStart().length);
    offset += rawPart.length + 1;
    if (!part) continue;

    const upper = part.toUpperCase();
    if (hasOwn(TOOTH_GROUPS, upper)) {
      for (const fdi of TOOTH_GROUPS[upper]) pushTooth(fdi, false);
      continue;
    }

    const dashIdx = part.indexOf('-');
    if (dashIdx > 0) {
      const leftStr = part.slice(0, dashIdx).trim();
      const rightStr = part.slice(dashIdx + 1).trim();
      if (!UINT_RE.test(leftStr) || !UINT_RE.test(rightStr)) {
        hadError = true;
        onDiag({
          code: 'INVALID_TOOTH',
          severity: 'error',
          line,
          column: partCol,
          endColumn: partCol + part.length,
          expected: 'FDI 牙位区间（如 11-16 或 18-11）',
          actual: part,
          message: `无效牙位区间 "${part}"`,
          fixSuggestion: '同象限区间格式为 11-16 或 18-11',
        });
        continue;
      }
      const start = Number(leftStr);
      const end = Number(rightStr);
      if (!VALID_FDI_SET.has(start) || !VALID_FDI_SET.has(end)) {
        hadError = true;
        onDiag({
          code: 'INVALID_TOOTH',
          severity: 'error',
          line,
          column: partCol,
          endColumn: partCol + part.length,
          expected: '合法 FDI 恒牙编号（11-18, 21-28, 31-38, 41-48）',
          actual: part,
          message: `牙位区间 "${part}" 含非法 FDI 编号`,
          fixSuggestion: '请使用合法恒牙 FDI 编号（11-18、21-28、31-38、41-48）',
        });
        continue;
      }
      if (Math.floor(start / 10) !== Math.floor(end / 10)) {
        hadError = true;
        onDiag({
          code: 'CROSS_QUADRANT_RANGE',
          severity: 'error',
          line,
          column: partCol,
          endColumn: partCol + part.length,
          expected: '同象限牙位区间',
          actual: part,
          message: `禁止跨象限牙位区间 "${part}"`,
          fixSuggestion: '请按象限拆分为逗号分隔的两段（如 11-14,21-24）',
        });
        continue;
      }
      const step = start <= end ? 1 : -1;
      const descending = step === -1;
      if (descending) hasDescendingRange = true;
      for (let fdi = start; step > 0 ? fdi <= end : fdi >= end; fdi += step) {
        if (VALID_FDI_SET.has(fdi)) pushTooth(fdi, descending);
      }
      continue;
    }

    if (UINT_RE.test(part)) {
      const fdi = Number(part);
      if (!VALID_FDI_SET.has(fdi)) {
        hadError = true;
        onDiag({
          code: 'INVALID_TOOTH',
          severity: 'error',
          line,
          column: partCol,
          endColumn: partCol + part.length,
          tooth: fdi,
          expected: '合法 FDI 恒牙编号（11-18, 21-28, 31-38, 41-48）',
          actual: part,
          message: `非法牙位编号 "${part}"`,
          fixSuggestion: '请使用合法恒牙 FDI 编号（11-18、21-28、31-38、41-48）',
        });
        continue;
      }
      // Detect descending consecutive single-tooth pair within same quadrant (e.g. `18,17`).
      if (preserveOrder && entries.length > 0) {
        const prev = entries[entries.length - 1];
        if (Math.floor(prev.fdi / 10) === Math.floor(fdi / 10) && prev.fdi > fdi) {
          hasDescendingRange = true;
          prev.descending = true;
          pushTooth(fdi, true);
          continue;
        }
      }
      pushTooth(fdi, false);
      continue;
    }

    hadError = true;
    onDiag({
      code: 'INVALID_TOOTH',
      severity: 'error',
      line,
      column: partCol,
      endColumn: partCol + part.length,
      expected: 'FDI 牙位、区间或牙位组（如 all, upper, q1, molars）',
      actual: part,
      message: `无法识别的牙位表达式 "${part}"`,
      fixSuggestion: '使用 FDI 牙位（16）、区间（11-16）或语义组（all/upper/lower/molars/anterior/wisdom）',
    });
  }

  return { entries, hasDescendingRange, hadError };
}

function parseToothExprInternal(
  rawExpr: string,
  line: number,
  column: number,
  onDiag: (diag: DslDiagnostic) => void,
): { teeth: number[]; hadError: boolean } {
  const parts = rawExpr.split('!');
  const includeRaw = parts[0]?.trim() ?? '';
  if (!includeRaw) {
    onDiag({
      code: 'INVALID_TOOTH',
      severity: 'error',
      line,
      column,
      expected: '牙位表达式',
      actual: rawExpr,
      message: `缺少牙位主体："${rawExpr}"`,
      fixSuggestion: '示例：16、11-16 或 all!wisdom',
    });
    return { teeth: [], hadError: true };
  }

  const inc = parseToothAtomList(includeRaw, line, column, false, onDiag);
  let result = inc.entries.map((e) => e.fdi);
  let hadError = inc.hadError;

  let exclOffset = (parts[0]?.length ?? 0) + 1;
  for (let i = 1; i < parts.length; i += 1) {
    const exclRaw = parts[i].trim();
    const exclCol = column + exclOffset + (parts[i].length - parts[i].trimStart().length);
    exclOffset += parts[i].length + 1;
    if (!exclRaw) continue;
    const exc = parseToothAtomList(exclRaw, line, exclCol, false, onDiag);
    hadError = hadError || exc.hadError;
    const excSet = new Set(exc.entries.map((e) => e.fdi));
    result = result.filter((fdi) => !excSet.has(fdi));
  }

  if (result.length === 0 && !hadError) {
    onDiag({
      code: 'EMPTY_TOOTH_SET',
      severity: 'warning',
      line,
      column,
      expected: '非空牙位集合',
      actual: rawExpr,
      message: `牙位表达式 "${rawExpr}" 排除后为空`,
      fixSuggestion: '请检查 ! 排除条件',
    });
  }

  return { teeth: result, hadError };
}

/** Public helper for parsing a tooth expression (with optional warning collector). */
export function parseToothSpec(spec: string, warnings?: string[]): number[] {
  const { teeth } = parseToothExprInternal(spec.trim(), 1, 1, (d) => {
    if (warnings && (d.severity === 'error' || d.severity === 'warning')) {
      warnings.push(d.message);
    }
  });
  return teeth;
}

/** Public helper for parsing a field scope list (`all` or comma-separated canonical fields). */
export function parseFieldScopeSpec(spec: string, warnings?: string[]): PerioDslField[] {
  const trimmed = spec.trim();
  if (!trimmed) return [];
  if (trimmed.toUpperCase() === 'ALL') return [...ALL_PERIO_DSL_FIELDS];
  const out: PerioDslField[] = [];
  const ctx: ParserCtx = {
    mode: 'strict',
    allowDecimalRounding: false,
    extensions: [],
    diagnostics: [],
  };
  for (const part of trimmed.split(',')) {
    const p = part.trim();
    if (!p) continue;
    const f = parseFieldName(ctx, p, 1, 1, true);
    if (f && !out.includes(f)) out.push(f);
  }
  if (warnings) {
    for (const d of ctx.diagnostics) warnings.push(d.message);
  }
  return out;
}

function parseValidatedInt(
  ctx: ParserCtx,
  rawToken: string,
  field: PerioMetricField,
  line: number,
  column: number,
  tooth?: number,
): number | null {
  let token = rawToken.trim();
  if (CM_UNIT_RE.test(token)) {
    emit(
      ctx,
      'CM_SCALE_BLOCKED',
      'error',
      line,
      column,
      `${field} 检测到厘米单位 "${token}"，已拦截`,
      {
        endColumn: column + token.length,
        tooth,
        field,
        expected: '毫米整数（无单位）',
        actual: token,
        fixSuggestion: '牙周检查单位为毫米（mm），请去掉 cm 并确认数值',
      },
    );
    return null;
  }

  if (/mm$/i.test(token)) {
    if (ctx.mode === 'strict') {
      emit(
        ctx,
        'INVALID_VALUE',
        'error',
        line,
        column,
        `${field} 数值不应包含单位后缀 "${token}"`,
        {
          endColumn: column + token.length,
          tooth,
          field,
          expected: '纯整数（不带 mm）',
          actual: token,
          fixSuggestion: `去掉 mm 后缀，改写为 "${token.replace(/mm$/i, '')}"`,
        },
      );
      return null;
    }
    const stripped = token.slice(0, -2).trim();
    emit(ctx, 'INVALID_VALUE', 'info', line, column, `已自动去除单位后缀 "${token}" -> "${stripped}"`, {
      tooth,
      field,
      actual: token,
      expected: stripped,
    });
    token = stripped;
  }

  if (!SIGNED_NUM_RE.test(token)) {
    emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 无效数值 "${rawToken.trim()}"`, {
      endColumn: column + rawToken.trim().length,
      tooth,
      field,
      expected: (() => {
        const b = getBounds(field);
        return `整数 ${b.min}..${b.max} 或 _`;
      })(),
      actual: rawToken.trim(),
      fixSuggestion: '请输入合法整数或 _（未录）',
    });
    return null;
  }

  const isDecimal = token.includes('.');
  const rawNum = Number(token);
  if (!Number.isFinite(rawNum)) {
    emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 数值非法 "${token}"`, {
      tooth,
      field,
      actual: token,
    });
    return null;
  }

  let val = rawNum;
  if (isDecimal) {
    if (ctx.mode === 'lenient' && ctx.allowDecimalRounding) {
      val = Math.round(rawNum);
      if (val === 0) val = 0;
      emit(ctx, 'DECIMAL_ROUNDED', 'warning', line, column, `小数 "${token}" 已四舍五入为 ${val}`, {
        tooth,
        field,
        expected: '整数',
        actual: token,
        fixSuggestion: `直接写整数 ${val}`,
      });
    } else {
      emit(ctx, 'NON_INTEGER_VALUE', 'error', line, column, `${field} 不接受小数 "${token}"`, {
        endColumn: column + token.length,
        tooth,
        field,
        expected: '整数（不接受小数）',
        actual: token,
        fixSuggestion: `请改为整数（例如 ${Math.round(rawNum) === 0 ? 0 : Math.round(rawNum)}）`,
      });
      return null;
    }
  }

  if (val === 0) val = 0;
  const { min, max, label } = getBounds(field);
  if (!isIntInRange(val, min, max)) {
    emit(
      ctx,
      'VALUE_OUT_OF_RANGE',
      'error',
      line,
      column,
      `${label} 数值 "${token}" 超出允许范围（${min}..${max}）`,
      {
        endColumn: column + token.length,
        tooth,
        field,
        expected: `${min}..${max} 整数或 _`,
        actual: token,
        fixSuggestion: `使用 ${min}..${max} 之间的整数；若为多位点请用逗号分隔或 3 字符紧凑串`,
      },
    );
    return null;
  }

  return field === 'GM' ? normalizeGmValue(val) : val;
}

/**
 * Non-short-circuiting value hook dispatcher.
 * Queries every mounted extension advertising the required capability so
 * conflicting extensions are always detected as `EXTENSION_CONFLICT`.
 */
function tryExtensionValue(
  ctx: ParserCtx,
  raw: string,
  field: PerioMetricField,
  purpose: 'explicit' | 'default',
  line: number,
  column: number,
  tooth?: number,
): { handled: boolean; value: DslExtValueNode | null } {
  const requiredCap = purpose === 'default' ? 'default_expr' : 'value_expr';
  const matches: Array<{ extId: string; value: DslExtValueNode | null }> = [];

  for (const ext of ctx.extensions) {
    if (!ext.parseValue || !ext.manifest.capabilities.includes(requiredCap)) continue;
    try {
      const res = ext.parseValue({
        raw,
        field,
        purpose,
        line,
        column,
        tooth,
        emitDiagnostic: (d) =>
          ctx.diagnostics.push({
            ...d,
            column: d.column ?? column,
            extensionId: d.extensionId ?? ext.manifest.id,
          }),
      });
      if (res?.handled) {
        const normalizedValue: DslExtValueNode | null = res.value
          ? { ...res.value, kind: 'ext_value', extensionId: ext.manifest.id, field }
          : null;
        matches.push({ extId: ext.manifest.id, value: normalizedValue });
      }
    } catch (err) {
      emit(
        ctx,
        'EXTENSION_EXECUTION_ERROR',
        'error',
        line,
        column,
        `扩展 "${ext.manifest.id}" 解析值表达式异常：${err instanceof Error ? err.message : String(err)}`,
        { tooth, field, extensionId: ext.manifest.id, actual: raw },
      );
      return { handled: true, value: null };
    }
  }

  if (matches.length >= 2) {
    const ids = matches.map((m) => m.extId).join('、');
    emit(
      ctx,
      'EXTENSION_CONFLICT',
      'error',
      line,
      column,
      `多个已启用扩展同时认领表达式 "${raw}"：${ids}，已原子阻断`,
      {
        endColumn: column + raw.length,
        tooth,
        field,
        actual: raw,
        fixSuggestion: '请停用其中冲突的扩展，或改用显式标准写法',
      },
    );
    return { handled: true, value: null };
  }
  if (matches.length === 1) {
    return { handled: true, value: matches[0].value };
  }
  return { handled: false, value: null };
}

/** Non-short-circuiting delta hook dispatcher with conflict detection. */
function tryExtensionDelta(
  ctx: ParserCtx,
  raw: string,
  sign: 1 | -1,
  field: 'PD' | 'GM' | 'KTW',
  line: number,
  column: number,
  tooth?: number,
): { handled: boolean; value: DslExtDeltaNode | null } {
  const matches: Array<{ extId: string; value: DslExtDeltaNode | null }> = [];

  for (const ext of ctx.extensions) {
    if (!ext.parseDelta || !ext.manifest.capabilities.includes('delta_expr')) continue;
    try {
      const res = ext.parseDelta({
        raw,
        sign,
        field,
        line,
        column,
        tooth,
        emitDiagnostic: (d) =>
          ctx.diagnostics.push({
            ...d,
            column: d.column ?? column,
            extensionId: d.extensionId ?? ext.manifest.id,
          }),
      });
      if (res?.handled) {
        const normalizedValue: DslExtDeltaNode | null = res.value
          ? { ...res.value, kind: 'ext_delta', extensionId: ext.manifest.id, field, sign }
          : null;
        matches.push({ extId: ext.manifest.id, value: normalizedValue });
      }
    } catch (err) {
      emit(
        ctx,
        'EXTENSION_EXECUTION_ERROR',
        'error',
        line,
        column,
        `扩展 "${ext.manifest.id}" 解析相对增减表达式异常：${err instanceof Error ? err.message : String(err)}`,
        { tooth, field, extensionId: ext.manifest.id, actual: raw },
      );
      return { handled: true, value: null };
    }
  }

  if (matches.length >= 2) {
    const ids = matches.map((m) => m.extId).join('、');
    emit(
      ctx,
      'EXTENSION_CONFLICT',
      'error',
      line,
      column,
      `多个已启用扩展同时认领相对增减表达式 "${raw}"：${ids}，已原子阻断`,
      {
        endColumn: column + raw.length,
        tooth,
        field,
        actual: raw,
        fixSuggestion: '请停用其中冲突的扩展，或改用确定性整数增减',
      },
    );
    return { handled: true, value: null };
  }
  if (matches.length === 1) {
    return { handled: true, value: matches[0].value };
  }
  return { handled: false, value: null };
}

function emitUnrecognizedExtHint(
  ctx: ParserCtx,
  raw: string,
  field: PerioMetricField,
  line: number,
  column: number,
  tooth?: number,
): void {
  const bounds = getBounds(field);
  const expected = field === 'BOP' || field === 'SUP' || field === 'PI'
    ? '+ | - | _ | 合法掩码'
    : `确定性整数（${bounds.min}..${bounds.max}）或 _`;
  emit(
    ctx,
    'INVALID_VALUE',
    'error',
    line,
    column,
    `第 ${line} 行第 ${column} 列${tooth != null ? `（${tooth} 牙 ${field}）` : `（${field}）`}：无法解析值表达式 "${raw}"，核心模式仅接受${expected}`,
    {
      endColumn: column + raw.length,
      tooth,
      field,
      expected,
      actual: raw,
      fixSuggestion: '请改写为确定性数值；若该写法属于某项可选 DSL 扩展语法，请先在应用内下载并启用对应扩展包',
    },
  );
}

function parseExtNamespaceStmt(
  ctx: ParserCtx,
  tokens: LexToken[],
  extId: string,
  verb: string,
): DslExtStatementNode | null {
  const head = tokens[0];
  const rawArgs = tokens.slice(1).map((t) => t.text).join(' ');
  const matches = ctx.extensions.filter(
    (item) => item.manifest.id === extId || item.manifest.alias === extId,
  );
  const ext = matches.length === 1 ? matches[0] : undefined;
  if (matches.length > 1) {
    emit(
      ctx,
      'EXTENSION_INCOMPATIBLE',
      'error',
      head.line,
      head.column,
      `扩展别名 "${extId}" 与多个已启用扩展冲突，请改用完整扩展 id`,
      { endColumn: head.endColumn, extensionId: extId, actual: head.text },
    );
    return null;
  }
  if (!ext) {
    emit(
      ctx,
      'EXTENSION_NOT_INSTALLED',
      'error',
      head.line,
      head.column,
      `第 ${head.line} 行第 ${head.column} 列：语句引用了未安装或未启用的 DSL 扩展 "${extId}"`,
      {
        endColumn: head.endColumn,
        extensionId: extId,
        actual: head.text,
        fixSuggestion: '请移除该扩展语句，或通过应用内「DSL 扩展管理」下载并启用对应扩展包（网页/服务端请联系管理员）',
      },
    );
    return null;
  }
  if (!ext.manifest.capabilities.includes('custom_statement') || !ext.parseStatement) {
    emit(
      ctx,
      'EXTENSION_INCOMPATIBLE',
      'error',
      head.line,
      head.column,
      `已启用的扩展 "${extId}" 不支持自定义命名空间语句 "${head.text}"`,
      {
        endColumn: head.endColumn,
        extensionId: extId,
        actual: head.text,
      },
    );
    return null;
  }
  try {
    const res = ext.parseStatement({
      verb,
      rawArgs,
      line: head.line,
      column: head.column,
      emitDiagnostic: (d) =>
        ctx.diagnostics.push({
          ...d,
          extensionId: d.extensionId ?? ext.manifest.id,
        }),
    });
    if (!res?.handled) {
      emit(
        ctx,
        'SYNTAX_ERROR',
        'error',
        head.line,
        head.column,
        `扩展 "${extId}" 无法识别语句 "${head.text}"`,
        {
          endColumn: head.endColumn,
          extensionId: extId,
          actual: head.text,
        },
      );
      return null;
    }
    if (res.payload === null) return null;
    return {
      kind: 'ext_statement',
      extensionId: ext.manifest.id,
      verb,
      rawArgs,
      payload: res.payload,
      line: head.line,
      column: head.column,
      endColumn: tokens[tokens.length - 1].endColumn,
    };
  } catch (err) {
    emit(
      ctx,
      'EXTENSION_EXECUTION_ERROR',
      'error',
      head.line,
      head.column,
      `扩展 "${extId}" 解析语句异常：${err instanceof Error ? err.message : String(err)}`,
      { extensionId: extId, actual: head.text },
    );
    return null;
  }
}

function parseDepthTriple(
  ctx: ParserCtx,
  raw: string,
  field: 'PD' | 'GM',
  line: number,
  column: number,
  allowBlank: boolean,
  tooth?: number,
): DepthTripleValue | null {
  const s = raw.trim();
  if (s.includes(',')) {
    const parts = s.split(',');
    if (parts.length !== 3) {
      emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 逗号位点组须恰好包含 3 个值："${s}"`, {
        endColumn: column + s.length,
        tooth,
        field,
        expected: 'v1,v2,v3（3 个位点）',
        actual: s,
        fixSuggestion: '颊/舌侧每侧恰好 3 个位点 [M,C,D]，如 5,3,6 或 -2,-1,-2',
      });
      return null;
    }
    const vals: DepthTripleValue = [null, null, null];
    let ok = true;
    let offset = 0;
    for (let i = 0; i < 3; i += 1) {
      const part = parts[i].trim();
      const partCol = column + offset + (parts[i].length - parts[i].trimStart().length);
      offset += parts[i].length + 1;
      if (part === '_') {
        if (!allowBlank) {
          emit(ctx, 'INVALID_VALUE', 'error', line, partCol, `${field} 默认值/预设中不允许使用 "_"`, {
            tooth,
            field,
            expected: '确定性整数',
            actual: '_',
            fixSuggestion: '请填写具体整数',
          });
          ok = false;
        } else {
          vals[i] = null;
        }
      } else {
        const v = parseValidatedInt(ctx, part, field, line, partCol, tooth);
        if (v == null) ok = false;
        else vals[i] = v;
      }
    }
    return ok ? vals : null;
  }

  if (COMPACT_TRIPLE_RE.test(s)) {
    const vals: DepthTripleValue = [null, null, null];
    let ok = true;
    for (let i = 0; i < 3; i += 1) {
      const ch = s[i];
      if (ch === '_') {
        if (!allowBlank) {
          emit(ctx, 'INVALID_VALUE', 'error', line, column + i, `${field} 默认值/预设中不允许使用 "_"`, {
            tooth,
            field,
            expected: '0..9 数字',
            actual: '_',
            fixSuggestion: '请填写具体数字',
          });
          ok = false;
        } else {
          vals[i] = null;
        }
      } else {
        const v = parseValidatedInt(ctx, ch, field, line, column + i, tooth);
        if (v == null) ok = false;
        else vals[i] = v;
      }
    }
    return ok ? vals : null;
  }

  return null;
}

function parseDepthRuleValue(
  ctx: ParserCtx,
  rawRhs: string,
  op: '=' | '+=' | '-=',
  field: 'PD' | 'GM',
  siteSel: string | null,
  line: number,
  column: number,
  tooth?: number,
): DepthRuleValue | null {
  const rhs = rawRhs.trim();
  if (!rhs) {
    emit(ctx, 'SYNTAX_ERROR', 'error', line, column, `${field} 缺少赋值右侧内容`, {
      tooth,
      field,
      expected: '整数 | 三元组 | 六元组 | _',
      actual: '',
    });
    return null;
  }

  if (CM_UNIT_RE.test(rhs)) {
    emit(ctx, 'CM_SCALE_BLOCKED', 'error', line, column, `${field} 检测到厘米单位 "${rhs}"，已拦截`, {
      endColumn: column + rhs.length,
      tooth,
      field,
      expected: '毫米整数（无单位）',
      actual: rhs,
      fixSuggestion: '牙周检查单位为毫米（mm），请去掉 cm',
    });
    return null;
  }

  if (op === '+=' || op === '-=') {
    const sign: 1 | -1 = op === '+=' ? 1 : -1;
    const stripped = ctx.mode === 'lenient' ? rhs.replace(/mm$/i, '').trim() : rhs;
    if (UINT_RE.test(stripped)) {
      const amount = parseValidatedInt(ctx, rhs, field, line, column, tooth);
      if (amount == null) return null;
      return { kind: 'delta', sign, amount };
    }
    const ext = tryExtensionDelta(ctx, rhs, sign, field, line, column, tooth);
    if (ext.handled) return ext.value;
    if (SIGNED_NUM_RE.test(stripped)) {
      const vCheck = parseValidatedInt(ctx, rhs, field, line, column, tooth);
      if (vCheck != null && vCheck < 0) {
        emit(ctx, 'INVALID_VALUE', 'error', line, column, `相对增减量不能为负数 "${rhs}"`, {
          tooth,
          field,
          expected: '非负整数',
          actual: rhs,
          fixSuggestion: '方向由 += 或 -= 决定，请使用正整数',
        });
      }
      return null;
    }
    emitUnrecognizedExtHint(ctx, rhs, field, line, column, tooth);
    return null;
  }

  if (rhs === '_') {
    return { kind: 'clear' };
  }

  // Six-site value: <triple|_>/<triple|_>
  const slashIdx = rhs.indexOf('/');
  if (slashIdx >= 0) {
    if (rhs.indexOf('/', slashIdx + 1) >= 0) {
      emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 六位点语法只能包含一个 "/"`, {
        endColumn: column + rhs.length,
        tooth,
        field,
        expected: '<颊3>/<舌3>',
        actual: rhs,
        fixSuggestion: '示例：pd=536/435 或 pd=3_4/_',
      });
      return null;
    }
    if (siteSel && siteSel !== 'ALL') {
      emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field}.${siteSel.toLowerCase()} 不能使用双侧 "/" 值`, {
        endColumn: column + rhs.length,
        tooth,
        field,
        expected: '单值或对应侧三元组',
        actual: rhs,
        fixSuggestion: `改用 ${field.toLowerCase()}=${rhs} 或只填写当前位点值`,
      });
      return null;
    }
    const bRaw = rhs.slice(0, slashIdx).trim();
    const lRaw = rhs.slice(slashIdx + 1).trim();
    const buccal: DepthTripleValue | null =
      bRaw === '_' ? [null, null, null] : parseDepthTriple(ctx, bRaw, field, line, column, true, tooth);
    const lingual: DepthTripleValue | null =
      lRaw === '_' ? [null, null, null] : parseDepthTriple(ctx, lRaw, field, line, column + slashIdx + 1, true, tooth);
    if (!buccal || !lingual) {
      if (bRaw !== '_' && !bRaw.includes(',') && !COMPACT_TRIPLE_RE.test(bRaw)) {
        emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 颊侧三元组无效 "${bRaw}"`, {
          tooth,
          field,
          expected: '3 字符紧凑串（如 536）或逗号三元组（如 10,4,6）或 _',
          actual: bRaw,
        });
      }
      if (lRaw !== '_' && !lRaw.includes(',') && !COMPACT_TRIPLE_RE.test(lRaw)) {
        emit(ctx, 'INVALID_VALUE', 'error', line, column + slashIdx + 1, `${field} 舌侧三元组无效 "${lRaw}"`, {
          tooth,
          field,
          expected: '3 字符紧凑串（如 435）或逗号三元组（如 -2,-1,-2）或 _',
          actual: lRaw,
        });
      }
      return null;
    }
    return { kind: 'six', buccal, lingual };
  }

  // Triple: compact_3 or csv_3
  if (rhs.includes(',') || COMPACT_TRIPLE_RE.test(rhs)) {
    if (siteSel && SINGLE_SITE_6.has(siteSel)) {
      emit(ctx, 'INVALID_VALUE', 'error', line, column, `单位点 ${field}.${siteSel.toLowerCase()} 不接受三元组 "${rhs}"`, {
        endColumn: column + rhs.length,
        tooth,
        field,
        expected: '单个整数或 _',
        actual: rhs,
        fixSuggestion: `改用 ${field.toLowerCase()}.b=${rhs} 或填写单个整数`,
      });
      return null;
    }
    const triple = parseDepthTriple(ctx, rhs, field, line, column, true, tooth);
    if (!triple) return null;
    return { kind: 'triple', values: triple };
  }

  // Standard single integer (or decimal in lenient mode)
  const maybePlainNum = ctx.mode === 'lenient' ? rhs.replace(/mm$/i, '').trim() : rhs;
  if (SIGNED_NUM_RE.test(maybePlainNum) || (ctx.mode === 'strict' && /mm$/i.test(rhs))) {
    const scalar = parseValidatedInt(ctx, rhs, field, line, column, tooth);
    if (scalar == null) return null;
    return { kind: 'exact', value: scalar };
  }

  // Fallback to mounted extension value hooks (zero core extension knowledge)
  const ext = tryExtensionValue(ctx, rhs, field, 'explicit', line, column, tooth);
  if (ext.handled) return ext.value;

  emitUnrecognizedExtHint(ctx, rhs, field, line, column, tooth);
  return null;
}

function parseDefaultDepthValue(
  ctx: ParserCtx,
  rawRhs: string,
  field: 'PD' | 'GM',
  line: number,
  column: number,
): DslDefaultDepthValue | null {
  const rhs = rawRhs.trim();
  if (rhs === '_') {
    emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 默认值/预设不允许为 "_"`, {
      field,
      expected: '确定性整数或三元组',
      actual: '_',
      fixSuggestion: '请填写具体整数值',
    });
    return null;
  }
  if (rhs.includes('/')) {
    const parts = rhs.split('/');
    if (parts.length !== 2) {
      emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 双侧默认格式无效 "${rhs}"`, {
        field,
        expected: '<颊3>/<舌3>',
        actual: rhs,
      });
      return null;
    }
    const b = parseDepthTriple(ctx, parts[0], field, line, column, false);
    const l = parseDepthTriple(ctx, parts[1], field, line, column + parts[0].length + 1, false);
    if (!b || !l) return null;
    return {
      kind: 'six',
      buccal: b as [number, number, number],
      lingual: l as [number, number, number],
    };
  }
  if (rhs.includes(',') || COMPACT_TRIPLE_RE.test(rhs)) {
    const triple = parseDepthTriple(ctx, rhs, field, line, column, false);
    if (!triple) return null;
    return { kind: 'triple', values: triple as [number, number, number] };
  }
  const maybePlainNum = ctx.mode === 'lenient' ? rhs.replace(/mm$/i, '').trim() : rhs;
  if (SIGNED_NUM_RE.test(maybePlainNum) || (ctx.mode === 'strict' && /mm$/i.test(rhs))) {
    const scalar = parseValidatedInt(ctx, rhs, field, line, column);
    if (scalar == null) return null;
    return { kind: 'exact', value: scalar };
  }
  const ext = tryExtensionValue(ctx, rhs, field, 'default', line, column);
  if (ext.handled) return ext.value;
  emitUnrecognizedExtHint(ctx, rhs, field, line, column);
  return null;
}

function parseBool3Mask(raw: string): [boolean, boolean, boolean] | null {
  if (raw === '+') return [true, true, true];
  if (raw === '-') return [false, false, false];
  if (BOOL3_MASK_RE.test(raw)) {
    return [raw[0] === '+', raw[1] === '+', raw[2] === '+'];
  }
  return null;
}

function parseBoolSideValue(
  ctx: ParserCtx,
  rawRhs: string,
  field: 'BOP' | 'SUP',
  sideSel: 'all' | 'b' | 'l' | 'sites',
  line: number,
  column: number,
): BoolSideAssignValue | null {
  const rhs = rawRhs.trim();
  if (sideSel === 'all') {
    if (rhs === '_') return { kind: 'clear' };
    if (rhs === '+') return { kind: 'all', value: true };
    if (rhs === '-') return { kind: 'all', value: false };
    const slashIdx = rhs.indexOf('/');
    if (slashIdx >= 0 && rhs.indexOf('/', slashIdx + 1) < 0) {
      const bStr = rhs.slice(0, slashIdx).trim();
      const lStr = rhs.slice(slashIdx + 1).trim();
      const b = bStr === '_' ? null : parseBool3Mask(bStr);
      const l = lStr === '_' ? null : parseBool3Mask(lStr);
      if ((bStr !== '_' && !b) || (lStr !== '_' && !l)) {
        emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 双侧掩码格式无效 "${rhs}"`, {
          endColumn: column + rhs.length,
          field,
          expected: '<颊掩码>/<舌掩码>（每侧为 +, -, _ 或 3 字符 +/-）',
          actual: rhs,
          fixSuggestion: `示例：${field.toLowerCase()}=+-+/- 或 ${field.toLowerCase()}=+-+/_`,
        });
        return null;
      }
      return { kind: 'pair', buccal: b, lingual: l };
    }
    emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 整牙赋值无效 "${rhs}"`, {
      endColumn: column + rhs.length,
      field,
      expected: '+ | - | _ | <颊3>/<舌3>',
      actual: rhs,
      fixSuggestion: `双侧请用 "/" 分隔（如 ${field.toLowerCase()}=+-+/-）；单侧请用 ${field.toLowerCase()}.b=+-+`,
    });
    return null;
  }

  if (sideSel === 'b' || sideSel === 'l') {
    if (rhs === '_') return { kind: 'clear' };
    const mask = parseBool3Mask(rhs);
    if (!mask) {
      emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field}.${sideSel} 掩码无效 "${rhs}"`, {
        endColumn: column + rhs.length,
        field,
        expected: '+ | - | _ | 3 字符 +/-（如 +-+）',
        actual: rhs,
        fixSuggestion: `示例：${field.toLowerCase()}.${sideSel}=+-+ 或 ${field.toLowerCase()}.${sideSel}=_`,
      });
      return null;
    }
    return { kind: 'triple', values: mask };
  }

  // Single site / site group: only + or - allowed; _ is side-level only.
  if (rhs === '_') {
    emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 单点不支持置空 "_"，未查态为单侧级`, {
      endColumn: column + 1,
      field,
      expected: '+ | -',
      actual: '_',
      fixSuggestion: `若需将整侧退回未查态，请使用 ${field.toLowerCase()}.b=_ 或 ${field.toLowerCase()}.l=_`,
    });
    return null;
  }
  if (rhs === '+') return { kind: 'all', value: true };
  if (rhs === '-') return { kind: 'all', value: false };
  emit(ctx, 'INVALID_VALUE', 'error', line, column, `${field} 单位点赋值无效 "${rhs}"`, {
    endColumn: column + rhs.length,
    field,
    expected: '+ | -',
    actual: rhs,
    fixSuggestion: `示例：${field.toLowerCase()}.db=+`,
  });
  return null;
}

function parsePiValue(
  ctx: ParserCtx,
  rawRhs: string,
  hasSiteSel: boolean,
  line: number,
  column: number,
): PiAssignValue | null {
  const rhs = rawRhs.trim();
  if (rhs === '_') return { kind: 'clear' };
  if (rhs === '+') return { kind: 'all', value: true };
  if (rhs === '-') return { kind: 'all', value: false };
  if (!hasSiteSel && PI4_MASK_RE.test(rhs)) {
    const quad = [...rhs].map((ch) => (ch === '+' ? true : ch === '-' ? false : null)) as [
      boolean | null,
      boolean | null,
      boolean | null,
      boolean | null,
    ];
    return { kind: 'quad', values: quad };
  }
  emit(ctx, 'INVALID_VALUE', 'error', line, column, `PI 赋值无效 "${rhs}"`, {
    endColumn: column + rhs.length,
    field: 'PI',
    expected: hasSiteSel ? '+ | - | _' : '+ | - | _ | 4 字符 [+-_] 掩码（[M,B,D,L]）',
    actual: rhs,
    fixSuggestion: hasSiteSel ? '示例：pi.m=+' : '示例：pi=+-_-（4 位点 [M,B,D,L]）',
  });
  return null;
}

function parseFurcValue(
  ctx: ParserCtx,
  rawRhs: string,
  target: FurcTarget | null,
  line: number,
  column: number,
): FurcAssignValue | null {
  const rhs = rawRhs.trim();
  if (rhs === '_') return { kind: 'clear' };

  const slashIdx = rhs.indexOf('/');
  if (slashIdx >= 0) {
    if (target && target !== 'all') {
      emit(ctx, 'INVALID_VALUE', 'error', line, column, `furc.${target} 不接受双侧 "/" 值 "${rhs}"`, {
        endColumn: column + rhs.length,
        field: 'FURC',
        expected: '0..4 或 _',
        actual: rhs,
      });
      return null;
    }
    if (rhs.indexOf('/', slashIdx + 1) >= 0) {
      emit(ctx, 'INVALID_VALUE', 'error', line, column, `FURC 双侧语法只能包含一个 "/"："${rhs}"`, {
        endColumn: column + rhs.length,
        field: 'FURC',
        expected: 'b/l 或 b/ml,dl',
        actual: rhs,
      });
      return null;
    }
    const bRaw = rhs.slice(0, slashIdx).trim();
    const lRaw = rhs.slice(slashIdx + 1).trim();
    let bVal: number | null = null;
    if (bRaw !== '_') {
      const v = parseValidatedInt(ctx, bRaw, 'FURC', line, column);
      if (v == null) return null;
      bVal = v;
    }
    if (lRaw.includes(',')) {
      const lParts = lRaw.split(',');
      if (lParts.length !== 2) {
        emit(ctx, 'INVALID_VALUE', 'error', line, column + slashIdx + 1, `FURC 上颌舌侧双入口须恰好 2 个值："${lRaw}"`, {
          field: 'FURC',
          expected: 'ml,dl（0..4 或 _）',
          actual: lRaw,
        });
        return null;
      }
      const lPair: [number | null, number | null] = [null, null];
      let offset = slashIdx + 1;
      for (let i = 0; i < 2; i += 1) {
        const p = lParts[i].trim();
        if (p === '_') lPair[i] = null;
        else {
          const v = parseValidatedInt(ctx, p, 'FURC', line, column + offset);
          if (v == null) return null;
          lPair[i] = v;
        }
        offset += lParts[i].length + 1;
      }
      return { kind: 'pair', buccal: bVal, lingual: lPair };
    }
    let lVal: number | null = null;
    if (lRaw !== '_') {
      const v = parseValidatedInt(ctx, lRaw, 'FURC', line, column + slashIdx + 1);
      if (v == null) return null;
      lVal = v;
    }
    return { kind: 'pair', buccal: bVal, lingual: [lVal] };
  }

  const scalar = parseValidatedInt(ctx, rhs, 'FURC', line, column);
  if (scalar == null) return null;
  return { kind: 'scalar', value: scalar };
}

function parseMetaStmt(ctx: ParserCtx, tokens: LexToken[]): MetaStmtNode {
  const head = tokens[0];
  const patch: ChartMeta = {};
  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const eq = findEqualOperator(tok.text);
    if (!eq || eq.op !== '=') {
      emit(ctx, 'SYNTAX_ERROR', 'error', tok.line, tok.column, `@meta 参数须为 key=value 格式："${tok.text}"`, {
        endColumn: tok.endColumn,
        expected: 'date=... | bl=... | smoking=... | cigs=... | systemic=... | hba1c=... | items=...',
        actual: tok.text,
      });
      continue;
    }
    const key = tok.text.slice(0, eq.idx).trim().toLowerCase();
    const val = tok.text.slice(eq.idx + 1).trim();
    const valCol = tok.column + eq.idx + 1;

    if (
      key === '__proto__'
      || key === 'constructor'
      || key === 'prototype'
      || FORBIDDEN_META_PII_KEYS.has(key)
    ) {
      emit(ctx, 'PII_FIELD_FORBIDDEN', 'error', tok.line, tok.column, `@meta 禁止包含隐私/非法键 "${key}"`, {
        endColumn: tok.column + key.length,
        expected: '仅允许非隐私临床表元信息（date, bl, smoking, cigs, systemic, hba1c, items）',
        actual: key,
        fixSuggestion: `移除 @meta 中的 ${key}=...`,
      });
      continue;
    }
    if (UNPERSISTED_META_KEYS.has(key)) {
      emit(ctx, 'META_KEY_UNPERSISTED', 'info', tok.line, tok.column, `@meta 键 "${key}" 当前后端尚未持久化，已忽略`, {
        actual: key,
      });
      continue;
    }
    if (!ALLOWED_META_KEYS.has(key)) {
      emit(ctx, 'UNKNOWN_META_KEY', 'error', tok.line, tok.column, `@meta 未知键 "${key}"`, {
        endColumn: tok.column + key.length,
        expected: 'date | bl | smoking | cigs | systemic | hba1c | items',
        actual: key,
        fixSuggestion: '仅允许 @meta date=... bl=... smoking=... cigs=... systemic=... hba1c=... items=...',
      });
      continue;
    }

    switch (key) {
      case 'date':
        if (val === '_') {
          patch.date = null;
        } else if (!isValidIsoCalendarDate(val)) {
          emit(ctx, 'INVALID_META_VALUE', 'error', tok.line, valCol, `@meta date 日期格式无效 "${val}"`, {
            expected: 'YYYY-MM-DD',
            actual: val,
            fixSuggestion: '使用合法 ISO 日期，如 date=2026-12-30',
          });
        } else {
          patch.date = val;
        }
        break;
      case 'bl':
        if (val === '_') {
          patch.bl = null;
        } else {
          const num = Number(val);
          if (!Number.isFinite(num) || num < 0 || num > 100) {
            emit(ctx, 'INVALID_META_VALUE', 'error', tok.line, valCol, `@meta bl 骨吸收百分比超出 0..100："${val}"`, {
              expected: '0..100 数值或 _',
              actual: val,
            });
          } else {
            patch.bl = num;
          }
        }
        break;
      case 'smoking': {
        const lower = val.toLowerCase();
        if (lower === '_') patch.smoking = '';
        else if (lower === 'none' || lower === 'light' || lower === 'heavy') patch.smoking = lower;
        else {
          emit(ctx, 'INVALID_META_VALUE', 'error', tok.line, valCol, `@meta smoking 值无效 "${val}"`, {
            expected: 'none | light | heavy | _',
            actual: val,
          });
        }
        break;
      }
      case 'cigs': {
        if (val === '_') {
          patch.cigs = null;
        } else if (!/^\d+$/.test(val)) {
          emit(ctx, 'INVALID_META_VALUE', 'error', tok.line, valCol, `@meta cigs 每日吸烟支数须为 ${CIGS_LIMITS.min}..${CIGS_LIMITS.max} 整数："${val}"`, {
            expected: `${CIGS_LIMITS.min}..${CIGS_LIMITS.max} 整数或 _`,
            actual: val,
          });
        } else {
          const num = Number(val);
          if (!Number.isSafeInteger(num) || num < CIGS_LIMITS.min || num > CIGS_LIMITS.max) {
            emit(ctx, 'INVALID_META_VALUE', 'error', tok.line, valCol, `@meta cigs 每日吸烟支数超出 ${CIGS_LIMITS.min}..${CIGS_LIMITS.max}："${val}"`, {
              expected: `${CIGS_LIMITS.min}..${CIGS_LIMITS.max} 整数或 _`,
              actual: val,
            });
          } else {
            patch.cigs = num;
          }
        }
        break;
      }
      case 'systemic': {
        const lower = val.toLowerCase();
        if (lower === '_') patch.systemic = '';
        else if (lower === 'none' || lower === 'present') patch.systemic = lower;
        else {
          emit(ctx, 'INVALID_META_VALUE', 'error', tok.line, valCol, `@meta systemic 值无效 "${val}"`, {
            expected: 'none | present | _',
            actual: val,
          });
        }
        break;
      }
      case 'hba1c': {
        if (val === '_') {
          patch.hba1c = null;
        } else if (!/^\d+(?:\.\d{1,2})?$/.test(val)) {
          emit(ctx, 'INVALID_META_VALUE', 'error', tok.line, valCol, `@meta hba1c 须为 ${HBA1C_LIMITS.min}..${HBA1C_LIMITS.max} 数值（最多两位小数）："${val}"`, {
            expected: `${HBA1C_LIMITS.min}..${HBA1C_LIMITS.max} 数值或 _`,
            actual: val,
          });
        } else {
          const num = Number(val);
          if (!Number.isFinite(num) || num < HBA1C_LIMITS.min || num > HBA1C_LIMITS.max) {
            emit(ctx, 'INVALID_META_VALUE', 'error', tok.line, valCol, `@meta hba1c 超出 ${HBA1C_LIMITS.min}..${HBA1C_LIMITS.max}："${val}"`, {
              expected: `${HBA1C_LIMITS.min}..${HBA1C_LIMITS.max} 数值或 _`,
              actual: val,
            });
          } else {
            patch.hba1c = num;
          }
        }
        break;
      }
      case 'items': {
        if (val === '_') {
          patch.items = null;
          break;
        }
        const items: PerioItem[] = [];
        let ok = true;
        for (const rawItem of val.split(',')) {
          const itemTrim = rawItem.trim();
          const legacy = getLegacyReplacement(itemTrim);
          if (legacy) {
            emitLegacyAlias(ctx, itemTrim, legacy, tok.line, valCol);
            ok = false;
            continue;
          }
          const lower = itemTrim.toLowerCase();
          if (!VALID_PERIO_ITEM_SET.has(lower)) {
            emit(ctx, 'INVALID_META_VALUE', 'error', tok.line, valCol, `@meta items 含未知指标 "${itemTrim}"`, {
              expected: 'pd,gm,bop,pi,mob,furc,ktw,sup | _',
              actual: itemTrim,
            });
            ok = false;
            continue;
          }
          if (!items.includes(lower as PerioItem)) items.push(lower as PerioItem);
        }
        if (ok && items.length > 0) patch.items = items;
        break;
      }
    }
  }

  // Same-statement consistency checks between coarse and fine-grained keys.
  if (
    patch.cigs != null
    && patch.smoking != null
    && patch.smoking !== ''
    && smokingTierFromCigs(patch.cigs) !== patch.smoking
  ) {
    emit(
      ctx,
      'META_CONFLICT',
      'error',
      head.line,
      head.column,
      `@meta smoking=${patch.smoking} 与 cigs=${patch.cigs}（对应 ${smokingTierFromCigs(patch.cigs)}）矛盾`,
      {
        expected: `smoking=${smokingTierFromCigs(patch.cigs)}`,
        actual: `smoking=${patch.smoking} cigs=${patch.cigs}`,
        fixSuggestion: `移除冗余 smoking 或将其改为 smoking=${smokingTierFromCigs(patch.cigs)}`,
      },
    );
  }
  if (patch.hba1c != null && patch.systemic === 'none') {
    emit(
      ctx,
      'META_CONFLICT',
      'error',
      head.line,
      head.column,
      `@meta systemic=none 与 hba1c=${patch.hba1c} 矛盾`,
      {
        expected: 'systemic=present',
        actual: `systemic=none hba1c=${patch.hba1c}`,
        fixSuggestion: '将 systemic 改为 present 或清除 hba1c=_',
      },
    );
  }

  return {
    kind: 'meta',
    patch,
    line: head.line,
    column: head.column,
    endColumn: tokens[tokens.length - 1].endColumn,
  };
}

function parseScopeStmt(ctx: ParserCtx, tokens: LexToken[]): ScopeStmtNode {
  const head = tokens[0];
  let teeth: number[] | null = null;
  let fields: PerioDslField[] | null = null;
  let hasTeeth = false;
  let hasFields = false;

  for (let i = 1; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const eq = findEqualOperator(tok.text);
    if (!eq || eq.op !== '=') {
      emit(ctx, 'SYNTAX_ERROR', 'error', tok.line, tok.column, `@scope 参数须为 teeth=... 或 fields=...："${tok.text}"`, {
        endColumn: tok.endColumn,
        expected: 'teeth=<牙位表达式> | fields=<指标列表>',
        actual: tok.text,
      });
      continue;
    }
    const key = tok.text.slice(0, eq.idx).trim().toLowerCase();
    const val = tok.text.slice(eq.idx + 1).trim();
    const valCol = tok.column + eq.idx + 1;
    if (key === 'teeth') {
      hasTeeth = true;
      teeth = parseToothExprInternal(val, tok.line, valCol, (d) => ctx.diagnostics.push(d)).teeth;
    } else if (key === 'fields') {
      hasFields = true;
      if (val.toUpperCase() === 'ALL') {
        fields = [...ALL_PERIO_DSL_FIELDS];
      } else {
        const list: PerioDslField[] = [];
        for (const p of val.split(',')) {
          const t = p.trim();
          if (!t) continue;
          const f = parseFieldName(ctx, t, tok.line, valCol, true);
          if (f && !list.includes(f)) list.push(f);
        }
        fields = list;
      }
    } else {
      emit(ctx, 'SYNTAX_ERROR', 'error', tok.line, tok.column, `@scope 未知参数 "${key}"`, {
        expected: 'teeth | fields',
        actual: key,
      });
    }
  }

  return {
    kind: 'scope',
    teeth,
    fields,
    hasTeeth,
    hasFields,
    line: head.line,
    column: head.column,
    endColumn: tokens[tokens.length - 1].endColumn,
  };
}

function parseModeStmt(ctx: ParserCtx, tokens: LexToken[]): ModeStmtNode | null {
  const head = tokens[0];
  if (tokens.length !== 2) {
    emit(ctx, 'SYNTAX_ERROR', 'error', head.line, head.column, '@mode 语法错误，应为 "@mode keep" 或 "@mode ovr"', {
      expected: '@mode keep | @mode ovr',
      actual: tokens.map((t) => t.text).join(' '),
    });
    return null;
  }
  const m = tokens[1].text.toLowerCase();
  if (m !== 'keep' && m !== 'ovr') {
    emit(ctx, 'INVALID_VALUE', 'error', tokens[1].line, tokens[1].column, `未知写模式 "${tokens[1].text}"`, {
      expected: 'keep | ovr',
      actual: tokens[1].text,
      fixSuggestion: '使用 "@mode keep" 或 "@mode ovr"',
    });
    return null;
  }
  return {
    kind: 'mode',
    mode: m,
    line: head.line,
    column: head.column,
    endColumn: tokens[1].endColumn,
  };
}

function parseSkipStmt(ctx: ParserCtx, tokens: LexToken[]): SkipStmtNode | null {
  const head = tokens[0];
  if (tokens.length < 2) {
    emit(ctx, 'SYNTAX_ERROR', 'error', head.line, head.column, 'skip 缺少牙位表达式', {
      expected: 'skip <牙位表达式> [指标列表]',
      actual: head.text,
    });
    return null;
  }
  const teethRes = parseToothExprInternal(tokens[1].text, tokens[1].line, tokens[1].column, (d) =>
    ctx.diagnostics.push(d),
  );
  let fields: PerioDslField[] = [...ALL_PERIO_DSL_FIELDS];
  if (tokens.length >= 3) {
    const rawFields = tokens[2].text;
    if (rawFields.toUpperCase() !== 'ALL') {
      fields = [];
      let offset = 0;
      for (const part of rawFields.split(',')) {
        const p = part.trim();
        if (p) {
          const f = parseFieldName(ctx, p, tokens[2].line, tokens[2].column + offset, true);
          if (f && !fields.includes(f)) fields.push(f);
        }
        offset += part.length + 1;
      }
    }
  }
  if (teethRes.hadError && teethRes.teeth.length === 0) return null;
  return {
    kind: 'skip',
    teeth: teethRes.teeth,
    fields,
    line: head.line,
    column: head.column,
    endColumn: tokens[tokens.length - 1].endColumn,
  };
}

function parseDefaultKv(
  ctx: ParserCtx,
  tok: LexToken,
  forbidKtw: boolean,
): DefaultAssignment | null {
  const eq = findEqualOperator(tok.text);
  if (!eq || eq.op !== '=') {
    emit(ctx, 'SYNTAX_ERROR', 'error', tok.line, tok.column, `默认赋值须为 key=value 格式："${tok.text}"`, {
      endColumn: tok.endColumn,
      expected: 'pd=... | gm=... | bop=+|- | sup=+|- | pi=+|- | mob=0..3 | furc=0..4',
      actual: tok.text,
    });
    return null;
  }
  const lhs = tok.text.slice(0, eq.idx).trim();
  const rhs = tok.text.slice(eq.idx + 1).trim();
  const rhsCol = tok.column + eq.idx + 1;
  const dotIdx = lhs.indexOf('.');
  const rawMetric = dotIdx >= 0 ? lhs.slice(0, dotIdx) : lhs;
  const rawSide = dotIdx >= 0 ? lhs.slice(dotIdx + 1).toLowerCase() : '';

  const field = parseFieldName(ctx, rawMetric, tok.line, tok.column, false);
  if (!field) return null;

  if (field === 'KTW' && forbidKtw) {
    emit(ctx, 'INVALID_VALUE', 'error', tok.line, tok.column, 'preset normal 不包含 KTW 默认值', {
      field: 'KTW',
      expected: '不含 ktw 的 preset normal 覆写',
      actual: tok.text,
      fixSuggestion: `将 "${tok.text}" 移至独立的 "default ${tok.text}" 行`,
    });
    return null;
  }

  let side: 'both' | 'buccal' | 'lingual' = 'both';
  if (rawSide) {
    if (rawSide === 'b') side = 'buccal';
    else if (rawSide === 'l' || rawSide === 'p') side = 'lingual';
    else {
      emit(ctx, 'UNKNOWN_SITE', 'error', tok.line, tok.column + dotIdx + 1, `default/preset 侧别选择符无效 ".${rawSide}"`, {
        field,
        expected: 'b | l | p',
        actual: rawSide,
      });
      return null;
    }
  }

  if (field === 'PD' || field === 'GM') {
    const val = parseDefaultDepthValue(ctx, rhs, field, tok.line, rhsCol);
    if (!val) return null;
    return { field, side, value: val, line: tok.line, column: tok.column };
  }
  if (field === 'BOP' || field === 'SUP') {
    if (rhs !== '+' && rhs !== '-') {
      const ext = tryExtensionValue(ctx, rhs, field, 'default', tok.line, rhsCol);
      if (ext.handled) {
        if (!ext.value) return null;
        return { field, side, value: ext.value, line: tok.line, column: tok.column };
      }
      emit(ctx, 'INVALID_VALUE', 'error', tok.line, rhsCol, `${field} 默认值须为 "+" 或 "-"`, {
        field,
        expected: '+ | -',
        actual: rhs,
      });
      return null;
    }
    return { field, side, value: rhs === '+', line: tok.line, column: tok.column };
  }
  if (field === 'PI') {
    if (rawSide) {
      emit(ctx, 'UNKNOWN_SITE', 'error', tok.line, tok.column + dotIdx + 1, 'default pi 不支持侧别限定符', {
        field: 'PI',
        actual: rawSide,
      });
      return null;
    }
    if (rhs !== '+' && rhs !== '-') {
      const ext = tryExtensionValue(ctx, rhs, 'PI', 'default', tok.line, rhsCol);
      if (ext.handled) {
        if (!ext.value) return null;
        return { field: 'PI', value: ext.value, line: tok.line, column: tok.column };
      }
      emit(ctx, 'INVALID_VALUE', 'error', tok.line, rhsCol, 'PI 默认值须为 "+" 或 "-"', {
        field: 'PI',
        expected: '+ | -',
        actual: rhs,
      });
      return null;
    }
    return { field: 'PI', value: rhs === '+', line: tok.line, column: tok.column };
  }
  if (field === 'MOB' || field === 'FURC' || field === 'KTW') {
    const maybePlainNum = ctx.mode === 'lenient' ? rhs.replace(/mm$/i, '').trim() : rhs;
    if (SIGNED_NUM_RE.test(maybePlainNum) || (ctx.mode === 'strict' && /mm$/i.test(rhs))) {
      const v = parseValidatedInt(ctx, rhs, field, tok.line, rhsCol);
      if (v == null) return null;
      return { field, value: v, line: tok.line, column: tok.column };
    }
    const ext = tryExtensionValue(ctx, rhs, field, 'default', tok.line, rhsCol);
    if (ext.handled) {
      if (!ext.value) return null;
      return { field, value: ext.value, line: tok.line, column: tok.column };
    }
    emitUnrecognizedExtHint(ctx, rhs, field, tok.line, rhsCol);
    return null;
  }
  return null;
}

function expandDefaultDepthTriple(
  val: DslDefaultDepthValue,
  side: 'buccal' | 'lingual',
): [number, number, number] | null {
  if (val.kind === 'exact') return [val.value, val.value, val.value];
  if (val.kind === 'triple') return val.values;
  if (val.kind === 'six') return side === 'buccal' ? val.buccal : val.lingual;
  return null;
}

function parseDefaultStmt(ctx: ParserCtx, tokens: LexToken[]): DefaultStmtNode | null {
  const head = tokens[0];
  if (tokens.length < 2) {
    emit(ctx, 'SYNTAX_ERROR', 'error', head.line, head.column, 'default 缺少默认赋值项', {
      expected: 'default [牙位表达式] <key=val>+',
      actual: head.text,
    });
    return null;
  }

  let idx = 1;
  let teeth: number[] | null = null;
  if (!findEqualOperator(tokens[1].text)) {
    const teethRes = parseToothExprInternal(tokens[1].text, tokens[1].line, tokens[1].column, (d) =>
      ctx.diagnostics.push(d),
    );
    teeth = teethRes.teeth;
    idx = 2;
  }

  const assignments: DefaultAssignment[] = [];
  for (; idx < tokens.length; idx += 1) {
    const kv = parseDefaultKv(ctx, tokens[idx], false);
    if (kv) assignments.push(kv);
  }
  if (assignments.length === 0) {
    if (idx === 2) {
      emit(ctx, 'SYNTAX_ERROR', 'error', head.line, head.column, 'default 缺少默认赋值项', {
        expected: 'default [牙位表达式] <key=val>+',
      });
    }
    return null;
  }
  return {
    kind: 'default',
    teeth,
    assignments,
    line: head.line,
    column: head.column,
    endColumn: tokens[tokens.length - 1].endColumn,
  };
}

function parsePresetStmt(ctx: ParserCtx, tokens: LexToken[]): PresetNormalStmtNode | null {
  const head = tokens[0];
  if (tokens.length < 2) {
    emit(ctx, 'SYNTAX_ERROR', 'error', head.line, head.column, 'preset 缺少预设名', {
      expected: 'preset normal [牙位表达式] [覆写项]',
      actual: head.text,
      fixSuggestion: '使用 "preset normal"',
    });
    return null;
  }
  const presetName = tokens[1].text.toLowerCase();
  if (presetName !== 'normal') {
    emit(ctx, 'UNKNOWN_PRESET', 'error', tokens[1].line, tokens[1].column, `未知预设 "${tokens[1].text}"，PerioDSL 2.0 仅支持 "normal"`, {
      endColumn: tokens[1].endColumn,
      expected: 'normal',
      actual: tokens[1].text,
      fixSuggestion: '将 preset 名替换为 "preset normal"（默认 pd=212 gm=-2,-1,-2）',
    });
    return null;
  }

  let idx = 2;
  let teeth: number[] | null = null;
  if (idx < tokens.length && !findEqualOperator(tokens[idx].text)) {
    teeth = parseToothExprInternal(tokens[idx].text, tokens[idx].line, tokens[idx].column, (d) =>
      ctx.diagnostics.push(d),
    ).teeth;
    idx += 1;
  }

  const overrides: DefaultAssignment[] = [];
  for (; idx < tokens.length; idx += 1) {
    const kv = parseDefaultKv(ctx, tokens[idx], true);
    if (kv) overrides.push(kv);
  }

  // Check CAL = PD + GM >= 0 on resulting normal preset triples.
  const effPdB = [...NORMAL_DEFAULTS.pd] as [number, number, number];
  const effPdL = [...NORMAL_DEFAULTS.pd] as [number, number, number];
  const effGmB = [...NORMAL_DEFAULTS.gm] as [number, number, number];
  const effGmL = [...NORMAL_DEFAULTS.gm] as [number, number, number];
  let checkCal = true;

  for (const ov of overrides) {
    if (ov.field === 'PD') {
      const tb = ov.side !== 'lingual' ? expandDefaultDepthTriple(ov.value, 'buccal') : null;
      const tl = ov.side !== 'buccal' ? expandDefaultDepthTriple(ov.value, 'lingual') : null;
      if (ov.value.kind === 'ext_value') checkCal = false;
      if (tb) effPdB.splice(0, 3, ...tb);
      if (tl) effPdL.splice(0, 3, ...tl);
    } else if (ov.field === 'GM') {
      const tb = ov.side !== 'lingual' ? expandDefaultDepthTriple(ov.value, 'buccal') : null;
      const tl = ov.side !== 'buccal' ? expandDefaultDepthTriple(ov.value, 'lingual') : null;
      if (ov.value.kind === 'ext_value') checkCal = false;
      if (tb) effGmB.splice(0, 3, ...tb);
      if (tl) effGmL.splice(0, 3, ...tl);
    }
  }

  if (checkCal) {
    let negCal: number | null = null;
    for (let i = 0; i < 3; i += 1) {
      if (effPdB[i] + effGmB[i] < 0) negCal = effPdB[i] + effGmB[i];
      if (effPdL[i] + effGmL[i] < 0) negCal = effPdL[i] + effGmL[i];
    }
    if (negCal !== null) {
      emit(ctx, 'NORMAL_CAL_NEGATIVE', 'warning', head.line, head.column, `preset normal 自定义值导致 CAL = PD + GM < 0（${negCal}mm）`, {
        expected: 'CAL = PD + GM >= 0',
        actual: String(negCal),
        fixSuggestion: '请核对自定义 pd 与 gm 组合',
      });
    }
  }

  return {
    kind: 'preset_normal',
    teeth,
    overrides,
    line: head.line,
    column: head.column,
    endColumn: tokens[tokens.length - 1].endColumn,
  };
}

function parseWhereClause(
  ctx: ParserCtx,
  tokens: LexToken[],
  startIdx: number,
): { clause: DslWhereClause | undefined; nextIdx: number } {
  let idx = startIdx + 1; // skip `where`
  const conditions: DslWhereCondition[] = [];

  while (idx < tokens.length) {
    const t = tokens[idx];
    // Try single-token condition e.g. `pd>=4`
    let matched = false;
    const ops: Array<{ opStr: string; op: DslCompareOp }> = [
      { opStr: '>=', op: '>=' },
      { opStr: '<=', op: '<=' },
      { opStr: '!=', op: '!=' },
      { opStr: '==', op: '=' },
      { opStr: '>', op: '>' },
      { opStr: '<', op: '<' },
      { opStr: '=', op: '=' },
    ];

    for (const candidate of ops) {
      const pos = t.text.indexOf(candidate.opStr);
      if (pos > 0) {
        const rawField = t.text.slice(0, pos);
        const rawVal = t.text.slice(pos + candidate.opStr.length);
        if (candidate.opStr === '==' && ctx.mode === 'strict') {
          emit(ctx, 'WHERE_INVALID', 'error', t.line, t.column + pos, 'WHERE 条件比较符请使用 "=" 而非 "=="', {
            expected: '>= | <= | != | = | > | <',
            actual: '==',
            fixSuggestion: `改用 "${rawField}=${rawVal}"`,
          });
          matched = true;
          idx += 1;
          break;
        }
        const f = parseFieldName(ctx, rawField, t.line, t.column, false);
        if (!f || f === 'TYPE') {
          matched = true;
          idx += 1;
          break;
        }
        const cond = buildWhereCondition(ctx, f, candidate.op, rawVal, t.line, t.column + pos + candidate.opStr.length);
        if (cond) conditions.push(cond);
        matched = true;
        idx += 1;
        break;
      }
    }

    if (!matched && idx + 2 < tokens.length) {
      const opTok = tokens[idx + 1];
      const opMatch = ops.find((c) => c.opStr === opTok.text);
      if (opMatch) {
        if (opMatch.opStr === '==' && ctx.mode === 'strict') {
          emit(ctx, 'WHERE_INVALID', 'error', opTok.line, opTok.column, 'WHERE 条件比较符请使用 "=" 而非 "=="', {
            expected: '=',
            actual: '==',
            fixSuggestion: '将 "==" 替换为 "="',
          });
        } else {
          const f = parseFieldName(ctx, t.text, t.line, t.column, false);
          if (f && f !== 'TYPE') {
            const cond = buildWhereCondition(ctx, f, opMatch.op, tokens[idx + 2].text, tokens[idx + 2].line, tokens[idx + 2].column);
            if (cond) conditions.push(cond);
          }
        }
        idx += 3;
        matched = true;
      }
    }

    if (!matched) {
      emit(ctx, 'WHERE_INVALID', 'error', t.line, t.column, `WHERE 条件语法错误："${t.text}"`, {
        expected: 'pd>=4 | bop=+ | mob!=0',
        actual: t.text,
      });
      idx += 1;
      break;
    }

    if (idx < tokens.length && tokens[idx].text.toLowerCase() === 'and') {
      idx += 1;
      continue;
    }
    break;
  }

  return {
    clause: conditions.length > 0 ? { conditions } : undefined,
    nextIdx: idx,
  };
}

function buildWhereCondition(
  ctx: ParserCtx,
  field: PerioMetricField,
  op: DslCompareOp,
  rawVal: string,
  line: number,
  column: number,
): DslWhereCondition | null {
  if (field === 'BOP' || field === 'SUP' || field === 'PI') {
    if (op !== '=' && op !== '!=') {
      emit(ctx, 'WHERE_INVALID', 'error', line, column, `${field} 条件仅支持 "=" 或 "!="`, {
        field,
        expected: '= | !=',
        actual: op,
      });
      return null;
    }
    if (rawVal === '+') return { field, op, value: true };
    if (rawVal === '-') return { field, op, value: false };
    emit(ctx, 'WHERE_INVALID', 'error', line, column, `${field} 条件值须为 "+" 或 "-"`, {
      field,
      expected: '+ | -',
      actual: rawVal,
    });
    return null;
  }
  const num = parseValidatedInt(ctx, rawVal, field, line, column);
  if (num == null) return null;
  return { field, op, value: num };
}

function parseToothActionToken(
  ctx: ParserCtx,
  tok: LexToken,
  toothHint?: number,
): ToothAction | null {
  const eq = findEqualOperator(tok.text);
  const lowerFull = tok.text.toLowerCase();

  // Bare tooth type keyword: missing / implant / crown / bridge / removable / natural
  if (!eq && VALID_TOOTH_TYPES.has(lowerFull as never)) {
    return {
      kind: 'tooth_type',
      toothType: lowerFull as ToothAction extends { kind: 'tooth_type'; toothType: infer T } ? T : never,
      line: tok.line,
      column: tok.column,
    };
  }

  if (!eq) {
    // Check if it's a legacy alias or unknown action.
    const maybeName = tok.text.split(/[.:]/)[0];
    const legacy = getLegacyReplacement(maybeName);
    if (legacy) {
      emitLegacyAlias(ctx, maybeName, legacy, tok.line, tok.column, tok.column + maybeName.length);
      return null;
    }
    emit(ctx, 'SYNTAX_ERROR', 'error', tok.line, tok.column, `无法识别的牙位动作 "${tok.text}"`, {
      endColumn: tok.endColumn,
      tooth: toothHint,
      expected: 'tooth_type 或 <metric>[.<site>]=<value>',
      actual: tok.text,
      fixSuggestion: '示例：pd=536/435、bop.b=+-+、mob=1、ktw=2、missing',
    });
    return null;
  }

  const lhs = tok.text.slice(0, eq.idx).trim();
  const rhs = tok.text.slice(eq.idx + eq.op.length).trim();
  const rhsCol = tok.column + eq.idx + eq.op.length;
  const dotIdx = lhs.indexOf('.');
  const rawMetric = dotIdx >= 0 ? lhs.slice(0, dotIdx) : lhs;
  const rawSel = dotIdx >= 0 ? lhs.slice(dotIdx + 1).toUpperCase() : '';

  if (rawMetric.toLowerCase() === 'type') {
    const tType = rhs.toLowerCase();
    if (!VALID_TOOTH_TYPES.has(tType as never)) {
      emit(ctx, 'UNKNOWN_TOOTH_TYPE', 'error', tok.line, rhsCol, `未知牙型 "${rhs}"`, {
        tooth: toothHint,
        field: 'TYPE',
        expected: 'natural | implant | crown | bridge | removable | missing',
        actual: rhs,
      });
      return null;
    }
    return {
      kind: 'tooth_type',
      toothType: tType as ToothAction extends { kind: 'tooth_type'; toothType: infer T } ? T : never,
      line: tok.line,
      column: tok.column,
    };
  }

  const field = parseFieldName(ctx, rawMetric, tok.line, tok.column, false);
  if (!field || field === 'TYPE') return null;

  if (field === 'PD' || field === 'GM') {
    let sites = SITE_MAP.ALL;
    if (rawSel) {
      if (!hasOwn(SITE_MAP, rawSel)) {
        emit(ctx, 'UNKNOWN_SITE', 'error', tok.line, tok.column + dotIdx + 1, `未知位点选择符 ".${rawSel.toLowerCase()}"`, {
          tooth: toothHint,
          field,
          expected: 'mb|bc|db|ml|lc|dl|b|l|p|m|d|c|prox|all',
          actual: rawSel.toLowerCase(),
        });
        return null;
      }
      sites = SITE_MAP[rawSel];
    }
    const value = parseDepthRuleValue(ctx, rhs, eq.op, field, rawSel || null, tok.line, rhsCol, toothHint);
    if (!value) return null;
    return { kind: 'depth', field, siteSel: rawSel || null, sites, value, line: tok.line, column: tok.column };
  }

  if (eq.op !== '=' && field !== 'KTW') {
    emit(ctx, 'SYNTAX_ERROR', 'error', tok.line, tok.column + eq.idx, `${field} 不支持 "${eq.op}" 操作符`, {
      tooth: toothHint,
      field,
      expected: '=',
      actual: eq.op,
    });
    return null;
  }

  if (field === 'BOP' || field === 'SUP') {
    let sideSel: 'all' | 'b' | 'l' | 'sites' = 'all';
    let sites = SITE_MAP.ALL;
    if (rawSel) {
      if (rawSel === 'B') {
        sideSel = 'b';
        sites = SITE_MAP.B;
      } else if (rawSel === 'L' || rawSel === 'P') {
        sideSel = 'l';
        sites = SITE_MAP.L;
      } else if (rawSel === 'ALL') {
        sideSel = 'all';
        sites = SITE_MAP.ALL;
      } else if (hasOwn(SITE_MAP, rawSel)) {
        sideSel = 'sites';
        sites = SITE_MAP[rawSel];
      } else {
        emit(ctx, 'UNKNOWN_SITE', 'error', tok.line, tok.column + dotIdx + 1, `未知位点选择符 ".${rawSel.toLowerCase()}"`, {
          tooth: toothHint,
          field,
          expected: 'mb|bc|db|ml|lc|dl|b|l|p|m|d|c|prox|all',
          actual: rawSel.toLowerCase(),
        });
        return null;
      }
    }
    const value = parseBoolSideValue(ctx, rhs, field, sideSel, tok.line, rhsCol);
    if (!value) {
      const ext = tryExtensionValue(ctx, rhs, field, 'explicit', tok.line, rhsCol, toothHint);
      if (ext.handled && ext.value) {
        if (ctx.diagnostics.length > 0 && ctx.diagnostics[ctx.diagnostics.length - 1].code === 'INVALID_VALUE') {
          ctx.diagnostics.pop();
        }
        return { kind: 'bool_side', field, sideSel, sites, value: ext.value, line: tok.line, column: tok.column };
      }
      return null;
    }
    return { kind: 'bool_side', field, sideSel, sites, value, line: tok.line, column: tok.column };
  }

  if (field === 'PI') {
    let indices: Array<0 | 1 | 2 | 3> | null = null;
    if (rawSel) {
      if (!hasOwn(PI_SITE_MAP, rawSel)) {
        emit(ctx, 'UNKNOWN_SITE', 'error', tok.line, tok.column + dotIdx + 1, `PI 未知位点 ".${rawSel.toLowerCase()}"`, {
          tooth: toothHint,
          field: 'PI',
          expected: 'm | b | d | l | p | prox | all',
          actual: rawSel.toLowerCase(),
        });
        return null;
      }
      indices = PI_SITE_MAP[rawSel];
    }
    const value = parsePiValue(ctx, rhs, Boolean(rawSel && rawSel !== 'ALL'), tok.line, rhsCol);
    if (!value) {
      const ext = tryExtensionValue(ctx, rhs, 'PI', 'explicit', tok.line, rhsCol, toothHint);
      if (ext.handled && ext.value) {
        if (ctx.diagnostics.length > 0 && ctx.diagnostics[ctx.diagnostics.length - 1].code === 'INVALID_VALUE') {
          ctx.diagnostics.pop();
        }
        return { kind: 'pi', indices, value: ext.value, line: tok.line, column: tok.column };
      }
      return null;
    }
    return { kind: 'pi', indices, value, line: tok.line, column: tok.column };
  }

  if (field === 'MOB') {
    if (rawSel) {
      emit(ctx, 'UNKNOWN_SITE', 'error', tok.line, tok.column + dotIdx + 1, 'MOB 不支持位点限定符', {
        tooth: toothHint,
        field: 'MOB',
        actual: rawSel.toLowerCase(),
      });
      return null;
    }
    if (rhs === '_') return { kind: 'mob', value: null, line: tok.line, column: tok.column };
    const maybePlainNum = ctx.mode === 'lenient' ? rhs.replace(/mm$/i, '').trim() : rhs;
    if (SIGNED_NUM_RE.test(maybePlainNum) || (ctx.mode === 'strict' && /mm$/i.test(rhs))) {
      const v = parseValidatedInt(ctx, rhs, 'MOB', tok.line, rhsCol, toothHint);
      if (v == null) return null;
      return { kind: 'mob', value: v, line: tok.line, column: tok.column };
    }
    const ext = tryExtensionValue(ctx, rhs, 'MOB', 'explicit', tok.line, rhsCol, toothHint);
    if (ext.handled) {
      if (!ext.value) return null;
      return { kind: 'mob', value: ext.value, line: tok.line, column: tok.column };
    }
    emitUnrecognizedExtHint(ctx, rhs, 'MOB', tok.line, rhsCol, toothHint);
    return null;
  }

  if (field === 'FURC') {
    let target: FurcTarget | null = null;
    if (rawSel) {
      if (rawSel === 'B') target = 'b';
      else if (rawSel === 'L' || rawSel === 'P') target = 'l';
      else if (rawSel === 'ML' || rawSel === 'MP') target = 'ml';
      else if (rawSel === 'DL' || rawSel === 'DP') target = 'dl';
      else if (rawSel === 'ALL') target = 'all';
      else {
        emit(ctx, 'UNKNOWN_SITE', 'error', tok.line, tok.column + dotIdx + 1, `FURC 未知入口 ".${rawSel.toLowerCase()}"`, {
          tooth: toothHint,
          field: 'FURC',
          expected: 'b | l | p | ml | dl | all',
          actual: rawSel.toLowerCase(),
        });
        return null;
      }
    }
    const maybePlainFurc = rhs === '_' || rhs.includes('/') || SIGNED_NUM_RE.test(rhs);
    if (!maybePlainFurc) {
      const ext = tryExtensionValue(ctx, rhs, 'FURC', 'explicit', tok.line, rhsCol, toothHint);
      if (ext.handled) {
        if (!ext.value) return null;
        return { kind: 'furc', target, value: ext.value, line: tok.line, column: tok.column };
      }
    }
    const value = parseFurcValue(ctx, rhs, target, tok.line, rhsCol);
    if (!value) return null;
    return { kind: 'furc', target, value, line: tok.line, column: tok.column };
  }

  if (field === 'KTW') {
    if (rawSel) {
      emit(ctx, 'UNKNOWN_SITE', 'error', tok.line, tok.column + dotIdx + 1, 'KTW 不支持位点限定符', {
        tooth: toothHint,
        field: 'KTW',
        actual: rawSel.toLowerCase(),
      });
      return null;
    }
    if (eq.op === '+=' || eq.op === '-=') {
      const sign: 1 | -1 = eq.op === '+=' ? 1 : -1;
      const stripped = ctx.mode === 'lenient' ? rhs.replace(/mm$/i, '').trim() : rhs;
      if (UINT_RE.test(stripped)) {
        const amt = parseValidatedInt(ctx, rhs, 'KTW', tok.line, rhsCol, toothHint);
        if (amt == null) return null;
        return { kind: 'ktw', value: null, delta: { sign, amount: amt }, line: tok.line, column: tok.column };
      }
      const ext = tryExtensionDelta(ctx, rhs, sign, 'KTW', tok.line, rhsCol, toothHint);
      if (ext.handled) {
        if (!ext.value) return null;
        return { kind: 'ktw', value: null, delta: ext.value, line: tok.line, column: tok.column };
      }
      emitUnrecognizedExtHint(ctx, rhs, 'KTW', tok.line, rhsCol, toothHint);
      return null;
    }
    if (rhs === '_') return { kind: 'ktw', value: null, line: tok.line, column: tok.column };
    const maybePlainNum = ctx.mode === 'lenient' ? rhs.replace(/mm$/i, '').trim() : rhs;
    if (SIGNED_NUM_RE.test(maybePlainNum) || (ctx.mode === 'strict' && /mm$/i.test(rhs))) {
      const v = parseValidatedInt(ctx, rhs, 'KTW', tok.line, rhsCol, toothHint);
      if (v == null) return null;
      return { kind: 'ktw', value: v, line: tok.line, column: tok.column };
    }
    const ext = tryExtensionValue(ctx, rhs, 'KTW', 'explicit', tok.line, rhsCol, toothHint);
    if (ext.handled) {
      if (!ext.value) return null;
      return { kind: 'ktw', value: ext.value, line: tok.line, column: tok.column };
    }
    emitUnrecognizedExtHint(ctx, rhs, 'KTW', tok.line, rhsCol, toothHint);
    return null;
  }

  return null;
}

function parseMetricListStmt(
  ctx: ParserCtx,
  tokens: LexToken[],
  startIdx: number,
  metric: PerioMetricField,
  rowMode: DslWriteMode | undefined,
): MetricListStmtNode | null {
  const head = tokens[startIdx];
  const entries: MetricListEntry[] = [];

  if (metric === 'BOP' || metric === 'SUP' || metric === 'PI') {
    if (startIdx + 2 >= tokens.length) {
      emit(ctx, 'SYNTAX_ERROR', 'error', head.line, head.column, `${metric} 例外清单缺少符号或牙位`, {
        field: metric,
        expected: `${metric.toLowerCase()} +|-|_ <fdi>[.<site>,...]`,
        actual: tokens.slice(startIdx).map((t) => t.text).join(' '),
      });
      return null;
    }
    const signTok = tokens[startIdx + 1];
    if (signTok.text !== '+' && signTok.text !== '-' && signTok.text !== '_') {
      emit(ctx, 'SYNTAX_ERROR', 'error', signTok.line, signTok.column, `${metric} 例外清单须紧跟 +、- 或 _`, {
        field: metric,
        expected: '+ | - | _',
        actual: signTok.text,
      });
      return null;
    }
    const flagVal: boolean | null = signTok.text === '_' ? null : signTok.text === '+';

    for (let i = startIdx + 2; i < tokens.length; i += 1) {
      const refTok = tokens[i];
      const dotIdx = refTok.text.indexOf('.');
      const toothStr = dotIdx >= 0 ? refTok.text.slice(0, dotIdx) : refTok.text;
      const selStr = dotIdx >= 0 ? refTok.text.slice(dotIdx + 1) : '';
      if (!UINT_RE.test(toothStr) || !VALID_FDI_SET.has(Number(toothStr))) {
        emit(ctx, 'INVALID_TOOTH', 'error', refTok.line, refTok.column, `例外清单无效牙位 "${toothStr}"`, {
          field: metric,
          expected: '合法 FDI 牙位号（如 16 或 16.mb,db）',
          actual: refTok.text,
        });
        continue;
      }
      const fdi = Number(toothStr);
      if (metric === 'PI') {
        const plaqueIndices: Array<0 | 1 | 2 | 3> = [];
        if (!selStr) {
          plaqueIndices.push(0, 1, 2, 3);
        } else {
          for (const part of selStr.split(',')) {
            const key = part.trim().toUpperCase();
            if (!hasOwn(PI_SITE_MAP, key)) {
              emit(ctx, 'UNKNOWN_SITE', 'error', refTok.line, refTok.column + dotIdx + 1, `PI 未知位点 "${part}"`, {
                tooth: fdi,
                field: 'PI',
                expected: 'm | b | d | l | p | prox | all',
                actual: part,
              });
              continue;
            }
            for (const idx of PI_SITE_MAP[key]) {
              if (!plaqueIndices.includes(idx)) plaqueIndices.push(idx);
            }
          }
        }
        if (plaqueIndices.length > 0) {
          entries.push({ fdi, sites: [], plaqueIndices, value: flagVal, line: refTok.line, column: refTok.column });
        }
      } else {
        let isWholeSideBopSup: 'b' | 'l' | 'all' | undefined;
        const sites: SiteCoord[] = [];
        if (!selStr) {
          isWholeSideBopSup = 'all';
          sites.push(...SITE_MAP.ALL);
        } else {
          const parts = selStr.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
          if (parts.length === 1 && parts[0] === 'B') isWholeSideBopSup = 'b';
          else if (parts.length === 1 && (parts[0] === 'L' || parts[0] === 'P')) isWholeSideBopSup = 'l';
          else if (parts.length === 1 && parts[0] === 'ALL') isWholeSideBopSup = 'all';

          if (flagVal === null && !isWholeSideBopSup) {
            emit(ctx, 'INVALID_VALUE', 'error', refTok.line, refTok.column, `${metric} 单点不支持置空 "_"`, {
              tooth: fdi,
              field: metric,
              expected: `${metric.toLowerCase()} _ ${fdi}.b 或 ${fdi}.l`,
              actual: refTok.text,
              fixSuggestion: `BOP/SUP 未查态为单侧级，请改用 ${metric.toLowerCase()} _ ${fdi}.b`,
            });
            continue;
          }

          for (const key of parts) {
            if (!hasOwn(SITE_MAP, key)) {
              emit(ctx, 'UNKNOWN_SITE', 'error', refTok.line, refTok.column + dotIdx + 1, `未知位点 "${key.toLowerCase()}"`, {
                tooth: fdi,
                field: metric,
                expected: 'mb|bc|db|ml|lc|dl|b|l|p|m|d|c|prox|all',
                actual: key.toLowerCase(),
              });
              continue;
            }
            sites.push(...SITE_MAP[key]);
          }
        }
        if (sites.length > 0) {
          entries.push({ fdi, sites, plaqueIndices: [], value: flagVal, isWholeSideBopSup, line: refTok.line, column: refTok.column });
        }
      }
    }
  } else {
    // Value exception list: e.g. `mob 16=1 46=2` or `pd 16.db=6 26.b=536`
    for (let i = startIdx + 1; i < tokens.length; i += 1) {
      const refTok = tokens[i];
      const eq = findEqualOperator(refTok.text);
      if (!eq) {
        emit(ctx, 'SYNTAX_ERROR', 'error', refTok.line, refTok.column, `${metric} 清单项缺少 "="："${refTok.text}"`, {
          field: metric,
          expected: '<fdi>[.<site>]=<value>',
          actual: refTok.text,
        });
        continue;
      }
      const lhs = refTok.text.slice(0, eq.idx);
      const rhsPart = refTok.text.slice(eq.idx);
      const dotIdx = lhs.indexOf('.');
      const toothStr = dotIdx >= 0 ? lhs.slice(0, dotIdx) : lhs;
      const selStr = dotIdx >= 0 ? lhs.slice(dotIdx) : '';
      if (!UINT_RE.test(toothStr) || !VALID_FDI_SET.has(Number(toothStr))) {
        emit(ctx, 'INVALID_TOOTH', 'error', refTok.line, refTok.column, `例外清单无效牙位 "${toothStr}"`, {
          field: metric,
          expected: '合法 FDI 牙位号',
          actual: toothStr,
        });
        continue;
      }
      const fdi = Number(toothStr);
      const synthToken: LexToken = {
        text: `${metric.toLowerCase()}${selStr}${rhsPart}`,
        line: refTok.line,
        column: refTok.column,
        endColumn: refTok.endColumn,
      };
      const action = parseToothActionToken(ctx, synthToken, fdi);
      if (action && action.kind !== 'tooth_type') {
        entries.push({ fdi, action, line: refTok.line, column: refTok.column });
      }
    }
  }

  return {
    kind: 'metric_list',
    mode: rowMode,
    metric,
    entries,
    line: head.line,
    column: head.column,
    endColumn: tokens[tokens.length - 1].endColumn,
  };
}

function parseSeqStmt(
  ctx: ParserCtx,
  tokens: LexToken[],
  startIdx: number,
  rowMode: DslWriteMode | undefined,
): SeqStmtNode | null {
  const head = tokens[startIdx];
  const colonIdx = tokens.findIndex((t, i) => i > startIdx && t.text === ':');
  if (colonIdx < 0) {
    emit(ctx, 'SYNTAX_ERROR', 'error', head.line, head.column, 'seq 语句缺少 ":" 分隔符', {
      expected: 'seq <item> <teeth> [b|l|p|both] [@m2d|@d2m|@flow]: <tokens...>',
      actual: tokens.slice(startIdx).map((t) => t.text).join(' '),
    });
    return null;
  }

  const headerTokens = tokens.slice(startIdx + 1, colonIdx);
  const valueTokens = tokens.slice(colonIdx + 1);
  if (headerTokens.length < 2) {
    emit(ctx, 'SYNTAX_ERROR', 'error', head.line, head.column, 'seq 缺少指标或牙位序列', {
      expected: 'seq <item> <teeth> [b|l|p|both] [@m2d|@d2m|@flow]: <tokens...>',
    });
    return null;
  }

  const metric = parseFieldName(ctx, headerTokens[0].text, headerTokens[0].line, headerTokens[0].column, false);
  if (!metric || metric === 'TYPE') return null;

  const teethTok = headerTokens[1];
  const teethRes = parseToothAtomList(teethTok.text, teethTok.line, teethTok.column, true, (d) =>
    ctx.diagnostics.push(d),
  );

  let side: 'buccal' | 'lingual' | 'both' = 'both';
  let sideExplicit = false;
  let direction: DslSeqDirection = 'm2d';
  let directionExplicit = false;

  for (let i = 2; i < headerTokens.length; i += 1) {
    const t = headerTokens[i];
    const lower = t.text.toLowerCase();
    if (lower === 'b') {
      side = 'buccal';
      sideExplicit = true;
    } else if (lower === 'l' || lower === 'p') {
      side = 'lingual';
      sideExplicit = true;
    } else if (lower === 'both') {
      side = 'both';
      sideExplicit = true;
    } else if (lower === '@m2d') {
      direction = 'm2d';
      directionExplicit = true;
    } else if (lower === '@d2m') {
      direction = 'd2m';
      directionExplicit = true;
    } else if (lower === '@flow') {
      direction = 'flow';
      directionExplicit = true;
    } else {
      emit(ctx, 'SYNTAX_ERROR', 'error', t.line, t.column, `seq 头部未知修饰符 "${t.text}"`, {
        expected: 'b | l | p | both | @m2d | @d2m | @flow',
        actual: t.text,
      });
    }
  }

  // Decision 6A: omitted direction defaults to @m2d, but descending tooth
  // range on directional metrics errors in strict mode and warns in lenient mode.
  if (
    !directionExplicit
    && teethRes.hasDescendingRange
    && DIRECTIONAL_SEQ_METRICS.has(metric)
  ) {
    if (ctx.mode === 'strict') {
      emit(
        ctx,
        'SEQ_DIRECTION_REQUIRED',
        'error',
        teethTok.line,
        teethTok.column,
        `降序牙段 "${teethTok.text}" 的 seq ${metric.toLowerCase()} 必须显式指定方向（@d2m / @m2d / @flow）`,
        {
          endColumn: teethTok.endColumn,
          field: metric,
          expected: '@d2m | @m2d | @flow',
          actual: '(省略方向)',
          fixSuggestion: `例如改为 "seq ${metric.toLowerCase()} ${teethTok.text}${sideExplicit ? ` ${side === 'buccal' ? 'b' : side === 'lingual' ? 'l' : 'both'}` : ''} @d2m: ..."`,
        },
      );
    } else {
      emit(
        ctx,
        'SEQ_DIRECTION_IMPLICIT',
        'warning',
        teethTok.line,
        teethTok.column,
        `降序牙段 "${teethTok.text}" 未指定方向，宽容模式按默认 @m2d（近中→远中）解析，请确认是否应为 @d2m`,
        {
          field: metric,
          expected: '@d2m | @m2d | @flow',
          actual: '(省略方向)',
          fixSuggestion: `建议显式添加 @d2m 或 @m2d`,
        },
      );
    }
  }

  const parsedTokens: SeqStmtNode['tokens'] = [];
  for (const vt of valueTokens) {
    const raw = vt.text;
    let parsed: SeqTokenValue | null = null;

    if (metric === 'PD' || metric === 'GM') {
      if (raw === '_') {
        parsed = side === 'both' ? { kind: 'depth_six', buccal: [null, null, null], lingual: [null, null, null] } : { kind: 'depth_triple', values: [null, null, null] };
      } else if (raw.includes('/')) {
        const dv = parseDepthRuleValue(ctx, raw, '=', metric, null, vt.line, vt.column);
        if (dv && dv.kind === 'six') {
          parsed = { kind: 'depth_six', buccal: dv.buccal, lingual: dv.lingual };
        }
      } else if (raw.includes(',') || COMPACT_TRIPLE_RE.test(raw)) {
        const tr = parseDepthTriple(ctx, raw, metric, vt.line, vt.column, true);
        if (tr) parsed = { kind: 'depth_triple', values: tr };
      } else {
        const s = parseValidatedInt(ctx, raw, metric, vt.line, vt.column);
        if (s != null) parsed = { kind: 'depth_scalar', value: s };
      }
    } else if (metric === 'BOP' || metric === 'SUP') {
      if (raw === '_') {
        parsed = side === 'both'
          ? { kind: 'bool_six', buccal: null, lingual: null }
          : { kind: 'bool_triple', values: null };
      } else if (raw.includes('/')) {
        const bv = parseBoolSideValue(ctx, raw, metric, 'all', vt.line, vt.column);
        if (bv && bv.kind === 'pair') {
          parsed = { kind: 'bool_six', buccal: bv.buccal, lingual: bv.lingual };
        }
      } else {
        const mask = parseBool3Mask(raw);
        if (!mask) {
          emit(ctx, 'INVALID_VALUE', 'error', vt.line, vt.column, `seq ${metric} 令牌无效 "${raw}"`, {
            field: metric,
            expected: '+ | - | _ | 3 字符 +/- | <bMask>/<lMask>',
            actual: raw,
          });
        } else {
          parsed = { kind: 'bool_triple', values: mask };
        }
      }
    } else if (metric === 'PI') {
      const pv = parsePiValue(ctx, raw, false, vt.line, vt.column);
      if (pv) {
        if (pv.kind === 'clear') parsed = { kind: 'pi_quad', values: [null, null, null, null] };
        else if (pv.kind === 'all') parsed = { kind: 'pi_quad', values: [pv.value, pv.value, pv.value, pv.value] };
        else parsed = { kind: 'pi_quad', values: pv.values };
      }
    } else if (metric === 'FURC') {
      const fv = parseFurcValue(ctx, raw, side === 'buccal' ? 'b' : side === 'lingual' ? 'l' : null, vt.line, vt.column);
      if (fv) parsed = { kind: 'furc', value: fv };
    } else if (metric === 'MOB' || metric === 'KTW') {
      if (raw === '_') {
        parsed = { kind: 'scalar', value: null };
      } else {
        const v = parseValidatedInt(ctx, raw, metric, vt.line, vt.column);
        if (v != null) parsed = { kind: 'scalar', value: v };
      }
    }

    if (parsed) parsedTokens.push({ value: parsed, line: vt.line, column: vt.column });
  }

  return {
    kind: 'seq',
    mode: rowMode,
    metric,
    teeth: teethRes.entries,
    side,
    direction,
    directionExplicit,
    hasDescendingRange: teethRes.hasDescendingRange,
    tokens: parsedTokens,
    line: head.line,
    column: head.column,
    endColumn: tokens[tokens.length - 1].endColumn,
  };
}

/**
 * Recursive-descent parser for PerioDSL 2.0.
 * Zero v1 compatibility layer; zero dynamic regex; zero extension-specific logic.
 */
export function parsePerioDsl(rawText: string, options: ParseDslOptions = {}): PerioDslAst {
  const mode: DslParseMode = options.mode ?? 'strict';
  const maxStatements = options.limits?.maxStatements ?? DEFAULT_DSL_LIMITS.maxStatements;
  const ctx: ParserCtx = {
    mode,
    allowDecimalRounding: options.allowDecimalRounding === true,
    extensions: options.extensions ?? [],
    diagnostics: [],
  };

  const lexed = lexPerioDsl(rawText, { mode, limits: options.limits });
  ctx.diagnostics.push(...lexed.diagnostics);

  const ast: PerioDslAst = {
    version: DSL_MAJOR_VERSION,
    rawText,
    meta: {},
    statements: [],
    diagnostics: ctx.diagnostics,
  };

  if (lexed.limitExceeded) return ast;

  let seenFirstStmt = false;
  let stmtCount = 0;

  for (const lexLine of lexed.lines) {
    const tokens = lexLine.tokens;
    if (tokens.length === 0) continue;

    // Optional `@perio <version>` header must appear as the first non-comment line.
    if (tokens[0].text.toLowerCase() === '@perio') {
      if (seenFirstStmt) {
        emit(ctx, 'SYNTAX_ERROR', 'error', tokens[0].line, tokens[0].column, '@perio 版本头必须位于首行', {
          expected: '首行声明 @perio 2',
          actual: tokens.map((t) => t.text).join(' '),
        });
        continue;
      }
      seenFirstStmt = true;
      const verTok = tokens[1];
      if (!verTok || !/^2(?:\.\d+)?$/.test(verTok.text)) {
        emit(
          ctx,
          'UNSUPPORTED_DSL_VERSION',
          'error',
          tokens[0].line,
          verTok?.column ?? tokens[0].endColumn,
          `不支持的 PerioDSL 版本 "${verTok?.text ?? '(空)'}"，当前引擎仅支持 PerioDSL 2.x`,
          {
            expected: '2 | 2.x',
            actual: verTok?.text ?? '',
            fixSuggestion: '将首行版本头改为 "@perio 2"',
          },
        );
      }
      continue;
    }

    seenFirstStmt = true;
    stmtCount += 1;
    if (stmtCount > maxStatements) {
      emit(
        ctx,
        'INPUT_LIMIT_EXCEEDED',
        'error',
        tokens[0].line,
        tokens[0].column,
        `DSL 语句数超过上限（${maxStatements} 条），已停止解析`,
        {
          expected: `<= ${maxStatements} statements`,
          actual: `>= ${stmtCount} statements`,
          fixSuggestion: '请合并牙位或拆分批次提交',
        },
      );
      break;
    }

    const headLower = tokens[0].text.toLowerCase();

    // Document directives
    if (headLower === '@meta') {
      const node = parseMetaStmt(ctx, tokens);
      Object.assign(ast.meta, node.patch);
      ast.statements.push(node);
      continue;
    }
    if (headLower === '@scope') {
      ast.statements.push(parseScopeStmt(ctx, tokens));
      continue;
    }
    if (headLower === '@mode') {
      const node = parseModeStmt(ctx, tokens);
      if (node) ast.statements.push(node);
      continue;
    }
    if (headLower === 'skip') {
      const node = parseSkipStmt(ctx, tokens);
      if (node) ast.statements.push(node);
      continue;
    }
    if (headLower === 'default') {
      const node = parseDefaultStmt(ctx, tokens);
      if (node) ast.statements.push(node);
      continue;
    }
    if (headLower === 'preset') {
      const node = parsePresetStmt(ctx, tokens);
      if (node) ast.statements.push(node);
      continue;
    }

    // Namespaced extension statement: `@ext.<id>[.<verb>] <args>`
    const extHeadMatch = headLower.match(EXT_STMT_HEAD_RE);
    if (extHeadMatch) {
      const extId = extHeadMatch[1].toLowerCase();
      const verb = (extHeadMatch[2] ?? '').toLowerCase();
      const node = parseExtNamespaceStmt(ctx, tokens, extId, verb);
      if (node) ast.statements.push(node);
      continue;
    }

    // Check explicit v1 syntax patterns for clear migration diagnostics.
    if (headLower === 'health' || headLower.endsWith('_health') || headLower.endsWith('_default')) {
      emit(ctx, 'SYNTAX_ERROR', 'error', tokens[0].line, tokens[0].column, `PerioDSL 2.0 已移除旧指令 "${tokens[0].text}"`, {
        endColumn: tokens[0].endColumn,
        expected: 'preset normal | default <metric>=<val>',
        actual: tokens[0].text,
        fixSuggestion: headLower.includes('health')
          ? '改用 "preset normal"'
          : '改用 "default pd=2" 等 PerioDSL 2.0 语法',
      });
      continue;
    }

    // Optional inline row write mode (@keep / @ovr)
    let idx = 0;
    let rowMode: DslWriteMode | undefined;
    if (headLower === '@keep' || headLower === '@ovr') {
      rowMode = headLower === '@ovr' ? 'ovr' : 'keep';
      idx = 1;
      if (idx >= tokens.length) {
        emit(ctx, 'SYNTAX_ERROR', 'error', tokens[0].line, tokens[0].column, `"${tokens[0].text}" 后缺少语句主体`, {
          expected: `${tokens[0].text} <牙位或 seq 或例外清单>`,
          actual: tokens[0].text,
        });
        continue;
      }
    }

    const firstTok = tokens[idx];
    const firstUpper = firstTok.text.toUpperCase();

    // Detect legacy alias at statement head (`rec ...`, `tm ...`, `fi ...`, `plq ...`, `kmw ...`)
    const headLegacy = getLegacyReplacement(firstUpper.replace(/:$/, ''));
    if (headLegacy) {
      emitLegacyAlias(ctx, firstTok.text, headLegacy, firstTok.line, firstTok.column, firstTok.endColumn);
      continue;
    }

    // Reject removed v1 colon-headed commands (`PD: ...`, `MISSING: ...`, `TYPE:IMPLANT: ...`)
    if (
      firstUpper.startsWith('TYPE:')
      || (idx + 1 < tokens.length && tokens[idx + 1].text === ':' && (METRIC_FIELDS_SET.has(firstUpper) || firstUpper === 'MISSING'))
    ) {
      emit(ctx, 'SYNTAX_ERROR', 'error', firstTok.line, firstTok.column, `PerioDSL 2.0 已移除旧式冒号语法 "${firstTok.text}"`, {
        endColumn: firstTok.endColumn,
        expected: '牙位主体句（如 16 pd=536/435 或 18 missing 或 26 implant）',
        actual: tokens.slice(idx).map((t) => t.text).join(' '),
        fixSuggestion: firstUpper === 'MISSING'
          ? '改用 "18,28 missing"'
          : firstUpper.startsWith('TYPE:')
            ? '改用 "26 implant"'
            : '改用 "<fdi> <metric>=<value>" 或 "<metric> + <fdi>.<site>"',
      });
      continue;
    }

    // Sequence statement: `seq <item> <teeth> [side] [dir]: <tokens...>`
    if (firstUpper === 'SEQ') {
      const node = parseSeqStmt(ctx, tokens, idx, rowMode);
      if (node) ast.statements.push(node);
      continue;
    }

    // Metric-first exception list statement: `bop + ...` / `mob 16=1 ...`
    if (METRIC_FIELDS_SET.has(firstUpper)) {
      const node = parseMetricListStmt(ctx, tokens, idx, firstUpper as PerioMetricField, rowMode);
      if (node) ast.statements.push(node);
      continue;
    }

    // Otherwise: tooth subject statement `<tooth_expr> [where <clause>] <actions>+`
    const teethRes = parseToothExprInternal(firstTok.text, firstTok.line, firstTok.column, (d) =>
      ctx.diagnostics.push(d),
    );
    let cursor = idx + 1;
    let where: DslWhereClause | undefined;
    if (cursor < tokens.length && tokens[cursor].text.toLowerCase() === 'where') {
      const w = parseWhereClause(ctx, tokens, cursor);
      where = w.clause;
      cursor = w.nextIdx;
    }

    const actions: ToothAction[] = [];
    const singleToothHint = teethRes.teeth.length === 1 ? teethRes.teeth[0] : undefined;
    for (; cursor < tokens.length; cursor += 1) {
      const act = parseToothActionToken(ctx, tokens[cursor], singleToothHint);
      if (act) actions.push(act);
    }

    if (actions.length === 0) {
      if (!teethRes.hadError) {
        emit(ctx, 'SYNTAX_ERROR', 'error', firstTok.line, firstTok.column, `牙位句 "${firstTok.text}" 缺少动作/赋值`, {
          endColumn: tokens[tokens.length - 1].endColumn,
          expected: 'tooth_type 或 <metric>=<value>',
          actual: tokens.slice(idx).map((t) => t.text).join(' '),
          fixSuggestion: '示例：16 pd=536/435 或 18 missing',
        });
      }
      continue;
    }

    const node: ToothStmtNode = {
      kind: 'tooth',
      mode: rowMode,
      teeth: teethRes.teeth,
      where,
      actions,
      line: tokens[0].line,
      column: tokens[0].column,
      endColumn: tokens[tokens.length - 1].endColumn,
    };
    ast.statements.push(node);
  }

  return ast;
}

/** Alias kept for ergonomic migration across packages. */
export const parsePerioRuleDsl = parsePerioDsl;
