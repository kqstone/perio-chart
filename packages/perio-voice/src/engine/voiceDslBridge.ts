// Bridge compiling voice data intents/operations into pure clinical PerioDSL 2.0
// and executing them through `@kqstone/perio-chart/dsl` (extensions: []).
// Zero React, DOM, ASR, eval, or extension-runtime dependencies.
import {
  ALL_FDI_TEETH,
  ALL_PERIO_DSL_FIELDS,
  DSL_MAJOR_VERSION,
  applyPerioDsl,
  cloneChartData,
  type ApplyDslResult,
  type DslDiagnostic,
} from '@kqstone/perio-chart/dsl';
import {
  isMolar,
  isUpperMolar,
  normalizeBoolTriple,
  normalizePlaque,
  type ChartData,
  type ToothType,
} from '@kqstone/perio-chart';
import { getNonNullToothDslFields } from './voiceRisk';

export type VoiceBridgeMetric = 'PD' | 'GM' | 'BOP' | 'PI' | 'MOB' | 'FURC' | 'KTW' | 'SUP';
export type VoiceBridgeSide = 'buccal' | 'lingual';
export type VoiceBridgeDirection = 'distalToMesial' | 'mesialToDistal';

export interface VoiceDslSiteWrite {
  fdi: number;
  side: VoiceBridgeSide;
  /** Storage index: buccal MB=0,B=1,DB=2; lingual ML=0,L/P=1,DL=2. */
  siteIndex: number;
  metric: VoiceBridgeMetric;
  value: number;
  overwrite?: boolean;
}

export type VoiceDslWriteOp =
  | {
      kind: 'tooth_type';
      teeth: number[];
      toothType: ToothType;
    }
  | {
      kind: 'seq';
      writes: VoiceDslSiteWrite[];
      direction: VoiceBridgeDirection;
      overwrite?: boolean;
    }
  | {
      kind: 'range';
      teeth: number[];
      side: VoiceBridgeSide;
      metric: VoiceBridgeMetric;
      direction: VoiceBridgeDirection;
      values: number[];
      overwrite?: boolean;
    }
  | {
      kind: 'site_list';
      metric: 'BOP' | 'PI' | 'SUP';
      entries: Array<{
        fdi: number;
        side: VoiceBridgeSide;
        siteIndex: number;
        value: boolean;
      }>;
      overwrite?: boolean;
    }
  | {
      kind: 'valued_sites';
      writes: VoiceDslSiteWrite[];
      overwrite?: boolean;
    }
  | {
      kind: 'list_default';
      metric: 'BOP' | 'PI' | 'SUP' | 'MOB' | 'FURC';
    }
  | {
      kind: 'scoped_default';
      metric: VoiceBridgeMetric;
      teeth: number[];
      side: VoiceBridgeSide;
      value: number;
    }
  | {
      kind: 'clear_teeth';
      teeth: number[];
    };

export interface VoiceDslAuditEntry {
  utteranceId: number;
  timestamp: number;
  kind: 'apply' | 'undo' | 'redo' | 'rejected' | 'suspend' | 'confirm' | 'cancel' | 'timeout' | 'readonly_blocked';
  dslSource: 'voice' | 'voice_llm';
  dslVersion: number;
  dslText: string;
  patchCount: number;
  affectedTeeth: number[];
  extensionsUsed: readonly string[];
  riskLevel?: 'low' | 'medium' | 'high';
  diagnostics?: DslDiagnostic[];
}

export interface VoiceDslCompileResult {
  dslText: string;
  lines: string[];
}

export interface VoiceDslApplyResult {
  dslText: string;
  result: ApplyDslResult;
}

const UPPER_TEETH = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
const LOWER_TEETH = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];
const ALL_TEETH_COUNT = 32;

const BUCCAL_SITES_6 = ['mb', 'bc', 'db'] as const;
const LINGUAL_SITES_6 = ['ml', 'lc', 'dl'] as const;
const BUCCAL_SITES_PI = ['m', 'b', 'd'] as const;

const siteOrder = (d: VoiceBridgeDirection): readonly [0 | 1 | 2, 0 | 1 | 2, 0 | 1 | 2] =>
  d === 'distalToMesial' ? [2, 1, 0] : [0, 1, 2];

