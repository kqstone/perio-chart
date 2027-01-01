import type { ChartData, ToothData } from '../types';
import type { PerioItem } from '../visibleItems';
import type {
  DslWriteMode,
  KNOWN_DSL_EXTENSION_CAPABILITIES,
  PerioDslField,
  PerioMetricField,
} from './constants';
import type { AstSpan, PerioDslAst } from './ast';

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
  | 'META_CONFLICT'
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
  | 'NORMAL_CAL_NEGATIVE'
  | 'EXTENSION_NOT_INSTALLED'
  | 'EXTENSION_DISABLED'
  | 'EXTENSION_INCOMPATIBLE'
  | 'EXTENSION_CONFLICT'
  | 'EXTENSION_EXECUTION_ERROR'
  | 'EXTENSION_VALUE_OUT_OF_RANGE';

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
  extensionId?: string;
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
  cigs?: number | null;
  systemic?: 'none' | 'present' | '' | null;
  hba1c?: number | null;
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

export type DslExtensionRiskLevel = 'low' | 'medium' | 'high';

/** Impact classification of an extension on clinical data authenticity. */
export type DslClinicalDataImpact = 'none' | 'derived' | 'synthetic';

export type DslExtensionCapability = (typeof KNOWN_DSL_EXTENSION_CAPABILITIES)[number];

/** Static manifest metadata matching manifest.json inside a .pdslx archive. */
export interface DslExtensionManifest {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly version: string;
  readonly extApiVersion: number;
  readonly coreVersionRange: string;
  readonly name: { readonly zh: string; readonly en: string };
  readonly description: { readonly zh: string; readonly en: string };
  readonly author: string;
  readonly license: string;
  readonly homepage?: string;
  readonly runtime: 'wasm-v1' | 'declarative-v1';
  readonly capabilities: readonly DslExtensionCapability[];
  readonly riskLevel: DslExtensionRiskLevel;
  readonly clinicalDataImpact: DslClinicalDataImpact;
  readonly consentVersion: number;
  readonly riskSummary: { readonly zh: string; readonly en: string };
  readonly deterministicSeedable?: boolean;
  /** Optional neutral syntax hints injected into host LLM prompts (<= 2000 chars). */
  readonly promptHints?: { readonly zh: string; readonly en?: string };
  /** Optional short human cheat sheet shown in host DSL entry UI (<= 600 chars). */
  readonly cheatSheet?: { readonly zh: string; readonly en?: string };
  /** Optional short alias for @ext.<alias>.<verb> statements (unique among enabled). */
  readonly alias?: string;
  /** Relative path -> SHA-256 hex for every file in the package (excluding manifest/sig). */
  readonly files: Readonly<Record<string, string>>;
}

/** Opaque JSON-serializable AST node produced by an extension value hook. */
export interface DslExtValueNode {
  readonly kind: 'ext_value';
  readonly extensionId: string;
  readonly field: PerioMetricField;
  readonly payload: unknown;
}

/** Opaque JSON-serializable AST node produced by an extension delta hook. */
export interface DslExtDeltaNode {
  readonly kind: 'ext_delta';
  readonly extensionId: string;
  readonly field: 'PD' | 'GM' | 'KTW';
  readonly sign: 1 | -1;
  readonly payload: unknown;
}

/** Namespaced extension statement node: `@ext.<id>[.<verb>] <rawArgs>`. */
export interface DslExtStatementNode extends AstSpan {
  readonly kind: 'ext_statement';
  readonly extensionId: string;
  readonly verb: string;
  readonly rawArgs: string;
  readonly payload: unknown;
}

export type DepthTripleValue = [number | null, number | null, number | null];

export type DepthRuleValue =
  | { kind: 'exact'; value: number }
  | { kind: 'triple'; values: DepthTripleValue }
  | { kind: 'six'; buccal: DepthTripleValue; lingual: DepthTripleValue }
  | { kind: 'clear' }
  | { kind: 'delta'; sign: 1 | -1; amount: number }
  | DslExtValueNode
  | DslExtDeltaNode;

export type DslDefaultDepthValue =
  | { kind: 'exact'; value: number }
  | { kind: 'triple'; values: [number, number, number] }
  | { kind: 'six'; buccal: [number, number, number]; lingual: [number, number, number] }
  | DslExtValueNode;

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

/** Read-only, PII-free execution context passed to extensions. */
export interface DslExtensionExecContext {
  readonly dslVersion: number;
  /** Deterministic non-reversible hash of input text (never raw sensitive notes). */
  readonly rawTextHash: string;
  /** Optional integer seed for deterministic execution. */
  readonly seed?: number;
  readonly baseChart: Readonly<ChartData>;
  readonly baseMeta: Readonly<ChartMeta>;
}

