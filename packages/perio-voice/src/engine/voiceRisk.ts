// Pure M3 safety kernel: low-confidence detection, unified patch-based risk
// grading (Low / Medium / High), and confirm/cancel phrase matching.
// Zero React, DOM, ASR, network, eval, or extension-runtime dependencies.
import { isToothEmpty, type ChartPatchOp, type DslDiagnostic, type DslExtension } from '@kqstone/perio-chart/dsl';
import {
  isUpperMolar,
  type ChartData,
  type ToothData,
} from '@kqstone/perio-chart';

export type VoiceRiskLevel = 'low' | 'medium' | 'high';

export type VoiceRiskCode =
  | 'DEEP_PD'
  | 'ADJACENT_PD_JUMP'
  | 'EXTREME_GM'
  | 'HIGH_MOB'
  | 'HIGH_FURC'
  | 'OVERWRITE_EXISTING'
  | 'REPEATED_SITE_EDIT'
  | 'CLEAR_DATA'
  | 'DESTRUCTIVE_TOOTH_TYPE'
  | 'BULK_OVERWRITE'
  | 'AMBIGUOUS_SPLIT';

export interface VoiceRiskFinding {
  code: VoiceRiskCode;
  level: 'medium' | 'high';
  message: string;
  teeth?: number[];
}

export interface VoiceRiskAssessment {
  level: VoiceRiskLevel;
  findings: VoiceRiskFinding[];
  overwrittenTeeth: number[];
  overwrittenCells: number;
  clearedTeeth: number[];
}

export type VoiceLowConfReason =
  | 'UNPARSED_WITH_SIGNAL'
  | 'DSL_REJECTED'
  | 'SITE_COUNT_MISMATCH'
  | 'LONG_NUMBER_BURST';

export type VoicePendingActionKind =
  | 'low_confidence'
  | 'high_risk'
  | 'llm_preview'
  | 'llm_conflict';

export type VoiceConfirmOutcome = 'accepted' | 'rejected' | 'timeout' | 'superseded';

export interface VoicePendingAction {
  id: string;
  kind: VoicePendingActionKind;
  reasonCode: string;
  reasonText: string;
  rawText: string;
  calibratedText: string;
  candidateDsl?: string;
  candidateSummary?: string;
  affectedTeeth?: number[];
  canConfirm: boolean;
  createdAt: number;
  expiresAt: number;
  source: 'voice_rule' | 'voice_llm';
  riskFindings?: VoiceRiskFinding[];
  extensions?: readonly DslExtension[];
  seed?: number;
  /** Optional cursor & write snapshot to apply after confirming a suspended rule write. */
  postCursor?: { fdi: number; side: 'buccal' | 'lingual'; siteIndex: number; metric: string; direction: 'distalToMesial' | 'mesialToDistal' };
  postWrites?: ReadonlyArray<{ fdi: number; side: 'buccal' | 'lingual'; siteIndex: number; metric: string; value: number }>;
  /** Configured confirmation timeout window in ms (default VOICE_CONFIRM_TIMEOUT_MS). */
  timeoutMs?: number;
  /** True while TTS playback holds the confirmation countdown paused. */
  timerPaused?: boolean;
  /** Timestamp (ms) when the countdown was paused for TTS. */
  pausedAt?: number;
  /** Remaining confirmation window (ms) snapshotted at pause time. */
  remainingMs?: number;
}

export const VOICE_CONFIRM_TIMEOUT_MS = 10_000;
export const VOICE_CONFIRM_MAX_PAUSE_MS = 15_000;
export const VOICE_BULK_OVERWRITE_TEETH_THRESHOLD = 3;
export const VOICE_BULK_OVERWRITE_CELLS_THRESHOLD = 9;
export const VOICE_REPEATED_EDIT_WINDOW_MS = 60_000;
export const VOICE_LONG_NUMBER_BURST_THRESHOLD = 10;

const SITE_METRICS_3 = new Set(['PD', 'GM', 'BOP', 'SUP']);

