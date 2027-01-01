import {
  buildChartData,
  isMolar,
  isUpperMolar,
  normalizePlaque,
  type BoolTriple,
  type ChartData,
  type ToothData,
} from '../types';
import {
  ALL_METRIC_FIELDS,
  COMPACT_DEFAULT_MIN_FRACTION,
  FDI_DISPLAY_INDEX,
  FDI_DISPLAY_ORDER,
  NON_PROBABLE_TYPES,
  type PerioMetricField,
} from './constants';
import type { ChartMeta, SerializeDslOptions } from './types';

function formatDepthTriple(values: readonly [number | null, number | null, number | null]): string {
  const canCompact = values.every((v) => v === null || (Number.isInteger(v) && v >= 0 && v <= 9));
  if (canCompact) {
    return values.map((v) => (v === null ? '_' : String(v))).join('');
  }
  return values.map((v) => (v === null ? '_' : String(v))).join(',');
}

function formatBool3Mask(triple: BoolTriple): string {
  if (triple[0] && triple[1] && triple[2]) return '+';
  if (!triple[0] && !triple[1] && !triple[2]) return '-';
  return triple.map((v) => (v ? '+' : '-')).join('');
}

function formatDepthAction(
  name: 'pd' | 'gm',
  buccal: readonly [number | null, number | null, number | null],
  lingual: readonly [number | null, number | null, number | null],
): string | null {
  const hasB = buccal.some((v) => v != null);
  const hasL = lingual.some((v) => v != null);
  if (!hasB && !hasL) return null;
  if (hasB && hasL) {
    return `${name}=${formatDepthTriple(buccal)}/${formatDepthTriple(lingual)}`;
  }
  if (hasB) return `${name}.b=${formatDepthTriple(buccal)}`;
  return `${name}.l=${formatDepthTriple(lingual)}`;
}

function formatBoolSideAction(
  name: 'bop' | 'sup',
  buccal: BoolTriple | null | undefined,
  lingual: BoolTriple | null | undefined,
): string | null {
  const hasB = Array.isArray(buccal);
  const hasL = Array.isArray(lingual);
  if (!hasB && !hasL) return null;
  if (hasB && hasL && buccal && lingual) {
    const bm = formatBool3Mask(buccal);
    const lm = formatBool3Mask(lingual);
    if (bm === '-' && lm === '-') return `${name}=-`;
    if (bm === '+' && lm === '+') return `${name}=+`;
    return `${name}=${bm}/${lm}`;
  }
  if (hasB && buccal) return `${name}.b=${formatBool3Mask(buccal)}`;
  if (hasL && lingual) return `${name}.l=${formatBool3Mask(lingual)}`;
  return null;
}

function formatPiAction(tooth: ToothData): string | null {
  const plq = normalizePlaque(tooth.plaque);
  if (plq.every((v) => v === null)) return null;
  if (plq.every((v) => v === false)) return 'pi=-';
  if (plq.every((v) => v === true)) return 'pi=+';
  return `pi=${plq.map((v) => (v === true ? '+' : v === false ? '-' : '_')).join('')}`;
}

function formatFurcAction(fdi: number, tooth: ToothData): string | null {
  if (tooth.tooth_type === 'implant' || !isMolar(fdi)) return null;
  const b = tooth.furcation_buccal?.[0] ?? null;
  const upper = isUpperMolar(fdi);
  const ml = tooth.furcation_lingual?.[0] ?? null;
  const dl = upper ? (tooth.furcation_lingual?.[1] ?? null) : null;

  if (upper) {
    if (b === null && ml === null && dl === null) return null;
    if (b !== null && ml === b && dl === b) return `furc=${b}`;
    if (ml === null && dl === null) return `furc.b=${b}`;
    const bStr = b === null ? '_' : String(b);
    const mlStr = ml === null ? '_' : String(ml);
    const dlStr = dl === null ? '_' : String(dl);
    return `furc=${bStr}/${mlStr},${dlStr}`;
  }
  if (b === null && ml === null) return null;
  if (b !== null && ml === b) return `furc=${b}`;
  if (ml === null) return `furc.b=${b}`;
  if (b === null) return `furc.l=${ml}`;
  return `furc=${b}/${ml}`;
}

