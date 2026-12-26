/**
 * Pure clinical-safe periodontal DSL core (`@kqstone/perio-chart/dsl`).
 * Zero React, DOM, Antd, LLM, ASR, or RNG dependencies.
 * Random ranges and `~s`/`~t`/`~adj` are shipped separately via
 * `@kqstone/perio-chart/dsl-random` and opt-in through `options.extensions`.
 */
export {
  ALL_FDI_TEETH,
  ALL_PERIO_DSL_FIELDS,
  FIELD_DISPLAY_NAME,
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  HEALTH_DEFAULTS,
  KTW_LIMITS,
  MOB_LIMITS,
  NON_PROBABLE_TYPES,
  PD_LIMITS,
  SITE_ORDER_SPEC,
  TOOTH_GROUPS,
  VALID_FDI_SET,
  formatGmSignPromptRule,
  normalizeGmValue,
} from './constants';
export type { DslRandomMode, DslWriteMode, PerioDslField } from './constants';

export {
  formatDiagnosticsForRepair,
} from './types';
export type {
  ApplyDslOptions,
  ApplyDslResult,
  ChartPatchOp,
  ChartTypeSummary,
  DefaultRules,
  DepthRuleValue,
  DslCompareOp,
  DslDefaultValue,
  DslDeltaExtValue,
  DslDepthExtValue,
  DslDiagnostic,
  DslDiagnosticCode,
  DslDiagnosticSeverity,
  DslExtension,
  DslExtensionContext,
  DslWhereClause,
  DslWhereCondition,
  FlagOp,
  HealthRules,
  IntRange,
  ParseDslOptions,
  ParsedDslProgram,
  ParsedSeqRule,
  SiteCoord,
} from './types';

export {
  FIELD_ALIAS,
  SITE_MAP,
  parseFieldScopeSpec,
  parsePerioRuleDsl,
  parseToothSpec,
} from './parser';

export { applyPerioRuleDsl } from './executor';

export {
  cloneChartData,
  extractChartTypeSummary,
  formatChartTypeSummary,
  isChartEmpty,
  isToothEmpty,
  resetToothField,
} from './chartHelpers';

export {
  serializeChartToDsl,
  serializeKtwSupToDsl,
} from './serializer';