const METRIC_FIELDS_SET = new Set<keyof ToothData>([
  'probing_depth_buccal',
  'probing_depth_lingual',
  'recession_buccal',
  'recession_lingual',
  'bleeding_buccal',
  'bleeding_lingual',
  'suppuration_buccal',
  'suppuration_lingual',
  'plaque',
  'mobility',
  'furcation_buccal',
  'furcation_lingual',
  'keratinized_tissue_width',
]);

function valuesEqualForRisk(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return false;
}

function isNonNullValue(v: unknown): boolean {
  if (v == null) return false;
  if (Array.isArray(v)) return v.some((x) => x != null);
  return true;
}

function hasAnyFurcation(tooth: ToothData | undefined): boolean {
  if (!tooth) return false;
  return (
    (tooth.furcation_buccal ?? []).some((v) => v != null) ||
    (tooth.furcation_lingual ?? []).some((v) => v != null)
  );
}

/** Unique key identifying a single chart cell for conflict & repeat-edit checks. */
export function patchCellKey(patch: Pick<ChartPatchOp, 'fdi' | 'field' | 'index'>): string {
  return patch.index === undefined ? `${patch.fdi}.${patch.field}` : `${patch.fdi}.${patch.field}.${patch.index}`;
}

export interface AssessVoiceWriteRiskInput {
  preChart: ChartData;
  postChart: ChartData;
  patches: readonly ChartPatchOp[];
  intentTypes?: readonly string[];
  recentSiteEdits?: ReadonlyMap<string, readonly number[]>;
  now?: number;
  ambiguousSplit?: boolean;
}

/**
 * Unified pure risk evaluator shared by BOTH the deterministic rule path and
 * the LLM fallback path.
 * - High risk (H1–H3): blocks immediate commit and requires double confirmation.
 * - Medium risk (M1–M6): commits atomically with warning badges (P5A: no TTS interrupt).
 * - Low risk: silent immediate commit.
 */