const dirTag = (d: VoiceBridgeDirection): '@d2m' | '@m2d' =>
  d === 'distalToMesial' ? '@d2m' : '@m2d';

const sideChar = (s: VoiceBridgeSide): 'b' | 'l' => (s === 'buccal' ? 'b' : 'l');

function site6Name(side: VoiceBridgeSide, siteIndex: number): string {
  const idx = Math.max(0, Math.min(2, siteIndex));
  return side === 'buccal' ? BUCCAL_SITES_6[idx] : LINGUAL_SITES_6[idx];
}

function sitePiName(side: VoiceBridgeSide, siteIndex: number): string {
  if (side === 'lingual') return 'l';
  const idx = Math.max(0, Math.min(2, siteIndex));
  return BUCCAL_SITES_PI[idx];
}

function furcTargetName(fdi: number, side: VoiceBridgeSide, siteIndex: number): string {
  if (side === 'buccal') return 'b';
  if (isUpperMolar(fdi)) return siteIndex === 1 ? 'dl' : 'ml';
  return 'l';
}

function formatDepthTriple(values: readonly [number, number, number]): string {
  const compact = values.every((v) => Number.isInteger(v) && v >= 0 && v <= 9);
  return compact ? values.join('') : values.join(',');
}

function formatBoolTriple(values: readonly [boolean, boolean, boolean]): string {
  return values.map((v) => (v ? '+' : '-')).join('');
}

function formatScalarNumber(v: number): string {
  return Number.isInteger(v) ? (v === 0 ? '0' : String(v)) : String(v);
}

/**
 * Compress a tooth list into a PerioDSL 2.0 tooth expression.
 * - `preserveOrder = false`: dedupes, matches `all`/`upper`/`lower`, compresses
 *   ascending same-quadrant runs of length >= 3 into `a-b`.
 * - `preserveOrder = true`: keeps exact dictation order and compresses
 *   consecutive same-quadrant step +/-1 runs of length >= 2 into `a-b`.
 */
export function compressVoiceTeethExpr(teeth: readonly number[], preserveOrder = false): string {
  if (teeth.length === 0) return '';
  if (preserveOrder) {
    const parts: string[] = [];
    let i = 0;
    while (i < teeth.length) {
      let j = i;
      const q = Math.floor(teeth[i] / 10);
      let step = 0;
      while (j + 1 < teeth.length) {
        const nextQ = Math.floor(teeth[j + 1] / 10);
        const diff = teeth[j + 1] - teeth[j];
        if (nextQ !== q || (diff !== 1 && diff !== -1)) break;
        if (step === 0) step = diff;
        else if (diff !== step) break;
        j += 1;
      }
      if (j > i) parts.push(`${teeth[i]}-${teeth[j]}`);
      else parts.push(String(teeth[i]));
      i = j + 1;
    }
    return parts.join(',');
  }

  const uniq = [...new Set(teeth)];
  if (uniq.length === ALL_TEETH_COUNT) return 'all';
  if (uniq.length === UPPER_TEETH.length && UPPER_TEETH.every((f) => uniq.includes(f))) return 'upper';
  if (uniq.length === LOWER_TEETH.length && LOWER_TEETH.every((f) => uniq.includes(f))) return 'lower';

  const byQuad = new Map<number, number[]>();
  for (const fdi of uniq) {
    const q = Math.floor(fdi / 10);
    const list = byQuad.get(q);
    if (list) list.push(fdi);
    else byQuad.set(q, [fdi]);
  }
  const parts: string[] = [];
  for (const [, list] of [...byQuad.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a - b);
    let i = 0;
    while (i < list.length) {
      let j = i;
      while (j + 1 < list.length && list[j + 1] === list[j] + 1) j += 1;
      const len = j - i + 1;
      if (len >= 3) parts.push(`${list[i]}-${list[j]}`);
      else {
        for (let k = i; k <= j; k += 1) parts.push(String(list[k]));
      }
      i = j + 1;
    }
  }
  return parts.join(',');
}