function formatMetricToken(fdi: number, tooth: ToothData, field: PerioMetricField): string | null {
  switch (field) {
    case 'PD':
      return formatDepthAction('pd', tooth.probing_depth_buccal, tooth.probing_depth_lingual);
    case 'GM':
      return formatDepthAction('gm', tooth.recession_buccal, tooth.recession_lingual);
    case 'BOP':
      return formatBoolSideAction('bop', tooth.bleeding_buccal, tooth.bleeding_lingual);
    case 'SUP':
      return formatBoolSideAction('sup', tooth.suppuration_buccal, tooth.suppuration_lingual);
    case 'PI':
      return formatPiAction(tooth);
    case 'MOB':
      return tooth.mobility != null ? `mob=${tooth.mobility}` : null;
    case 'FURC':
      return formatFurcAction(fdi, tooth);
    case 'KTW':
      return tooth.keratinized_tissue_width != null && Number.isInteger(tooth.keratinized_tissue_width)
        ? `ktw=${tooth.keratinized_tissue_width}`
        : null;
  }
}

function hasAnyNullInField(fdi: number, tooth: ToothData, field: PerioMetricField): boolean {
  switch (field) {
    case 'PD':
      return tooth.probing_depth_buccal.some((v) => v == null) || tooth.probing_depth_lingual.some((v) => v == null);
    case 'GM':
      return tooth.recession_buccal.some((v) => v == null) || tooth.recession_lingual.some((v) => v == null);
    case 'BOP':
      return !Array.isArray(tooth.bleeding_buccal) || !Array.isArray(tooth.bleeding_lingual);
    case 'SUP':
      return !Array.isArray(tooth.suppuration_buccal) || !Array.isArray(tooth.suppuration_lingual);
    case 'PI':
      return normalizePlaque(tooth.plaque).some((v) => v === null);
    case 'MOB':
      return tooth.mobility == null;
    case 'FURC': {
      if (tooth.tooth_type === 'implant' || !isMolar(fdi)) return false;
      const upper = isUpperMolar(fdi);
      if (tooth.furcation_buccal?.[0] == null) return true;
      if (tooth.furcation_lingual?.[0] == null) return true;
      if (upper && tooth.furcation_lingual?.[1] == null) return true;
      return false;
    }
    case 'KTW':
      return tooth.keratinized_tissue_width == null;
  }
}

/**
 * Compress teeth into quadrant-local consecutive ranges strictly following
 * `FDI_DISPLAY_ORDER` (18->11, 21->28, 48->41, 31->38).
 * Runs of length >= 3 compress to `start-end` (e.g. `13-11`, `21-23`).
 */
export function compressTeethDisplayOrder(teeth: readonly number[]): string {
  const ordered = [...new Set(teeth)].sort(
    (a, b) => (FDI_DISPLAY_INDEX.get(a) ?? 999) - (FDI_DISPLAY_INDEX.get(b) ?? 999),
  );
  if (ordered.length === 0) return '';
  const parts: string[] = [];
  let i = 0;
  while (i < ordered.length) {
    const start = ordered[i];
    const quad = Math.floor(start / 10);
    let end = start;
    let step = 0;
    let len = 1;
    while (i + 1 < ordered.length) {
      const next = ordered[i + 1];
      const nextQuad = Math.floor(next / 10);
      if (nextQuad !== quad) break;
      const diff = next - end;
      if (Math.abs(diff) !== 1) break;
      if (step === 0) step = diff;
      else if (diff !== step) break;
      end = next;
      len += 1;
      i += 1;
    }
    if (len >= 3) {
      parts.push(`${start}-${end}`);
    } else if (len === 2) {
      parts.push(`${start},${end}`);
    } else {
      parts.push(String(start));
    }
    i += 1;
  }
  return parts.join(',');
}

function formatCleanDecimal(n: number): string {
  const normalized = Object.is(n, -0) ? 0 : n;
  if (Number.isInteger(normalized)) return String(normalized);
  const fixed = normalized.toFixed(2).replace(/\.?0+$/, '');
  return fixed === '-0' ? '0' : fixed;
}