export function assessVoiceWriteRisk(input: AssessVoiceWriteRiskInput): VoiceRiskAssessment {
  const {
    preChart,
    postChart,
    patches,
    intentTypes = [],
    recentSiteEdits,
    now = Date.now(),
    ambiguousSplit = false,
  } = input;

  const findings: VoiceRiskFinding[] = [];
  const overwrittenToothSet = new Set<number>();
  const clearedToothSet = new Set<number>();
  const destructiveTypeTeeth = new Set<number>();
  const deepPdTeeth = new Set<number>();
  const jumpPdTeeth = new Set<number>();
  const extremeGmTeeth = new Set<number>();
  const highMobTeeth = new Set<number>();
  const highFurcTeeth = new Set<number>();
  const repeatedTeeth = new Set<number>();
  const pdSidesToCheck = new Set<string>();

  // Track teeth whose tooth_type changed to missing (their cleared metric
  // patches are reported under H2 DESTRUCTIVE_TOOTH_TYPE rather than H1).
  const markedMissingTeeth = new Set<number>();
  const markedImplantTeeth = new Set<number>();
  for (const p of patches) {
    if (p.field === 'tooth_type' && p.before !== p.after) {
      if (p.after === 'missing') markedMissingTeeth.add(p.fdi);
      if (p.after === 'implant') markedImplantTeeth.add(p.fdi);
    }
  }

  let overwrittenCells = 0;

  for (const p of patches) {
    if (valuesEqualForRisk(p.before, p.after)) continue;

    // H2: Destructive tooth type changes on non-empty teeth.
    if (p.field === 'tooth_type') {
      const preTooth = preChart[String(p.fdi)];
      if (p.after === 'missing' && preTooth && !isToothEmpty(preTooth)) {
        destructiveTypeTeeth.add(p.fdi);
      } else if (p.after === 'implant' && hasAnyFurcation(preTooth)) {
        destructiveTypeTeeth.add(p.fdi);
      }
      continue;
    }

    if (!METRIC_FIELDS_SET.has(p.field)) continue;

    const beforeHasData = isNonNullValue(p.before);
    const afterHasData = isNonNullValue(p.after);

    if (beforeHasData && !afterHasData) {
      // H1: explicit clear of existing metric data (exclude missing/implant auto-clears already in H2).
      const isExpectedMissingClear = markedMissingTeeth.has(p.fdi) && destructiveTypeTeeth.has(p.fdi);
      const isExpectedImplantFurcClear =
        markedImplantTeeth.has(p.fdi) &&
        destructiveTypeTeeth.has(p.fdi) &&
        (p.field === 'furcation_buccal' || p.field === 'furcation_lingual');
      if (!isExpectedMissingClear && !isExpectedImplantFurcClear) {
        clearedToothSet.add(p.fdi);
      }
    }

    if (beforeHasData) {
      overwrittenCells += 1;
      overwrittenToothSet.add(p.fdi);
    }

    // M1: Deep PD >= 7mm
    if (p.field === 'probing_depth_buccal' || p.field === 'probing_depth_lingual') {
      const side = p.field === 'probing_depth_buccal' ? 'buccal' : 'lingual';
      pdSidesToCheck.add(`${p.fdi}:${side}`);
      if (typeof p.after === 'number' && p.after >= 7) {
        deepPdTeeth.add(p.fdi);
      } else if (Array.isArray(p.after) && p.after.some((v) => typeof v === 'number' && v >= 7)) {
        deepPdTeeth.add(p.fdi);
      }
    }

    // M3: Extreme GM (|GM| >= 6mm)
    if (p.field === 'recession_buccal' || p.field === 'recession_lingual') {
      if (typeof p.after === 'number' && (p.after >= 6 || p.after <= -6)) {
        extremeGmTeeth.add(p.fdi);
      } else if (
        Array.isArray(p.after) &&
        p.after.some((v) => typeof v === 'number' && (v >= 6 || v <= -6))
      ) {
        extremeGmTeeth.add(p.fdi);
      }
    }

    // M4: MOB === 3 or FURC >= 3
    if (p.field === 'mobility' && typeof p.after === 'number' && p.after >= 3) {
      highMobTeeth.add(p.fdi);
    }
    if (p.field === 'furcation_buccal' || p.field === 'furcation_lingual') {
      if (typeof p.after === 'number' && p.after >= 3) {
        highFurcTeeth.add(p.fdi);
      } else if (Array.isArray(p.after) && p.after.some((v) => typeof v === 'number' && v >= 3)) {
        highFurcTeeth.add(p.fdi);
      }
    }

    // M6: Repeated edit to the same site within 60s
    if (recentSiteEdits) {
      const key = patchCellKey(p);
      const timestamps = recentSiteEdits.get(key);
      if (timestamps && timestamps.some((ts) => now - ts <= VOICE_REPEATED_EDIT_WINDOW_MS)) {
        repeatedTeeth.add(p.fdi);
      }
    }
  }

  // M2: Adjacent PD jump >= 4mm on any modified tooth/side
  for (const key of pdSidesToCheck) {
    const [fdiStr, side] = key.split(':');
    const fdi = Number(fdiStr);
    const tooth = postChart[fdiStr];
    if (!tooth) continue;
    const arr = side === 'buccal' ? tooth.probing_depth_buccal : tooth.probing_depth_lingual;
    if (
      (arr[0] != null && arr[1] != null && Math.abs(arr[0] - arr[1]) >= 4) ||
      (arr[1] != null && arr[2] != null && Math.abs(arr[1] - arr[2]) >= 4)
    ) {
      jumpPdTeeth.add(fdi);
    }
  }

  const overwrittenTeeth = [...overwrittenToothSet].sort((a, b) => a - b);
  const clearedTeeth = [...clearedToothSet].sort((a, b) => a - b);

  // Explicit CLEAR_TOOTH / CLEAR_ALL intents affecting existing data -> H1
  if (clearedTeeth.length > 0) {
    const label = intentTypes.includes('CLEAR_ALL')
      ? `将清空全口 ${clearedTeeth.length} 颗牙已有数据`
      : `将清空 ${clearedTeeth.join('、')} 已有数据`;
    findings.push({
      code: 'CLEAR_DATA',
      level: 'high',
      message: label,
      teeth: clearedTeeth,
    });
  }

  // H2: Destructive tooth type change
  if (destructiveTypeTeeth.size > 0) {
    const teeth = [...destructiveTypeTeeth].sort((a, b) => a - b);
    const hasMissing = teeth.some((f) => markedMissingTeeth.has(f));
    const hasImplant = teeth.some((f) => markedImplantTeeth.has(f));
    const actionLabel =
      hasMissing && hasImplant
        ? '标为缺牙/种植体'
        : hasMissing
          ? '标为缺牙'
          : '标为种植体';
    findings.push({
      code: 'DESTRUCTIVE_TOOTH_TYPE',
      level: 'high',
      message: `${teeth.join('、')} 已有记录，${actionLabel}将清空相关指标`,
      teeth,
    });
  }

  // H3: Bulk overwrite of existing finalized data (> 3 teeth OR > 9 cells)
  const isBulkOverwrite =
    overwrittenTeeth.length > VOICE_BULK_OVERWRITE_TEETH_THRESHOLD ||
    overwrittenCells > VOICE_BULK_OVERWRITE_CELLS_THRESHOLD;
  if (isBulkOverwrite) {
    findings.push({
      code: 'BULK_OVERWRITE',
      level: 'high',
      message: `将批量覆盖 ${overwrittenTeeth.length} 颗牙共 ${overwrittenCells} 项已有记录`,
      teeth: overwrittenTeeth,
    });
  }

  // M1–M6 medium-risk findings
  if (deepPdTeeth.size > 0) {
    const teeth = [...deepPdTeeth].sort((a, b) => a - b);
    findings.push({
      code: 'DEEP_PD',
      level: 'medium',
      message: `深牙周袋 PD≥7mm（${teeth.join('、')}）`,
      teeth,
    });
  }
  if (jumpPdTeeth.size > 0) {
    const teeth = [...jumpPdTeeth].sort((a, b) => a - b);
    findings.push({
      code: 'ADJACENT_PD_JUMP',
      level: 'medium',
      message: `相邻位点 PD 突跳≥4mm（${teeth.join('、')}）`,
      teeth,
    });
  }
  if (extremeGmTeeth.size > 0) {
    const teeth = [...extremeGmTeeth].sort((a, b) => a - b);
    findings.push({
      code: 'EXTREME_GM',
      level: 'medium',
      message: `牙龈退缩/增生数值极端（${teeth.join('、')}）`,
      teeth,
    });
  }
  if (highMobTeeth.size > 0) {
    const teeth = [...highMobTeeth].sort((a, b) => a - b);
    findings.push({
      code: 'HIGH_MOB',
      level: 'medium',
      message: `III 度松动（${teeth.join('、')}）`,
      teeth,
    });
  }
  if (highFurcTeeth.size > 0) {
    const teeth = [...highFurcTeeth].sort((a, b) => a - b);
    findings.push({
      code: 'HIGH_FURC',
      level: 'medium',
      message: `根分叉 III/IV 度（${teeth.join('、')}）`,
      teeth,
    });
  }
  if (overwrittenCells > 0 && !isBulkOverwrite && clearedTeeth.length === 0 && destructiveTypeTeeth.size === 0) {
    findings.push({
      code: 'OVERWRITE_EXISTING',
      level: 'medium',
      message: `覆盖已有记录 ${overwrittenCells} 项（${overwrittenTeeth.join('、')}）`,
      teeth: overwrittenTeeth,
    });
  }
  if (repeatedTeeth.size > 0) {
    const teeth = [...repeatedTeeth].sort((a, b) => a - b);
    findings.push({
      code: 'REPEATED_SITE_EDIT',
      level: 'medium',
      message: `60秒内重复修改（${teeth.join('、')}）`,
      teeth,
    });
  }
  if (ambiguousSplit) {
    findings.push({
      code: 'AMBIGUOUS_SPLIT',
      level: 'medium',
      message: '连续数字存在多种拆分方式，请核对',
    });
  }

  const level: VoiceRiskLevel = findings.some((f) => f.level === 'high')
    ? 'high'
    : findings.some((f) => f.level === 'medium')
      ? 'medium'
      : 'low';

  return {
    level,
    findings,
    overwrittenTeeth,
    overwrittenCells,
    clearedTeeth,
  };
}