function siteWriteNeedsOverwrite(w: VoiceDslSiteWrite, baseChart?: ChartData): boolean {
  if (w.overwrite) return true;
  if (!baseChart) return false;
  const tooth = baseChart[String(w.fdi)];
  if (!tooth) return false;
  if (w.metric === 'PD' || w.metric === 'GM') {
    const arr =
      w.metric === 'PD'
        ? w.side === 'buccal'
          ? tooth.probing_depth_buccal
          : tooth.probing_depth_lingual
        : w.side === 'buccal'
          ? tooth.recession_buccal
          : tooth.recession_lingual;
    const prev = arr?.[w.siteIndex];
    return prev != null && prev !== w.value;
  }
  if (w.metric === 'BOP' || w.metric === 'SUP') {
    const field =
      w.metric === 'BOP'
        ? w.side === 'buccal'
          ? tooth.bleeding_buccal
          : tooth.bleeding_lingual
        : w.side === 'buccal'
          ? tooth.suppuration_buccal
          : tooth.suppuration_lingual;
    const arr = normalizeBoolTriple(field);
    if (!arr) return false;
    const nextBool = w.value !== 0;
    return arr[w.siteIndex] !== nextBool;
  }
  if (w.metric === 'PI') {
    const plaque = normalizePlaque(tooth.plaque);
    const idx = w.side === 'buccal' ? w.siteIndex : 3;
    const prev = plaque[idx];
    return prev !== null && prev !== (w.value !== 0);
  }
  if (w.metric === 'MOB') {
    return tooth.mobility != null && tooth.mobility !== w.value;
  }
  if (w.metric === 'KTW') {
    return tooth.keratinized_tissue_width != null && tooth.keratinized_tissue_width !== w.value;
  }
  if (w.metric === 'FURC') {
    if (w.side === 'buccal') {
      const prev = tooth.furcation_buccal?.[0] ?? null;
      return prev != null && prev !== w.value;
    }
    const idx = isUpperMolar(w.fdi) && w.siteIndex === 1 ? 1 : 0;
    const prev = tooth.furcation_lingual?.[idx] ?? null;
    return prev != null && prev !== w.value;
  }
  return false;
}

function prefixOvr(needsOvr: boolean, body: string): string {
  return needsOvr ? `@ovr ${body}` : body;
}

function emitSingleWriteLine(w: VoiceDslSiteWrite, forceOvr: boolean, baseChart?: ChartData): string {
  const ovr = forceOvr || siteWriteNeedsOverwrite(w, baseChart);
  if (w.metric === 'PD' || w.metric === 'GM') {
    return prefixOvr(ovr, `${w.fdi} ${w.metric.toLowerCase()}.${site6Name(w.side, w.siteIndex)}=${formatScalarNumber(w.value)}`);
  }
  if (w.metric === 'BOP' || w.metric === 'SUP') {
    const sign = w.value !== 0 ? '+' : '-';
    return prefixOvr(ovr, `${w.metric.toLowerCase()} ${sign} ${w.fdi}.${site6Name(w.side, w.siteIndex)}`);
  }
  if (w.metric === 'PI') {
    const sign = w.value !== 0 ? '+' : '-';
    return prefixOvr(ovr, `pi ${sign} ${w.fdi}.${sitePiName(w.side, w.siteIndex)}`);
  }
  if (w.metric === 'MOB') {
    return prefixOvr(ovr, `${w.fdi} mob=${formatScalarNumber(w.value)}`);
  }
  if (w.metric === 'KTW') {
    return prefixOvr(ovr, `${w.fdi} ktw=${formatScalarNumber(w.value)}`);
  }
  return prefixOvr(ovr, `${w.fdi} furc.${furcTargetName(w.fdi, w.side, w.siteIndex)}=${formatScalarNumber(w.value)}`);
}

