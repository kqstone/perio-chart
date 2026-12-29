import type { ChartData, ToothData } from '../types';
import type { PerioItem } from '../visibleItems';
import type { DslRandomMode, DslWriteMode, PerioDslField } from './constants';
import type { PerioDslAst } from './ast';

export type DslDiagnosticSeverity = 'error' | 'warning' | 'info';
export type DslParseMode = 'strict' | 'lenient';
export type DslWritePolicy = 'allow-ovr' | 'keep-only';

export type DslDiagnosticCode =
  | 'INPUT_LIMIT_EXCEEDED'
  | 'UNSUPPORTED_DSL_VERSION'
  | 'SYNTAX_ERROR'
  | 'LEGACY_ALIAS_REJECTED'
  | 'PII_FIELD_FORBIDDEN'
  | 'UNKNOWN_META_KEY'
  | 'META_KEY_UNPERSISTED'
  | 'INVALID_META_VALUE'
  | 'INVALID_TOOTH'
  | 'CROSS_QUADRANT_RANGE'
  | 'EMPTY_TOOTH_SET'
  | 'UNKNOWN_SITE'
  | 'UNKNOWN_FIELD'
  | 'UNKNOWN_TOOTH_TYPE'
  | 'UNKNOWN_PRESET'
  | 'INVALID_VALUE'
  | 'VALUE_OUT_OF_RANGE'
  | 'NON_INTEGER_VALUE'
  | 'DECIMAL_ROUNDED'
  | 'CM_SCALE_BLOCKED'
  | 'RANDOM_DISABLED_IN_CLINICAL'
  | 'IMPLANT_FURC_BLOCKED'
  | 'SINGLE_ROOT_FURC_BLOCKED'
  | 'FURC_ENTRANCE_MISMATCH'
  | 'NON_PROBABLE_IGNORED'
  | 'OUT_OF_SCOPE'
  | 'SCOPE_CONFLICT'
  | 'MODE_CONFLICT'
  | 'SKIP_BLOCKED'
  | 'KEEP_SKIPPED'
  | 'MISSING_CLEARED'
  | 'DELTA_NO_BASE'
  | 'WHERE_INVALID'
  | 'SEQ_DIRECTION_REQUIRED'
  | 'SEQ_DIRECTION_IMPLICIT'
  | 'SEQ_LENGTH_MISMATCH'
  | 'NORMAL_CAL_NEGATIVE';

export interface DslDiagnostic {
  code: DslDiagnosticCode;
  severity: DslDiagnosticSeverity;
  line: number;
  /** 1-based start column. */
  column: number;
  /** 1-based exclusive/inclusive end column for editor highlighting. */
  endColumn?: number;
  tooth?: number;
  field?: PerioDslField;
  expected?: string;
  actual?: string;
  message: string;
  fixSuggestion?: string;
}

export interface DslLimits {
  maxBytes?: number;
  maxLines?: number;
  maxStatements?: number;
  maxPatchOps?: number;
}

export interface ChartMeta {
  date?: string | null;
  bl?: number | null;
  smoking?: 'none' | 'light' | 'heavy' | '' | null;
  systemic?: 'none' | 'present' | '' | null;
  items?: readonly PerioItem[] | null;
}

export interface DslBlockedOp {
  line: number;
  column: number;
  reason: 'MODE_CONFLICT' | 'SCOPE_CONFLICT';
  message: string;
}

export interface SiteCoord {
  side: 'buccal' | 'lingual';
  index: 0 | 1 | 2;
}

export interface IntRange {
  min: number;
  max: number;
  randomMode?: DslRandomMode;
}

export interface DslDepthExtValue {
  kind: 'ext';
  extensionId: string;
  payload: unknown;
}

export interface DslDeltaExtValue {
  kind: 'ext_delta';
  extensionId: string;
  sign: 1 | -1;
  payload: unknown;
}

export type DepthTripleValue = [number | null, number | null, number | null];

export type DepthRuleValue =
  | { kind: 'exact'; value: number }
  | { kind: 'triple'; values: DepthTripleValue }
  | { kind: 'six'; buccal: DepthTripleValue; lingual: DepthTripleValue }
  | { kind: 'clear' }
  | { kind: 'delta'; sign: 1 | -1; amount: number }
  | DslDepthExtValue
  | DslDeltaExtValue;

export type DslDefaultDepthValue =
  | { kind: 'exact'; value: number }
  | { kind: 'triple'; values: [number, number, number] }
  | { kind: 'six'; buccal: [number, number, number]; lingual: [number, number, number] }
  | DslDepthExtValue;

export type DslCompareOp = '>' | '>=' | '<' | '<=' | '=' | '!=';

export interface DslWhereCondition {
  field: 'PD' | 'GM' | 'KTW' | 'MOB' | 'FURC' | 'BOP' | 'SUP' | 'PI';
  op: DslCompareOp;
  value: number | boolean;
}

export interface DslWhereClause {
  conditions: DslWhereCondition[];
}

export interface ChartPatchOp {
  fdi: number;
  field: keyof ToothData;
  index?: number;
  before: unknown;
  after: unknown;
  line: number;
}

export interface DslExtensionContext {
  rawText: string;
  seed?: number;
  baseChart?: ChartData;
}

