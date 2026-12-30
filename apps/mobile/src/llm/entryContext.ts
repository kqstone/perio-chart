import { buildChartData, type ChartData, type ToothData } from '@kqstone/perio-chart';
import { ALL_FDI_TEETH, isToothEmpty } from '@kqstone/perio-chart/dsl';

export interface PreviousRound {
  inputText: string;
  dslText: string;
}

/**
 * Leading continuation cues: only trigger when they appear at the start of an
 * utterance (optionally preceded by punctuation or short conversational fillers),
 * avoiding false positives on within-sentence phrases such as
 * “16邻面5mm，其余2-3mm” or “16和26一样都是4mm”.
 */
export const LEADING_CONTINUATION_CUES: readonly string[] = [
  '接着',
  '继续',
  '然后',
  '另外',
  '还有',
  '再加',
  '补充',
  '同样',
  '一样',
  '余下',
  '剩下',
  '其余',
  '改一下',
  '更正',
  '纠正',
  '同上',
  '上述',
];

/**
 * Anaphoric / correction cues: safe to match anywhere in an utterance because
 * they refer back to a prior turn or request modifying a previous record.
 * Note: “上面” requires a referential suffix (e.g. 上面那/上面说/和上面一样)
 * to avoid false triggers on colloquial upper-jaw phrasing like “上面1到6”.
 */
export const ANYWHERE_CONTINUATION_CUES: readonly string[] = [
  '刚才',
  '前面',
  '上面那',
  '上面说',
  '上面这',
  '上面几',
  '上面提',
  '上面录',
  '上面的',
  '上面也',
  '上面改',
  '和上面一样',
  '跟上面一样',
  '同上',
  '上述',
  '上一步',
  '上一轮',
  '上一条',
  '上一句',
  '改一下',
  '更正',
  '纠正',
];

const LEADING_PUNCT_RE = /^[，,、。；;：:!！?？\s]+/;
const LEADING_FILLER_RE = /^(?:哦对了|对了|好的|好吧|那么|那个|嗯|哦|啊|好|那|行)[，,、。；;：:\s]+/;

/** Strip leading punctuation and short conversational fillers before start-cue checks. */
function stripLeadingFillers(text: string): string {
  let out = text.trim();
  for (let i = 0; i < 4; i += 1) {
    const afterPunct = out.replace(LEADING_PUNCT_RE, '');
    const afterFiller = afterPunct.replace(LEADING_FILLER_RE, '');
    if (afterFiller === out) break;
    out = afterFiller;
  }
  return out;
}

/** Detect whether the current dictation references or continues the previous round. */
export function hasContinuationCue(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const start = stripLeadingFillers(trimmed);
  if (LEADING_CONTINUATION_CUES.some((cue) => start.startsWith(cue))) {
    return true;
  }
  return ANYWHERE_CONTINUATION_CUES.some((cue) => trimmed.includes(cue));
}

// ============================================================================
// Module-level singleton store for the previous successful round
// ============================================================================

let previousRoundState: PreviousRound | null = null;

export function getPreviousRound(): PreviousRound | null {
  return previousRoundState ? { ...previousRoundState } : null;
}

export function setPreviousRound(round: PreviousRound | null): void {
  if (!round) {
    previousRoundState = null;
    return;
  }
  previousRoundState = {
    inputText: round.inputText,
    dslText: round.dslText,
  };
}

export function clearPreviousRound(): void {
  previousRoundState = null;
}

// ============================================================================
// Compact chart structure summary (~100-200 tokens, <= 320 Chinese chars)
// ============================================================================

export const MAX_CHART_SUMMARY_CHARS = 320;
const DEEP_POCKET_THRESHOLD_MM = 6;
const NON_PROBABLE_TYPES = new Set(['missing', 'bridge', 'removable']);

/**
 * Compress FDI tooth numbers into quadrant-local consecutive ranges
 * (e.g. [11,12,13,14,21,22] -> "11-14,21,22"). Never merges across quadrants.
 */