function formatMetaLine(meta?: ChartMeta): string | null {
  if (!meta) return null;
  const parts: string[] = [];
  if (meta.date) parts.push(`date=${meta.date}`);
  if (meta.bl != null && Number.isFinite(meta.bl)) parts.push(`bl=${formatCleanDecimal(meta.bl)}`);
  if (meta.smoking) parts.push(`smoking=${meta.smoking}`);
  if (meta.cigs != null && Number.isInteger(meta.cigs)) parts.push(`cigs=${meta.cigs}`);
  if (meta.systemic) parts.push(`systemic=${meta.systemic}`);
  if (meta.hba1c != null && Number.isFinite(meta.hba1c)) parts.push(`hba1c=${formatCleanDecimal(meta.hba1c)}`);
  if (meta.items && meta.items.length > 0) parts.push(`items=${meta.items.join(',')}`);
  if (parts.length === 0) return null;
  return `@meta ${parts.join(' ')}`;
}

/**
 * Extract compact `default` tokens only when:
 * 1. Eligible teeth count >= 2
 * 2. ZERO eligible teeth contain any `null` in that field (lossless guarantee)
 * 3. Mode value strictly exceeds `COMPACT_DEFAULT_MIN_FRACTION` (50%) and count >= 2
 */
function extractCompactDefaults(
  normalized: ChartData,
  presentTeeth: readonly number[],
): { defaultLine: string | null; extracted: Map<PerioMetricField, string> } {
  const extracted = new Map<PerioMetricField, string>();
  const defaultTokens: string[] = [];

  for (const field of ALL_METRIC_FIELDS) {
    const eligible = presentTeeth.filter((fdi) => {
      const tooth = normalized[String(fdi)];
      if (!tooth || NON_PROBABLE_TYPES.has(tooth.tooth_type)) return false;
      if (field === 'FURC' && (tooth.tooth_type === 'implant' || !isMolar(fdi))) return false;
      return true;
    });
    if (eligible.length < 2) continue;

    // Zero-null gate: ANY null anywhere forbids extracting a default for this field.
    if (eligible.some((fdi) => hasAnyNullInField(fdi, normalized[String(fdi)], field))) continue;

    const counts = new Map<string, number>();
    for (const fdi of eligible) {
      const tok = formatMetricToken(fdi, normalized[String(fdi)], field);
      if (!tok) continue;
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }

    let bestTok = '';
    let bestCount = 0;
    for (const [tok, count] of counts) {
      if (count > bestCount) {
        bestTok = tok;
        bestCount = count;
      }
    }

    // Only extract simple scalar/single-value defaults for bop/sup/pi/mob/furc/ktw
    // and uniform-triple or valid `pd=...`/`gm=...` defaults (excluding partial `furc=b/ml,dl`).
    if (
      bestCount >= 2
      && bestCount / eligible.length > COMPACT_DEFAULT_MIN_FRACTION
      && isSafeDefaultToken(field, bestTok)
    ) {
      extracted.set(field, bestTok);
      defaultTokens.push(bestTok);
    }
  }

  return {
    defaultLine: defaultTokens.length > 0 ? `default ${defaultTokens.join(' ')}` : null,
    extracted,
  };
}

function isSafeDefaultToken(field: PerioMetricField, token: string): boolean {
  if (field === 'BOP' || field === 'SUP' || field === 'PI') {
    return token === `${field.toLowerCase()}=-` || token === `${field.toLowerCase()}=+`;
  }
  if (field === 'FURC') {
    return /^furc=[0-4]$/.test(token);
  }
  if (field === 'MOB' || field === 'KTW') {
    return true;
  }
  if (field === 'PD' || field === 'GM') {
    return !token.includes('_') && !token.includes('.b=') && !token.includes('.l=');
  }
  return false;
}

/**
 * Losslessly serialize a ChartData into canonical PerioDSL 2.0 text.
 * Supports:
 * - Flat Canonical (`compact: false`, default): one line per non-missing tooth in FDI display order.
 * - Compact Canonical (`compact: true`): zero-null default extraction + same-signature tooth merging.
 * Strictly satisfies: `serialize(apply(serialize(C))) === serialize(C)`.
 */
