import type { ChartData, ToothData, ToothType } from '../types';
import type { DslRandomMode, DslWriteMode, PerioDslField } from './constants';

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
  | 'RANDOM_DISABLED_IN_CLINICAL'
  | 'IMPLANT_FI_CLEARED'
  | 'SINGLE_ROOT_FI_BLOCKED'
  | 'NON_PROBABLE_IGNORED'
  | 'OUT_OF_SCOPE'
  | 'SKIP_BLOCKED'
  | 'KEEP_SKIPPED'
  | 'MISSING_CLEARED'
  | 'DELTA_NO_BASE'
  | 'WHERE_INVALID'
  | 'SEQ_LENGTH_MISMATCH'
  | 'HEALTH_CAL_NEGATIVE';

export interface DslDiagnostic {
  code: DslDiagnosticCode;
  severity: DslDiagnosticSeverity;
  line: number;
  column?: number;
  tooth?: number;
  message: string;
  hint?: string;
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

export type DepthRuleValue =
  | { kind: 'exact'; value: number }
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
      amount: number;
    }
  | DslDepthExtValue
  | DslDeltaExtValue;

export type DslDefaultValue =
  | { kind: 'exact'; value: number }
  | { kind: 'triple'; values: [number, number, number] }
  | {
      kind: 'six';
      buccal: [number, number, number];
      lingual: [number, number, number];
    }
  | DslDepthExtValue;

export interface FlagOp {
  sites: SiteCoord[];
  plaque: Array<0 | 1 | 2 | 3>;
  value: boolean;
  isClear?: boolean;
}

export type DslCompareOp = '>' | '>=' | '<' | '<=' | '==' | '!=';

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
    field: 'PD' | 'REC';
    line: number;
    tooth?: number;
    emitDiagnostic: (diag: DslDiagnostic) => void;
  }): { handled: false } | { handled: true; value: DslDepthExtValue | null };
  parseDeltaValue?(input: {
    raw: string;
    sign: 1 | -1;
    field: 'PD' | 'REC';
    line: number;
    tooth?: number;
    emitDiagnostic: (diag: DslDiagnostic) => void;
  }): { handled: false } | { handled: true; value: DslDeltaExtValue | null };
  parseDefaultRange?(input: {
    raw: string;
    field: 'PD' | 'REC';
    line: number;
    emitDiagnostic: (diag: DslDiagnostic) => void;
  }): { handled: false } | { handled: true; value: DslDepthExtValue | null };
  resolveDepthValue?(input: {
    value: DslDepthExtValue;
    state: unknown;
    fdi: number;
    field: 'PD' | 'REC';
    side: 'buccal' | 'lingual';
    siteIndex: 0 | 1 | 2;
    purpose: 'explicit' | 'default';
  }): number;
  resolveDeltaMagnitude?(input: {
    value: DslDeltaExtValue;
    state: unknown;
    fdi: number;
    field: 'PD' | 'REC';
    side: 'buccal' | 'lingual';
    siteIndex: 0 | 1 | 2;
  }): number;
  formatSummary?(state: unknown): string[];
}

export interface ParseDslOptions {
  /** Explicit per-call DSL extensions (no global registry). Default: clinical mode ([]). */
  extensions?: readonly DslExtension[];
}

export interface DefaultRules {
  pd: DslDefaultValue | null;
  gm: DslDefaultValue | null;
  bop: boolean | null;
  sup: boolean | null;
  pi: boolean | null;
  mob: number | null;
  furc: number | null;
  ktw: number | null;
}

export interface HealthRules {
  /** When non-null, `HEALTH` enables all 7 healthy defaults on these teeth. */
  teeth: number[] | null;
  pd: DslDefaultValue | null;
  gm: DslDefaultValue | null;
  bop: boolean | null;
  sup: boolean | null;
  pi: boolean | null;
  mob: number | null;
  furc: number | null;
}

export interface ParsedSeqRule {
  field: 'PD' | 'REC';
  teeth: number[];
  side: 'buccal' | 'lingual' | 'both';
  /** Raw site triples in traversal order (one triple per side per tooth). */
  values: Array<number | null>;
  mode?: DslWriteMode;
  line?: number;
}