function emitSiteListLines(
  metric: 'BOP' | 'PI' | 'SUP',
  entries: ReadonlyArray<{ fdi: number; side: VoiceBridgeSide; siteIndex: number; value: boolean }>,
  forceOvr: boolean,
  baseChart?: ChartData,
): string[] {
  if (entries.length === 0) return [];
  const lines: string[] = [];
  let i = 0;
  while (i < entries.length) {
    const pol = entries[i].value;
    const refs: string[] = [];
    let ovr = forceOvr;
    while (i < entries.length && entries[i].value === pol) {
      const e = entries[i];
      const site = metric === 'PI' ? sitePiName(e.side, e.siteIndex) : site6Name(e.side, e.siteIndex);
      refs.push(`${e.fdi}.${site}`);
      if (!ovr && siteWriteNeedsOverwrite({ ...e, metric, value: e.value ? 1 : 0 }, baseChart)) {
        ovr = true;
      }
      i += 1;
    }
    lines.push(prefixOvr(ovr, `${metric.toLowerCase()} ${pol ? '+' : '-'} ${refs.join(' ')}`));
  }
  return lines;
}

function emitValuedWritesLines(
  writes: readonly VoiceDslSiteWrite[],
  forceOvr: boolean,
  baseChart?: ChartData,
): string[] {
  if (writes.length === 0) return [];
  const lines: string[] = [];

  // Collapse complete 3-site anatomical triples per (metric, fdi, side) in order.
  let i = 0;
  while (i < writes.length) {
    const w0 = writes[i];
    if (
      (w0.metric === 'PD' || w0.metric === 'GM' || w0.metric === 'BOP' || w0.metric === 'SUP') &&
      i + 2 < writes.length
    ) {
      const group = writes.slice(i, i + 3);
      const sameTarget = group.every(
        (g) => g.metric === w0.metric && g.fdi === w0.fdi && g.side === w0.side,
      );
      const indices = new Set(group.map((g) => g.siteIndex));
      if (sameTarget && indices.size === 3) {
        const vals: [number, number, number] = [0, 0, 0];
        let ovr = forceOvr;
        for (const g of group) {
          vals[g.siteIndex] = g.value;
          if (!ovr && siteWriteNeedsOverwrite(g, baseChart)) ovr = true;
        }
        if (w0.metric === 'PD' || w0.metric === 'GM') {
          lines.push(prefixOvr(ovr, `${w0.fdi} ${w0.metric.toLowerCase()}.${sideChar(w0.side)}=${formatDepthTriple(vals)}`));
        } else {
          const mask = formatBoolTriple([vals[0] !== 0, vals[1] !== 0, vals[2] !== 0]);
          lines.push(prefixOvr(ovr, `${w0.fdi} ${w0.metric.toLowerCase()}.${sideChar(w0.side)}=${mask}`));
        }
        i += 3;
        continue;
      }
    }
    if (w0.metric === 'BOP' || w0.metric === 'SUP' || w0.metric === 'PI') {
      const metric = w0.metric;
      const run: Array<{ fdi: number; side: VoiceBridgeSide; siteIndex: number; value: boolean }> = [];
      let ovr = forceOvr;
      while (i < writes.length && writes[i].metric === metric) {
        const cur = writes[i];
        run.push({ fdi: cur.fdi, side: cur.side, siteIndex: cur.siteIndex, value: cur.value !== 0 });
        if (!ovr && siteWriteNeedsOverwrite(cur, baseChart)) ovr = true;
        i += 1;
      }
      lines.push(...emitSiteListLines(metric, run, ovr, baseChart));
      continue;
    }
    lines.push(emitSingleWriteLine(w0, forceOvr, baseChart));
    i += 1;
  }
  return lines;
}

