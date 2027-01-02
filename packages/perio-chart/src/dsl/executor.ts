import {
  buildChartData,
  isMolar,
  isUpperMolar,
  normalizePlaque,
  type BoolTriple,
  type PlaqueQuad,
  type ToothData,
  type ToothType,
} from '../types';
import {
  ALL_FDI_TEETH,
  ALL_PERIO_DSL_FIELDS,
  DEFAULT_DSL_LIMITS,
  DSL_EXTENSION_API_VERSION,
  DSL_MAJOR_VERSION,
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  KNOWN_DSL_EXTENSION_CAPABILITIES,
  KTW_LIMITS,
  MOB_LIMITS,
  NON_PROBABLE_TYPES,
  NORMAL_DEFAULTS,
  PD_LIMITS,
  normalizeGmValue,
  smokingTierFromCigs,
  type DslWriteMode,
  type PerioDslField,
  type PerioMetricField,
} from './constants';
import {
  type DefaultAssignment,
  type FurcAssignValue,
  type FurcTarget,
  type MetricListStmtNode,
  type SeqStmtNode,
  type ToothAction,
  type ToothStmtNode,
} from './ast';
import { cloneChartData, isToothEmpty, resetToothField } from './chartHelpers';
import { parsePerioDsl } from './parser';
import type {
  ApplyDslOptions,
  ApplyDslResult,
  ChartMeta,
  ChartPatchOp,
  DslBlockedOp,
  DslDiagnostic,
  DslDiagnosticCode,
  DslExtDeltaNode,
  DslExtStatementNode,
  DslExtValueNode,
  DslExtension,
  DslExtensionProvenance,
  DslWhereClause,
  DslWhereCondition,
  SiteCoord,
} from './types';

const KNOWN_CAPABILITIES_SET = new Set<string>(KNOWN_DSL_EXTENSION_CAPABILITIES);

/** Non-reversible deterministic 32-bit FNV-1a hex fingerprint for extension contexts. */
function hashRawTextFingerprint(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (ch + i) & 0xffff;
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return false;
}

function getDepthArray(tooth: ToothData, field: 'PD' | 'GM', side: 'buccal' | 'lingual'): [number | null, number | null, number | null] {
  if (field === 'PD') {
    return side === 'buccal' ? tooth.probing_depth_buccal : tooth.probing_depth_lingual;
  }
  return side === 'buccal' ? tooth.recession_buccal : tooth.recession_lingual;
}

function getBoolSide(tooth: ToothData, field: 'BOP' | 'SUP', side: 'buccal' | 'lingual'): BoolTriple | null {
  const val = field === 'BOP'
    ? (side === 'buccal' ? tooth.bleeding_buccal : tooth.bleeding_lingual)
    : (side === 'buccal' ? tooth.suppuration_buccal : tooth.suppuration_lingual);
  return Array.isArray(val) ? val : null;
}

function setBoolSide(tooth: ToothData, field: 'BOP' | 'SUP', side: 'buccal' | 'lingual', val: BoolTriple | null): void {
  const copy = val ? ([...val] as BoolTriple) : null;
  if (field === 'BOP') {
    if (side === 'buccal') tooth.bleeding_buccal = copy;
    else tooth.bleeding_lingual = copy;
  } else {
    if (side === 'buccal') tooth.suppuration_buccal = copy;
    else tooth.suppuration_lingual = copy;
  }
}

function getFurcSide(tooth: ToothData, side: 'buccal' | 'lingual'): Array<number | null> | null {
  const val = side === 'buccal' ? tooth.furcation_buccal : tooth.furcation_lingual;
  return Array.isArray(val) ? val : null;
}

function ensureFurcArray(tooth: ToothData, fdi: number, side: 'buccal' | 'lingual'): Array<number | null> {
  const expectedLen = side === 'lingual' && isUpperMolar(fdi) ? 2 : 1;
  const cur = getFurcSide(tooth, side);
  const next: Array<number | null> = cur ? [...cur] : [];
  while (next.length < expectedLen) next.push(null);
  return next.slice(0, expectedLen);
}

function clearToothAllMetrics(tooth: ToothData): boolean {
  const hadData = !isToothEmpty(tooth);
  tooth.mobility = null;
  tooth.probing_depth_buccal = [null, null, null];
  tooth.probing_depth_lingual = [null, null, null];
  tooth.recession_buccal = [null, null, null];
  tooth.recession_lingual = [null, null, null];
  tooth.bleeding_buccal = null;
  tooth.bleeding_lingual = null;
  tooth.suppuration_buccal = null;
  tooth.suppuration_lingual = null;
  tooth.plaque = [null, null, null, null];
  tooth.furcation_buccal = null;
  tooth.furcation_lingual = null;
  tooth.keratinized_tissue_width = null;
  return hadData;
}

function compareValue(lhs: number | boolean, op: DslWhereCondition['op'], rhs: number | boolean): boolean {
  switch (op) {
    case '=':
      return lhs === rhs;
    case '!=':
      return lhs !== rhs;
    case '>':
      return typeof lhs === 'number' && typeof rhs === 'number' && lhs > rhs;
    case '>=':
      return typeof lhs === 'number' && typeof rhs === 'number' && lhs >= rhs;
    case '<':
      return typeof lhs === 'number' && typeof rhs === 'number' && lhs < rhs;
    case '<=':
      return typeof lhs === 'number' && typeof rhs === 'number' && lhs <= rhs;
  }
}

function toothMatchesCondition(tooth: ToothData, cond: DslWhereCondition, site?: SiteCoord): boolean {
  switch (cond.field) {
    case 'PD':
    case 'GM': {
      if (site) {
        const v = getDepthArray(tooth, cond.field, site.side)[site.index];
        return v != null && compareValue(v, cond.op, cond.value);
      }
      const all = [...getDepthArray(tooth, cond.field, 'buccal'), ...getDepthArray(tooth, cond.field, 'lingual')];
      if (cond.op === '!=') return all.some((v) => v != null && v !== cond.value);
      return all.some((v) => v != null && compareValue(v, cond.op, cond.value));
    }
    case 'KTW':
      return tooth.keratinized_tissue_width != null && compareValue(tooth.keratinized_tissue_width, cond.op, cond.value);
    case 'MOB':
      return tooth.mobility != null && compareValue(tooth.mobility, cond.op, cond.value);
    case 'FURC': {
      const all = [...(tooth.furcation_buccal ?? []), ...(tooth.furcation_lingual ?? [])];
      if (cond.op === '!=') return all.some((v) => v != null && v !== cond.value);
      return all.some((v) => v != null && compareValue(v, cond.op, cond.value));
    }
    case 'BOP':
    case 'SUP': {
      if (site) {
        const arr = getBoolSide(tooth, cond.field, site.side);
        if (!arr) return false;
        return compareValue(arr[site.index], cond.op, cond.value);
      }
      const b = getBoolSide(tooth, cond.field, 'buccal');
      const l = getBoolSide(tooth, cond.field, 'lingual');
      const vals: boolean[] = [];
      if (b) vals.push(...b);
      if (l) vals.push(...l);
      if (vals.length === 0) return false;
      if (cond.op === '=') return vals.some((v) => v === cond.value);
      return vals.every((v) => v !== cond.value);
    }
    case 'PI': {
      const plq = normalizePlaque(tooth.plaque);
      if (site) {
        const piIdx = site.side === 'buccal' ? site.index : site.index === 0 ? 0 : site.index === 2 ? 2 : 3;
        const v = plq[piIdx];
        if (v === null) return false;
        return compareValue(v, cond.op, cond.value);
      }
      const examined = plq.filter((v): v is boolean => v !== null);
      if (examined.length === 0) return false;
      if (cond.op === '=') return examined.some((v) => v === cond.value);
      return examined.every((v) => v !== cond.value);
    }
  }
}

function matchesWhere(tooth: ToothData, where: DslWhereClause | undefined, site?: SiteCoord): boolean {
  if (!where || where.conditions.length === 0) return true;
  return where.conditions.every((cond) => toothMatchesCondition(tooth, cond, site));
}

function getBounds(field: 'PD' | 'GM' | 'KTW'): { min: number; max: number } {
  if (field === 'PD') return { min: PD_LIMITS.minMm, max: PD_LIMITS.maxMm };
  if (field === 'GM') return { min: GM_SIGN_CONTRACT.minMm, max: GM_SIGN_CONTRACT.maxMm };
  return { min: KTW_LIMITS.minMm, max: KTW_LIMITS.maxMm };
}

function patchKey(fdi: number, field: keyof ToothData, index?: number): string {
  return index === undefined ? `${fdi}.${field}` : `${fdi}.${field}.${index}`;
}

/**
 * Deterministic 5-stage executor for PerioDSL 2.0.
 * Zero eval; zero dynamic regex; zero built-in extension logic (extensions must be opt-in).
 * Enforces `MODE_CONFLICT`, `SCOPE_CONFLICT`, hard numeric bounds (no clamping),
 * single-side BOP/SUP unexamined state, tri-state PI, and atomic commit.
 */