export function compressTeethRanges(teeth: readonly number[]): string {
  if (teeth.length === 0) return '';
  const sorted = [...new Set(teeth)].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i];
    const quad = Math.floor(start / 10);
    let end = start;
    while (
      i + 1 < sorted.length &&
      Math.floor(sorted[i + 1] / 10) === quad &&
      sorted[i + 1] === end + 1
    ) {
      i += 1;
      end = sorted[i];
    }
    if (end === start) {
      parts.push(String(start));
    } else if (end === start + 1) {
      parts.push(`${start},${end}`);
    } else {
      parts.push(`${start}-${end}`);
    }
    i += 1;
  }
  return parts.join(',');
}

function getMaxToothPd(tooth: ToothData): number | null {
  let max: number | null = null;
  for (const v of tooth.probing_depth_buccal) {
    if (v != null && (max == null || v > max)) max = v;
  }
  for (const v of tooth.probing_depth_lingual) {
    if (v != null && (max == null || v > max)) max = v;
  }
  return max;
}

function hasAnyPlaque(tooth: ToothData): boolean {
  return Array.isArray(tooth.plaque) && tooth.plaque.some((v) => v !== null);
}

function formatMetricStat(label: string, teeth: readonly number[], includeList = true): string {
  if (!includeList || teeth.length === 0 || teeth.length > 4) {
    return `${label} ${teeth.length}`;
  }
  return `${label} ${teeth.length}(${compressTeethRanges(teeth)})`;
}

/**
 * Build a compact per-round snapshot of the current periodontal chart state:
 * abnormal tooth types, recorded vs unrecorded teeth, per-metric coverage,
 * and deep-pocket hints (PD >= 6mm). Always produces a summary, including for
 * empty charts. Kept compact within MAX_CHART_SUMMARY_CHARS.
 */