export interface DslExtension {
  readonly id: string;
  createExecutionState?(ctx: DslExtensionContext): unknown;
  parseDepthValue?(input: {
    raw: string;
    field: 'PD' | 'GM';
    line: number;
    column?: number;
    tooth?: number;
    emitDiagnostic: (diag: DslDiagnostic) => void;
  }): { handled: false } | { handled: true; value: DslDepthExtValue | null };
  parseDeltaValue?(input: {
    raw: string;
    sign: 1 | -1;
    field: 'PD' | 'GM';
    line: number;
    column?: number;
    tooth?: number;
    emitDiagnostic: (diag: DslDiagnostic) => void;
  }): { handled: false } | { handled: true; value: DslDeltaExtValue | null };
  parseDefaultRange?(input: {
    raw: string;
    field: 'PD' | 'GM';
    line: number;
    column?: number;
    emitDiagnostic: (diag: DslDiagnostic) => void;
  }): { handled: false } | { handled: true; value: DslDepthExtValue | null };
  resolveDepthValue?(input: {
    value: DslDepthExtValue;
    state: unknown;
    fdi: number;
    field: 'PD' | 'GM';
    side: 'buccal' | 'lingual';
    siteIndex: 0 | 1 | 2;
    purpose: 'explicit' | 'default';
  }): number;
  resolveDeltaMagnitude?(input: {
    value: DslDeltaExtValue;
    state: unknown;
    fdi: number;
    field: 'PD' | 'GM';
    side: 'buccal' | 'lingual';
    siteIndex: 0 | 1 | 2;
  }): number;
  formatSummary?(state: unknown): string[];
}

export interface ParseDslOptions {
  /** strict (default) for clinical/CI/serialization; lenient for LLM/manual input. */
  mode?: DslParseMode;
  /** Only honored when mode === 'lenient'. Default false. */
  allowDecimalRounding?: boolean;
  /** Explicit per-call DSL extensions (no global registry). Default: clinical mode ([]). */
  extensions?: readonly DslExtension[];
  /** Override input/statement/patch safety limits. */
  limits?: DslLimits;
}

export interface ApplyDslOptions extends ParseDslOptions {
  baseChart?: ChartData;
  baseMeta?: ChartMeta;
  /** Write policy enforced by host UI. Default 'allow-ovr'. */
  policy?: DslWritePolicy;
  /** When true (default), any error diagnostic aborts committing the entire program. */
  atomic?: boolean;
  /** Default write mode when neither @mode nor inline @keep/@ovr is specified. */
  defaultWriteMode?: DslWriteMode;
  /** When true, resets in-scope fields on in-scope teeth before applying rules. Default false. */
  resetScopedFields?: boolean;
  /** Host-locked tooth scope (cannot be widened by @scope). */
  uiScopeTeeth?: number[] | null;
  /** Host-locked field scope (cannot be widened by @scope). */
  uiScopeFields?: PerioDslField[] | null;
  /** Optional A auto-fill (unmentioned empty teeth). Default false. */
  autoFillUnmentionedTeeth?: boolean;
  /** Optional B auto-fill (mentioned teeth empty sites). Default false. */
  autoFillMentionedSites?: boolean;
  /** Deterministic PD value for A/B auto-fill in clinical mode (0..19, never clamped). */
  defaultPdValue?: number;
  /** Optional integer seed passed to extensions (e.g. random extension). */
  seed?: number;
}

export interface ApplyDslResult {
  applied: boolean;
  chartData: ChartData;
  meta: ChartMeta;
  ast: PerioDslAst;
  patches: ChartPatchOp[];
  blockedOps: DslBlockedOp[];
  affectedTeeth: number[];
  effectiveScopeTeeth: number[];
  effectiveScopeFields: PerioDslField[];
  summaryLines: string[];
  warnings: string[];
  diagnostics: DslDiagnostic[];
}

export interface SerializeDslOptions {
  /** Compact Canonical (zero-null default extraction + same-signature tooth merging). Default false. */
  compact?: boolean;
  /** Include non-PII chart-level @meta header when present. */
  meta?: ChartMeta;
  /** Include `@perio 2` version header. Default true. */
  includeHeader?: boolean;
}

export interface ChartTypeSummary {
  missing: number[];
  implant: number[];
  bridge: number[];
  removable: number[];
  crown: number[];
}

export function formatDiagnosticsForRepair(diagnostics: readonly DslDiagnostic[]): string {
  return diagnostics
    .map((d) => {
      const toothPart = d.tooth != null ? ` tooth=${d.tooth}` : '';
      const fieldPart = d.field ? ` field=${d.field}` : '';
      const actualPart = d.actual !== undefined ? ` actual=${JSON.stringify(d.actual)}` : '';
      const expectedPart = d.expected !== undefined ? ` expected=${JSON.stringify(d.expected)}` : '';
      const fixPart = d.fixSuggestion ? ` fix=${JSON.stringify(d.fixSuggestion)}` : '';
      return `[L${d.line}:${d.column} ${d.severity.toUpperCase()} ${d.code}${toothPart}${fieldPart}]${actualPart}${expectedPart}${fixPart} — ${d.message}`;
    })
    .join('\n');
}
