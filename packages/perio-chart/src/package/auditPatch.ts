import {
  buildChartData,
  isMolar,
  isUpperMolar,
  normalizePlaque,
  type BoolTriple,
  type ChartData,
  type ToothData,
} from '../types';
import { FDI_DISPLAY_ORDER } from '../dsl/constants';
import { applyPerioDsl } from '../dsl/executor';
import type { ChartMeta } from '../dsl/types';
import { encodeUtf8, sha256HexText } from './crypto';
import type { AuditDslPatchResult } from './types';

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return false;
}

function fmtCleanDecimal(n: number): string {
  const norm = Object.is(n, -0) ? 0 : n;
  if (Number.isInteger(norm)) return String(norm);
  const s = norm.toFixed(2).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

function fmtDepthTriple(values: readonly [number | null, number | null, number | null]): string {
  const canCompact = values.every((v) => v === null || (Number.isInteger(v) && v >= 0 && v <= 9));
  return values.map((v) => (v === null ? '_' : String(v))).join(canCompact ? '' : ',');
}

function fmtBool3Mask(triple: BoolTriple): string {
  if (triple[0] && triple[1] && triple[2]) return '+';
  if (!triple[0] && !triple[1] && !triple[2]) return '-';
  return triple.map((v) => (v ? '+' : '-')).join('');
}

function fmtBoolSideDiff(
  name: 'bop' | 'sup',
  beforeB: BoolTriple | null | undefined,
  beforeL: BoolTriple | null | undefined,
  afterB: BoolTriple | null | undefined,
  afterL: BoolTriple | null | undefined,
): string[] {
  const tokens: string[] = [];
  const bb = Array.isArray(beforeB) ? beforeB : null;
  const bl = Array.isArray(beforeL) ? beforeL : null;
  const ab = Array.isArray(afterB) ? afterB : null;
  const al = Array.isArray(afterL) ? afterL : null;
  const bChanged = !valuesEqual(bb, ab);
  const lChanged = !valuesEqual(bl, al);
  if (!bChanged && !lChanged) return tokens;

  if (bChanged && lChanged) {
    if (ab === null && al === null) {
      tokens.push(`${name}=_`);
      return tokens;
    }
    if (ab !== null && al !== null) {
      const bm = fmtBool3Mask(ab);
      const lm = fmtBool3Mask(al);
      if (bm === '-' && lm === '-') tokens.push(`${name}=-`);
      else if (bm === '+' && lm === '+') tokens.push(`${name}=+`);
      else tokens.push(`${name}=${bm}/${lm}`);
      return tokens;
    }
  }
  if (bChanged) {
    tokens.push(`${name}.b=${ab === null ? '_' : fmtBool3Mask(ab)}`);
  }
  if (lChanged) {
    tokens.push(`${name}.l=${al === null ? '_' : fmtBool3Mask(al)}`);
  }
  return tokens;
}

function fmtDepthSideDiff(
  name: 'pd' | 'gm',
  beforeB: readonly [number | null, number | null, number | null],
  beforeL: readonly [number | null, number | null, number | null],
  afterB: readonly [number | null, number | null, number | null],
  afterL: readonly [number | null, number | null, number | null],
): string[] {
  const bChanged = !valuesEqual(beforeB, afterB);
  const lChanged = !valuesEqual(beforeL, afterL);
  if (!bChanged && !lChanged) return [];
  if (bChanged && lChanged) {
    const bEmpty = afterB.every((v) => v === null);
    const lEmpty = afterL.every((v) => v === null);
    if (bEmpty && lEmpty) return [`${name}=_`];
    return [`${name}=${fmtDepthTriple(afterB)}/${fmtDepthTriple(afterL)}`];
  }
  if (bChanged) {
    return [`${name}.b=${afterB.every((v) => v === null) ? '_' : fmtDepthTriple(afterB)}`];
  }
  return [`${name}.l=${afterL.every((v) => v === null) ? '_' : fmtDepthTriple(afterL)}`];
}

function fmtPiToken(tooth: ToothData): string {
  const plq = normalizePlaque(tooth.plaque);
  if (plq.every((v) => v === null)) return 'pi=_';
  if (plq.every((v) => v === false)) return 'pi=-';
  if (plq.every((v) => v === true)) return 'pi=+';
  return `pi=${plq.map((v) => (v === true ? '+' : v === false ? '-' : '_')).join('')}`;
}

function fmtFurcToken(fdi: number, tooth: ToothData): string {
  if (tooth.tooth_type === 'implant' || !isMolar(fdi)) return '';
  const b = tooth.furcation_buccal?.[0] ?? null;
  const upper = isUpperMolar(fdi);
  const ml = tooth.furcation_lingual?.[0] ?? null;
  const dl = upper ? (tooth.furcation_lingual?.[1] ?? null) : null;
  if (upper) {
    if (b === null && ml === null && dl === null) return 'furc=_';
    if (b !== null && ml === b && dl === b) return `furc=${b}`;
    return `furc=${b ?? '_'}/${ml ?? '_'},${dl ?? '_'}`;
  }
  if (b === null && ml === null) return 'furc=_';
  if (b !== null && ml === b) return `furc=${b}`;
  return `furc=${b ?? '_'}/${ml ?? '_'}`;
}

function buildMetaDiffTokens(beforeMeta?: ChartMeta, afterMeta?: ChartMeta): string[] {
  const b = beforeMeta ?? {};
  const a = afterMeta ?? {};
  const tokens: string[] = [];

  if ((b.date ?? null) !== (a.date ?? null)) {
    tokens.push(`date=${a.date || '_'}`);
  }
  if ((b.bl ?? null) !== (a.bl ?? null)) {
    tokens.push(`bl=${a.bl != null && Number.isFinite(a.bl) ? fmtCleanDecimal(a.bl) : '_'}`);
  }
  if ((b.smoking ?? '') !== (a.smoking ?? '')) {
    tokens.push(`smoking=${a.smoking || '_'}`);
  }
  if ((b.cigs ?? null) !== (a.cigs ?? null)) {
    tokens.push(`cigs=${a.cigs != null && Number.isInteger(a.cigs) ? a.cigs : '_'}`);
  }
  if ((b.systemic ?? '') !== (a.systemic ?? '')) {
    tokens.push(`systemic=${a.systemic || '_'}`);
  }
  if ((b.hba1c ?? null) !== (a.hba1c ?? null)) {
    tokens.push(`hba1c=${a.hba1c != null && Number.isFinite(a.hba1c) ? fmtCleanDecimal(a.hba1c) : '_'}`);
  }
  const bItems = b.items ? [...b.items] : null;
  const aItems = a.items ? [...a.items] : null;
  if (!valuesEqual(bItems, aItems)) {
    tokens.push(`items=${aItems && aItems.length > 0 ? aItems.join(',') : '_'}`);
  }
  return tokens;
}

/**
 * Generate a PII-free PerioDSL 2.0 net-diff patch between two chart states.
 * Deterministic replay: `applyPerioDsl(patch, { baseChart: before, mode: 'strict', defaultWriteMode: 'ovr', extensions: [] })`
 * produces `after` exactly.
 */
export function generateAuditDslPatch(
  before: { data: ChartData; meta?: ChartMeta },
  after: { data: ChartData; meta?: ChartMeta },
  maxBytes = 16_384,
): AuditDslPatchResult {
  const bData = buildChartData(before.data, { legacyZeroBlank: false });
  const aData = buildChartData(after.data, { legacyZeroBlank: false });

  const lines: string[] = ['@perio 2'];
  const metaTokens = buildMetaDiffTokens(before.meta, after.meta);
  if (metaTokens.length > 0) {
    lines.push(`@meta ${metaTokens.join(' ')}`);
  }

  for (const fdi of FDI_DISPLAY_ORDER) {
    const key = String(fdi);
    const bt = bData[key];
    const at = aData[key];
    if (!bt || !at) continue;

    if (at.tooth_type === 'missing') {
      if (bt.tooth_type !== 'missing') {
        lines.push(`${fdi} missing`);
      }
      continue;
    }

    const tokens: string[] = [];
    const typeChanged = bt.tooth_type !== at.tooth_type;
    if (typeChanged) {
      tokens.push(at.tooth_type);
    }

    // When recovering from missing/non-probable to a probable tooth, emit all non-null metrics.
    const compareTooth = typeChanged && bt.tooth_type === 'missing'
      ? buildChartData({})[key]
      : bt;

    tokens.push(
      ...fmtDepthSideDiff(
        'pd',
        compareTooth.probing_depth_buccal,
        compareTooth.probing_depth_lingual,
        at.probing_depth_buccal,
        at.probing_depth_lingual,
      ),
    );
    tokens.push(
      ...fmtDepthSideDiff(
        'gm',
        compareTooth.recession_buccal,
        compareTooth.recession_lingual,
        at.recession_buccal,
        at.recession_lingual,
      ),
    );
    tokens.push(
      ...fmtBoolSideDiff(
        'bop',
        compareTooth.bleeding_buccal,
        compareTooth.bleeding_lingual,
        at.bleeding_buccal,
        at.bleeding_lingual,
      ),
    );
    tokens.push(
      ...fmtBoolSideDiff(
        'sup',
        compareTooth.suppuration_buccal,
        compareTooth.suppuration_lingual,
        at.suppuration_buccal,
        at.suppuration_lingual,
      ),
    );
    if (!valuesEqual(normalizePlaque(compareTooth.plaque), normalizePlaque(at.plaque))) {
      tokens.push(fmtPiToken(at));
    }
    if ((compareTooth.mobility ?? null) !== (at.mobility ?? null)) {
      tokens.push(`mob=${at.mobility ?? '_'}`);
    }
    if (
      at.tooth_type !== 'implant'
      && isMolar(fdi)
      && (
        !valuesEqual(compareTooth.furcation_buccal ?? null, at.furcation_buccal ?? null)
        || !valuesEqual(compareTooth.furcation_lingual ?? null, at.furcation_lingual ?? null)
      )
    ) {
      const furcTok = fmtFurcToken(fdi, at);
      if (furcTok) tokens.push(furcTok);
    }
    if ((compareTooth.keratinized_tissue_width ?? null) !== (at.keratinized_tissue_width ?? null)) {
      tokens.push(`ktw=${at.keratinized_tissue_width ?? '_'}`);
    }

    if (tokens.length > 0) {
      lines.push(`${fdi} ${tokens.join(' ')}`);
    }
  }

  if (lines.length === 1) {
    return { dslPatch: '', truncated: false, hasChanges: false };
  }

  const full = lines.join('\n');
  const fullBytes = encodeUtf8(full);
  if (fullBytes.byteLength <= maxBytes) {
    return { dslPatch: full, truncated: false, hasChanges: true };
  }

  // Truncate cleanly at line boundary.
  const kept: string[] = [];
  let bytes = 0;
  for (const line of lines) {
    const add = encodeUtf8(kept.length === 0 ? line : `\n${line}`).byteLength;
    if (bytes + add > maxBytes) break;
    kept.push(line);
    bytes += add;
  }
  return { dslPatch: kept.join('\n'), truncated: true, hasChanges: true };
}

export async function generateAuditDslPatchAsync(
  before: { data: ChartData; meta?: ChartMeta },
  after: { data: ChartData; meta?: ChartMeta },
  maxBytes = 16_384,
): Promise<AuditDslPatchResult> {
  const res = generateAuditDslPatch(before, after, maxBytes);
  if (!res.hasChanges) return res;
  const sha256 = await sha256HexText(res.dslPatch);
  return { ...res, sha256 };
}

/** Deterministically replay a sequence of PerioDSL 2.0 audit patches over a baseline chart. */
export function replayAuditDslPatches(
  baseChart: ChartData,
  baseMeta: ChartMeta | undefined,
  patches: readonly string[],
): { ok: boolean; chartData: ChartData; meta: ChartMeta; failedAtIndex?: number; message?: string } {
  let chart = buildChartData(baseChart, { legacyZeroBlank: false });
  let meta: ChartMeta = { ...(baseMeta ?? {}) };

  for (let i = 0; i < patches.length; i += 1) {
    const patch = patches[i];
    if (!patch.trim()) continue;
    const res = applyPerioDsl(patch, {
      baseChart: chart,
      baseMeta: meta,
      mode: 'strict',
      defaultWriteMode: 'ovr',
      atomic: true,
      extensions: [],
    });
    if (!res.applied) {
      const firstErr = res.diagnostics.find((d) => d.severity === 'error');
      return {
        ok: false,
        chartData: chart,
        meta,
        failedAtIndex: i,
        message: firstErr?.message ?? `回放第 ${i + 1} 条 DSL patch 失败`,
      };
    }
    chart = buildChartData(res.chartData, { legacyZeroBlank: false });
    meta = { ...res.meta };
  }
  return { ok: true, chartData: chart, meta };
}
