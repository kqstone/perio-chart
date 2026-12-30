import type { ToothType } from '../types';
import type { DslSeqDirection, DslWriteMode, PerioDslField, PerioMetricField } from './constants';
import type {
  ChartMeta,
  DepthRuleValue,
  DslDefaultDepthValue,
  DslDiagnostic,
  DslExtDeltaNode,
  DslExtStatementNode,
  DslExtValueNode,
  DslWhereClause,
  SiteCoord,
} from './types';

export interface AstSpan {
  line: number;
  column: number;
  endColumn: number;
}

export interface MetaStmtNode extends AstSpan {
  kind: 'meta';
  patch: ChartMeta;
}

export interface ScopeStmtNode extends AstSpan {
  kind: 'scope';
  teeth: number[] | null;
  fields: PerioDslField[] | null;
  hasTeeth: boolean;
  hasFields: boolean;
}

export interface ModeStmtNode extends AstSpan {
  kind: 'mode';
  mode: DslWriteMode;
}

export interface SkipStmtNode extends AstSpan {
  kind: 'skip';
  teeth: number[];
  fields: PerioDslField[];
}

export type DefaultAssignment =
  | {
      field: 'PD' | 'GM';
      side: 'both' | 'buccal' | 'lingual';
      value: DslDefaultDepthValue;
      line: number;
      column: number;
    }
  | {
      field: 'BOP' | 'SUP';
      side: 'both' | 'buccal' | 'lingual';
      value: boolean | DslExtValueNode;
      line: number;
      column: number;
    }
  | {
      field: 'PI';
      value: boolean | DslExtValueNode;
      line: number;
      column: number;
    }
  | {
      field: 'MOB' | 'FURC' | 'KTW';
      value: number | DslExtValueNode;
      line: number;
      column: number;
    };

export interface DefaultStmtNode extends AstSpan {
  kind: 'default';
  teeth: number[] | null;
  assignments: DefaultAssignment[];
}

export interface PresetNormalStmtNode extends AstSpan {
  kind: 'preset_normal';
  teeth: number[] | null;
  overrides: DefaultAssignment[];
}

export type FurcTarget = 'b' | 'l' | 'ml' | 'dl' | 'all';

export type FurcAssignValue =
  | { kind: 'clear' }
  | { kind: 'scalar'; value: number }
  | {
      kind: 'pair';
      buccal: number | null;
      lingual: [number | null] | [number | null, number | null];
    };

export type BoolSideAssignValue =
  | { kind: 'clear' }
  | { kind: 'all'; value: boolean }
  | { kind: 'triple'; values: [boolean, boolean, boolean] }
  | { kind: 'pair'; buccal: [boolean, boolean, boolean] | null; lingual: [boolean, boolean, boolean] | null };

export type PiAssignValue =
  | { kind: 'clear' }
  | { kind: 'all'; value: boolean }
  | { kind: 'quad'; values: [boolean | null, boolean | null, boolean | null, boolean | null] };

export type ToothAction =
  | {
      kind: 'tooth_type';
      toothType: ToothType;
      line: number;
      column: number;
    }
  | {
      kind: 'depth';
      field: 'PD' | 'GM';
      siteSel: string | null;
      sites: SiteCoord[];
      value: DepthRuleValue;
      line: number;
      column: number;
    }
  | {
      kind: 'bool_side';
      field: 'BOP' | 'SUP';
      sideSel: 'all' | 'b' | 'l' | 'sites';
      sites: SiteCoord[];
      value: BoolSideAssignValue | DslExtValueNode;
      line: number;
      column: number;
    }
  | {
      kind: 'pi';
      indices: Array<0 | 1 | 2 | 3> | null;
      value: PiAssignValue | DslExtValueNode;
      line: number;
      column: number;
    }
  | {
      kind: 'mob';
      value: number | null | DslExtValueNode;
      line: number;
      column: number;
    }
  | {
      kind: 'furc';
      target: FurcTarget | null;
      value: FurcAssignValue | DslExtValueNode;
      line: number;
      column: number;
    }
  | {
      kind: 'ktw';
      value: number | null | DslExtValueNode;
      delta?: { sign: 1 | -1; amount: number } | DslExtDeltaNode;
      line: number;
      column: number;
    };

export interface ToothStmtNode extends AstSpan {
  kind: 'tooth';
  mode?: DslWriteMode;
  teeth: number[];
  where?: DslWhereClause;
  actions: ToothAction[];
}

export type MetricListEntry =
  | {
      fdi: number;
      sites: SiteCoord[];
      plaqueIndices: Array<0 | 1 | 2 | 3>;
      /** true/false for +/-; null for _ clear (valid on PI and side-level BOP/SUP). */
      value: boolean | null;
      isWholeSideBopSup?: 'b' | 'l' | 'all';
      line: number;
      column: number;
    }
  | {
      fdi: number;
      action: Exclude<ToothAction, { kind: 'tooth_type' }>;
      line: number;
      column: number;
    };

export interface MetricListStmtNode extends AstSpan {
  kind: 'metric_list';
  mode?: DslWriteMode;
  metric: PerioMetricField;
  entries: MetricListEntry[];
}

export interface SeqToothEntry {
  fdi: number;
  /** True when this tooth came from a descending same-quadrant range or pair (used by @flow). */
  descending: boolean;
}

export type SeqTokenValue =
  | { kind: 'depth_triple'; values: [number | null, number | null, number | null] }
  | {
      kind: 'depth_six';
      buccal: [number | null, number | null, number | null];
      lingual: [number | null, number | null, number | null];
    }
  | { kind: 'depth_scalar'; value: number | null }
  | { kind: 'bool_triple'; values: [boolean, boolean, boolean] | null }
  | {
      kind: 'bool_six';
      buccal: [boolean, boolean, boolean] | null;
      lingual: [boolean, boolean, boolean] | null;
    }
  | { kind: 'pi_quad'; values: [boolean | null, boolean | null, boolean | null, boolean | null] }
  | { kind: 'furc'; value: FurcAssignValue }
  | { kind: 'scalar'; value: number | null };

export interface SeqStmtNode extends AstSpan {
  kind: 'seq';
  mode?: DslWriteMode;
  metric: PerioMetricField;
  teeth: SeqToothEntry[];
  side: 'buccal' | 'lingual' | 'both';
  direction: DslSeqDirection;
  directionExplicit: boolean;
  hasDescendingRange: boolean;
  tokens: Array<{ value: SeqTokenValue; line: number; column: number }>;
}

export type DslStatement =
  | MetaStmtNode
  | ScopeStmtNode
  | ModeStmtNode
  | SkipStmtNode
  | DefaultStmtNode
  | PresetNormalStmtNode
  | ToothStmtNode
  | MetricListStmtNode
  | SeqStmtNode
  | DslExtStatementNode;

export interface PerioDslAst {
  version: number;
  rawText: string;
  meta: ChartMeta;
  statements: DslStatement[];
  diagnostics: DslDiagnostic[];
}