export function applyPerioDsl(rawText: string, options: ApplyDslOptions = {}): ApplyDslResult {
  const mode = options.mode ?? 'strict';
  const policy = options.policy ?? 'allow-ovr';
  const atomic = options.atomic !== false;
  const maxPatchOps = options.limits?.maxPatchOps ?? DEFAULT_DSL_LIMITS.maxPatchOps;
  const rawExtensions = options.extensions ?? [];

  const baseChartSnapshot = buildChartData(options.baseChart, { legacyZeroBlank: false });
  const chart = cloneChartData(baseChartSnapshot);
  const baseMeta: ChartMeta = { ...(options.baseMeta ?? {}) };
  const resultMeta: ChartMeta = { ...baseMeta };

  const diagnostics: DslDiagnostic[] = [];
  const blockedOps: DslBlockedOp[] = [];
  const lineByCell = new Map<string, number>();

  const emit = (
    diagCode: DslDiagnosticCode,
    severity: 'error' | 'warning' | 'info',
    line: number,
    column: number,
    message: string,
    extra?: Partial<Pick<DslDiagnostic, 'tooth' | 'field' | 'extensionId' | 'expected' | 'actual' | 'fixSuggestion'>>,
  ) => {
    diagnostics.push({ code: diagCode, severity, line, column, message, ...extra });
  };

  // Validate mounted extensions up front (fail-closed version & capability checks).
  const extMap = new Map<string, DslExtension>();
  const extensions: DslExtension[] = [];
  for (const ext of rawExtensions) {
    const extId = ext.manifest?.id;
    if (!extId || ext.manifest.extApiVersion !== DSL_EXTENSION_API_VERSION) {
      emit(
        'EXTENSION_INCOMPATIBLE',
        'error',
        1,
        1,
        `扩展 "${extId ?? '(unknown)'}" 接口版本（${ext.manifest?.extApiVersion}）与核心（v${DSL_EXTENSION_API_VERSION}）不兼容`,
        {
          extensionId: extId,
          expected: `extApiVersion=${DSL_EXTENSION_API_VERSION}`,
          actual: `extApiVersion=${String(ext.manifest?.extApiVersion)}`,
        },
      );
      continue;
    }
    const unknownCaps = ext.manifest.capabilities.filter((cap) => !KNOWN_CAPABILITIES_SET.has(cap));
    if (unknownCaps.length > 0) {
      emit(
        'EXTENSION_INCOMPATIBLE',
        'error',
        1,
        1,
        `扩展 "${extId}" 声明了未知能力：${unknownCaps.join(', ')}，已拒绝加载`,
        {
          extensionId: extId,
          expected: KNOWN_DSL_EXTENSION_CAPABILITIES.join(','),
          actual: unknownCaps.join(','),
        },
      );
      continue;
    }
    if (extMap.has(extId)) {
      emit(
        'EXTENSION_CONFLICT',
        'error',
        1,
        1,
        `扩展 "${extId}" 被重复挂载（同一 ID 仅允许激活一个版本）`,
        { extensionId: extId },
      );
      continue;
    }
    extMap.set(extId, ext);
    extensions.push(ext);
  }

  const ast = parsePerioDsl(rawText, {
    mode,
    allowDecimalRounding: options.allowDecimalRounding,
    extensions,
    limits: options.limits,
  });
  diagnostics.push(...ast.diagnostics);

  // Track which extensions actually wrote cells and on which teeth (for provenance).
  const extProvenanceTracker = new Map<string, { teeth: Set<number>; count: number; summaries: string[] }>();
  const noteExtensionWrite = (extId: string, fdi: number, count = 1) => {
    let rec = extProvenanceTracker.get(extId);
    if (!rec) {
      rec = { teeth: new Set(), count: 0, summaries: [] };
      extProvenanceTracker.set(extId, rec);
    }
    rec.teeth.add(fdi);
    rec.count += count;
  };

  // Validate optional host defaultPdValue strictly (NO clamping).
  if (options.defaultPdValue !== undefined) {
    if (!Number.isInteger(options.defaultPdValue) || options.defaultPdValue < PD_LIMITS.minMm || options.defaultPdValue > PD_LIMITS.maxMm) {
      emit(
        'VALUE_OUT_OF_RANGE',
        'error',
        1,
        1,
        `defaultPdValue (${options.defaultPdValue}) 超出 PD 合法范围 ${PD_LIMITS.minMm}..${PD_LIMITS.maxMm}`,
        {
          field: 'PD',
          expected: `${PD_LIMITS.minMm}..${PD_LIMITS.maxMm} 整数`,
          actual: String(options.defaultPdValue),
        },
      );
    }
  }

  // Initialize extension states per call with a PII-free read-only context.
  const extStates = new Map<string, unknown>();
  const rawTextHash = hashRawTextFingerprint(rawText);
  const execCtx = {
    dslVersion: DSL_MAJOR_VERSION,
    rawTextHash,
    seed: options.seed,
    baseChart: cloneChartData(baseChartSnapshot),
    baseMeta: { ...baseMeta },
  };
  for (const ext of extensions) {
    if (ext.createExecutionState) {
      try {
        extStates.set(ext.manifest.id, ext.createExecutionState(execCtx));
      } catch (err) {
        emit(
          'EXTENSION_EXECUTION_ERROR',
          'error',
          1,
          1,
          `扩展 "${ext.manifest.id}" 初始化失败：${err instanceof Error ? err.message : String(err)}`,
          { extensionId: ext.manifest.id },
        );
      }
    }
  }

  // =========================================================================
  // Stage 1: Directives, MODE_CONFLICT, SCOPE_CONFLICT, SKIP
  // =========================================================================
  const uiTeeth = options.uiScopeTeeth && options.uiScopeTeeth.length > 0 ? new Set(options.uiScopeTeeth) : null;
  const uiFields = options.uiScopeFields && options.uiScopeFields.length > 0 ? new Set(options.uiScopeFields) : null;

  let docMode: DslWriteMode = options.defaultWriteMode ?? 'keep';
  let scopeTeethSet: Set<number> = uiTeeth ? new Set(uiTeeth) : new Set(ALL_FDI_TEETH);
  let scopeFieldsSet: Set<PerioDslField> = uiFields ? new Set(uiFields) : new Set(ALL_PERIO_DSL_FIELDS);

  const skipMap = new Map<number, Set<PerioDslField>>();
  const markSkip = (fdi: number, fields: readonly PerioDslField[]) => {
    let set = skipMap.get(fdi);
    if (!set) {
      set = new Set();
      skipMap.set(fdi, set);
    }
    for (const f of fields) set.add(f);
  };
  const isSkipped = (fdi: number, field: PerioDslField): boolean => skipMap.get(fdi)?.has(field) ?? false;

  const explicitMetaKeys = new Set<keyof ChartMeta>();
  const metaStmtLine: Partial<Record<keyof ChartMeta, { line: number; column: number }>> = {};

  for (const stmt of ast.statements) {
    if (stmt.kind === 'meta') {
      Object.assign(resultMeta, stmt.patch);
      for (const key of Object.keys(stmt.patch) as Array<keyof ChartMeta>) {
        explicitMetaKeys.add(key);
        metaStmtLine[key] = { line: stmt.line, column: stmt.column };
      }
      continue;
    }
    if (stmt.kind === 'mode') {
      if (policy === 'keep-only' && stmt.mode === 'ovr') {
        const msg = '当前 UI 策略为「仅填空」，禁止文档级 @mode ovr 覆盖已有数据';
        emit('MODE_CONFLICT', 'error', stmt.line, stmt.column, msg, {
          expected: '@mode keep 或切换 UI 为允许覆盖',
          actual: '@mode ovr',
          fixSuggestion: '将 UI 切换为「允许覆盖」模式，或移除 @mode ovr',
        });
        blockedOps.push({ line: stmt.line, column: stmt.column, reason: 'MODE_CONFLICT', message: msg });
        continue;
      }
      docMode = stmt.mode;
      continue;
    }
    if (stmt.kind === 'scope') {
      if (stmt.hasTeeth && stmt.teeth) {
        if (uiTeeth) {
          const outside = stmt.teeth.filter((t) => !uiTeeth.has(t));
          if (outside.length > 0) {
            const msg = `@scope teeth 包含超出宿主锁定范围的牙位：${outside.join(',')}`;
            emit('SCOPE_CONFLICT', 'error', stmt.line, stmt.column, msg, {
              expected: `仅限 ${[...uiTeeth].join(',')}`,
              actual: stmt.teeth.join(','),
              fixSuggestion: '移除超出锁定范围的牙位或调整宿主锁定范围',
            });
            blockedOps.push({ line: stmt.line, column: stmt.column, reason: 'SCOPE_CONFLICT', message: msg });
          }
          scopeTeethSet = new Set(stmt.teeth.filter((t) => uiTeeth.has(t)));
        } else {
          scopeTeethSet = new Set(stmt.teeth);
        }
      }
      if (stmt.hasFields && stmt.fields) {
        if (uiFields) {
          const outside = stmt.fields.filter((f) => !uiFields.has(f));
          if (outside.length > 0) {
            const msg = `@scope fields 包含超出宿主锁定范围的指标：${outside.join(',')}`;
            emit('SCOPE_CONFLICT', 'error', stmt.line, stmt.column, msg, {
              expected: `仅限 ${[...uiFields].join(',')}`,
              actual: stmt.fields.join(','),
              fixSuggestion: '移除超出锁定范围的指标或调整宿主锁定范围',
            });
            blockedOps.push({ line: stmt.line, column: stmt.column, reason: 'SCOPE_CONFLICT', message: msg });
          }
          scopeFieldsSet = new Set(stmt.fields.filter((f) => uiFields.has(f)));
        } else {
          scopeFieldsSet = new Set(stmt.fields);
        }
      }
      continue;
    }
    if (stmt.kind === 'skip') {
      for (const fdi of stmt.teeth) markSkip(fdi, stmt.fields);
      continue;
    }

    // Check inline @ovr conflict against policy: 'keep-only'
    if (
      (stmt.kind === 'tooth' || stmt.kind === 'metric_list' || stmt.kind === 'seq')
      && stmt.mode === 'ovr'
      && policy === 'keep-only'
    ) {
      const msg = '当前 UI 策略为「仅填空」，行内 @ovr 与策略冲突，已阻断整份提交';
      emit('MODE_CONFLICT', 'error', stmt.line, stmt.column, msg, {
        expected: '仅填空模式禁止 @ovr',
        actual: '@ovr',
        fixSuggestion: '点击「切换为允许覆盖」或去掉 @ovr',
      });
      blockedOps.push({ line: stmt.line, column: stmt.column, reason: 'MODE_CONFLICT', message: msg });
    }
  }

  // Cross-statement @meta consistency & automatic folding (Decision 2B).
  if (explicitMetaKeys.has('cigs') && resultMeta.cigs != null) {
    const folded = smokingTierFromCigs(resultMeta.cigs);
    if (explicitMetaKeys.has('smoking') && resultMeta.smoking && resultMeta.smoking !== folded) {
      const pos = metaStmtLine.cigs ?? metaStmtLine.smoking ?? { line: 1, column: 1 };
      emit(
        'META_CONFLICT',
        'error',
        pos.line,
        pos.column,
        `@meta smoking=${resultMeta.smoking} 与 cigs=${resultMeta.cigs}（对应 ${folded}）矛盾`,
        {
          expected: `smoking=${folded}`,
          actual: `smoking=${resultMeta.smoking} cigs=${resultMeta.cigs}`,
          fixSuggestion: `移除冗余 smoking 或将其改为 smoking=${folded}`,
        },
      );
    } else if (!explicitMetaKeys.has('smoking')) {
      resultMeta.smoking = folded;
    }
  }
  if (explicitMetaKeys.has('hba1c') && resultMeta.hba1c != null) {
    if (explicitMetaKeys.has('systemic') && resultMeta.systemic === 'none') {
      const pos = metaStmtLine.hba1c ?? metaStmtLine.systemic ?? { line: 1, column: 1 };
      emit(
        'META_CONFLICT',
        'error',
        pos.line,
        pos.column,
        `@meta systemic=none 与 hba1c=${resultMeta.hba1c} 矛盾`,
        {
          expected: 'systemic=present',
          actual: `systemic=none hba1c=${resultMeta.hba1c}`,
          fixSuggestion: '将 systemic 改为 present 或清除 hba1c=_',
        },
      );
    } else if (!explicitMetaKeys.has('systemic')) {
      resultMeta.systemic = 'present';
    }
  }

  // Optional reset of scoped fields prior to rule application.
  if (options.resetScopedFields) {
    for (const fdi of scopeTeethSet) {
      const tooth = chart[String(fdi)];
      if (!tooth) continue;
      for (const field of scopeFieldsSet) {
        resetToothField(tooth, field);
        lineByCell.set(patchKey(fdi, field === 'TYPE' ? 'tooth_type' : 'mobility'), 1);
      }
    }
  }

  // Track assigned cells/sides so Stage 4 (default) and Stage 5 (preset normal)
  // never refill explicitly assigned or explicitly cleared (`_`) positions.
  const assigned = new Set<string>();
  const mentionedTeeth = new Set<number>();
  const touchedFields = new Set<PerioMetricField>();

  const recordLine = (fdi: number, field: keyof ToothData, line: number, index?: number) => {
    lineByCell.set(patchKey(fdi, field, index), line);
  };

  const checkInScope = (fdi: number, field: PerioDslField, line: number, col: number): boolean => {
    if (!scopeTeethSet.has(fdi) || !scopeFieldsSet.has(field)) {
      emit('OUT_OF_SCOPE', 'warning', line, col, `${fdi} 牙 ${field} 超出当前作用域，已跳过`, {
        tooth: fdi,
        field,
      });
      return false;
    }
    if (isSkipped(fdi, field)) {
      emit('SKIP_BLOCKED', 'warning', line, col, `${fdi} 牙 ${field} 已被 skip 跳过`, {
        tooth: fdi,
        field,
      });
      return false;
    }
    return true;
  };

  const resolveEffectiveMode = (stmtMode: DslWriteMode | undefined): DslWriteMode => {
    if (stmtMode) return stmtMode;
    return docMode;
  };

  const validateResolvedNumeric = (
    extId: string,
    field: 'PD' | 'GM' | 'MOB' | 'FURC' | 'KTW',
    val: unknown,
    fdi: number,
    line: number,
    column: number,
  ): number | null => {
    if (typeof val !== 'number' || !Number.isFinite(val) || !Number.isInteger(val)) {
      emit(
        'EXTENSION_VALUE_OUT_OF_RANGE',
        'error',
        line,
        column,
        `扩展 "${extId}" 返回非法 ${field} 值 ${String(val)}（必须为有限整数），已原子阻断`,
        { tooth: fdi, field, extensionId: extId, actual: String(val) },
      );
      return null;
    }
    const min = field === 'PD' ? PD_LIMITS.minMm : field === 'GM' ? GM_SIGN_CONTRACT.minMm : field === 'MOB' ? MOB_LIMITS.min : field === 'FURC' ? FURC_LIMITS.min : KTW_LIMITS.minMm;
    const max = field === 'PD' ? PD_LIMITS.maxMm : field === 'GM' ? GM_SIGN_CONTRACT.maxMm : field === 'MOB' ? MOB_LIMITS.max : field === 'FURC' ? FURC_LIMITS.max : KTW_LIMITS.maxMm;
    if (val < min || val > max) {
      emit(
        'EXTENSION_VALUE_OUT_OF_RANGE',
        'error',
        line,
        column,
        `扩展 "${extId}" 返回值 ${val} 超出 ${field} 允许范围 [${min}, ${max}]，已原子阻断（禁止 clamp）`,
        { tooth: fdi, field, extensionId: extId, expected: `${min}..${max} 整数`, actual: String(val) },
      );
      return null;
    }
    return field === 'GM' ? normalizeGmValue(val) : (val === 0 ? 0 : val);
  };

  const resolveExtValue = (
    val: DslExtValueNode,
    fdi: number,
    field: PerioMetricField,
    purpose: 'explicit' | 'default' | 'autofill',
    line: number,
    column: number,
    side?: 'buccal' | 'lingual',
    siteIndex?: 0 | 1 | 2 | 3,
  ): number | boolean | null | undefined => {
    const ext = extMap.get(val.extensionId);
    if (!ext?.resolveValue) {
      emit(
        'EXTENSION_INCOMPATIBLE',
        'error',
        line,
        column,
        `扩展 "${val.extensionId}" 未提供 resolveValue 实现`,
        { tooth: fdi, field, extensionId: val.extensionId },
      );
      return undefined;
    }
    try {
      return ext.resolveValue({
        value: val,
        state: extStates.get(val.extensionId),
        fdi,
        field,
        side,
        siteIndex,
        purpose,
      });
    } catch (err) {
      emit(
        'EXTENSION_EXECUTION_ERROR',
        'error',
        line,
        column,
        `扩展 "${val.extensionId}" 计算值异常：${err instanceof Error ? err.message : String(err)}`,
        { tooth: fdi, field, extensionId: val.extensionId },
      );
      return undefined;
    }
  };

  const resolveExtDelta = (
    val: DslExtDeltaNode,
    fdi: number,
    field: 'PD' | 'GM' | 'KTW',
    line: number,
    column: number,
    side?: 'buccal' | 'lingual',
    siteIndex?: 0 | 1 | 2,
  ): number | null => {
    const ext = extMap.get(val.extensionId);
    if (!ext?.resolveDelta) {
      emit(
        'EXTENSION_INCOMPATIBLE',
        'error',
        line,
        column,
        `扩展 "${val.extensionId}" 未提供 resolveDelta 实现`,
        { tooth: fdi, field, extensionId: val.extensionId },
      );
      return null;
    }
    try {
      const mag = ext.resolveDelta({
        value: val,
        state: extStates.get(val.extensionId),
        fdi,
        field,
        side,
        siteIndex,
      });
      if (typeof mag !== 'number' || !Number.isFinite(mag) || !Number.isInteger(mag) || mag < 0) {
        emit(
          'EXTENSION_VALUE_OUT_OF_RANGE',
          'error',
          line,
          column,
          `扩展 "${val.extensionId}" 返回非法相对增减幅度 ${String(mag)}（必须为非负整数），已原子阻断`,
          { tooth: fdi, field, extensionId: val.extensionId, actual: String(mag) },
        );
        return null;
      }
      return mag;
    } catch (err) {
      emit(
        'EXTENSION_EXECUTION_ERROR',
        'error',
        line,
        column,
        `扩展 "${val.extensionId}" 计算相对增减异常：${err instanceof Error ? err.message : String(err)}`,
        { tooth: fdi, field, extensionId: val.extensionId },
      );
      return null;
    }
  };

  // =========================================================================
  // Stage 2: Tooth types (missing / implant / crown / bridge / removable / natural)
  // =========================================================================
  const applyToothType = (
    fdi: number,
    nextType: ToothType,
    writeMode: DslWriteMode,
    line: number,
    col: number,
  ) => {
    if (!checkInScope(fdi, 'TYPE', line, col)) return;
    const tooth = chart[String(fdi)];
    const baseTooth = baseChartSnapshot[String(fdi)];
    if (!tooth || !baseTooth) return;

    if (writeMode === 'keep' && baseTooth.tooth_type !== 'natural' && baseTooth.tooth_type !== nextType) {
      emit('KEEP_SKIPPED', 'info', line, col, `${fdi} 牙已有牙型 "${baseTooth.tooth_type}"，@keep 保留`, {
        tooth: fdi,
        field: 'TYPE',
      });
      return;
    }

    if (nextType === 'missing') {
      if (writeMode === 'keep' && !isToothEmpty(baseTooth)) {
        emit('KEEP_SKIPPED', 'info', line, col, `${fdi} 牙已有测量记录，@keep 保留未标缺失`, {
          tooth: fdi,
          field: 'TYPE',
        });
        return;
      }
      const cleared = clearToothAllMetrics(tooth);
      if (cleared) {
        emit('MISSING_CLEARED', 'info', line, col, `${fdi} 牙标记为 missing，已清空全部指标为 null`, {
          tooth: fdi,
          field: 'TYPE',
        });
      }
    } else if (nextType === 'implant') {
      tooth.furcation_buccal = null;
      tooth.furcation_lingual = null;
    }

    tooth.tooth_type = nextType;
    recordLine(fdi, 'tooth_type', line);
    mentionedTeeth.add(fdi);
  };

  // Execute non-WHERE tooth type changes in Stage 2 first.
  for (const stmt of ast.statements) {
    if (stmt.kind !== 'tooth' || stmt.where) continue;
    const wm = resolveEffectiveMode(stmt.mode);
    for (const act of stmt.actions) {
      if (act.kind === 'tooth_type') {
        for (const fdi of stmt.teeth) {
          applyToothType(fdi, act.toothType, wm, act.line, act.column);
        }
      }
    }
  }

  // Helper to apply a single metric action to a tooth
  const applyDepthAction = (
    fdi: number,
    act: Extract<ToothAction, { kind: 'depth' }>,
    writeMode: DslWriteMode,
    where?: DslWhereClause,
  ) => {
    if (!checkInScope(fdi, act.field, act.line, act.column)) return;
    const tooth = chart[String(fdi)];
    const baseTooth = baseChartSnapshot[String(fdi)];
    if (!tooth || !baseTooth) return;
    if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
      emit('NON_PROBABLE_IGNORED', 'warning', act.line, act.column, `${fdi} 牙为 ${tooth.tooth_type}（非探诊牙），已跳过 ${act.field}`, {
        tooth: fdi,
        field: act.field,
      });
      return;
    }
    mentionedTeeth.add(fdi);
    touchedFields.add(act.field);
    const bounds = getBounds(act.field);
    const toothFieldKey = (side: 'buccal' | 'lingual'): keyof ToothData =>
      act.field === 'PD'
        ? (side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual')
        : (side === 'buccal' ? 'recession_buccal' : 'recession_lingual');

    const writeSite = (side: 'buccal' | 'lingual', index: 0 | 1 | 2, nextVal: number | null) => {
      if (where && !matchesWhere(tooth, where, { side, index })) return;
      const arr = getDepthArray(tooth, act.field, side);
      const baseArr = getDepthArray(baseTooth, act.field, side);
      const baseVal = options.resetScopedFields ? null : baseArr[index];
      if (writeMode === 'keep' && baseVal != null && baseVal !== nextVal) {
        emit('KEEP_SKIPPED', 'info', act.line, act.column, `${fdi} 牙 ${act.field} ${side}[${index}] 已有值 ${baseVal}，@keep 保留`, {
          tooth: fdi,
          field: act.field,
        });
        return;
      }
      arr[index] = nextVal;
      assigned.add(`${fdi}:${act.field}:${side}:${index}`);
      recordLine(fdi, toothFieldKey(side), act.line, index);
    };

    const val = act.value;
    if (val.kind === 'clear') {
      for (const s of act.sites) writeSite(s.side, s.index, null);
      return;
    }
    if (val.kind === 'exact') {
      for (const s of act.sites) writeSite(s.side, s.index, val.value);
      return;
    }
    if (val.kind === 'triple') {
      // Group sites by side and write index 0, 1, 2 anatomically [M, C, D]
      const sidesPresent = new Set(act.sites.map((s) => s.side));
      for (const side of sidesPresent) {
        for (const idx of [0, 1, 2] as const) {
          writeSite(side, idx, val.values[idx]);
        }
      }
      return;
    }
    if (val.kind === 'six') {
      for (const idx of [0, 1, 2] as const) {
        writeSite('buccal', idx, val.buccal[idx]);
        writeSite('lingual', idx, val.lingual[idx]);
      }
      return;
    }
    if (val.kind === 'delta') {
      for (const s of act.sites) {
        if (where && !matchesWhere(tooth, where, s)) continue;
        const arr = getDepthArray(tooth, act.field, s.side);
        const cur = arr[s.index];
        if (cur == null) {
          emit('DELTA_NO_BASE', 'warning', act.line, act.column, `${fdi} 牙 ${act.field} ${s.side}[${s.index}] 未录，跳过相对增减`, {
            tooth: fdi,
            field: act.field,
          });
          continue;
        }
        const computed = cur + val.sign * val.amount;
        if (computed < bounds.min || computed > bounds.max) {
          emit('VALUE_OUT_OF_RANGE', 'error', act.line, act.column, `${fdi} 牙 ${act.field} 相对增减后为 ${computed}，超出允许范围 ${bounds.min}..${bounds.max}`, {
            tooth: fdi,
            field: act.field,
            expected: `${bounds.min}..${bounds.max}`,
            actual: String(computed),
            fixSuggestion: '请减小增减幅度，核心引擎不做静默限幅',
          });
          continue;
        }
        arr[s.index] = act.field === 'GM' ? normalizeGmValue(computed) : computed;
        assigned.add(`${fdi}:${act.field}:${s.side}:${s.index}`);
        recordLine(fdi, toothFieldKey(s.side), act.line, s.index);
      }
      return;
    }
    if (val.kind === 'ext_value') {
      for (const s of act.sites) {
        const rawResolved = resolveExtValue(val, fdi, act.field, 'explicit', act.line, act.column, s.side, s.index);
        if (rawResolved === undefined) continue;
        if (rawResolved === null) {
          writeSite(s.side, s.index, null);
          noteExtensionWrite(val.extensionId, fdi);
          continue;
        }
        const checked = validateResolvedNumeric(val.extensionId, act.field, rawResolved, fdi, act.line, act.column);
        if (checked === null) continue;
        writeSite(s.side, s.index, checked);
        noteExtensionWrite(val.extensionId, fdi);
      }
      return;
    }
    if (val.kind === 'ext_delta') {
      for (const s of act.sites) {
        if (where && !matchesWhere(tooth, where, s)) continue;
        const arr = getDepthArray(tooth, act.field, s.side);
        const cur = arr[s.index];
        if (cur == null) {
          emit('DELTA_NO_BASE', 'warning', act.line, act.column, `${fdi} 牙 ${act.field} ${s.side}[${s.index}] 未录，跳过相对增减`, {
            tooth: fdi,
            field: act.field,
            extensionId: val.extensionId,
          });
          continue;
        }
        const mag = resolveExtDelta(val, fdi, act.field, act.line, act.column, s.side, s.index);
        if (mag === null) continue;
        const computed = cur + val.sign * mag;
        if (computed < bounds.min || computed > bounds.max) {
          emit(
            'EXTENSION_VALUE_OUT_OF_RANGE',
            'error',
            act.line,
            act.column,
            `扩展 "${val.extensionId}" 相对增减后 ${act.field} 为 ${computed}，超出允许范围 [${bounds.min}, ${bounds.max}]（禁止 clamp）`,
            { tooth: fdi, field: act.field, extensionId: val.extensionId, expected: `${bounds.min}..${bounds.max}`, actual: String(computed) },
          );
          continue;
        }
        arr[s.index] = act.field === 'GM' ? normalizeGmValue(computed) : computed;
        assigned.add(`${fdi}:${act.field}:${s.side}:${s.index}`);
        recordLine(fdi, toothFieldKey(s.side), act.line, s.index);
        noteExtensionWrite(val.extensionId, fdi);
      }
    }
  };

  const applyBoolSideFull = (
    fdi: number,
    field: 'BOP' | 'SUP',
    side: 'buccal' | 'lingual',
    nextSide: BoolTriple | null,
    writeMode: DslWriteMode,
    line: number,
    col: number,
  ) => {
    const tooth = chart[String(fdi)];
    const baseTooth = baseChartSnapshot[String(fdi)];
    if (!tooth || !baseTooth) return;
    const baseSide = options.resetScopedFields ? null : getBoolSide(baseTooth, field, side);
    const fk: keyof ToothData = field === 'BOP'
      ? (side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual')
      : (side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual');

    if (writeMode === 'keep' && baseSide !== null && !valuesEqual(baseSide, nextSide)) {
      emit('KEEP_SKIPPED', 'info', line, col, `${fdi} 牙 ${field}.${side === 'buccal' ? 'b' : 'l'} 已有检查结果，@keep 保留`, {
        tooth: fdi,
        field,
      });
      return;
    }
    setBoolSide(tooth, field, side, nextSide);
    assigned.add(`${fdi}:${field}:${side}`);
    for (const idx of [0, 1, 2]) assigned.add(`${fdi}:${field}:${side}:${idx}`);
    recordLine(fdi, fk, line);
  };

  const applyBoolSiteSingle = (
    fdi: number,
    field: 'BOP' | 'SUP',
    side: 'buccal' | 'lingual',
    index: 0 | 1 | 2,
    val: boolean,
    writeMode: DslWriteMode,
    line: number,
    col: number,
  ) => {
    const tooth = chart[String(fdi)];
    const baseTooth = baseChartSnapshot[String(fdi)];
    if (!tooth || !baseTooth) return;
    const baseSide = options.resetScopedFields ? null : getBoolSide(baseTooth, field, side);
    const fk: keyof ToothData = field === 'BOP'
      ? (side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual')
      : (side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual');

    if (writeMode === 'keep' && baseSide !== null && baseSide[index] !== val) {
      emit('KEEP_SKIPPED', 'info', line, col, `${fdi} 牙 ${field} ${side}[${index}] 已有检查结果，@keep 保留`, {
        tooth: fdi,
        field,
      });
      return;
    }
    // Single-side unexamined invariant: initialize ONLY this side; never touch the opposite side.
    const curSide = getBoolSide(tooth, field, side);
    const nextSide: BoolTriple = curSide ? [...curSide] : [false, false, false];
    nextSide[index] = val;
    setBoolSide(tooth, field, side, nextSide);
    assigned.add(`${fdi}:${field}:${side}`);
    assigned.add(`${fdi}:${field}:${side}:${index}`);
    recordLine(fdi, fk, line, index);
  };

  const applyBoolSideAction = (
    fdi: number,
    act: Extract<ToothAction, { kind: 'bool_side' }>,
    writeMode: DslWriteMode,
    where?: DslWhereClause,
  ) => {
    if (!checkInScope(fdi, act.field, act.line, act.column)) return;
    const tooth = chart[String(fdi)];
    if (!tooth) return;
    if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
      emit('NON_PROBABLE_IGNORED', 'warning', act.line, act.column, `${fdi} 牙为 ${tooth.tooth_type}（非探诊牙），已跳过 ${act.field}`, {
        tooth: fdi,
        field: act.field,
      });
      return;
    }
    mentionedTeeth.add(fdi);
    touchedFields.add(act.field);
    const val = act.value;
    if (val.kind === 'ext_value') {
      for (const s of act.sites) {
        if (where && !matchesWhere(tooth, where, s)) continue;
        const resolved = resolveExtValue(val, fdi, act.field, 'explicit', act.line, act.column, s.side, s.index);
        if (resolved === undefined) continue;
        if (typeof resolved !== 'boolean') {
          emit(
            'EXTENSION_VALUE_OUT_OF_RANGE',
            'error',
            act.line,
            act.column,
            `扩展 "${val.extensionId}" 返回非法 ${act.field} 布尔值 ${String(resolved)}`,
            { tooth: fdi, field: act.field, extensionId: val.extensionId, actual: String(resolved) },
          );
          continue;
        }
        applyBoolSiteSingle(fdi, act.field, s.side, s.index, resolved, writeMode, act.line, act.column);
        noteExtensionWrite(val.extensionId, fdi);
      }
      return;
    }

    if (val.kind === 'clear') {
      if (act.sideSel === 'b') applyBoolSideFull(fdi, act.field, 'buccal', null, writeMode, act.line, act.column);
      else if (act.sideSel === 'l') applyBoolSideFull(fdi, act.field, 'lingual', null, writeMode, act.line, act.column);
      else {
        applyBoolSideFull(fdi, act.field, 'buccal', null, writeMode, act.line, act.column);
        applyBoolSideFull(fdi, act.field, 'lingual', null, writeMode, act.line, act.column);
      }
      return;
    }

    if (val.kind === 'pair') {
      applyBoolSideFull(fdi, act.field, 'buccal', val.buccal, writeMode, act.line, act.column);
      applyBoolSideFull(fdi, act.field, 'lingual', val.lingual, writeMode, act.line, act.column);
      return;
    }

    if (val.kind === 'triple') {
      const targetSide = act.sideSel === 'b' ? 'buccal' : 'lingual';
      applyBoolSideFull(fdi, act.field, targetSide, val.values, writeMode, act.line, act.column);
      return;
    }

    // val.kind === 'all'
    if (where) {
      for (const s of act.sites) {
        if (matchesWhere(tooth, where, s)) {
          applyBoolSiteSingle(fdi, act.field, s.side, s.index, val.value, writeMode, act.line, act.column);
        }
      }
      return;
    }

    if (act.sideSel === 'all') {
      const triple: BoolTriple = [val.value, val.value, val.value];
      applyBoolSideFull(fdi, act.field, 'buccal', triple, writeMode, act.line, act.column);
      applyBoolSideFull(fdi, act.field, 'lingual', triple, writeMode, act.line, act.column);
    } else if (act.sideSel === 'b') {
      applyBoolSideFull(fdi, act.field, 'buccal', [val.value, val.value, val.value], writeMode, act.line, act.column);
    } else if (act.sideSel === 'l') {
      applyBoolSideFull(fdi, act.field, 'lingual', [val.value, val.value, val.value], writeMode, act.line, act.column);
    } else {
      for (const s of act.sites) {
        applyBoolSiteSingle(fdi, act.field, s.side, s.index, val.value, writeMode, act.line, act.column);
      }
    }
  };

  const applyPiAction = (
    fdi: number,
    act: Extract<ToothAction, { kind: 'pi' }>,
    writeMode: DslWriteMode,
    where?: DslWhereClause,
  ) => {
    if (!checkInScope(fdi, 'PI', act.line, act.column)) return;
    const tooth = chart[String(fdi)];
    const baseTooth = baseChartSnapshot[String(fdi)];
    if (!tooth || !baseTooth) return;
    if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
      emit('NON_PROBABLE_IGNORED', 'warning', act.line, act.column, `${fdi} 牙为 ${tooth.tooth_type}（非探诊牙），已跳过 PI`, {
        tooth: fdi,
        field: 'PI',
      });
      return;
    }
    mentionedTeeth.add(fdi);
    touchedFields.add('PI');
    const cur = [...normalizePlaque(tooth.plaque)] as PlaqueQuad;
    const basePlq = options.resetScopedFields ? ([null, null, null, null] as PlaqueQuad) : normalizePlaque(baseTooth.plaque);
    const indices = act.indices ?? [0, 1, 2, 3];
    const val = act.value;
    const writePiIdx = (idx: 0 | 1 | 2 | 3, nextV: boolean | null) => {
      if (where) {
        // Map PI index [M,B,D,L] to corresponding PD/BOP site(s) for WHERE evaluation.
        const matchingSites: SiteCoord[] =
          idx === 0 ? [{ side: 'buccal', index: 0 }, { side: 'lingual', index: 0 }]
            : idx === 1 ? [{ side: 'buccal', index: 1 }]
              : idx === 2 ? [{ side: 'buccal', index: 2 }, { side: 'lingual', index: 2 }]
                : [{ side: 'lingual', index: 1 }];
        if (!matchingSites.some((s) => matchesWhere(tooth, where, s))) return;
      }
      if (writeMode === 'keep' && basePlq[idx] !== null && basePlq[idx] !== nextV) {
        emit('KEEP_SKIPPED', 'info', act.line, act.column, `${fdi} 牙 PI[${idx}] 已有检查结果，@keep 保留`, {
          tooth: fdi,
          field: 'PI',
        });
        return;
      }
      cur[idx] = nextV;
      assigned.add(`${fdi}:PI:${idx}`);
      recordLine(fdi, 'plaque', act.line, idx);
    };

    if (val.kind === 'ext_value') {
      for (const idx of indices) {
        const resolved = resolveExtValue(val, fdi, 'PI', 'explicit', act.line, act.column, undefined, idx);
        if (resolved === undefined) continue;
        if (resolved !== null && typeof resolved !== 'boolean') {
          emit(
            'EXTENSION_VALUE_OUT_OF_RANGE',
            'error',
            act.line,
            act.column,
            `扩展 "${val.extensionId}" 返回非法 PI 值 ${String(resolved)}`,
            { tooth: fdi, field: 'PI', extensionId: val.extensionId, actual: String(resolved) },
          );
          continue;
        }
        writePiIdx(idx, resolved);
        noteExtensionWrite(val.extensionId, fdi);
      }
      tooth.plaque = cur;
      return;
    }

    if (val.kind === 'clear') {
      for (const idx of indices) writePiIdx(idx, null);
    } else if (val.kind === 'all') {
      for (const idx of indices) writePiIdx(idx, val.value);
    } else if (val.kind === 'quad') {
      for (const idx of [0, 1, 2, 3] as const) writePiIdx(idx, val.values[idx]);
    }
    tooth.plaque = cur;
  };

  const applyFurcValue = (
    fdi: number,
    target: FurcTarget | null,
    val: FurcAssignValue | DslExtValueNode,
    writeMode: DslWriteMode,
    line: number,
    col: number,
  ) => {
    if (!checkInScope(fdi, 'FURC', line, col)) return;
    const tooth = chart[String(fdi)];
    const baseTooth = baseChartSnapshot[String(fdi)];
    if (!tooth || !baseTooth) return;

    if (tooth.tooth_type === 'implant') {
      emit('IMPLANT_FURC_BLOCKED', 'error', line, col, `种植体 ${fdi} 无根分叉，禁止写入 FURC`, {
        tooth: fdi,
        field: 'FURC',
        expected: '天然牙或冠修复磨牙',
        actual: `${fdi} (implant)`,
        fixSuggestion: `移除对种植体 ${fdi} 的 FURC 赋值`,
      });
      return;
    }
    if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
      emit('NON_PROBABLE_IGNORED', 'warning', line, col, `${fdi} 牙为 ${tooth.tooth_type}，已跳过 FURC`, {
        tooth: fdi,
        field: 'FURC',
      });
      return;
    }
    if (!isMolar(fdi)) {
      emit('SINGLE_ROOT_FURC_BLOCKED', 'error', line, col, `${fdi} 牙为非磨牙，禁止写入 FURC`, {
        tooth: fdi,
        field: 'FURC',
        expected: '磨牙（16-18, 26-28, 36-38, 46-48）',
        actual: String(fdi),
        fixSuggestion: `移除对非磨牙 ${fdi} 的 FURC 赋值`,
      });
      return;
    }

    const upper = isUpperMolar(fdi);
    if (!upper && (target === 'ml' || target === 'dl' || (val.kind === 'pair' && val.lingual.length === 2))) {
      emit('FURC_ENTRANCE_MISMATCH', 'error', line, col, `下颌磨牙 ${fdi} 舌侧仅 1 个入口（L），不支持 ML/DL 双入口`, {
        tooth: fdi,
        field: 'FURC',
        expected: 'furc.l=<0..4> 或 furc=<b>/<l>',
        actual: target ?? 'b/ml,dl',
        fixSuggestion: '下颌磨牙请改用 furc.l=... 或 furc=<b>/<l>',
      });
      return;
    }

    mentionedTeeth.add(fdi);
    touchedFields.add('FURC');

    const writeEntry = (side: 'buccal' | 'lingual', index: number, nextV: number | null) => {
      const baseArr = options.resetScopedFields ? null : getFurcSide(baseTooth, side);
      const baseVal = baseArr?.[index] ?? null;
      if (writeMode === 'keep' && baseVal != null && baseVal !== nextV) {
        emit('KEEP_SKIPPED', 'info', line, col, `${fdi} 牙 FURC ${side}[${index}] 已有值 ${baseVal}，@keep 保留`, {
          tooth: fdi,
          field: 'FURC',
        });
        return;
      }
      const arr = ensureFurcArray(tooth, fdi, side);
      arr[index] = nextV;
      const allNull = arr.every((v) => v === null);
      if (side === 'buccal') tooth.furcation_buccal = allNull ? null : arr;
      else tooth.furcation_lingual = allNull ? null : arr;
      assigned.add(`${fdi}:FURC:${side}:${index}`);
      recordLine(fdi, side === 'buccal' ? 'furcation_buccal' : 'furcation_lingual', line, index);
    };

    if (val.kind === 'ext_value') {
      const resolved = resolveExtValue(val, fdi, 'FURC', 'explicit', line, col);
      if (resolved === undefined) return;
      let checked: number | null = null;
      if (resolved !== null) {
        checked = validateResolvedNumeric(val.extensionId, 'FURC', resolved, fdi, line, col);
        if (checked === null) return;
      }
      if (target === 'b') writeEntry('buccal', 0, checked);
      else if (target === 'ml') writeEntry('lingual', 0, checked);
      else if (target === 'dl') writeEntry('lingual', 1, checked);
      else if (target === 'l') {
        writeEntry('lingual', 0, checked);
        if (upper) writeEntry('lingual', 1, checked);
      } else {
        writeEntry('buccal', 0, checked);
        writeEntry('lingual', 0, checked);
        if (upper) writeEntry('lingual', 1, checked);
      }
      noteExtensionWrite(val.extensionId, fdi);
      return;
    }

    if (val.kind === 'pair') {
      writeEntry('buccal', 0, val.buccal);
      if (upper) {
        if (val.lingual.length === 2) {
          writeEntry('lingual', 0, val.lingual[0]);
          writeEntry('lingual', 1, val.lingual[1]);
        } else {
          writeEntry('lingual', 0, val.lingual[0]);
          writeEntry('lingual', 1, val.lingual[0]);
        }
      } else {
        writeEntry('lingual', 0, val.lingual[0]);
      }
      return;
    }

    const v = val.kind === 'clear' ? null : val.value;
    if (target === 'b') {
      writeEntry('buccal', 0, v);
    } else if (target === 'ml') {
      writeEntry('lingual', 0, v);
    } else if (target === 'dl') {
      writeEntry('lingual', 1, v);
    } else if (target === 'l') {
      writeEntry('lingual', 0, v);
      if (upper) writeEntry('lingual', 1, v);
    } else {
      // null or 'all'
      writeEntry('buccal', 0, v);
      writeEntry('lingual', 0, v);
      if (upper) writeEntry('lingual', 1, v);
    }
  };

  const applyScalarAction = (
    fdi: number,
    act: Extract<ToothAction, { kind: 'mob' | 'ktw' }>,
    writeMode: DslWriteMode,
  ) => {
    const field: PerioMetricField = act.kind === 'mob' ? 'MOB' : 'KTW';
    if (!checkInScope(fdi, field, act.line, act.column)) return;
    const tooth = chart[String(fdi)];
    const baseTooth = baseChartSnapshot[String(fdi)];
    if (!tooth || !baseTooth) return;
    if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
      emit('NON_PROBABLE_IGNORED', 'warning', act.line, act.column, `${fdi} 牙为 ${tooth.tooth_type}，已跳过 ${field}`, {
        tooth: fdi,
        field,
      });
      return;
    }
    mentionedTeeth.add(fdi);
    touchedFields.add(field);

    const key: keyof ToothData = act.kind === 'mob' ? 'mobility' : 'keratinized_tissue_width';
    const cur = (act.kind === 'mob' ? tooth.mobility : tooth.keratinized_tissue_width) ?? null;
    const baseVal = options.resetScopedFields
      ? null
      : ((act.kind === 'mob' ? baseTooth.mobility : baseTooth.keratinized_tissue_width) ?? null);

    let nextVal: number | null = null;
    if (act.value !== null && typeof act.value === 'object' && act.value.kind === 'ext_value') {
      const resolved = resolveExtValue(act.value, fdi, field, 'explicit', act.line, act.column);
      if (resolved === undefined) return;
      if (resolved !== null) {
        const checked = validateResolvedNumeric(act.value.extensionId, field, resolved, fdi, act.line, act.column);
        if (checked === null) return;
        nextVal = checked;
      }
      noteExtensionWrite(act.value.extensionId, fdi);
    } else if (typeof act.value === 'number' || act.value === null) {
      nextVal = act.value;
    }
    if (act.kind === 'ktw' && act.delta) {
      if (cur == null) {
        emit('DELTA_NO_BASE', 'warning', act.line, act.column, `${fdi} 牙 KTW 未录，跳过相对增减`, {
          tooth: fdi,
          field: 'KTW',
        });
        return;
      }
      let mag: number;
      if ('kind' in act.delta && act.delta.kind === 'ext_delta') {
        const resolvedMag = resolveExtDelta(act.delta, fdi, 'KTW', act.line, act.column);
        if (resolvedMag === null) return;
        mag = resolvedMag;
        noteExtensionWrite(act.delta.extensionId, fdi);
      } else {
        mag = (act.delta as { sign: 1 | -1; amount: number }).amount;
      }
      const computed = cur + act.delta.sign * mag;
      if (computed < KTW_LIMITS.minMm || computed > KTW_LIMITS.maxMm) {
        emit(
          'kind' in act.delta && act.delta.kind === 'ext_delta' ? 'EXTENSION_VALUE_OUT_OF_RANGE' : 'VALUE_OUT_OF_RANGE',
          'error',
          act.line,
          act.column,
          `${fdi} 牙 KTW 相对增减后为 ${computed}，超出 ${KTW_LIMITS.minMm}..${KTW_LIMITS.maxMm}`,
          {
            tooth: fdi,
            field: 'KTW',
            extensionId: 'kind' in act.delta && act.delta.kind === 'ext_delta' ? act.delta.extensionId : undefined,
            expected: `${KTW_LIMITS.minMm}..${KTW_LIMITS.maxMm}`,
            actual: String(computed),
          },
        );
        return;
      }
      nextVal = computed;
    }

    if (writeMode === 'keep' && baseVal != null && baseVal !== nextVal) {
      emit('KEEP_SKIPPED', 'info', act.line, act.column, `${fdi} 牙 ${field} 已有值 ${baseVal}，@keep 保留`, {
        tooth: fdi,
        field,
      });
      return;
    }

    if (act.kind === 'mob') tooth.mobility = nextVal;
    else tooth.keratinized_tissue_width = nextVal;
    assigned.add(`${fdi}:${field}`);
    recordLine(fdi, key, act.line);
  };

  const executeToothStmt = (stmt: ToothStmtNode) => {
    const wm = resolveEffectiveMode(stmt.mode);
    for (const fdi of stmt.teeth) {
      const tooth = chart[String(fdi)];
      if (!tooth) continue;
      if (stmt.where) {
        // For tooth-level actions (mob, furc, ktw, tooth_type), evaluate whole-tooth match first.
        const hasToothLevel = stmt.actions.some((a) => a.kind === 'mob' || a.kind === 'furc' || a.kind === 'ktw' || a.kind === 'tooth_type');
        const toothMatched = hasToothLevel ? matchesWhere(tooth, stmt.where) : true;
        for (const act of stmt.actions) {
          if (act.kind === 'tooth_type') {
            if (toothMatched) applyToothType(fdi, act.toothType, wm, act.line, act.column);
          } else if (act.kind === 'depth') {
            applyDepthAction(fdi, act, wm, stmt.where);
          } else if (act.kind === 'bool_side') {
            applyBoolSideAction(fdi, act, wm, stmt.where);
          } else if (act.kind === 'pi') {
            applyPiAction(fdi, act, wm, stmt.where);
          } else if (act.kind === 'mob' || act.kind === 'ktw') {
            if (toothMatched) applyScalarAction(fdi, act, wm);
          } else if (act.kind === 'furc') {
            if (toothMatched) applyFurcValue(fdi, act.target, act.value, wm, act.line, act.column);
          }
        }
      } else {
        for (const act of stmt.actions) {
          if (act.kind === 'tooth_type') continue; // already executed in Stage 2
          if (act.kind === 'depth') applyDepthAction(fdi, act, wm);
          else if (act.kind === 'bool_side') applyBoolSideAction(fdi, act, wm);
          else if (act.kind === 'pi') applyPiAction(fdi, act, wm);
          else if (act.kind === 'mob' || act.kind === 'ktw') applyScalarAction(fdi, act, wm);
          else if (act.kind === 'furc') applyFurcValue(fdi, act.target, act.value, wm, act.line, act.column);
        }
      }
    }
  };

  const executeMetricListStmt = (stmt: MetricListStmtNode) => {
    const wm = resolveEffectiveMode(stmt.mode);
    for (const entry of stmt.entries) {
      if ('action' in entry) {
        const act = entry.action;
        if (act.kind === 'depth') applyDepthAction(entry.fdi, act, wm);
        else if (act.kind === 'bool_side') applyBoolSideAction(entry.fdi, act, wm);
        else if (act.kind === 'pi') applyPiAction(entry.fdi, act, wm);
        else if (act.kind === 'mob' || act.kind === 'ktw') applyScalarAction(entry.fdi, act, wm);
        else if (act.kind === 'furc') applyFurcValue(entry.fdi, act.target, act.value, wm, act.line, act.column);
      } else {
        if (!checkInScope(entry.fdi, stmt.metric, entry.line, entry.column)) continue;
        const tooth = chart[String(entry.fdi)];
        if (!tooth) continue;
        if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
          emit('NON_PROBABLE_IGNORED', 'warning', entry.line, entry.column, `${entry.fdi} 牙为 ${tooth.tooth_type}，已跳过 ${stmt.metric}`, {
            tooth: entry.fdi,
            field: stmt.metric,
          });
          continue;
        }
        mentionedTeeth.add(entry.fdi);
        touchedFields.add(stmt.metric);

        if (stmt.metric === 'PI') {
          const basePlq = options.resetScopedFields
            ? ([null, null, null, null] as PlaqueQuad)
            : normalizePlaque(baseChartSnapshot[String(entry.fdi)]?.plaque);
          const cur = [...normalizePlaque(tooth.plaque)] as PlaqueQuad;
          for (const idx of entry.plaqueIndices) {
            if (wm === 'keep' && basePlq[idx] !== null && basePlq[idx] !== entry.value) {
              emit('KEEP_SKIPPED', 'info', entry.line, entry.column, `${entry.fdi} 牙 PI[${idx}] 已有值，@keep 保留`, {
                tooth: entry.fdi,
                field: 'PI',
              });
              continue;
            }
            cur[idx] = entry.value;
            assigned.add(`${entry.fdi}:PI:${idx}`);
            recordLine(entry.fdi, 'plaque', entry.line, idx);
          }
          tooth.plaque = cur;
        } else if (stmt.metric === 'BOP' || stmt.metric === 'SUP') {
          if (entry.value === null) {
            if (entry.isWholeSideBopSup === 'b') applyBoolSideFull(entry.fdi, stmt.metric, 'buccal', null, wm, entry.line, entry.column);
            else if (entry.isWholeSideBopSup === 'l') applyBoolSideFull(entry.fdi, stmt.metric, 'lingual', null, wm, entry.line, entry.column);
            else if (entry.isWholeSideBopSup === 'all') {
              applyBoolSideFull(entry.fdi, stmt.metric, 'buccal', null, wm, entry.line, entry.column);
              applyBoolSideFull(entry.fdi, stmt.metric, 'lingual', null, wm, entry.line, entry.column);
            }
          } else if (entry.isWholeSideBopSup === 'b') {
            applyBoolSideFull(entry.fdi, stmt.metric, 'buccal', [entry.value, entry.value, entry.value], wm, entry.line, entry.column);
          } else if (entry.isWholeSideBopSup === 'l') {
            applyBoolSideFull(entry.fdi, stmt.metric, 'lingual', [entry.value, entry.value, entry.value], wm, entry.line, entry.column);
          } else if (entry.isWholeSideBopSup === 'all') {
            applyBoolSideFull(entry.fdi, stmt.metric, 'buccal', [entry.value, entry.value, entry.value], wm, entry.line, entry.column);
            applyBoolSideFull(entry.fdi, stmt.metric, 'lingual', [entry.value, entry.value, entry.value], wm, entry.line, entry.column);
          } else {
            for (const s of entry.sites) {
              applyBoolSiteSingle(entry.fdi, stmt.metric, s.side, s.index, entry.value, wm, entry.line, entry.column);
            }
          }
        }
      }
    }
  };

  const executeSeqStmt = (stmt: SeqStmtNode) => {
    const wm = resolveEffectiveMode(stmt.mode);
    const activeTeeth = stmt.teeth.filter((entry) => {
      const tooth = chart[String(entry.fdi)];
      if (!tooth) return false;
      if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) return false;
      if (stmt.metric === 'FURC' && (tooth.tooth_type === 'implant' || !isMolar(entry.fdi))) return false;
      return true;
    });

    const nTeeth = activeTeeth.length;
    const nTokens = stmt.tokens.length;
    if (nTokens < nTeeth) {
      emit('SEQ_LENGTH_MISMATCH', 'warning', stmt.line, stmt.column, `seq ${stmt.metric} 提供 ${nTokens} 个值，少于可用牙数 ${nTeeth}`, {
        field: stmt.metric,
        expected: `${nTeeth} 个值`,
        actual: `${nTokens} 个值`,
      });
    } else if (nTokens > nTeeth) {
      emit(
        'SEQ_LENGTH_MISMATCH',
        mode === 'strict' ? 'error' : 'warning',
        stmt.line,
        stmt.column,
        `seq ${stmt.metric} 提供 ${nTokens} 个值，超出可用牙数 ${nTeeth}`,
        {
          field: stmt.metric,
          expected: `${nTeeth} 个值`,
          actual: `${nTokens} 个值`,
        },
      );
    }

    const count = Math.min(nTeeth, nTokens);
    for (let i = 0; i < count; i += 1) {
      const entry = activeTeeth[i];
      const fdi = entry.fdi;
      const tok = stmt.tokens[i];
      const order: readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2] =
        stmt.direction === 'd2m'
          ? [2, 1, 0]
          : stmt.direction === 'flow' && entry.descending
            ? [2, 1, 0]
            : [0, 1, 2];

      if (!checkInScope(fdi, stmt.metric, tok.line, tok.column)) continue;
      const tooth = chart[String(fdi)];
      const baseTooth = baseChartSnapshot[String(fdi)];
      if (!tooth || !baseTooth) continue;
      mentionedTeeth.add(fdi);
      touchedFields.add(stmt.metric);

      const tv = tok.value;
      if (stmt.metric === 'PD' || stmt.metric === 'GM') {
        const writeOrderedTriple = (side: 'buccal' | 'lingual', rawVals: readonly [number | null, number | null, number | null]) => {
          const arr = getDepthArray(tooth, stmt.metric as 'PD' | 'GM', side);
          const baseArr = getDepthArray(baseTooth, stmt.metric as 'PD' | 'GM', side);
          const fk: keyof ToothData = stmt.metric === 'PD'
            ? (side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual')
            : (side === 'buccal' ? 'recession_buccal' : 'recession_lingual');
          for (let pos = 0; pos < 3; pos += 1) {
            const siteIdx = order[pos];
            const nextV = rawVals[pos];
            const baseV = options.resetScopedFields ? null : baseArr[siteIdx];
            if (wm === 'keep' && baseV != null && baseV !== nextV) {
              emit('KEEP_SKIPPED', 'info', tok.line, tok.column, `${fdi} 牙 ${stmt.metric} ${side}[${siteIdx}] 已有值，@keep 保留`, {
                tooth: fdi,
                field: stmt.metric,
              });
              continue;
            }
            arr[siteIdx] = nextV;
            assigned.add(`${fdi}:${stmt.metric}:${side}:${siteIdx}`);
            recordLine(fdi, fk, tok.line, siteIdx);
          }
        };
        if (tv.kind === 'depth_triple') {
          if (stmt.side === 'buccal' || stmt.side === 'both') writeOrderedTriple('buccal', tv.values);
          if (stmt.side === 'lingual' || stmt.side === 'both') writeOrderedTriple('lingual', tv.values);
        } else if (tv.kind === 'depth_six') {
          writeOrderedTriple('buccal', tv.buccal);
          writeOrderedTriple('lingual', tv.lingual);
        } else if (tv.kind === 'depth_scalar') {
          const triple: [number | null, number | null, number | null] = [tv.value, tv.value, tv.value];
          if (stmt.side === 'buccal' || stmt.side === 'both') writeOrderedTriple('buccal', triple);
          if (stmt.side === 'lingual' || stmt.side === 'both') writeOrderedTriple('lingual', triple);
        }
      } else if (stmt.metric === 'BOP' || stmt.metric === 'SUP') {
        const mapOrderedBool = (rawMask: [boolean, boolean, boolean] | null): BoolTriple | null => {
          if (rawMask === null) return null;
          const out: BoolTriple = [false, false, false];
          for (let pos = 0; pos < 3; pos += 1) {
            out[order[pos]] = rawMask[pos];
          }
          return out;
        };
        if (tv.kind === 'bool_triple') {
          const mapped = mapOrderedBool(tv.values);
          if (stmt.side === 'buccal' || stmt.side === 'both') applyBoolSideFull(fdi, stmt.metric, 'buccal', mapped, wm, tok.line, tok.column);
          if (stmt.side === 'lingual' || stmt.side === 'both') applyBoolSideFull(fdi, stmt.metric, 'lingual', mapped, wm, tok.line, tok.column);
        } else if (tv.kind === 'bool_six') {
          applyBoolSideFull(fdi, stmt.metric, 'buccal', mapOrderedBool(tv.buccal), wm, tok.line, tok.column);
          applyBoolSideFull(fdi, stmt.metric, 'lingual', mapOrderedBool(tv.lingual), wm, tok.line, tok.column);
        }
      } else if (stmt.metric === 'PI' && tv.kind === 'pi_quad') {
        const basePlq = options.resetScopedFields ? ([null, null, null, null] as PlaqueQuad) : normalizePlaque(baseTooth.plaque);
        const cur = [...normalizePlaque(tooth.plaque)] as PlaqueQuad;
        for (const idx of [0, 1, 2, 3] as const) {
          if (wm === 'keep' && basePlq[idx] !== null && basePlq[idx] !== tv.values[idx]) {
            emit('KEEP_SKIPPED', 'info', tok.line, tok.column, `${fdi} 牙 PI[${idx}] 已有值，@keep 保留`, {
              tooth: fdi,
              field: 'PI',
            });
            continue;
          }
          cur[idx] = tv.values[idx];
          assigned.add(`${fdi}:PI:${idx}`);
          recordLine(fdi, 'plaque', tok.line, idx);
        }
        tooth.plaque = cur;
      } else if (stmt.metric === 'FURC' && tv.kind === 'furc') {
        const target = stmt.side === 'buccal' ? 'b' : stmt.side === 'lingual' ? 'l' : null;
        applyFurcValue(fdi, target, tv.value, wm, tok.line, tok.column);
      } else if ((stmt.metric === 'MOB' || stmt.metric === 'KTW') && tv.kind === 'scalar') {
        applyScalarAction(fdi, { kind: stmt.metric === 'MOB' ? 'mob' : 'ktw', value: tv.value, line: tok.line, column: tok.column }, wm);
      }
    }
  };

  const executeExtStmt = (stmt: DslExtStatementNode) => {
    const ext = extMap.get(stmt.extensionId);
    if (!ext?.expandStatement) {
      emit(
        'EXTENSION_INCOMPATIBLE',
        'error',
        stmt.line,
        stmt.column,
        `扩展 "${stmt.extensionId}" 未提供 expandStatement 实现`,
        { extensionId: stmt.extensionId },
      );
      return;
    }
    let expanded: { generatedDsl: string; summaryLines?: string[] };
    try {
      expanded = ext.expandStatement({
        stmt,
        state: extStates.get(stmt.extensionId),
        scopeTeeth: [...scopeTeethSet],
        scopeFields: [...scopeFieldsSet],
        chartData: cloneChartData(chart),
      });
    } catch (err) {
      emit(
        'EXTENSION_EXECUTION_ERROR',
        'error',
        stmt.line,
        stmt.column,
        `扩展 "${stmt.extensionId}" 展开语句异常：${err instanceof Error ? err.message : String(err)}`,
        { extensionId: stmt.extensionId },
      );
      return;
    }
    if (!expanded.generatedDsl.trim()) {
      if (expanded.summaryLines?.length) {
        let rec = extProvenanceTracker.get(stmt.extensionId);
        if (!rec) {
          rec = { teeth: new Set(), count: 0, summaries: [] };
          extProvenanceTracker.set(stmt.extensionId, rec);
        }
        rec.summaries.push(...expanded.summaryLines);
      }
      return;
    }
    // Re-enter core executor with extensions: [] (no recursive extension calls).
    const subResult = applyPerioDsl(expanded.generatedDsl, {
      mode,
      policy,
      atomic: true,
      baseChart: chart,
      baseMeta: resultMeta,
      defaultWriteMode: docMode,
      uiScopeTeeth: [...scopeTeethSet],
      uiScopeFields: [...scopeFieldsSet],
      extensions: [],
      limits: options.limits,
    });
    for (const d of subResult.diagnostics) {
      diagnostics.push({ ...d, line: stmt.line, extensionId: d.extensionId ?? stmt.extensionId });
    }
    blockedOps.push(...subResult.blockedOps);
    if (!subResult.applied) return;
    Object.assign(resultMeta, subResult.meta);
    for (const p of subResult.patches) {
      recordLine(p.fdi, p.field, stmt.line, p.index);
    }
    for (const fdi of subResult.affectedTeeth) {
      chart[String(fdi)] = subResult.chartData[String(fdi)];
      mentionedTeeth.add(fdi);
      noteExtensionWrite(stmt.extensionId, fdi);
    }
    if (expanded.summaryLines?.length) {
      let rec = extProvenanceTracker.get(stmt.extensionId);
      if (!rec) {
        rec = { teeth: new Set(), count: 0, summaries: [] };
        extProvenanceTracker.set(stmt.extensionId, rec);
      }
      rec.summaries.push(...expanded.summaryLines);
    }
  };

  // Execute Stage 3 in exact document order.
  for (const stmt of ast.statements) {
    if (stmt.kind === 'tooth') executeToothStmt(stmt);
    else if (stmt.kind === 'metric_list') executeMetricListStmt(stmt);
    else if (stmt.kind === 'seq') executeSeqStmt(stmt);
  }

  // =========================================================================
  // Stage 4 & Stage 5 helpers: `default` then `preset normal`
  // =========================================================================
  const applyDefaultAssignment = (
    targetTeeth: Iterable<number>,
    asgn: DefaultAssignment,
    isPresetNormal: boolean,
  ) => {
    for (const fdi of targetTeeth) {
      if (!scopeTeethSet.has(fdi) || !scopeFieldsSet.has(asgn.field)) continue;
      if (isSkipped(fdi, asgn.field)) continue;
      const tooth = chart[String(fdi)];
      if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;

      if (asgn.field === 'PD' || asgn.field === 'GM') {
        const sides: Array<'buccal' | 'lingual'> =
          asgn.side === 'both' ? ['buccal', 'lingual'] : [asgn.side];
        for (const side of sides) {
          const arr = getDepthArray(tooth, asgn.field, side);
          const fk: keyof ToothData = asgn.field === 'PD'
            ? (side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual')
            : (side === 'buccal' ? 'recession_buccal' : 'recession_lingual');
          for (const idx of [0, 1, 2] as const) {
            if (arr[idx] != null) continue;
            if (assigned.has(`${fdi}:${asgn.field}:${side}:${idx}`)) continue;
            let fillVal: number;
            if (asgn.value.kind === 'exact') fillVal = asgn.value.value;
            else if (asgn.value.kind === 'triple') fillVal = asgn.value.values[idx];
            else if (asgn.value.kind === 'six') fillVal = side === 'buccal' ? asgn.value.buccal[idx] : asgn.value.lingual[idx];
            else {
              const rawResolved = resolveExtValue(asgn.value, fdi, asgn.field, 'default', asgn.line, asgn.column, side, idx);
              if (rawResolved === undefined || rawResolved === null) continue;
              const checked = validateResolvedNumeric(asgn.value.extensionId, asgn.field, rawResolved, fdi, asgn.line, asgn.column);
              if (checked === null) continue;
              fillVal = checked;
              noteExtensionWrite(asgn.value.extensionId, fdi);
            }
            arr[idx] = asgn.field === 'GM' ? normalizeGmValue(fillVal) : fillVal;
            recordLine(fdi, fk, asgn.line, idx);
          }
        }
      } else if (asgn.field === 'BOP' || asgn.field === 'SUP') {
        const sides: Array<'buccal' | 'lingual'> =
          asgn.side === 'both' ? ['buccal', 'lingual'] : [asgn.side];
        for (const side of sides) {
          if (getBoolSide(tooth, asgn.field, side) !== null) continue;
          if (assigned.has(`${fdi}:${asgn.field}:${side}`)) continue;
          let bVal: boolean;
          if (typeof asgn.value === 'boolean') {
            bVal = asgn.value;
          } else {
            const rawResolved = resolveExtValue(asgn.value, fdi, asgn.field, 'default', asgn.line, asgn.column, side, 0);
            if (rawResolved === undefined) continue;
            if (typeof rawResolved !== 'boolean') {
              emit('EXTENSION_VALUE_OUT_OF_RANGE', 'error', asgn.line, asgn.column, `扩展 "${asgn.value.extensionId}" 返回非法 ${asgn.field} 布尔默认值`, { tooth: fdi, field: asgn.field, extensionId: asgn.value.extensionId });
              continue;
            }
            bVal = rawResolved;
            noteExtensionWrite(asgn.value.extensionId, fdi);
          }
          setBoolSide(tooth, asgn.field, side, [bVal, bVal, bVal]);
          const fk: keyof ToothData = asgn.field === 'BOP'
            ? (side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual')
            : (side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual');
          recordLine(fdi, fk, asgn.line);
        }
      } else if (asgn.field === 'PI') {
        const cur = [...normalizePlaque(tooth.plaque)] as PlaqueQuad;
        let changed = false;
        for (const idx of [0, 1, 2, 3] as const) {
          if (cur[idx] !== null) continue;
          if (assigned.has(`${fdi}:PI:${idx}`)) continue;
          let pVal: boolean;
          if (typeof asgn.value === 'boolean') {
            pVal = asgn.value;
          } else {
            const rawResolved = resolveExtValue(asgn.value, fdi, 'PI', 'default', asgn.line, asgn.column, undefined, idx);
            if (rawResolved === undefined) continue;
            if (typeof rawResolved !== 'boolean') {
              emit('EXTENSION_VALUE_OUT_OF_RANGE', 'error', asgn.line, asgn.column, `扩展 "${asgn.value.extensionId}" 返回非法 PI 布尔默认值`, { tooth: fdi, field: 'PI', extensionId: asgn.value.extensionId });
              continue;
            }
            pVal = rawResolved;
            noteExtensionWrite(asgn.value.extensionId, fdi);
          }
          cur[idx] = pVal;
          changed = true;
          recordLine(fdi, 'plaque', asgn.line, idx);
        }
        if (changed) tooth.plaque = cur;
      } else if (asgn.field === 'MOB') {
        if (tooth.mobility != null || assigned.has(`${fdi}:MOB`)) continue;
        let mVal: number;
        if (typeof asgn.value === 'number') {
          mVal = asgn.value;
        } else {
          const rawResolved = resolveExtValue(asgn.value, fdi, 'MOB', 'default', asgn.line, asgn.column);
          if (rawResolved === undefined || rawResolved === null) continue;
          const checked = validateResolvedNumeric(asgn.value.extensionId, 'MOB', rawResolved, fdi, asgn.line, asgn.column);
          if (checked === null) continue;
          mVal = checked;
          noteExtensionWrite(asgn.value.extensionId, fdi);
        }
        tooth.mobility = mVal;
        recordLine(fdi, 'mobility', asgn.line);
      } else if (asgn.field === 'KTW') {
        if (isPresetNormal) continue; // preset normal NEVER fills KTW
        if (tooth.keratinized_tissue_width != null || assigned.has(`${fdi}:KTW`)) continue;
        let kVal: number;
        if (typeof asgn.value === 'number') {
          kVal = asgn.value;
        } else {
          const rawResolved = resolveExtValue(asgn.value, fdi, 'KTW', 'default', asgn.line, asgn.column);
          if (rawResolved === undefined || rawResolved === null) continue;
          const checked = validateResolvedNumeric(asgn.value.extensionId, 'KTW', rawResolved, fdi, asgn.line, asgn.column);
          if (checked === null) continue;
          kVal = checked;
          noteExtensionWrite(asgn.value.extensionId, fdi);
        }
        tooth.keratinized_tissue_width = kVal;
        recordLine(fdi, 'keratinized_tissue_width', asgn.line);
      } else if (asgn.field === 'FURC') {
        if (tooth.tooth_type === 'implant' || !isMolar(fdi)) continue;
        let fVal: number;
        if (typeof asgn.value === 'number') {
          fVal = asgn.value;
        } else {
          const rawResolved = resolveExtValue(asgn.value, fdi, 'FURC', 'default', asgn.line, asgn.column);
          if (rawResolved === undefined || rawResolved === null) continue;
          const checked = validateResolvedNumeric(asgn.value.extensionId, 'FURC', rawResolved, fdi, asgn.line, asgn.column);
          if (checked === null) continue;
          fVal = checked;
          noteExtensionWrite(asgn.value.extensionId, fdi);
        }
        const bArr = ensureFurcArray(tooth, fdi, 'buccal');
        if (bArr[0] == null && !assigned.has(`${fdi}:FURC:buccal:0`)) {
          bArr[0] = fVal;
          tooth.furcation_buccal = bArr;
          recordLine(fdi, 'furcation_buccal', asgn.line, 0);
        }
        const lArr = ensureFurcArray(tooth, fdi, 'lingual');
        let lChanged = false;
        for (let i = 0; i < lArr.length; i += 1) {
          if (lArr[i] == null && !assigned.has(`${fdi}:FURC:lingual:${i}`)) {
            lArr[i] = fVal;
            lChanged = true;
            recordLine(fdi, 'furcation_lingual', asgn.line, i);
          }
        }
        if (lChanged) tooth.furcation_lingual = lArr;
      }
    }
  };

  // Stage 4: explicit `default` statements
  for (const stmt of ast.statements) {
    if (stmt.kind !== 'default') continue;
    const targets = stmt.teeth ?? ALL_FDI_TEETH;
    for (const asgn of stmt.assignments) {
      applyDefaultAssignment(targets, asgn, false);
    }
  }

  // Stage 5: `preset normal` statements (lower priority than explicit & default; never fills KTW)
  for (const stmt of ast.statements) {
    if (stmt.kind !== 'preset_normal') continue;
    const targets = stmt.teeth ?? ALL_FDI_TEETH;
    const normalAssignments: DefaultAssignment[] = [
      { field: 'PD', side: 'both', value: { kind: 'triple', values: [...NORMAL_DEFAULTS.pd] }, line: stmt.line, column: stmt.column },
      { field: 'GM', side: 'both', value: { kind: 'triple', values: [...NORMAL_DEFAULTS.gm] }, line: stmt.line, column: stmt.column },
      { field: 'BOP', side: 'both', value: NORMAL_DEFAULTS.bop, line: stmt.line, column: stmt.column },
      { field: 'SUP', side: 'both', value: NORMAL_DEFAULTS.sup, line: stmt.line, column: stmt.column },
      { field: 'PI', value: NORMAL_DEFAULTS.pi, line: stmt.line, column: stmt.column },
      { field: 'MOB', value: NORMAL_DEFAULTS.mob, line: stmt.line, column: stmt.column },
      { field: 'FURC', value: NORMAL_DEFAULTS.furc, line: stmt.line, column: stmt.column },
    ];
    // Apply overrides first so overridden fields take precedence within this preset.
    const overridden = new Set<string>();
    for (const ov of stmt.overrides) {
      if (ov.field === 'PD' || ov.field === 'GM' || ov.field === 'BOP' || ov.field === 'SUP') {
        if (ov.side === 'both') {
          overridden.add(`${ov.field}:buccal`);
          overridden.add(`${ov.field}:lingual`);
        } else {
          overridden.add(`${ov.field}:${ov.side}`);
        }
      } else {
        overridden.add(ov.field);
      }
      applyDefaultAssignment(targets, ov, true);
    }
    for (const baseAsgn of normalAssignments) {
      if (baseAsgn.field === 'PD' || baseAsgn.field === 'GM' || baseAsgn.field === 'BOP' || baseAsgn.field === 'SUP') {
        if (overridden.has(`${baseAsgn.field}:buccal`) && overridden.has(`${baseAsgn.field}:lingual`)) continue;
        if (overridden.has(`${baseAsgn.field}:buccal`)) {
          applyDefaultAssignment(targets, { ...baseAsgn, side: 'lingual' }, true);
        } else if (overridden.has(`${baseAsgn.field}:lingual`)) {
          applyDefaultAssignment(targets, { ...baseAsgn, side: 'buccal' }, true);
        } else {
          applyDefaultAssignment(targets, baseAsgn, true);
        }
      } else if (!overridden.has(baseAsgn.field)) {
        applyDefaultAssignment(targets, baseAsgn, true);
      }
    }
  }

  // Stage 6: Namespaced extension statements in document order (after defaults/presets).
  for (const stmt of ast.statements) {
    if (stmt.kind === 'ext_statement') executeExtStmt(stmt);
  }

  // Optional host A/B PD auto-fill (strictly deterministic unless an autofill_provider extension is mounted).
  const autoFillExt = extensions.find(
    (ext) => ext.manifest.capabilities.includes('autofill_provider') && Boolean(ext.resolveValue),
  );
  const hasAutoFillSource =
    (options.defaultPdValue !== undefined && Number.isInteger(options.defaultPdValue) && options.defaultPdValue >= PD_LIMITS.minMm && options.defaultPdValue <= PD_LIMITS.maxMm)
    || Boolean(autoFillExt);
  if (hasAutoFillSource && scopeFieldsSet.has('PD') && (options.autoFillMentionedSites || options.autoFillUnmentionedTeeth)) {
    const fillPdForTooth = (fdi: number) => {
      if (!scopeTeethSet.has(fdi) || isSkipped(fdi, 'PD')) return;
      const tooth = chart[String(fdi)];
      if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) return;
      for (const side of ['buccal', 'lingual'] as const) {
        const arr = getDepthArray(tooth, 'PD', side);
        const fk: keyof ToothData = side === 'buccal' ? 'probing_depth_buccal' : 'probing_depth_lingual';
        for (const idx of [0, 1, 2] as const) {
          if (arr[idx] != null || assigned.has(`${fdi}:PD:${side}:${idx}`)) continue;
          if (options.defaultPdValue !== undefined) {
            arr[idx] = options.defaultPdValue;
          } else if (autoFillExt?.resolveValue) {
            const rawResolved = resolveExtValue(
              { kind: 'ext_value', extensionId: autoFillExt.manifest.id, field: 'PD', payload: undefined },
              fdi,
              'PD',
              'autofill',
              0,
              0,
              side,
              idx,
            );
            if (rawResolved === undefined || rawResolved === null) continue;
            const checked = validateResolvedNumeric(autoFillExt.manifest.id, 'PD', rawResolved, fdi, 0, 0);
            if (checked === null) continue;
            arr[idx] = checked;
            noteExtensionWrite(autoFillExt.manifest.id, fdi);
          }
          recordLine(fdi, fk, 0, idx);
        }
      }
    };
    if (options.autoFillMentionedSites && touchedFields.has('PD')) {
      for (const fdi of mentionedTeeth) fillPdForTooth(fdi);
    }
    if (options.autoFillUnmentionedTeeth) {
      for (const fdi of ALL_FDI_TEETH) {
        if (!mentionedTeeth.has(fdi)) fillPdForTooth(fdi);
      }
    }
  }

  // Build ChartPatchOp[] diff
  const patches: ChartPatchOp[] = [];
  const affectedSet = new Set<number>();

  const pushPatch = (fdi: number, field: keyof ToothData, before: unknown, after: unknown, index?: number) => {
    if (valuesEqual(before, after)) return;
    const line = lineByCell.get(patchKey(fdi, field, index)) ?? lineByCell.get(patchKey(fdi, field)) ?? 0;
    patches.push({ fdi, field, ...(index !== undefined ? { index } : {}), before, after, line });
    affectedSet.add(fdi);
  };

  for (const fdi of ALL_FDI_TEETH) {
    const key = String(fdi);
    const b = baseChartSnapshot[key];
    const a = chart[key];
    if (!b || !a) continue;
    pushPatch(fdi, 'tooth_type', b.tooth_type, a.tooth_type);
    pushPatch(fdi, 'mobility', b.mobility ?? null, a.mobility ?? null);
    pushPatch(fdi, 'keratinized_tissue_width', b.keratinized_tissue_width ?? null, a.keratinized_tissue_width ?? null);
    for (const f of ['probing_depth_buccal', 'probing_depth_lingual', 'recession_buccal', 'recession_lingual'] as const) {
      for (let i = 0; i < 3; i += 1) pushPatch(fdi, f, b[f][i] ?? null, a[f][i] ?? null, i);
    }
    for (const f of ['bleeding_buccal', 'bleeding_lingual', 'suppuration_buccal', 'suppuration_lingual'] as const) {
      pushPatch(fdi, f, b[f] ?? null, a[f] ?? null);
    }
    const bp = normalizePlaque(b.plaque);
    const ap = normalizePlaque(a.plaque);
    for (let i = 0; i < 4; i += 1) pushPatch(fdi, 'plaque', bp[i], ap[i], i);
    pushPatch(fdi, 'furcation_buccal', b.furcation_buccal ?? null, a.furcation_buccal ?? null);
    pushPatch(fdi, 'furcation_lingual', b.furcation_lingual ?? null, a.furcation_lingual ?? null);
  }

  if (patches.length > maxPatchOps) {
    emit('INPUT_LIMIT_EXCEEDED', 'error', 1, 1, `生成补丁数（${patches.length}）超过上限（${maxPatchOps}），已拒绝提交`, {
      expected: `<= ${maxPatchOps} patches`,
      actual: `${patches.length} patches`,
      fixSuggestion: '请拆分批量指令',
    });
  }

  // Run read-only postValidate hooks (warning/info only; cannot mutate chart or emit core errors).
  for (const ext of extensions) {
    if (!ext.postValidate || !ext.manifest.capabilities.includes('post_diagnostic')) continue;
    try {
      const readOnlyChart = cloneChartData(chart);
      const readOnlyMeta = { ...resultMeta };
      const readOnlyPatches = patches.map((p) => ({ ...p }));
      const extDiags = ext.postValidate({
        chartData: readOnlyChart,
        meta: readOnlyMeta,
        patches: readOnlyPatches,
        state: extStates.get(ext.manifest.id),
      });
      if (Array.isArray(extDiags)) {
        for (const d of extDiags) {
          diagnostics.push({
            ...d,
            // postValidate is strictly advisory: downgrade error -> warning.
            severity: d.severity === 'error' ? 'warning' : d.severity,
            extensionId: ext.manifest.id,
          });
        }
      }
    } catch (err) {
      emit(
        'EXTENSION_EXECUTION_ERROR',
        'warning',
        1,
        1,
        `扩展 "${ext.manifest.id}" 只读质控异常：${err instanceof Error ? err.message : String(err)}`,
        { extensionId: ext.manifest.id },
      );
    }
  }

  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  const warnings = diagnostics.filter((d) => d.severity === 'warning').map((d) => d.message);

  const summaryLines: string[] = [];
  if (hasErrors && atomic) {
    summaryLines.push(`发现 ${diagnostics.filter((d) => d.severity === 'error').length} 处错误，已原子阻断整份提交`);
  } else {
    summaryLines.push(`更新 ${affectedSet.size} 颗牙，共 ${patches.length} 处变更`);
  }

  const extensionProvenance: DslExtensionProvenance[] = [];
  for (const ext of extensions) {
    const extId = ext.manifest.id;
    let extSummary: string[] = [];
    if (ext.formatSummary) {
      try {
        extSummary = ext.formatSummary(extStates.get(extId));
        summaryLines.push(...extSummary);
      } catch {
        // Summary formatting failure never blocks execution.
      }
    }
    const tracked = extProvenanceTracker.get(extId);
    if (tracked && tracked.count > 0) {
      extensionProvenance.push({
        extensionId: extId,
        extensionVersion: ext.manifest.version,
        clinicalDataImpact: ext.manifest.clinicalDataImpact,
        affectedTeeth: [...tracked.teeth].sort((x, y) => x - y),
        patchCount: tracked.count,
        summaryLines: [...tracked.summaries, ...extSummary],
      });
    }
  }

  if (hasErrors && atomic) {
    return {
      applied: false,
      chartData: cloneChartData(baseChartSnapshot),
      meta: baseMeta,
      ast,
      patches: [],
      blockedOps,
      affectedTeeth: [],
      effectiveScopeTeeth: [...scopeTeethSet],
      effectiveScopeFields: [...scopeFieldsSet],
      summaryLines,
      warnings,
      diagnostics,
      extensionProvenance: [],
    };
  }

  return {
    applied: true,
    chartData: chart,
    meta: resultMeta,
    ast,
    patches,
    blockedOps,
    affectedTeeth: [...affectedSet].sort((x, y) => x - y),
    effectiveScopeTeeth: [...scopeTeethSet],
    effectiveScopeFields: [...scopeFieldsSet],
    summaryLines,
    warnings,
    diagnostics,
    extensionProvenance,
  };
}

/** Alias kept for ergonomic migration across packages. */
export const applyPerioRuleDsl = applyPerioDsl;
