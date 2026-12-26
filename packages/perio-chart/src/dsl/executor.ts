import {
  isMolar,
  isUpperMolar,
  normalizeBoolTriple,
  normalizePlaque,
  type BoolTriple,
  type PlaqueQuad,
  type ToothData,
} from '../types';
import {
  ALL_FDI_TEETH,
  ALL_PERIO_DSL_FIELDS,
  GM_SIGN_CONTRACT,
  HEALTH_DEFAULTS,
  KTW_LIMITS,
  NON_PROBABLE_TYPES,
  PD_LIMITS,
  VALID_FDI_SET,
  type DslWriteMode,
  type PerioDslField,
} from './constants';
import { cloneChartData, isToothEmpty, resetToothField } from './chartHelpers';
import { parsePerioRuleDsl } from './parser';
import type {
  ApplyDslOptions,
  ApplyDslResult,
  ChartPatchOp,
  DepthRuleValue,
  DslCompareOp,
  DslDefaultValue,
  DslDiagnostic,
  DslExtension,
  DslWhereClause,
  DslWhereCondition,
  FlagOp,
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

function compareNumber(actual: number, op: DslCompareOp, expected: number): boolean {
  switch (op) {
    case '>':
      return actual > expected;
    case '>=':
      return actual >= expected;
    case '<':
      return actual < expected;
    case '<=':
      return actual <= expected;
    case '==':
      return actual === expected;
    case '!=':
      return actual !== expected;
  }
}

function compareBool(actual: boolean, op: DslCompareOp, expected: boolean): boolean {
  if (op === '!=') return actual !== expected;
  return actual === expected;
}

function matchNumbers(vals: Array<number | null | undefined>, op: DslCompareOp, expected: number): boolean {
  const present = vals.filter((v): v is number => v != null);
  if (present.length === 0) return false;
  return op === '!='
    ? present.every((v) => compareNumber(v, op, expected))
    : present.some((v) => compareNumber(v, op, expected));
}

function matchBools(vals: Array<boolean | null | undefined>, op: DslCompareOp, expected: boolean): boolean {
  const present = vals.filter((v): v is boolean => v !== null && v !== undefined);
  if (present.length === 0) return false;
  return op === '!='
    ? present.every((v) => compareBool(v, op, expected))
    : present.some((v) => compareBool(v, op, expected));
}

function siteToPlaqueIndex(site: SiteCoord): 0 | 1 | 2 | 3 {
  if (site.index === 0) return 0; // mesial
  if (site.index === 2) return 2; // distal
  return site.side === 'buccal' ? 1 : 3; // buccal mid / lingual mid
}

function plaqueIndexToSites(plqIdx: 0 | 1 | 2 | 3): SiteCoord[] {
  if (plqIdx === 0) return [{ side: 'buccal', index: 0 }, { side: 'lingual', index: 0 }];
  if (plqIdx === 1) return [{ side: 'buccal', index: 1 }];
  if (plqIdx === 2) return [{ side: 'buccal', index: 2 }, { side: 'lingual', index: 2 }];
  return [{ side: 'lingual', index: 1 }];
}

function evalConditionAtSite(
  tooth: ToothData,
  cond: DslWhereCondition,
  site?: SiteCoord,
): boolean {
  switch (cond.field) {
    case 'PD': {
      const vals = site
        ? [site.side === 'buccal' ? tooth.probing_depth_buccal[site.index] : tooth.probing_depth_lingual[site.index]]
        : [...tooth.probing_depth_buccal, ...tooth.probing_depth_lingual];
      return matchNumbers(vals, cond.op, Number(cond.value));
    }
    case 'GM': {
      const vals = site
        ? [site.side === 'buccal' ? tooth.recession_buccal[site.index] : tooth.recession_lingual[site.index]]
        : [...tooth.recession_buccal, ...tooth.recession_lingual];
      return matchNumbers(vals, cond.op, Number(cond.value));
    }
    case 'KTW':
      return tooth.keratinized_tissue_width != null && compareNumber(tooth.keratinized_tissue_width, cond.op, Number(cond.value));
    case 'MOB':
      return tooth.mobility != null && compareNumber(tooth.mobility, cond.op, Number(cond.value));
    case 'FURC': {
      let grades: Array<number | null | undefined>;
      if (site) {
        if (site.side === 'buccal') {
          grades = tooth.furcation_buccal ?? [];
        } else if (tooth.furcation_lingual && tooth.furcation_lingual.length === 2) {
          if (site.index === 0) grades = [tooth.furcation_lingual[0]];
          else if (site.index === 2) grades = [tooth.furcation_lingual[1]];
          else grades = [];
        } else {
          grades = tooth.furcation_lingual ?? [];
        }
      } else {
        grades = [...(tooth.furcation_buccal ?? []), ...(tooth.furcation_lingual ?? [])];
      }
      return matchNumbers(grades, cond.op, Number(cond.value));
    }
    case 'BOP': {
      if (site) {
        const arr = site.side === 'buccal' ? tooth.bleeding_buccal : tooth.bleeding_lingual;
        if (!Array.isArray(arr)) return false;
        return compareBool(Boolean(arr[site.index]), cond.op, Boolean(cond.value));
      }
      const all: boolean[] = [];
      if (Array.isArray(tooth.bleeding_buccal)) all.push(...tooth.bleeding_buccal);
      if (Array.isArray(tooth.bleeding_lingual)) all.push(...tooth.bleeding_lingual);
      return matchBools(all, cond.op, Boolean(cond.value));
    }
    case 'SUP': {
      if (site) {
        const arr = site.side === 'buccal' ? tooth.suppuration_buccal : tooth.suppuration_lingual;
        if (!Array.isArray(arr)) return false;
        return compareBool(Boolean(arr[site.index]), cond.op, Boolean(cond.value));
      }
      const all: boolean[] = [];
      if (Array.isArray(tooth.suppuration_buccal)) all.push(...tooth.suppuration_buccal);
      if (Array.isArray(tooth.suppuration_lingual)) all.push(...tooth.suppuration_lingual);
      return matchBools(all, cond.op, Boolean(cond.value));
    }
    case 'PI': {
      const plq = normalizePlaque(tooth.plaque);
      if (site) {
        const v = plq[siteToPlaqueIndex(site)];
        return v !== null && compareBool(v, cond.op, Boolean(cond.value));
      }
      return matchBools(plq, cond.op, Boolean(cond.value));
    }
  }
}

function matchesWhere(tooth: ToothData, where: DslWhereClause | undefined, site?: SiteCoord): boolean {
  if (!where || where.conditions.length === 0) return true;
  return where.conditions.every((cond) => evalConditionAtSite(tooth, cond, site));
}

/** Resolve and apply periodontal DSL onto a base ChartData with clinical safety gates and patch IR. */
export function applyPerioRuleDsl(rawText: string, options: ApplyDslOptions = {}): ApplyDslResult {
  const extensions = options.extensions ?? [];
  const program = parsePerioRuleDsl(rawText, { extensions });
  const diagnostics: DslDiagnostic[] = [...program.diagnostics];
  const warnings: string[] = [...program.warnings];
  const patches: ChartPatchOp[] = [];

  const extMap = new Map<string, DslExtension>();
  const extStates = new Map<string, unknown>();
  for (const ext of extensions) {
    extMap.set(ext.id, ext);
    if (ext.createExecutionState) {
      extStates.set(
        ext.id,
        ext.createExecutionState({
          rawText,
          seed: options.seed,
          baseChart: options.baseChart,
        }),
      );
    }
  }

  const hasRandomCapableExt = extensions.some((ext) => typeof ext.resolveDepthValue === 'function');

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

  const chartData = options.baseChart ? cloneChartData(options.baseChart) : cloneChartData({});

  if (options.resetScopedFields !== false) {
    for (const fdi of scopeTeethSet) {
      const tooth = chartData[String(fdi)];
      if (!tooth) continue;
      for (const field of scopeFieldsSet) resetToothField(tooth, field);
    }
  }

  // Build SKIP set — enforced consistently on BOTH explicit rules and defaults/auto-fills.
  const skippedFieldKeys = new Set<string>();
  for (const rule of program.skipRules) {
    for (const fdi of rule.teeth) {
      if (!scopeTeethSet.has(fdi)) continue;
      for (const f of rule.fields) skippedFieldKeys.add(`${fdi}.${f}`);
    }
  }
  const isSkipped = (fdi: number, field: PerioDslField): boolean => skippedFieldKeys.has(`${fdi}.${field}`);

  const affectedTeethSet = new Set<number>();
  let keepSkippedCount = 0;
  let deltaAppliedSites = 0;
  let deltaSkippedEmptySites = 0;

  const recordPatch = (fdi: number, field: keyof ToothData, before: unknown, after: unknown, line: number, index?: number) => {
    if (Object.is(before, after)) return;
    if (Array.isArray(before) && Array.isArray(after) && before.length === after.length && before.every((v, i) => Object.is(v, after[i]))) {
      return;
    }
    patches.push({ fdi, field, ...(index !== undefined ? { index } : {}), before, after, line });
    affectedTeethSet.add(fdi);
  };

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

  const noteSkipBlocked = (line: number, fdi: number, field: PerioDslField) => {
    pushDiagnostic(diagnostics, warnings, {
      code: 'SKIP_BLOCKED',
      severity: 'warning',
      line,
      tooth: fdi,
      message: `${fdi} 的 ${field} 已被 SKIP 标记，跳过写入`,
    });
  };

  const resolveDefaultVal = (
    def: DslDefaultValue,
    fdi: number,
    field: 'PD' | 'REC',
    side: 'buccal' | 'lingual',
    siteIndex: 0 | 1 | 2,
  ): number | null => {
    if (def.kind === 'exact') return def.value;
    if (def.kind === 'triple') return def.values[siteIndex];
    if (def.kind === 'six') return side === 'buccal' ? def.buccal[siteIndex] : def.lingual[siteIndex];
    const ext = extMap.get(def.extensionId);
    if (!ext?.resolveDepthValue) return null;
    return ext.resolveDepthValue({
      value: def,
      state: extStates.get(def.extensionId),
      fdi,
      field,
      side,
      siteIndex,
      purpose: 'default',
    });
  };

  // 1. Tooth types & missing teeth
  if (scopeFieldsSet.has('TYPE')) {
    const applyMissing = (fdi: number, mode: DslWriteMode, line: number) => {
      if (isSkipped(fdi, 'TYPE')) {
        noteSkipBlocked(line, fdi, 'TYPE');
        return;
      }
      const current = chartData[String(fdi)];
      if (!current) return;
      if (mode === 'keep' && current.tooth_type !== 'missing' && (current.tooth_type !== 'natural' || !isToothEmpty(current))) {
        noteKeepSkipped(line, fdi, '牙型/缺失');
        return;
      }
      if (current.tooth_type === 'missing' && isToothEmpty(current)) return;
      const hadData = !isToothEmpty(current);
      const beforeType = current.tooth_type;
      chartData[String(fdi)] = {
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
      recordPatch(fdi, 'tooth_type', beforeType, 'missing', line);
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

    for (const entry of program.missingTeeth) {
      const mode = resolveMode(entry.mode);
      const line = entry.line ?? 1;
      for (const fdi of entry.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        applyMissing(fdi, mode, line);
      }
    }

    for (const rule of program.toothTypes) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        if (isSkipped(fdi, 'TYPE')) {
          noteSkipBlocked(line, fdi, 'TYPE');
          continue;
        }
        const tooth = chartData[String(fdi)];
        if (mode === 'keep' && tooth.tooth_type !== 'natural' && tooth.tooth_type !== rule.toothType) {
          noteKeepSkipped(line, fdi, '牙型');
          continue;
        }
        if (rule.toothType === 'missing') {
          applyMissing(fdi, mode, line);
        } else {
          const prevType = tooth.tooth_type;
          tooth.tooth_type = rule.toothType;
          recordPatch(fdi, 'tooth_type', prevType, rule.toothType, line);
          if (rule.toothType === 'implant') {
            const hadFi =
              (tooth.furcation_buccal ?? []).some((v) => v != null) ||
              (tooth.furcation_lingual ?? []).some((v) => v != null);
            if (tooth.furcation_buccal !== null) {
              recordPatch(fdi, 'furcation_buccal', tooth.furcation_buccal, null, line);
              tooth.furcation_buccal = null;
            }
            if (tooth.furcation_lingual !== null) {
              recordPatch(fdi, 'furcation_lingual', tooth.furcation_lingual, null, line);
              tooth.furcation_lingual = null;
            }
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

  // Track explicitly touched PD/GM sites and non-depth explicit clears so defaults/health/auto-fill never overwrite them.
  const assignedPdSites = new Set<string>();
  const assignedGmSites = new Set<string>();
  const assignedBopSides = new Set<string>();
  const assignedSupSides = new Set<string>();
  const assignedPiSites = new Set<string>();
  const assignedMobTeeth = new Set<number>();
  const assignedFurcTargets = new Set<string>();
  // Delta sites skipped for lacking a base value must NOT block explicit *_DEFAULT rules,
  // but should still prevent automatic B/A fill from fabricating values into empty sites.
  const deltaSkippedPdSites = new Set<string>();
  const deltaSkippedGmSites = new Set<string>();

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
    const toothField: keyof ToothData =
      field === 'PD'
        ? side === 'buccal'
          ? 'probing_depth_buccal'
          : 'probing_depth_lingual'
        : side === 'buccal'
          ? 'recession_buccal'
          : 'recession_lingual';
    const arr = tooth[toothField] as [number | null, number | null, number | null];
    const prev = arr[idx];

    if (mode === 'keep' && prev != null) {
      if (prev !== val) {
        noteKeepSkipped(line, fdi, field === 'REC' ? 'GM' : 'PD');
      }
      return false;
    }

    arr[idx] = val;
    recordPatch(fdi, toothField, prev, val, line, idx);
    return true;
  };

  const applyDeltaSite = (
    tooth: ToothData,
    fdi: number,
    field: 'PD' | 'REC',
    site: SiteCoord,
    value: Extract<DepthRuleValue, { kind: 'delta' | 'ext_delta' }>,
    line: number,
  ): boolean => {
    const toothField: keyof ToothData =
      field === 'PD'
        ? site.side === 'buccal'
          ? 'probing_depth_buccal'
          : 'probing_depth_lingual'
        : site.side === 'buccal'
          ? 'recession_buccal'
          : 'recession_lingual';
    const arr = tooth[toothField] as [number | null, number | null, number | null];
    const current = arr[site.index];
    if (current == null) {
      deltaSkippedEmptySites += 1;
      return false;
    }

    let amount: number;
    if (value.kind === 'delta') {
      amount = value.amount;
    } else {
      const ext = extMap.get(value.extensionId);
      if (!ext?.resolveDeltaMagnitude) return false;
      amount = ext.resolveDeltaMagnitude({
        value,
        state: extStates.get(value.extensionId),
        fdi,
        field,
        side: site.side,
        siteIndex: site.index,
      });
    }

    const minAllowed = field === 'REC' ? GM_SIGN_CONTRACT.minMm : PD_LIMITS.minMm;
    const maxAllowed = field === 'REC' ? GM_SIGN_CONTRACT.maxMm : PD_LIMITS.maxMm;
    const clamped = Math.min(maxAllowed, Math.max(minAllowed, current + value.sign * amount));
    const next = clamped === 0 ? 0 : clamped;
    arr[site.index] = next;
    recordPatch(fdi, toothField, current, next, line, site.index);
    deltaAppliedSites += 1;
    return true;
  };

  const noteDeltaNoBase = (line: number, fdi: number, label: string) => {
    pushDiagnostic(diagnostics, warnings, {
      code: 'DELTA_NO_BASE',
      severity: 'warning',
      line,
      tooth: fdi,
      message: `${fdi} ${label} 无已录入位点，相对增减无原值可改，已跳过`,
      hint: '先录入该牙数值，再说增加/减少；或直接改为具体数值',
    });
  };

  const applyDepthRules = (
    field: 'PD' | 'REC',
    rules: Array<{
      teeth: number[];
      sites: SiteCoord[];
      value: DepthRuleValue;
      where?: DslWhereClause;
      mode?: DslWriteMode;
      line?: number;
    }>,
    assigned: Set<string>,
    deltaSkipped: Set<string>,
  ) => {
    const label = field === 'REC' ? 'GM' : 'PD';
    for (const rule of rules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        if (isSkipped(fdi, field)) {
          noteSkipBlocked(line, fdi, field);
          continue;
        }
        const tooth = chartData[String(fdi)];
        if (!tooth) continue;
        if (NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
          pushDiagnostic(diagnostics, warnings, {
            code: 'NON_PROBABLE_IGNORED',
            severity: 'warning',
            line,
            tooth: fdi,
            message: `${fdi} 为不可探诊牙型（${tooth.tooth_type}），已忽略 ${label} 指令`,
          });
          continue;
        }

        let changed = false;
        if (rule.value.kind === 'delta' || rule.value.kind === 'ext_delta') {
          let applied = 0;
          for (const site of rule.sites) {
            if (!matchesWhere(tooth, rule.where, site)) continue;
            if (applyDeltaSite(tooth, fdi, field, site, rule.value, line)) {
              applied += 1;
              assigned.add(`${fdi}.${site.side}.${site.index}`);
            } else {
              deltaSkipped.add(`${fdi}.${site.side}.${site.index}`);
            }
          }
          if (applied === 0 && !rule.where) noteDeltaNoBase(line, fdi, label);
          changed = applied > 0;
        } else if (rule.value.kind === 'clear') {
          for (const site of rule.sites) {
            if (!matchesWhere(tooth, rule.where, site)) continue;
            if (writeDepthSite(tooth, fdi, field, site.side, site.index, null, mode, line)) {
              changed = true;
            }
            assigned.add(`${fdi}.${site.side}.${site.index}`);
          }
        } else if (rule.value.kind === 'six') {
          for (const idx of [0, 1, 2] as const) {
            if (matchesWhere(tooth, rule.where, { side: 'buccal', index: idx })) {
              if (writeDepthSite(tooth, fdi, field, 'buccal', idx, rule.value.buccal[idx], mode, line)) {
                changed = true;
              }
              assigned.add(`${fdi}.buccal.${idx}`);
            }
            if (matchesWhere(tooth, rule.where, { side: 'lingual', index: idx })) {
              if (writeDepthSite(tooth, fdi, field, 'lingual', idx, rule.value.lingual[idx], mode, line)) {
                changed = true;
              }
              assigned.add(`${fdi}.lingual.${idx}`);
            }
          }
        } else if (rule.value.kind === 'triple') {
          for (const idx of [0, 1, 2] as const) {
            if (!matchesWhere(tooth, rule.where, { side: rule.value.side, index: idx })) continue;
            if (writeDepthSite(tooth, fdi, field, rule.value.side, idx, rule.value.values[idx], mode, line)) {
              changed = true;
            }
            assigned.add(`${fdi}.${rule.value.side}.${idx}`);
          }
        } else {
          for (const site of rule.sites) {
            if (!matchesWhere(tooth, rule.where, site)) continue;
            let val: number | null;
            if (rule.value.kind === 'exact') {
              val = rule.value.value;
            } else {
              const ext = extMap.get(rule.value.extensionId);
              if (!ext?.resolveDepthValue) continue;
              val = ext.resolveDepthValue({
                value: rule.value,
                state: extStates.get(rule.value.extensionId),
                fdi,
                field,
                side: site.side,
                siteIndex: site.index,
                purpose: 'explicit',
              });
            }
            if (writeDepthSite(tooth, fdi, field, site.side, site.index, val, mode, line)) {
              changed = true;
            }
            assigned.add(`${fdi}.${site.side}.${site.index}`);
          }
        }
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  };

  // 2. PD & 3. REC / GM
  if (scopeFieldsSet.has('PD')) {
    applyDepthRules('PD', program.pdRules, assignedPdSites, deltaSkippedPdSites);
  } else if (program.pdRules.length > 0 || program.defaults.pd !== null || program.health.pd !== null) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 PD，探诊深度指令已忽略',
    });
  }

  if (scopeFieldsSet.has('REC')) {
    applyDepthRules('REC', program.recRules, assignedGmSites, deltaSkippedGmSites);
  } else if (program.recRules.length > 0 || program.defaults.gm !== null || program.health.gm !== null) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 GM，龈缘指令已忽略',
    });
  }

  // 3b. SEQ shorthand rules (skips missing/non-probable and SKIPped teeth without consuming values).
  for (const seq of program.seqRules) {
    if (!scopeFieldsSet.has(seq.field)) {
      pushDiagnostic(diagnostics, warnings, {
        code: 'OUT_OF_SCOPE',
        severity: 'warning',
        line: seq.line ?? 1,
        message: `本次作用域未包含 ${seq.field === 'REC' ? 'GM' : 'PD'}，SEQ 指令已忽略`,
      });
      continue;
    }
    const mode = resolveMode(seq.mode);
    const line = seq.line ?? 1;
    const assigned = seq.field === 'REC' ? assignedGmSites : assignedPdSites;
    let cursor = 0;
    for (const fdi of seq.teeth) {
      if (cursor >= seq.values.length) break;
      if (!scopeTeethSet.has(fdi) || isSkipped(fdi, seq.field)) continue;
      const tooth = chartData[String(fdi)];
      if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;
      const sides: Array<'buccal' | 'lingual'> =
        seq.side === 'both' ? ['buccal', 'lingual'] : [seq.side];
      for (const side of sides) {
        for (const idx of [0, 1, 2] as const) {
          if (cursor >= seq.values.length) break;
          const v = seq.values[cursor];
          cursor += 1;
          writeDepthSite(tooth, fdi, seq.field, side, idx, v, mode, line);
          assigned.add(`${fdi}.${side}.${idx}`);
        }
      }
    }
  }

  // 4. BOP (strict per-side @KEEP protection for both true and false)
  if (scopeFieldsSet.has('BOP')) {
    for (const rule of program.bopRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      const ops: FlagOp[] = rule.ops ?? [{ sites: rule.sites, plaque: [], value: true }];
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        if (isSkipped(fdi, 'BOP')) {
          noteSkipBlocked(line, fdi, 'BOP');
          continue;
        }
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
            for (const s of sidesToClear) {
              const field = s === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual';
              if (mode === 'keep' && Array.isArray(tooth[field])) {
                noteKeepSkipped(line, fdi, 'BOP');
                continue;
              }
              assignedBopSides.add(`${fdi}.${s}`);
              if (tooth[field] !== null) {
                recordPatch(fdi, field, tooth[field], null, line);
                tooth[field] = null;
                changed = true;
              }
            }
            continue;
          }
          // For NONE across whole tooth/side, check each side independently under @KEEP.
          const touchedBySide = new Map<'buccal' | 'lingual', SiteCoord[]>();
          for (const site of op.sites) {
            if (!matchesWhere(tooth, rule.where, site)) continue;
            const list = touchedBySide.get(site.side) ?? [];
            list.push(site);
            touchedBySide.set(site.side, list);
          }
          for (const [side, sideSites] of touchedBySide) {
            const field = side === 'buccal' ? 'bleeding_buccal' : 'bleeding_lingual';
            const existing = normalizeBoolTriple(tooth[field]);
            const before = existing ? ([...existing] as BoolTriple) : null;
            if (existing && mode === 'keep') {
              const wouldChange = sideSites.some((s) => existing[s.index] !== op.value);
              if (wouldChange) noteKeepSkipped(line, fdi, 'BOP');
              continue;
            }
            const arr = (existing ? [...existing] : [false, false, false]) as BoolTriple;
            for (const site of sideSites) arr[site.index] = op.value;
            tooth[field] = arr;
            recordPatch(fdi, field, before, [...arr], line);
            changed = true;
          }
        }
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.bopRules.length > 0 || program.defaults.bop !== null || program.health.bop !== null) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 BOP，出血指令已忽略',
    });
  }

  // 5. Plaque (PLQ / PI) — 4 independent tri-state sites [M, B, D, L]
  if (scopeFieldsSet.has('PLQ')) {
    for (const rule of program.plqRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      const ops: FlagOp[] = rule.ops ?? [{ sites: [], plaque: rule.plaqueIndices, value: true }];
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        if (isSkipped(fdi, 'PLQ')) {
          noteSkipBlocked(line, fdi, 'PLQ');
          continue;
        }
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
        const before = [...normalizePlaque(tooth.plaque)] as PlaqueQuad;
        const nextPlaque = [...before] as PlaqueQuad;
        let changed = false;
        for (const op of ops) {
          for (const idx of op.plaque) {
            if (!plaqueIndexToSites(idx).some((s) => matchesWhere(tooth, rule.where, s))) continue;
            if (op.isClear) {
              if (mode === 'keep' && nextPlaque[idx] !== null) {
                noteKeepSkipped(line, fdi, 'PI');
                continue;
              }
              assignedPiSites.add(`${fdi}.${idx}`);
              nextPlaque[idx] = null;
              changed = true;
            } else if (mode === 'keep' && nextPlaque[idx] !== null) {
              if (nextPlaque[idx] !== op.value) noteKeepSkipped(line, fdi, 'PI');
            } else {
              nextPlaque[idx] = op.value;
              changed = true;
            }
          }
        }
        tooth.plaque = nextPlaque;
        recordPatch(fdi, 'plaque', before, [...nextPlaque], line);
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.plqRules.length > 0 || program.defaults.pi !== null || program.health.pi !== null) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 PI，菌斑指令已忽略',
    });
  }

  // 6. Mobility (TM / MOB)
  if (scopeFieldsSet.has('TM')) {
    for (const rule of program.tmRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        if (isSkipped(fdi, 'TM')) {
          noteSkipBlocked(line, fdi, 'TM');
          continue;
        }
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
        if (!matchesWhere(tooth, rule.where)) continue;
        const prev = tooth.mobility ?? null;
        if (rule.isClear) {
          if (mode === 'keep' && prev != null) {
            noteKeepSkipped(line, fdi, 'MOB');
            continue;
          }
          assignedMobTeeth.add(fdi);
          tooth.mobility = null;
          recordPatch(fdi, 'mobility', prev, null, line);
          continue;
        }
        if (mode === 'keep' && prev != null) {
          if (prev !== rule.grade) noteKeepSkipped(line, fdi, 'MOB');
          continue;
        }
        tooth.mobility = rule.grade;
        recordPatch(fdi, 'mobility', prev, rule.grade, line);
        affectedTeethSet.add(fdi);
      }
    }
  } else if (program.tmRules.length > 0 || program.defaults.mob !== null || program.health.mob !== null) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 MOB，松动度指令已忽略',
    });
  }

  // 7. Furcation (FI / FURC) — grade 0..4 (supports IV degree)
  if (scopeFieldsSet.has('FI')) {
    for (const rule of program.fiRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        if (isSkipped(fdi, 'FI')) {
          noteSkipBlocked(line, fdi, 'FI');
          continue;
        }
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
          if (tooth.furcation_buccal !== null) recordPatch(fdi, 'furcation_buccal', tooth.furcation_buccal, null, line);
          if (tooth.furcation_lingual !== null) recordPatch(fdi, 'furcation_lingual', tooth.furcation_lingual, null, line);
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
        if (!matchesWhere(tooth, rule.where)) continue;

        const upper = isUpperMolar(fdi);
        let changed = false;

        const writeBuccalFi = (val: number | null) => {
          const prevArr = tooth.furcation_buccal ? [...tooth.furcation_buccal] : null;
          const cur = tooth.furcation_buccal?.[0] ?? null;
          if (rule.isClear) {
            if (mode === 'keep' && cur != null) {
              noteKeepSkipped(line, fdi, 'FURC B');
              return;
            }
            assignedFurcTargets.add(`${fdi}.B`);
            tooth.furcation_buccal = null;
            recordPatch(fdi, 'furcation_buccal', prevArr, null, line);
            changed = true;
            return;
          }
          if (mode === 'keep' && cur != null) {
            if (cur !== val) noteKeepSkipped(line, fdi, 'FURC B');
            return;
          }
          tooth.furcation_buccal = [val];
          recordPatch(fdi, 'furcation_buccal', prevArr, [val], line);
          changed = true;
        };

        const writeLingualFi = (idx: 0 | 1, val: number | null) => {
          const prevArr = tooth.furcation_lingual ? [...tooth.furcation_lingual] : null;
          const arr = tooth.furcation_lingual ? [...tooth.furcation_lingual] : upper ? [null, null] : [null];
          const cur = arr[idx] ?? null;
          if (rule.isClear) {
            if (mode === 'keep' && cur != null) {
              noteKeepSkipped(line, fdi, idx === 0 ? 'FURC ML/L' : 'FURC DL');
              return;
            }
            assignedFurcTargets.add(`${fdi}.L.${idx}`);
            arr[idx] = null;
            const nextArr = arr.every((v) => v == null) ? null : arr;
            tooth.furcation_lingual = nextArr;
            recordPatch(fdi, 'furcation_lingual', prevArr, nextArr ? [...nextArr] : null, line);
            changed = true;
            return;
          }
          if (mode === 'keep' && cur != null) {
            if (cur !== val) noteKeepSkipped(line, fdi, idx === 0 ? 'FURC ML/L' : 'FURC DL');
            return;
          }
          arr[idx] = val;
          tooth.furcation_lingual = arr;
          recordPatch(fdi, 'furcation_lingual', prevArr, [...arr], line);
          changed = true;
        };

        if (rule.target === 'B' || rule.target === 'ALL') writeBuccalFi(rule.grade);
        if (rule.target === 'L' || rule.target === 'ALL') {
          writeLingualFi(0, rule.grade);
          if (upper) writeLingualFi(1, rule.grade);
        }
        if (rule.target === 'ML') writeLingualFi(0, rule.grade);
        if (rule.target === 'DL' && upper) writeLingualFi(1, rule.grade);
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.fiRules.length > 0 || program.defaults.furc !== null || program.health.furc !== null) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 FURC，根分叉指令已忽略',
    });
  }

  // 7b. KTW (0..15; supports delta += / -=; @KEEP ignores equal values)
  if (scopeFieldsSet.has('KTW')) {
    for (const rule of program.ktwRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        if (isSkipped(fdi, 'KTW')) {
          noteSkipBlocked(line, fdi, 'KTW');
          continue;
        }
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
        if (!matchesWhere(tooth, rule.where)) continue;
        const prev = tooth.keratinized_tissue_width ?? null;
        if (rule.delta) {
          if (prev == null) {
            deltaSkippedEmptySites += 1;
            noteDeltaNoBase(line, fdi, 'KTW');
            continue;
          }
          const next = Math.min(KTW_LIMITS.maxMm, Math.max(KTW_LIMITS.minMm, prev + rule.delta.sign * rule.delta.amount));
          tooth.keratinized_tissue_width = next;
          recordPatch(fdi, 'keratinized_tissue_width', prev, next, line);
          deltaAppliedSites += 1;
          affectedTeethSet.add(fdi);
        } else if (rule.isClear) {
          if (mode === 'keep' && prev != null) {
            noteKeepSkipped(line, fdi, 'KTW');
            continue;
          }
          tooth.keratinized_tissue_width = null;
          recordPatch(fdi, 'keratinized_tissue_width', prev, null, line);
          affectedTeethSet.add(fdi);
        } else if (mode === 'keep' && prev != null) {
          if (prev !== rule.value) noteKeepSkipped(line, fdi, 'KTW');
        } else {
          tooth.keratinized_tissue_width = rule.value;
          recordPatch(fdi, 'keratinized_tissue_width', prev, rule.value, line);
          affectedTeethSet.add(fdi);
        }
      }
    }
  } else if (program.ktwRules.length > 0 || program.defaults.ktw !== null) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 KTW，角化组织宽度指令已忽略',
    });
  }

  // 7c. SUP (per-side @KEEP protection for NONE and individual sites)
  if (scopeFieldsSet.has('SUP')) {
    for (const rule of program.supRules) {
      const mode = resolveMode(rule.mode);
      const line = rule.line ?? 1;
      for (const fdi of rule.teeth) {
        if (!scopeTeethSet.has(fdi)) continue;
        if (isSkipped(fdi, 'SUP')) {
          noteSkipBlocked(line, fdi, 'SUP');
          continue;
        }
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
          const sidesToClear = new Set(rule.sites.map((s) => s.side));
          for (const side of sidesToClear) {
            const field = side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual';
            if (mode === 'keep' && Array.isArray(tooth[field])) {
              noteKeepSkipped(line, fdi, 'SUP');
              continue;
            }
            assignedSupSides.add(`${fdi}.${side}`);
            if (tooth[field] !== null) {
              recordPatch(fdi, field, tooth[field], null, line);
              tooth[field] = null;
              affectedTeethSet.add(fdi);
            }
          }
          continue;
        }
        if (rule.isAllNegative) {
          const sidesToApply = new Set(rule.sites.map((s) => s.side));
          let changed = false;
          for (const side of sidesToApply) {
            if (
              rule.where &&
              ![0, 1, 2].some((idx) =>
                matchesWhere(tooth, rule.where, { side, index: idx as 0 | 1 | 2 }),
              )
            ) {
              continue;
            }
            const field = side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual';
            const existing = normalizeBoolTriple(tooth[field]);
            if (existing && mode === 'keep') {
              if (existing.some(Boolean)) noteKeepSkipped(line, fdi, 'SUP');
              continue;
            }
            const next: BoolTriple = [false, false, false];
            recordPatch(fdi, field, existing ? [...existing] : null, next, line);
            tooth[field] = next;
            changed = true;
          }
          if (changed) affectedTeethSet.add(fdi);
          continue;
        }

        const ops: FlagOp[] = rule.ops ?? [{ sites: rule.sites, plaque: [], value: true }];
        let changed = false;
        for (const op of ops) {
          const touchedBySide = new Map<'buccal' | 'lingual', SiteCoord[]>();
          for (const site of op.sites) {
            if (!matchesWhere(tooth, rule.where, site)) continue;
            const list = touchedBySide.get(site.side) ?? [];
            list.push(site);
            touchedBySide.set(site.side, list);
          }
          for (const [side, sideSites] of touchedBySide) {
            const field = side === 'buccal' ? 'suppuration_buccal' : 'suppuration_lingual';
            const existing = normalizeBoolTriple(tooth[field]);
            const before = existing ? ([...existing] as BoolTriple) : null;
            if (existing && mode === 'keep') {
              const wouldChange = sideSites.some((s) => existing[s.index] !== op.value);
              if (wouldChange) noteKeepSkipped(line, fdi, 'SUP');
              continue;
            }
            const arr = (existing ? [...existing] : [false, false, false]) as BoolTriple;
            for (const site of sideSites) arr[site.index] = op.value;
            tooth[field] = arr;
            recordPatch(fdi, field, before, [...arr], line);
            changed = true;
          }
        }
        if (changed) affectedTeethSet.add(fdi);
      }
    }
  } else if (program.supRules.length > 0 || program.defaults.sup !== null || program.health.sup !== null) {
    pushDiagnostic(diagnostics, warnings, {
      code: 'OUT_OF_SCOPE',
      severity: 'warning',
      line: 1,
      message: '本次作用域未包含 SUP，溢脓指令已忽略',
    });
  }

  // 8. Default fills (*_DEFAULT commands -> auto-fill B -> auto-fill A)
  const fillEmptyDepthSites = (
    fdi: number,
    field: 'PD' | 'REC',
    def: DslDefaultValue,
    assigned: Set<string>,
  ): number => {
    if (isSkipped(fdi, field)) return 0;
    const tooth = chartData[String(fdi)];
    if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) return 0;
    let filled = 0;
    for (const side of ['buccal', 'lingual'] as const) {
      const toothField: keyof ToothData =
        field === 'PD'
          ? side === 'buccal'
            ? 'probing_depth_buccal'
            : 'probing_depth_lingual'
          : side === 'buccal'
            ? 'recession_buccal'
            : 'recession_lingual';
      const arr = tooth[toothField] as [number | null, number | null, number | null];
      for (const idx of [0, 1, 2] as const) {
        const key = `${fdi}.${side}.${idx}`;
        if (assigned.has(key)) continue;
        if (arr[idx] != null) continue;
        const val = resolveDefaultVal(def, fdi, field, side, idx);
        if (val == null) continue;
        arr[idx] = val;
        recordPatch(fdi, toothField, null, val, 0, idx);
        assigned.add(key);
        filled += 1;
      }
    }
    return filled;
  };

  const applyNonDepthDefaultsToTooth = (
    fdi: number,
    values: {
      bop: boolean | null;
      sup: boolean | null;
      pi: boolean | null;
      mob: number | null;
      furc: number | null;
      ktw: number | null;
    },
  ): number => {
    const tooth = chartData[String(fdi)];
    if (!tooth || tooth.tooth_type === 'missing') return 0;
    const isProbable = !NON_PROBABLE_TYPES.has(tooth.tooth_type);
    let count = 0;

    if (values.bop !== null && scopeFieldsSet.has('BOP') && isProbable && !isSkipped(fdi, 'BOP')) {
      for (const [side, field] of [
        ['buccal', 'bleeding_buccal'],
        ['lingual', 'bleeding_lingual'],
      ] as const) {
        if (assignedBopSides.has(`${fdi}.${side}`)) continue;
        if (!Array.isArray(tooth[field])) {
          const val: BoolTriple = [values.bop, values.bop, values.bop];
          tooth[field] = val;
          recordPatch(fdi, field, null, [...val], 0);
          assignedBopSides.add(`${fdi}.${side}`);
          count += 1;
        }
      }
    }
    if (values.sup !== null && scopeFieldsSet.has('SUP') && isProbable && !isSkipped(fdi, 'SUP')) {
      for (const [side, field] of [
        ['buccal', 'suppuration_buccal'],
        ['lingual', 'suppuration_lingual'],
      ] as const) {
        if (assignedSupSides.has(`${fdi}.${side}`)) continue;
        if (!Array.isArray(tooth[field])) {
          const val: BoolTriple = [values.sup, values.sup, values.sup];
          tooth[field] = val;
          recordPatch(fdi, field, null, [...val], 0);
          assignedSupSides.add(`${fdi}.${side}`);
          count += 1;
        }
      }
    }
    if (values.pi !== null && scopeFieldsSet.has('PLQ') && isProbable && !isSkipped(fdi, 'PLQ')) {
      const before = [...normalizePlaque(tooth.plaque)] as PlaqueQuad;
      const next = [...before] as PlaqueQuad;
      let changed = false;
      for (let i = 0; i < 4; i += 1) {
        if (assignedPiSites.has(`${fdi}.${i}`)) continue;
        if (next[i] === null) {
          next[i] = values.pi;
          assignedPiSites.add(`${fdi}.${i}`);
          changed = true;
        }
      }
      if (changed) {
        tooth.plaque = next;
        recordPatch(fdi, 'plaque', before, [...next], 0);
        count += 1;
      }
    }
    if (
      values.mob !== null &&
      scopeFieldsSet.has('TM') &&
      !isSkipped(fdi, 'TM') &&
      !assignedMobTeeth.has(fdi) &&
      tooth.mobility == null
    ) {
      tooth.mobility = values.mob;
      recordPatch(fdi, 'mobility', null, values.mob, 0);
      assignedMobTeeth.add(fdi);
      count += 1;
    }
    if (
      values.furc !== null &&
      scopeFieldsSet.has('FI') &&
      isProbable &&
      tooth.tooth_type !== 'implant' &&
      isMolar(fdi) &&
      !isSkipped(fdi, 'FI')
    ) {
      if (!assignedFurcTargets.has(`${fdi}.B`) && !tooth.furcation_buccal) {
        tooth.furcation_buccal = [values.furc];
        recordPatch(fdi, 'furcation_buccal', null, [values.furc], 0);
        assignedFurcTargets.add(`${fdi}.B`);
        count += 1;
      }
      const lingualBlocked = isUpperMolar(fdi)
        ? assignedFurcTargets.has(`${fdi}.L.0`) || assignedFurcTargets.has(`${fdi}.L.1`)
        : assignedFurcTargets.has(`${fdi}.L.0`);
      if (!tooth.furcation_lingual && !lingualBlocked) {
        const nextL = isUpperMolar(fdi) ? [values.furc, values.furc] : [values.furc];
        tooth.furcation_lingual = nextL;
        recordPatch(fdi, 'furcation_lingual', null, [...nextL], 0);
        assignedFurcTargets.add(`${fdi}.L.0`);
        if (isUpperMolar(fdi)) assignedFurcTargets.add(`${fdi}.L.1`);
        count += 1;
      }
    }
    if (
      values.ktw !== null &&
      scopeFieldsSet.has('KTW') &&
      isProbable &&
      !isSkipped(fdi, 'KTW') &&
      tooth.keratinized_tissue_width == null
    ) {
      tooth.keratinized_tissue_width = values.ktw;
      recordPatch(fdi, 'keratinized_tissue_width', null, values.ktw, 0);
      count += 1;
    }
    return count;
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
  for (const r of program.pdRules) noteMentioned(r.teeth, 'PD');
  for (const r of program.recRules) noteMentioned(r.teeth, 'REC');
  for (const r of program.bopRules) noteMentioned(r.teeth, 'BOP');
  for (const r of program.plqRules) noteMentioned(r.teeth, 'PLQ');
  for (const r of program.tmRules) noteMentioned(r.teeth, 'TM');
  for (const r of program.fiRules) noteMentioned(r.teeth, 'FI');
  for (const r of program.ktwRules) noteMentioned(r.teeth, 'KTW');
  for (const r of program.supRules) noteMentioned(r.teeth, 'SUP');
  for (const r of program.seqRules) noteMentioned(r.teeth, r.field);

  const involvedFields = new Set<PerioDslField>();
  for (const fields of mentionedFieldsByTooth.values()) {
    for (const f of fields) involvedFields.add(f);
  }
  if (program.defaults.pd && scopeFieldsSet.has('PD')) involvedFields.add('PD');
  if (program.defaults.gm && scopeFieldsSet.has('REC')) involvedFields.add('REC');

  // Explicit *_DEFAULT commands (deterministic values always allowed in clinical mode).
  let pdDefaultFilledSites = 0;
  let gmDefaultFilledSites = 0;
  let otherDefaultFilledCount = 0;

  if (program.defaults.pd && scopeFieldsSet.has('PD')) {
    for (const fdi of scopeTeethSet) {
      const filled = fillEmptyDepthSites(fdi, 'PD', program.defaults.pd, assignedPdSites);
      if (filled > 0) {
        pdDefaultFilledSites += filled;
        affectedTeethSet.add(fdi);
      }
    }
  }
  if (program.defaults.gm && scopeFieldsSet.has('REC')) {
    for (const fdi of scopeTeethSet) {
      const filled = fillEmptyDepthSites(fdi, 'REC', program.defaults.gm, assignedGmSites);
      if (filled > 0) {
        gmDefaultFilledSites += filled;
        affectedTeethSet.add(fdi);
      }
    }
  }
  for (const fdi of scopeTeethSet) {
    const filled = applyNonDepthDefaultsToTooth(fdi, {
      bop: program.defaults.bop,
      sup: program.defaults.sup,
      pi: program.defaults.pi,
      mob: program.defaults.mob,
      furc: program.defaults.furc,
      ktw: program.defaults.ktw,
    });
    if (filled > 0) {
      otherDefaultFilledCount += filled;
      affectedTeethSet.add(fdi);
    }
  }

  // 8b. HEALTH / *_HEALTH presets (lower priority than explicit rules and *_DEFAULT, higher than auto-fill B/A).
  const healthTeethSet = program.health.teeth
    ? new Set(program.health.teeth.filter((fdi) => scopeTeethSet.has(fdi)))
    : null;
  const hasHealthDirective =
    healthTeethSet !== null ||
    program.health.pd !== null ||
    program.health.gm !== null ||
    program.health.bop !== null ||
    program.health.sup !== null ||
    program.health.pi !== null ||
    program.health.mob !== null ||
    program.health.furc !== null;

  let healthPdFilledSites = 0;
  let healthGmFilledSites = 0;
  let healthOtherFilledCount = 0;

  if (hasHealthDirective) {
    const getDeterministicVal = (
      def: DslDefaultValue,
      side: 'buccal' | 'lingual',
      idx: 0 | 1 | 2,
    ): number | null => {
      if (def.kind === 'exact') return def.value;
      if (def.kind === 'triple') return def.values[idx];
      if (def.kind === 'six') return side === 'buccal' ? def.buccal[idx] : def.lingual[idx];
      return null;
    };

    const effectiveHealthPd: DslDefaultValue | null =
      program.health.pd ??
      (healthTeethSet ? { kind: 'triple', values: [...HEALTH_DEFAULTS.pd] } : null);
    const effectiveHealthGm: DslDefaultValue | null =
      program.health.gm ??
      (healthTeethSet ? { kind: 'triple', values: [...HEALTH_DEFAULTS.gm] } : null);

    // Warn if both PD_HEALTH and GM_HEALTH are active and produce negative CAL at any site.
    if (
      effectiveHealthPd &&
      effectiveHealthGm &&
      scopeFieldsSet.has('PD') &&
      scopeFieldsSet.has('REC')
    ) {
      let hasNegCal = false;
      for (const side of ['buccal', 'lingual'] as const) {
        for (const idx of [0, 1, 2] as const) {
          const pdVal = getDeterministicVal(effectiveHealthPd, side, idx);
          const gmVal = getDeterministicVal(effectiveHealthGm, side, idx);
          if (pdVal != null && gmVal != null && pdVal + gmVal < 0) {
            hasNegCal = true;
            break;
          }
        }
        if (hasNegCal) break;
      }
      if (hasNegCal) {
        pushDiagnostic(diagnostics, warnings, {
          code: 'HEALTH_CAL_NEGATIVE',
          severity: 'warning',
          line: 1,
          message: 'PD_HEALTH 与 GM_HEALTH 组合存在 CAL < 0 的位点（PD + GM < 0），请确认两者是否匹配',
          hint: '默认健康基准为 PD_HEALTH: 3,2,3 与 GM_HEALTH: -3,-2,-3（CAL = 0）',
        });
      }
    }

    for (const fdi of scopeTeethSet) {
      const inHealthGroup = healthTeethSet?.has(fdi) ?? false;
      const toothPd =
        program.health.pd ??
        (inHealthGroup ? ({ kind: 'triple', values: [...HEALTH_DEFAULTS.pd] } as DslDefaultValue) : null);
      const toothGm =
        program.health.gm ??
        (inHealthGroup ? ({ kind: 'triple', values: [...HEALTH_DEFAULTS.gm] } as DslDefaultValue) : null);

      if (toothPd && scopeFieldsSet.has('PD')) {
        const filled = fillEmptyDepthSites(fdi, 'PD', toothPd, assignedPdSites);
        if (filled > 0) {
          healthPdFilledSites += filled;
          affectedTeethSet.add(fdi);
        }
      }
      if (toothGm && scopeFieldsSet.has('REC')) {
        const filled = fillEmptyDepthSites(fdi, 'REC', toothGm, assignedGmSites);
        if (filled > 0) {
          healthGmFilledSites += filled;
          affectedTeethSet.add(fdi);
        }
      }

      const filledOther = applyNonDepthDefaultsToTooth(fdi, {
        bop: program.health.bop ?? (inHealthGroup ? HEALTH_DEFAULTS.bop : null),
        sup: program.health.sup ?? (inHealthGroup ? HEALTH_DEFAULTS.sup : null),
        pi: program.health.pi ?? (inHealthGroup ? HEALTH_DEFAULTS.pi : null),
        mob: program.health.mob ?? (inHealthGroup ? HEALTH_DEFAULTS.mob : null),
        furc: program.health.furc ?? (inHealthGroup ? HEALTH_DEFAULTS.furc : null),
        ktw: null,
      });
      if (filledOther > 0) {
        healthOtherFilledCount += filledOther;
        affectedTeethSet.add(fdi);
      }
    }
  }

  // Fallback PD auto-fill source for B/A:
  // - Deterministic `options.defaultPdValue` when provided (clinical-safe).
  // - Extension-provided fallback only when a random-capable extension is explicitly attached.
  const autoFillPdDefault: DslDefaultValue | null =
    options.defaultPdValue != null
      ? { kind: 'exact', value: Math.min(PD_LIMITS.maxMm, Math.max(PD_LIMITS.minMm, Math.round(options.defaultPdValue))) }
      : hasRandomCapableExt
        ? {
            kind: 'ext',
            extensionId: extensions.find((e) => typeof e.resolveDepthValue === 'function')!.id,
            payload: undefined,
          }
        : null;

  const enableAutoFillB =
    options.autoFillMentionedSites ?? hasRandomCapableExt;

  const autoFillPdBlocked = new Set([...assignedPdSites, ...deltaSkippedPdSites]);
  let mentionedSitesFilled = 0;
  if (enableAutoFillB) {
    for (const [fdi, fields] of mentionedFieldsByTooth) {
      const tooth = chartData[String(fdi)];
      if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) continue;
      let filled = 0;
      if (fields.has('PD') && autoFillPdDefault) {
        filled += fillEmptyDepthSites(fdi, 'PD', autoFillPdDefault, autoFillPdBlocked);
      }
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
      if (involvedFields.has('PD') && autoFillPdDefault) {
        filled += fillEmptyDepthSites(fdi, 'PD', autoFillPdDefault, autoFillPdBlocked);
      }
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
  const missingInScope = program.missingTeeth.flatMap((m) => m.teeth).filter((t) => scopeTeethSet.has(t));
  if (missingInScope.length > 0 && scopeFieldsSet.has('TYPE')) {
    summaryLines.push(`缺失牙：${[...new Set(missingInScope)].join(', ')}`);
  }
  if (scopeFieldsSet.has('PD') && program.pdRules.length > 0) {
    summaryLines.push(`PD 规则：${program.pdRules.length} 条`);
  }
  if (program.defaults.pd && pdDefaultFilledSites > 0) {
    summaryLines.push(`余牙位点 PD 默认填入：${pdDefaultFilledSites} 个位点`);
  }
  if (program.defaults.gm && gmDefaultFilledSites > 0) {
    summaryLines.push(`余牙位点 GM 默认填入：${gmDefaultFilledSites} 个位点`);
  }
  if (otherDefaultFilledCount > 0) {
    summaryLines.push(`其余指标默认填入：${otherDefaultFilledCount} 项`);
  }
  if (healthPdFilledSites > 0) {
    summaryLines.push(`健康预设 PD 填入：${healthPdFilledSites} 个位点`);
  }
  if (healthGmFilledSites > 0) {
    summaryLines.push(`健康预设 GM 填入：${healthGmFilledSites} 个位点`);
  }
  if (healthOtherFilledCount > 0) {
    summaryLines.push(`健康预设其他指标：${healthOtherFilledCount} 项`);
  }
  if (mentionedSitesFilled > 0) {
    summaryLines.push(`提及牙未提及位点：补填 ${mentionedSitesFilled} 个位点`);
  }
  if (unmentionedTeethFilled > 0) {
    summaryLines.push(`未提及牙：${unmentionedTeethFilled} 颗（${[...involvedFields].join('/')}）`);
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
  for (const ext of extensions) {
    if (ext.formatSummary) {
      summaryLines.push(...ext.formatSummary(extStates.get(ext.id)));
    }
  }
  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  if (errorCount > 0) {
    summaryLines.push(`跳过异常行/子句：${errorCount} 处`);
  }

  return {
    chartData,
    program: { ...program, warnings: [...warnings], diagnostics: [...diagnostics] },
    patches,
    affectedTeeth: [...affectedTeethSet].sort((a, b) => a - b),
    effectiveScopeTeeth: effectiveTeethList,
    effectiveScopeFields: effectiveFieldsList,
    summaryLines,
    warnings,
    diagnostics,
  };
}
