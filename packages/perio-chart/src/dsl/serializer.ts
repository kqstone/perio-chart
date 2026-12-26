import { buildChartData, normalizePlaque, type ChartData, type ToothData } from '../types';
import { ALL_FDI_TEETH } from './constants';

const SITE_BUCCAL_CODES = ['MB', 'B_MID', 'DB'] as const;
const SITE_LINGUAL_CODES = ['ML', 'L_MID', 'DL'] as const;
const PLAQUE_CODES = ['M', 'B', 'D', 'L'] as const;

function formatDepthTriple(values: readonly [number | null, number | null, number | null]): string {
  return values.map((v) => (v == null ? '_' : String(v))).join(',');
}

function formatTriStateSideLine(
  cmd: 'BOP' | 'SUP',
  fdi: number,
  buccal: readonly [boolean, boolean, boolean] | null | undefined,
  lingual: readonly [boolean, boolean, boolean] | null | undefined,
): string | null {
  const hasB = Array.isArray(buccal);
  const hasL = Array.isArray(lingual);
  if (!hasB && !hasL) return null;

  const bPos: string[] = [];
  const lPos: string[] = [];
  if (hasB && buccal) {
    for (let i = 0; i < 3; i += 1) {
      if (buccal[i]) bPos.push(SITE_BUCCAL_CODES[i]);
    }
  }
  if (hasL && lingual) {
    for (let i = 0; i < 3; i += 1) {
      if (lingual[i]) lPos.push(SITE_LINGUAL_CODES[i]);
    }
  }

  if (hasB && hasL && bPos.length === 0 && lPos.length === 0) {
    return `${cmd}: ${fdi} = NONE`;
  }

  const hasNegSide = (hasB && bPos.length === 0) || (hasL && lPos.length === 0);
  const posPrefix = hasNegSide ? '+' : '';
  const tokens: string[] = [];
  if (hasB) tokens.push(...(bPos.length > 0 ? bPos.map((c) => `${posPrefix}${c}`) : ['-B']));
  if (hasL) tokens.push(...(lPos.length > 0 ? lPos.map((c) => `${posPrefix}${c}`) : ['-L']));
  return `${cmd}: ${fdi} = ${tokens.join(',')}`;
}

/**
 * Serialize KTW/SUP (plus non-natural tooth_type) into lossless DSL lines.
 * Preserves compatibility with the mobile v1 serializer contract.
 */
export function serializeKtwSupToDsl(chartData: ChartData): string {
  const lines: string[] = [];
  for (const fdi of ALL_FDI_TEETH) {
    const tooth = chartData[String(fdi)];
    if (!tooth) continue;
    if (tooth.tooth_type !== 'natural') {
      lines.push(`TYPE:${tooth.tooth_type.toUpperCase()}: ${fdi}`);
    }
    if (tooth.tooth_type === 'missing') continue;
    if (tooth.keratinized_tissue_width != null && Number.isInteger(tooth.keratinized_tissue_width)) {
      lines.push(`KTW: ${fdi} = ${tooth.keratinized_tissue_width}`);
    }
    const supLine = formatTriStateSideLine('SUP', fdi, tooth.suppuration_buccal, tooth.suppuration_lingual);
    if (supLine) lines.push(supLine);
  }
  return lines.join('\n');
}

function serializePlaqueLine(fdi: number, tooth: ToothData): string | null {
  const plq = normalizePlaque(tooth.plaque);
  if (plq.every((v) => v === null)) return null;
  const tokens: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    if (plq[i] === true) tokens.push(`+${PLAQUE_CODES[i]}`);
    else if (plq[i] === false) tokens.push(`-${PLAQUE_CODES[i]}`);
  }
  if (tokens.length === 4 && plq.every((v) => v === false)) {
    return `PI: ${fdi} = NONE`;
  }
  return `PI: ${fdi} = ${tokens.join(',')}`;
}

/**
 * Losslessly serialize a full ChartData into canonical clinical-mode DSL text.
 * Preserves `null` vs `0`, single-side unexamined BOP/SUP, tri-state PI sites,
 * non-natural tooth types, and upper/lower furcation entrances.
 */
export function serializeChartToDsl(chartData: ChartData): string {
  const normalized = buildChartData(chartData, { legacyZeroBlank: false });
  const lines: string[] = [];

  for (const fdi of ALL_FDI_TEETH) {
    const tooth = normalized[String(fdi)];
    if (!tooth) continue;

    if (tooth.tooth_type !== 'natural') {
      lines.push(`TYPE:${tooth.tooth_type.toUpperCase()}: ${fdi}`);
    }
    if (tooth.tooth_type === 'missing') continue;

    const hasPdB = tooth.probing_depth_buccal.some((v) => v != null);
    const hasPdL = tooth.probing_depth_lingual.some((v) => v != null);
    if (hasPdB && hasPdL) {
      lines.push(`PD: ${fdi} = ${formatDepthTriple(tooth.probing_depth_buccal)}/${formatDepthTriple(tooth.probing_depth_lingual)}`);
    } else if (hasPdB) {
      lines.push(`PD: ${fdi} B = ${formatDepthTriple(tooth.probing_depth_buccal)}`);
    } else if (hasPdL) {
      lines.push(`PD: ${fdi} L = ${formatDepthTriple(tooth.probing_depth_lingual)}`);
    }

    const hasGmB = tooth.recession_buccal.some((v) => v != null);
    const hasGmL = tooth.recession_lingual.some((v) => v != null);
    if (hasGmB && hasGmL) {
      lines.push(`GM: ${fdi} = ${formatDepthTriple(tooth.recession_buccal)}/${formatDepthTriple(tooth.recession_lingual)}`);
    } else if (hasGmB) {
      lines.push(`GM: ${fdi} B = ${formatDepthTriple(tooth.recession_buccal)}`);
    } else if (hasGmL) {
      lines.push(`GM: ${fdi} L = ${formatDepthTriple(tooth.recession_lingual)}`);
    }

    const bopLine = formatTriStateSideLine('BOP', fdi, tooth.bleeding_buccal, tooth.bleeding_lingual);
    if (bopLine) lines.push(bopLine);

    const supLine = formatTriStateSideLine('SUP', fdi, tooth.suppuration_buccal, tooth.suppuration_lingual);
    if (supLine) lines.push(supLine);

    const piLine = serializePlaqueLine(fdi, tooth);
    if (piLine) lines.push(piLine);

    if (tooth.mobility != null) {
      lines.push(`MOB: ${fdi} = ${tooth.mobility}`);
    }

    if (tooth.furcation_buccal?.[0] != null) {
      lines.push(`FURC: ${fdi} B = ${tooth.furcation_buccal[0]}`);
    }
    const furcL = tooth.furcation_lingual;
    if (furcL && furcL.length === 2) {
      if (furcL[0] != null) lines.push(`FURC: ${fdi} ML = ${furcL[0]}`);
      if (furcL[1] != null) lines.push(`FURC: ${fdi} DL = ${furcL[1]}`);
    } else if (furcL && furcL[0] != null) {
      lines.push(`FURC: ${fdi} L = ${furcL[0]}`);
    }

    if (tooth.keratinized_tissue_width != null && Number.isInteger(tooth.keratinized_tissue_width)) {
      lines.push(`KTW: ${fdi} = ${tooth.keratinized_tissue_width}`);
    }
  }

  return lines.join('\n');
}