function emitSeqLines(
  writes: readonly VoiceDslSiteWrite[],
  direction: VoiceBridgeDirection,
  forceOvr: boolean,
  baseChart?: ChartData,
): string[] {
  if (writes.length === 0) return [];
  const lines: string[] = [];
  const order = siteOrder(direction);
  const dTag = dirTag(direction);

  // Split by contiguous metric/side runs (PI/FURC lingual handled cleanly).
  let i = 0;
  while (i < writes.length) {
    const m = writes[i].metric;
    const s = writes[i].side;

    if (m === 'PI') {
      const run: Array<{ fdi: number; side: VoiceBridgeSide; siteIndex: number; value: boolean }> = [];
      let ovr = forceOvr;
      while (i < writes.length && writes[i].metric === 'PI') {
        const w = writes[i];
        run.push({ fdi: w.fdi, side: w.side, siteIndex: w.siteIndex, value: w.value !== 0 });
        if (!ovr && siteWriteNeedsOverwrite(w, baseChart)) ovr = true;
        i += 1;
      }
      lines.push(...emitSiteListLines('PI', run, ovr, baseChart));
      continue;
    }

    if (m === 'FURC' && s === 'lingual') {
      // Emit individual entries so upper molar ML never overwrites DL.
      lines.push(emitSingleWriteLine(writes[i], forceOvr, baseChart));
      i += 1;
      continue;
    }

    if (m === 'KTW' || m === 'MOB' || m === 'FURC') {
      const teeth: number[] = [];
      const tokens: string[] = [];
      const seen = new Set<number>();
      let ovr = forceOvr;
      while (
        i < writes.length &&
        writes[i].metric === m &&
        (m !== 'FURC' || writes[i].side === s) &&
        !seen.has(writes[i].fdi)
      ) {
        const w = writes[i];
        seen.add(w.fdi);
        teeth.push(w.fdi);
        tokens.push(formatScalarNumber(w.value));
        if (!ovr && siteWriteNeedsOverwrite(w, baseChart)) ovr = true;
        i += 1;
      }
      const teethExpr = compressVoiceTeethExpr(teeth, true);
      const sidePart = m === 'FURC' ? ` ${sideChar(s)}` : '';
      lines.push(prefixOvr(ovr, `seq ${m.toLowerCase()} ${teethExpr}${sidePart}: ${tokens.join(' ')}`));
      continue;
    }

    // PD / GM / BOP / SUP: batch complete 3-site teeth in exact walking order into seq.
    const seqTeeth: number[] = [];
    const seqTokens: string[] = [];
    const seqSeen = new Set<number>();
    let seqOvr = forceOvr;

    const flushSeq = () => {
      if (seqTeeth.length === 0) return;
      const teethExpr = compressVoiceTeethExpr(seqTeeth, true);
      lines.push(
        prefixOvr(
          seqOvr,
          `seq ${m.toLowerCase()} ${teethExpr} ${sideChar(s)} ${dTag}: ${seqTokens.join(' ')}`,
        ),
      );
      seqTeeth.length = 0;
      seqTokens.length = 0;
      seqSeen.clear();
      seqOvr = forceOvr;
    };

    while (i < writes.length && writes[i].metric === m && writes[i].side === s) {
      const w0 = writes[i];
      if (
        i + 2 < writes.length &&
        writes[i + 1].metric === m &&
        writes[i + 1].side === s &&
        writes[i + 1].fdi === w0.fdi &&
        writes[i + 2].metric === m &&
        writes[i + 2].side === s &&
        writes[i + 2].fdi === w0.fdi &&
        writes[i].siteIndex === order[0] &&
        writes[i + 1].siteIndex === order[1] &&
        writes[i + 2].siteIndex === order[2]
      ) {
        if (seqSeen.has(w0.fdi)) flushSeq();
        seqSeen.add(w0.fdi);
        seqTeeth.push(w0.fdi);
        const triple: [number, number, number] = [writes[i].value, writes[i + 1].value, writes[i + 2].value];
        if (m === 'PD' || m === 'GM') {
          seqTokens.push(formatDepthTriple(triple));
        } else {
          seqTokens.push(formatBoolTriple([triple[0] !== 0, triple[1] !== 0, triple[2] !== 0]));
        }
        for (let k = 0; k < 3; k += 1) {
          if (!seqOvr && siteWriteNeedsOverwrite(writes[i + k], baseChart)) seqOvr = true;
        }
        i += 3;
      } else {
        flushSeq();
        lines.push(emitSingleWriteLine(w0, forceOvr, baseChart));
        i += 1;
      }
    }
    flushSeq();
  }

  return lines;
}