/** Check whether a non-null field exists on a tooth before emitting `_` clears in strict mode. */
export function getNonNullToothDslFields(tooth: ToothData, fdi: number): string[] {
  const fields: string[] = [];
  if (
    tooth.probing_depth_buccal.some((v) => v != null) ||
    tooth.probing_depth_lingual.some((v) => v != null)
  ) {
    fields.push('pd=_');
  }
  if (
    tooth.recession_buccal.some((v) => v != null) ||
    tooth.recession_lingual.some((v) => v != null)
  ) {
    fields.push('gm=_');
  }
  if (tooth.bleeding_buccal != null || tooth.bleeding_lingual != null) {
    fields.push('bop=_');
  }
  if (tooth.suppuration_buccal != null || tooth.suppuration_lingual != null) {
    fields.push('sup=_');
  }
  if (Array.isArray(tooth.plaque) && tooth.plaque.some((v) => v !== null)) {
    fields.push('pi=_');
  }
  if (tooth.mobility != null) {
    fields.push('mob=_');
  }
  const hasFurcB = (tooth.furcation_buccal ?? []).some((v) => v != null);
  const hasFurcL = (tooth.furcation_lingual ?? []).some((v) => v != null);
  if (hasFurcB || hasFurcL) {
    if (tooth.tooth_type !== 'implant') {
      if (hasFurcB) fields.push('furc.b=_');
      if (hasFurcL) {
        if (isUpperMolar(fdi)) {
          if (tooth.furcation_lingual?.[0] != null) fields.push('furc.ml=_');
          if (tooth.furcation_lingual?.[1] != null) fields.push('furc.dl=_');
        } else {
          fields.push('furc.l=_');
        }
      }
    }
  }
  if (tooth.keratinized_tissue_width != null) {
    fields.push('ktw=_');
  }
  return fields;
}