export function buildChartStructureSummary(chart: ChartData): string {
  const normalized = buildChartData(chart);

  const missing: number[] = [];
  const implant: number[] = [];
  const bridge: number[] = [];
  const removable: number[] = [];
  const crown: number[] = [];

  const recorded: number[] = [];
  const unrecorded: number[] = [];

  const pdTeeth: number[] = [];
  const gmTeeth: number[] = [];
  const bopTeeth: number[] = [];
  const supTeeth: number[] = [];
  const piTeeth: number[] = [];
  const mobTeeth: number[] = [];
  const furcTeeth: number[] = [];

  const deepPockets: Array<{ fdi: number; maxPd: number }> = [];

  for (const fdi of ALL_FDI_TEETH) {
    const tooth = normalized[String(fdi)];
    if (!tooth) continue;

    switch (tooth.tooth_type) {
      case 'missing':
        missing.push(fdi);
        break;
      case 'implant':
        implant.push(fdi);
        break;
      case 'bridge':
        bridge.push(fdi);
        break;
      case 'removable':
        removable.push(fdi);
        break;
      case 'crown':
        crown.push(fdi);
        break;
      default:
        break;
    }

    const empty = isToothEmpty(tooth);
    if (!empty) {
      recorded.push(fdi);
    } else if (!NON_PROBABLE_TYPES.has(tooth.tooth_type)) {
      unrecorded.push(fdi);
    }

    const maxPd = getMaxToothPd(tooth);
    if (maxPd != null) {
      pdTeeth.push(fdi);
      if (maxPd >= DEEP_POCKET_THRESHOLD_MM) {
        deepPockets.push({ fdi, maxPd });
      }
    }
    if (
      tooth.recession_buccal.some((v) => v != null) ||
      tooth.recession_lingual.some((v) => v != null)
    ) {
      gmTeeth.push(fdi);
    }
    if (Array.isArray(tooth.bleeding_buccal) || Array.isArray(tooth.bleeding_lingual)) {
      bopTeeth.push(fdi);
    }
    if (Array.isArray(tooth.suppuration_buccal) || Array.isArray(tooth.suppuration_lingual)) {
      supTeeth.push(fdi);
    }
    if (hasAnyPlaque(tooth)) {
      piTeeth.push(fdi);
    }
    if (tooth.mobility != null) {
      mobTeeth.push(fdi);
    }
    if (
      (tooth.furcation_buccal ?? []).some((v) => v != null) ||
      (tooth.furcation_lingual ?? []).some((v) => v != null)
    ) {
      furcTeeth.push(fdi);
    }
  }

  const typeParts: string[] = [];
  if (missing.length > 0) typeParts.push(`缺:${compressTeethRanges(missing)}`);
  if (implant.length > 0) typeParts.push(`种:${compressTeethRanges(implant)}`);
  if (bridge.length > 0) typeParts.push(`桥:${compressTeethRanges(bridge)}`);
  if (removable.length > 0) typeParts.push(`活:${compressTeethRanges(removable)}`);
  if (crown.length > 0) typeParts.push(`冠:${compressTeethRanges(crown)}`);
  const typeLine = typeParts.length > 0 ? `牙型:${typeParts.join('；')}` : '牙型:全部天然牙';

  // Empty chart fast path.
  if (recorded.length === 0 && typeParts.length === 0) {
    return [
      '状态:空表，全口32牙未录',
      '牙型:全部天然牙',
      '指标:PD 0|GM 0|BOP 0|SUP 0|PI 0|MOB 0|FURC 0',
    ].join('\n');
  }

  const formatStateLine = (withLists: boolean): string => {
    if (recorded.length === 0) {
      return `状态:已录0牙；未录${unrecorded.length}牙`;
    }
    if (unrecorded.length === 0) {
      return `状态:已录${recorded.length}牙(全部在列牙)；未录0牙`;
    }
    if (!withLists) {
      return `状态:已录${recorded.length}牙；未录${unrecorded.length}牙`;
    }
    const recStr = compressTeethRanges(recorded);
    const unrecStr = compressTeethRanges(unrecorded);
    return `状态:已录${recorded.length}牙(${recStr})；未录${unrecorded.length}牙(${unrecStr})`;
  };

  const formatMetricsLine = (withLists: boolean): string =>
    `指标:${[
      formatMetricStat('PD', pdTeeth, withLists),
      formatMetricStat('GM', gmTeeth, withLists),
      formatMetricStat('BOP', bopTeeth, withLists),
      formatMetricStat('SUP', supTeeth, withLists),
      formatMetricStat('PI', piTeeth, withLists),
      formatMetricStat('MOB', mobTeeth, withLists),
      formatMetricStat('FURC', furcTeeth, withLists),
    ].join('|')}`;

  const formatDeepLine = (detailed: boolean): string => {
    if (deepPockets.length === 0) return '';
    const sortedDeep = [...deepPockets].sort((a, b) => a.fdi - b.fdi);
    if (detailed && sortedDeep.length <= 8) {
      return `深袋PD≥${DEEP_POCKET_THRESHOLD_MM}:${sortedDeep
        .map((item) => `${item.fdi}(${item.maxPd})`)
        .join(',')}`;
    }
    const maxAll = sortedDeep.reduce((m, item) => Math.max(m, item.maxPd), 0);
    return `深袋PD≥${DEEP_POCKET_THRESHOLD_MM}:${compressTeethRanges(
      sortedDeep.map((item) => item.fdi),
    )}(${sortedDeep.length}牙,最高${maxAll}mm)`;
  };

  // Try full detail first, then progressively compact if over budget.
  const candidates: Array<() => string> = [
    () => [formatStateLine(true), typeLine, formatMetricsLine(true), formatDeepLine(true)].filter(Boolean).join('\n'),
    () => [formatStateLine(true), typeLine, formatMetricsLine(false), formatDeepLine(false)].filter(Boolean).join('\n'),
    () => [formatStateLine(false), typeLine, formatMetricsLine(false), formatDeepLine(false)].filter(Boolean).join('\n'),
  ];

  for (const build of candidates) {
    const out = build();
    if (out.length <= MAX_CHART_SUMMARY_CHARS) {
      return out;
    }
  }

  // Absolute safety cap for extreme edge cases (e.g. 32 disjoint abnormal types).
  const fallback = candidates[candidates.length - 1]();
  return `${fallback.slice(0, MAX_CHART_SUMMARY_CHARS - 1)}…`;
}