export interface ParsedDslProgram {
  rawText: string;
  normalizedLines: string[];
  scopeTeeth: number[] | null;
  scopeFields: PerioDslField[] | null;
  defaults: DefaultRules;
  health: HealthRules;
  missingTeeth: Array<{ teeth: number[]; mode?: DslWriteMode; line?: number }>;
  toothTypes: Array<{ teeth: number[]; toothType: ToothType; mode?: DslWriteMode; line?: number }>;
  skipRules: Array<{ teeth: number[]; fields: PerioDslField[]; line?: number }>;
  pdRules: Array<{
    teeth: number[];
    siteSpec: string;
    sites: SiteCoord[];
    value: DepthRuleValue;
    where?: DslWhereClause;
    mode?: DslWriteMode;
    line?: number;
  }>;
  recRules: Array<{
    teeth: number[];
    sites: SiteCoord[];
    value: DepthRuleValue;
    where?: DslWhereClause;
    mode?: DslWriteMode;
    line?: number;
  }>;
  bopRules: Array<{
    teeth: number[];
    sites: SiteCoord[];
    ops?: FlagOp[];
    where?: DslWhereClause;
    mode?: DslWriteMode;
    line?: number;
  }>;
  plqRules: Array<{
    teeth: number[];
    plaqueIndices: Array<0 | 1 | 2 | 3>;
    ops?: FlagOp[];
    where?: DslWhereClause;
    mode?: DslWriteMode;
    line?: number;
  }>;
  tmRules: Array<{
    teeth: number[];
    grade: number | null;
    isClear?: boolean;
    where?: DslWhereClause;
    mode?: DslWriteMode;
    line?: number;
  }>;
  fiRules: Array<{
    teeth: number[];
    target: 'B' | 'L' | 'ML' | 'DL' | 'ALL';
    grade: number | null;
    isClear?: boolean;
    where?: DslWhereClause;
    mode?: DslWriteMode;
    line?: number;
  }>;
  ktwRules: Array<{
    teeth: number[];
    value: number | null;
    delta?: { sign: 1 | -1; amount: number };
    isClear?: boolean;
    where?: DslWhereClause;
    mode?: DslWriteMode;
    line?: number;
  }>;
  supRules: Array<{
    teeth: number[];
    sites: SiteCoord[];
    ops?: FlagOp[];
    isAllNegative?: boolean;
    isClear?: boolean;
    where?: DslWhereClause;
    mode?: DslWriteMode;
    line?: number;
  }>;
  seqRules: ParsedSeqRule[];
  warnings: string[];
  diagnostics: DslDiagnostic[];
}

export interface ApplyDslOptions extends ParseDslOptions {
  baseChart?: ChartData;
  /**
   * A: fill unmentioned empty teeth using defaultPdValue (or random extension default).
   * Default false. Never fabricates random values in clinical mode without extension.
   */
  autoFillUnmentionedTeeth?: boolean;
  /**
   * B: fill unmentioned empty sites on mentioned teeth using defaultPdValue
   * (or random extension default). Default false in clinical mode when neither
   * defaultPdValue nor a random extension is supplied.
   */
  autoFillMentionedSites?: boolean;
  /** Deterministic PD value used by A/B auto-fill in clinical mode (e.g. 2). */
  defaultPdValue?: number;
  uiScopeTeeth?: number[] | null;
  uiScopeFields?: PerioDslField[] | null;
  /** When true (default), resets in-scope fields on in-scope teeth before applying rules. */
  resetScopedFields?: boolean;
  /** Default write mode when a line omits @KEEP / @OVR. */
  defaultWriteMode?: DslWriteMode;
  /** Optional integer seed passed to extensions (e.g. random extension). */
  seed?: number;
}

export interface ApplyDslResult {
  chartData: ChartData;
  program: ParsedDslProgram;
  patches: ChartPatchOp[];
  affectedTeeth: number[];
  effectiveScopeTeeth: number[];
  effectiveScopeFields: PerioDslField[];
  summaryLines: string[];
  warnings: string[];
  diagnostics: DslDiagnostic[];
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
      const hintPart = d.hint ? `（建议：${d.hint}）` : '';
      return `[L${d.line} ${d.severity.toUpperCase()} ${d.code}${toothPart}] ${d.message}${hintPart}`;
    })
    .join('\n');
}