const DOMAIN_SIGNAL_RE =
  /[0-9零〇一二两三四五六七八九十]|右上|左上|左下|右下|上颌|下颌|前牙|后牙|磨牙|智齿|全口|余牙|其余|正常|健康|探诊|牙周|袋深|退缩|龈缘|出血|溢脓|菌斑|松动|根分叉|角化龈|颊侧|唇侧|舌侧|腭侧|近中|远中|邻面|缺失|缺牙|种植|冠|桥|毫米|mm|加深|减少|随机|波动|正负/i;

export interface DetectLowConfidenceInput {
  rawText: string;
  calibratedText: string;
  /** Parsed intents (typed loosely to avoid circular imports with voice.ts). */
  intents: ReadonlyArray<{ type: string; reason?: string; values?: readonly number[] }>;
  metric: string;
  remainingSites: number;
  dslDiagnostics?: readonly DslDiagnostic[];
  hasActiveExtensions?: boolean;
}

export interface LowConfidenceSignal {
  reason: VoiceLowConfReason;
  message: string;
  valueCount?: number;
  remainingSites?: number;
}

/**
 * Detect low-confidence signals without relying on ASR confidence scores
 * (verified 2026-12-31: neither Bailian Paraformer-realtime-v2 nor local
 * Sherpa-ONNX SenseVoice emits sentence/word confidence fields).
 */