/** Provenance summary recorded by the core engine for each participating extension. */
export interface DslExtensionProvenance {
  readonly extensionId: string;
  readonly extensionVersion: string;
  readonly clinicalDataImpact: DslClinicalDataImpact;
  readonly affectedTeeth: readonly number[];
  readonly patchCount: number;
  readonly summaryLines: readonly string[];
}

/**
 * Unified PerioDSL Extension Interface v1.
 * Hosts adapt verified `.pdslx` packages (WASM or declarative) to this interface
 * and pass them explicitly per call via `options.extensions`.
 */
export interface DslExtension {
  readonly manifest: DslExtensionManifest;
  /** Optional SHA-256 hex digest of the installed .pdslx package for auditing. */
  readonly packageSha256?: string;

  createExecutionState?(ctx: DslExtensionExecContext): unknown;

  parseValue?(input: {
    raw: string;
    field: PerioMetricField;
    purpose: 'explicit' | 'default';
    line: number;
    column: number;
    tooth?: number;
    emitDiagnostic: (diag: DslDiagnostic) => void;
  }): { handled: false } | { handled: true; value: DslExtValueNode | null };

  parseDelta?(input: {
    raw: string;
    sign: 1 | -1;
    field: 'PD' | 'GM' | 'KTW';
    line: number;
    column: number;
    tooth?: number;
    emitDiagnostic: (diag: DslDiagnostic) => void;
  }): { handled: false } | { handled: true; value: DslExtDeltaNode | null };

  parseStatement?(input: {
    verb: string;
    rawArgs: string;
    line: number;
    column: number;
    emitDiagnostic: (diag: DslDiagnostic) => void;
  }): { handled: false } | { handled: true; payload: unknown | null };

  resolveValue?(input: {
    value: DslExtValueNode;
    state: unknown;
    fdi: number;
    field: PerioMetricField;
    side?: 'buccal' | 'lingual';
    siteIndex?: 0 | 1 | 2 | 3;
    purpose: 'explicit' | 'default' | 'autofill';
  }): number | boolean | null;

  resolveDelta?(input: {
    value: DslExtDeltaNode;
    state: unknown;
    fdi: number;
    field: 'PD' | 'GM' | 'KTW';
    side?: 'buccal' | 'lingual';
    siteIndex?: 0 | 1 | 2;
  }): number;

  /** Custom statements emit standard core PerioDSL 2.0 text validated by the core. */
  expandStatement?(input: {
    stmt: DslExtStatementNode;
    state: unknown;
    scopeTeeth: readonly number[];
    scopeFields: readonly PerioDslField[];
    /** Read-only snapshot of the working chart after explicit, default, and preset stages. */
    chartData?: Readonly<ChartData>;
  }): { generatedDsl: string; summaryLines?: string[] };

  /** Read-only post-execution hook; only warning/info diagnostics are permitted. */
  postValidate?(input: {
    chartData: Readonly<ChartData>;
    meta: Readonly<ChartMeta>;
    patches: readonly ChartPatchOp[];
    state: unknown;
  }): DslDiagnostic[];

  formatSummary?(state: unknown): string[];
}

export interface ParseDslOptions {
  /** strict (default) for clinical/CI/serialization; lenient for LLM/manual input. */
  mode?: DslParseMode;
  /** Only honored when mode === 'lenient'. Default false. */
  allowDecimalRounding?: boolean;
  /** Explicit per-call DSL extensions (no global registry). Default: core-only ([]). */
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
  /** Deterministic PD value for A/B auto-fill in core mode (0..19, never clamped). */
  defaultPdValue?: number;
  /** Optional integer seed passed to deterministic execution context. */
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
  extensionProvenance: DslExtensionProvenance[];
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
      const extPart = d.extensionId ? ` ext=${d.extensionId}` : '';
      const actualPart = d.actual !== undefined ? ` actual=${JSON.stringify(d.actual)}` : '';
      const expectedPart = d.expected !== undefined ? ` expected=${JSON.stringify(d.expected)}` : '';
      const fixPart = d.fixSuggestion ? ` fix=${JSON.stringify(d.fixSuggestion)}` : '';
      return `[L${d.line}:${d.column} ${d.severity.toUpperCase()} ${d.code}${toothPart}${fieldPart}${extPart}]${actualPart}${expectedPart}${fixPart} — ${d.message}`;
    })
    .join('\n');
}