export function serializeChartToDsl(chartData: ChartData, options: SerializeDslOptions = {}): string {
  const normalized = buildChartData(chartData, { legacyZeroBlank: false });
  const compact = options.compact === true;
  const includeHeader = options.includeHeader !== false;

  const lines: string[] = [];
  if (includeHeader) lines.push('@perio 2');
  const metaLine = formatMetaLine(options.meta);
  if (metaLine) lines.push(metaLine);

  const missingTeeth: number[] = [];
  const presentTeeth: number[] = [];

  for (const fdi of FDI_DISPLAY_ORDER) {
    const tooth = normalized[String(fdi)];
    if (!tooth) continue;
    if (tooth.tooth_type === 'missing') missingTeeth.push(fdi);
    else presentTeeth.push(fdi);
  }

  if (missingTeeth.length > 0) {
    lines.push(`${compressTeethDisplayOrder(missingTeeth)} missing`);
  }

  const extracted = compact
    ? extractCompactDefaults(normalized, presentTeeth)
    : { defaultLine: null, extracted: new Map<PerioMetricField, string>() };

  if (extracted.defaultLine) {
    lines.push(extracted.defaultLine);
  }

  const toothSignatures: Array<{ fdi: number; sig: string }> = [];
  for (const fdi of presentTeeth) {
    const tooth = normalized[String(fdi)];
    if (!tooth) continue;
    const tokens: string[] = [];
    if (tooth.tooth_type !== 'natural') {
      tokens.push(tooth.tooth_type);
    }
    for (const field of ALL_METRIC_FIELDS) {
      const tok = formatMetricToken(fdi, tooth, field);
      if (!tok) continue;
      if (extracted.extracted.get(field) === tok) continue;
      tokens.push(tok);
    }
    if (tokens.length > 0) {
      toothSignatures.push({ fdi, sig: tokens.join(' ') });
    }
  }

  if (!compact) {
    for (const item of toothSignatures) {
      lines.push(`${item.fdi} ${item.sig}`);
    }
  } else {
    // Group identical signatures deterministically ordered by first tooth's FDI_DISPLAY_ORDER index.
    const groups = new Map<string, number[]>();
    const groupOrder: string[] = [];
    for (const item of toothSignatures) {
      let arr = groups.get(item.sig);
      if (!arr) {
        arr = [];
        groups.set(item.sig, arr);
        groupOrder.push(item.sig);
      }
      arr.push(item.fdi);
    }
    for (const sig of groupOrder) {
      const teeth = groups.get(sig)!;
      lines.push(`${compressTeethDisplayOrder(teeth)} ${sig}`);
    }
  }

  return lines.join('\n');
}

/**
 * Losslessly serialize KTW/SUP (plus non-natural tooth_type) as PerioDSL 2.0 text.
 */
export function serializeKtwSupToDsl(chartData: ChartData): string {
  const normalized = buildChartData(chartData, { legacyZeroBlank: false });
  const lines: string[] = ['@perio 2'];
  const missingTeeth: number[] = [];

  for (const fdi of FDI_DISPLAY_ORDER) {
    const tooth = normalized[String(fdi)];
    if (!tooth) continue;
    if (tooth.tooth_type === 'missing') {
      missingTeeth.push(fdi);
      continue;
    }
    const tokens: string[] = [];
    if (tooth.tooth_type !== 'natural') tokens.push(tooth.tooth_type);
    const ktw = formatMetricToken(fdi, tooth, 'KTW');
    if (ktw) tokens.push(ktw);
    const sup = formatMetricToken(fdi, tooth, 'SUP');
    if (sup) tokens.push(sup);
    if (tokens.length > 0) lines.push(`${fdi} ${tokens.join(' ')}`);
  }

  if (missingTeeth.length > 0) {
    lines.splice(1, 0, `${compressTeethDisplayOrder(missingTeeth)} missing`);
  }

  return lines.join('\n');
}