function emitRangeLines(
  op: Extract<VoiceDslWriteOp, { kind: 'range' }>,
  baseChart?: ChartData,
): string[] {
  const { teeth, side, metric, direction, values } = op;
  if (teeth.length === 0 || values.length === 0) return [];
  const teethExpr = compressVoiceTeethExpr(teeth, false);
  const order = siteOrder(direction);

  if (metric === 'PD' || metric === 'GM' || metric === 'BOP' || metric === 'SUP') {
    if (values.length >= 3) {
      const triple: [number, number, number] = [0, 0, 0];
      values.forEach((v, idx) => {
        triple[order[Math.min(idx, 2)]] = v;
      });
      let ovr = Boolean(op.overwrite);
      if (!ovr && baseChart) {
        for (const fdi of teeth) {
          for (const si of [0, 1, 2]) {
            if (siteWriteNeedsOverwrite({ fdi, side, siteIndex: si, metric, value: triple[si] }, baseChart)) {
              ovr = true;
              break;
            }
          }
          if (ovr) break;
        }
      }
      if (metric === 'PD' || metric === 'GM') {
        return [prefixOvr(ovr, `${teethExpr} ${metric.toLowerCase()}.${sideChar(side)}=${formatDepthTriple(triple)}`)];
      }
      const mask = formatBoolTriple([triple[0] !== 0, triple[1] !== 0, triple[2] !== 0]);
      return [prefixOvr(ovr, `${teethExpr} ${metric.toLowerCase()}.${sideChar(side)}=${mask}`)];
    }
    // Partial range (< 3 values): expand to explicit site writes.
    const writes: VoiceDslSiteWrite[] = [];
    for (const fdi of teeth) {
      values.forEach((v, idx) => {
        writes.push({ fdi, side, siteIndex: order[Math.min(idx, 2)], metric, value: v, overwrite: op.overwrite });
      });
    }
    return emitValuedWritesLines(writes, Boolean(op.overwrite), baseChart);
  }

  // PI / MOB / FURC / KTW
  const writes: VoiceDslSiteWrite[] = [];
  for (const fdi of teeth) {
    values.forEach((v, idx) => {
      writes.push({
        fdi,
        side,
        siteIndex: metric === 'KTW' ? 1 : metric === 'PI' ? order[Math.min(idx, 2)] : 0,
        metric,
        value: v,
        overwrite: op.overwrite,
      });
    });
  }
  return emitValuedWritesLines(writes, Boolean(op.overwrite), baseChart);
}

function emitScopedDefaultLines(
  op: Extract<VoiceDslWriteOp, { kind: 'scoped_default' }>,
  baseChart?: ChartData,
): string[] {
  const { metric, teeth, side, value } = op;
  if (teeth.length === 0) return [];
  const teethExpr = compressVoiceTeethExpr(teeth, false);
  const sChar = sideChar(side);

  if (metric === 'PD' || metric === 'GM') {
    return [`default ${teethExpr} ${metric.toLowerCase()}.${sChar}=${formatScalarNumber(value)}`];
  }
  if (metric === 'BOP') {
    return [`default ${teethExpr} bop.${sChar}=${value !== 0 ? '+' : '-'}`];
  }
  if (metric === 'SUP') {
    if (value === 0) return [`default ${teethExpr} sup=-`];
    const refs: string[] = [];
    for (const fdi of teeth) {
      const tooth = baseChart?.[String(fdi)];
      for (const s of ['buccal', 'lingual'] as const) {
        const arr = tooth
          ? normalizeBoolTriple(s === 'buccal' ? tooth.suppuration_buccal : tooth.suppuration_lingual)
          : null;
        for (const si of [0, 1, 2]) {
          if (arr && arr[si]) continue;
          refs.push(`${fdi}.${site6Name(s, si)}`);
        }
      }
    }
    return refs.length ? [`sup + ${refs.join(' ')}`] : [];
  }
  if (metric === 'PI') {
    const sign = value !== 0 ? '+' : '-';
    if (side === 'lingual') return [`@keep ${teethExpr} pi.l=${sign}`];
    return [`@keep ${teethExpr} pi.m=${sign} pi.b=${sign} pi.d=${sign}`];
  }
  if (metric === 'MOB') {
    return [`default ${teethExpr} mob=${formatScalarNumber(value)}`];
  }
  if (metric === 'KTW') {
    return [`default ${teethExpr} ktw=${formatScalarNumber(value)}`];
  }
  // FURC: keep existing entries, handle upper/lower molar lingual entrance count.
  if (side === 'buccal') {
    const molars = teeth.filter((f) => isMolar(f));
    if (molars.length === 0) return [];
    return [`@keep ${compressVoiceTeethExpr(molars, false)} furc.b=${formatScalarNumber(value)}`];
  }
  const upperMolars = teeth.filter((f) => isUpperMolar(f));
  const lowerMolars = teeth.filter((f) => isMolar(f) && !isUpperMolar(f));
  const lines: string[] = [];
  if (upperMolars.length) {
    lines.push(`@keep ${compressVoiceTeethExpr(upperMolars, false)} furc.ml=${formatScalarNumber(value)}`);
  }
  if (lowerMolars.length) {
    lines.push(`@keep ${compressVoiceTeethExpr(lowerMolars, false)} furc.l=${formatScalarNumber(value)}`);
  }
  return lines;
}