export function detectLowConfidenceSignal(
  input: DetectLowConfidenceInput,
): LowConfidenceSignal | null {
  const { calibratedText, intents, metric, remainingSites, dslDiagnostics, hasActiveExtensions } =
    input;

  // S2: PerioDSL 2.0 strict rejection
  if (dslDiagnostics && dslDiagnostics.some((d) => d.severity === 'error')) {
    const firstErr = dslDiagnostics.find((d) => d.severity === 'error')!;
    return {
      reason: 'DSL_REJECTED',
      message: firstErr.message || '数值或语法不符合临床规则，已退回',
    };
  }

  // S3 (P7A): Site-count mismatch on 3-site sequential metrics (PD/GM/BOP/SUP).
  // Allow values.length <= remainingSites (normal 1-2 digit split utterances);
  // suspend only when crossing teeth with a non-zero remainder or >= 10 values.
  if (SITE_METRICS_3.has(metric)) {
    const seqIntent = intents.find((i) => i.type === 'FILL_SEQUENCE' && Array.isArray(i.values));
    if (seqIntent && seqIntent.values) {
      const count = seqIntent.values.length;
      if (count >= VOICE_LONG_NUMBER_BURST_THRESHOLD) {
        return {
          reason: 'LONG_NUMBER_BURST',
          message: `单句识别到 ${count} 个数值，疑似重复或串词`,
          valueCount: count,
          remainingSites,
        };
      }
      const rem = Math.max(1, Math.min(3, remainingSites));
      if (count > rem && (count - rem) % 3 !== 0) {
        return {
          reason: 'SITE_COUNT_MISMATCH',
          message: `期望 ${rem} 位点（或其后每牙 3 位点），实收 ${count} 个数`,
          valueCount: count,
          remainingSites: rem,
        };
      }
    }
  }

  // S1: Rule parser returned IGNORE(unparsed) yet text carries dental/numeric/extension cues.
  const onlyUnparsed =
    intents.length > 0 && intents.every((i) => i.type === 'IGNORE' && i.reason === 'unparsed');
  if (onlyUnparsed) {
    const trimmed = calibratedText.replace(/[\s，。,.、；;：:！!？?]/g, '');
    const extSignal = Boolean(hasActiveExtensions && /(?:到|至|-|~|～|随机|波动|正负)/.test(trimmed));
    if (trimmed.length >= 2 && (DOMAIN_SIGNAL_RE.test(trimmed) || extSignal)) {
      return {
        reason: 'UNPARSED_WITH_SIGNAL',
        message: '未能按规则解析，疑似包含录入内容',
      };
    }
  }

  return null;
}

const HIGH_RISK_CONFIRM_RE =
  /确认执行|确认清空|确认覆盖|确认标记|确认删除|确认修改|确认填入|确认应用|确认提交/;
const LOW_CONF_CONFIRM_RE = /^(?:确认|确认执行|确认填入|确认应用|确认修改|可以|好的|执行|填入)$/;
const CANCEL_RE = /取消|算了|放弃|重报|不用了|不要了|先别/;

/**
 * Match a spoken confirmation phrase against the pending action kind.
 * High-risk operations strictly require a multi-character explicit phrase;
 * single-character words (对/是/好/嗯/行) NEVER confirm high-risk actions.
 */
export function matchConfirmCommand(rawText: string, kind: VoicePendingActionKind): boolean {
  const cleaned = (rawText || '').replace(/[\s，。,.、；;：:！!？?]/g, '');
  if (!cleaned) return false;
  if (kind === 'high_risk') {
    return HIGH_RISK_CONFIRM_RE.test(cleaned);
  }
  return HIGH_RISK_CONFIRM_RE.test(cleaned) || LOW_CONF_CONFIRM_RE.test(cleaned);
}

/** Match a spoken cancel / re-dictate phrase while a confirmation is pending. */
export function matchCancelCommand(rawText: string): boolean {
  const cleaned = (rawText || '').replace(/[\s，。,.、；;：:！!？?]/g, '');
  if (!cleaned) return false;
  return CANCEL_RE.test(cleaned);
}
