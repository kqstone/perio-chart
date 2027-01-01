/**
 * Pure clinical-safe PerioDSL 2.0 core (`@kqstone/perio-chart/dsl`).
 * Zero React, DOM, Antd, LLM, ASR, eval, or extension-specific code.
 * Optional extensions are verified by the host and attached per call via
 * `options.extensions` using the unified v1 extension interface.
 */
export {
  ALL_FDI_TEETH,
  ALL_METRIC_FIELDS,
  ALL_PERIO_DSL_FIELDS,
  ALLOWED_META_KEYS,
  CIGS_LIMITS,
  COMPACT_DEFAULT_MIN_FRACTION,
  DEFAULT_DSL_LIMITS,
  DSL_EXTENSION_API_VERSION,
  DSL_MAJOR_VERSION,
  FDI_DISPLAY_INDEX,
  FDI_DISPLAY_ORDER,
  FIELD_DISPLAY_NAME,
  FORBIDDEN_META_PII_KEYS,
  FURC_LIMITS,
  GM_SIGN_CONTRACT,
  HBA1C_LIMITS,
  KNOWN_DSL_EXTENSION_CAPABILITIES,
  KTW_LIMITS,
  LEGACY_FIELD_ALIASES,
  MOB_LIMITS,
  NON_PROBABLE_TYPES,
  NORMAL_DEFAULTS,
  PD_LIMITS,
  SITE_ORDER_SPEC,
  TOOTH_GROUPS,
  UNPERSISTED_META_KEYS,
  VALID_FDI_SET,
  VALID_TOOTH_TYPES,
  formatGmSignPromptRule,
  normalizeGmValue,
  smokingTierFromCigs,
} from './constants';
export type {
  DslSeqDirection,
  DslWriteMode,
  PerioDslField,
  PerioMetricField,
} from './constants';

export type {
  AstSpan,
  BoolSideAssignValue,
  DefaultAssignment,
  DefaultStmtNode,
  DslStatement,
  FurcAssignValue,
  FurcTarget,
  MetaStmtNode,
  MetricListEntry,
  MetricListStmtNode,
  ModeStmtNode,
  PerioDslAst,
  PiAssignValue,
  PresetNormalStmtNode,
  ScopeStmtNode,
  SeqStmtNode,
  SeqTokenValue,
  SeqToothEntry,
  SkipStmtNode,
  ToothAction,
  ToothStmtNode,
} from './ast';

export { formatDiagnosticsForRepair } from './types';
export type {
  ApplyDslOptions,
  ApplyDslResult,
  ChartMeta,
  ChartPatchOp,
  ChartTypeSummary,
  DepthRuleValue,
  DepthTripleValue,
  DslBlockedOp,
  DslClinicalDataImpact,
  DslCompareOp,
  DslDefaultDepthValue,
  DslDiagnostic,
  DslDiagnosticCode,
  DslDiagnosticSeverity,
  DslExtDeltaNode,
  DslExtStatementNode,
  DslExtValueNode,
  DslExtension,
  DslExtensionCapability,
  DslExtensionExecContext,
  DslExtensionManifest,
  DslExtensionProvenance,
  DslExtensionRiskLevel,
  DslLimits,
  DslParseMode,
  DslWhereClause,
  DslWhereCondition,
  DslWritePolicy,
  ParseDslOptions,
  SerializeDslOptions,
  SiteCoord,
} from './types';

export { lexPerioDsl } from './lexer';
export type { LexLine, LexResult, LexToken } from './lexer';

export {
  SITE_MAP,
  parseFieldScopeSpec,
  parsePerioDsl,
  parsePerioRuleDsl,
  parseToothSpec,
} from './parser';

export { applyPerioDsl, applyPerioRuleDsl } from './executor';

export {
  cloneChartData,
  extractChartTypeSummary,
  formatChartTypeSummary,
  isChartEmpty,
  isToothEmpty,
  resetToothField,
} from './chartHelpers';

export {
  compressTeethDisplayOrder,
  serializeChartToDsl,
  serializeKtwSupToDsl,
} from './serializer';