/**
 * Compile structured voice write operations into canonical PerioDSL 2.0 text.
 * - Never emits legacy aliases (REC/PLQ/TM/FI/KMW).
 * - Always emits explicit `@d2m` / `@m2d` on directional `seq` statements.
 * - Emits `@ovr` whenever a target cell already holds a different non-null value
 *   in `baseChart`, so emitted DSL replays identically via default `applyPerioDsl`.
 */
export function compileVoiceOpsToDsl(
  ops: readonly VoiceDslWriteOp[],
  baseChart?: ChartData,
): VoiceDslCompileResult {
  const lines: string[] = [];
  for (const op of ops) {
    switch (op.kind) {
      case 'tooth_type':
        if (op.teeth.length > 0) {
          lines.push(`@ovr ${compressVoiceTeethExpr(op.teeth, false)} ${op.toothType}`);
        }
        break;
      case 'seq':
        lines.push(...emitSeqLines(op.writes, op.direction, Boolean(op.overwrite), baseChart));
        break;
      case 'range':
        lines.push(...emitRangeLines(op, baseChart));
        break;
      case 'site_list':
        lines.push(...emitSiteListLines(op.metric, op.entries, Boolean(op.overwrite), baseChart));
        break;
      case 'valued_sites':
        lines.push(...emitValuedWritesLines(op.writes, Boolean(op.overwrite), baseChart));
        break;
      case 'list_default':
        if (op.metric === 'BOP' || op.metric === 'SUP' || op.metric === 'PI') {
          lines.push(`default ${op.metric.toLowerCase()}=-`);
        } else {
          lines.push(`default ${op.metric.toLowerCase()}=0`);
        }
        break;
      case 'scoped_default':
        lines.push(...emitScopedDefaultLines(op, baseChart));
        break;
      case 'clear_teeth':
        for (const fdi of op.teeth) {
          const tooth = baseChart?.[String(fdi)];
          if (!tooth) continue;
          const clears = getNonNullToothDslFields(tooth, fdi);
          if (clears.length > 0) {
            lines.push(`@ovr ${fdi} ${clears.join(' ')}`);
          }
        }
        break;
    }
  }
  return { dslText: lines.join('\n'), lines };
}

/**
 * Compile voice write ops and execute them atomically through the pure
 * clinical PerioDSL 2.0 core (`mode: 'strict'`, `extensions: []`).
 */
export function applyVoiceOpsViaDsl(
  ops: readonly VoiceDslWriteOp[],
  baseChart: ChartData,
): VoiceDslApplyResult {
  const { dslText } = compileVoiceOpsToDsl(ops, baseChart);
  if (!dslText) {
    return {
      dslText: '',
      result: {
        applied: true,
        chartData: cloneChartData(baseChart),
        meta: {},
        ast: { version: DSL_MAJOR_VERSION, rawText: '', meta: {}, statements: [], diagnostics: [] },
        patches: [],
        blockedOps: [],
        affectedTeeth: [],
        effectiveScopeTeeth: [...ALL_FDI_TEETH],
        effectiveScopeFields: [...ALL_PERIO_DSL_FIELDS],
        summaryLines: [],
        warnings: [],
        diagnostics: [],
        extensionProvenance: [],
      },
    };
  }
  const result = applyPerioDsl(dslText, {
    baseChart,
    mode: 'strict',
    policy: 'allow-ovr',
    atomic: true,
    extensions: [],
  });
  return { dslText, result };
}
