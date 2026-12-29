import {
  buildChartData,
  createDefaultChartData,
  createDefaultToothData,
  normalizePlaque,
  type BoolTriple,
  type ChartData,
  type PlaqueQuad,
  type ToothData,
} from '../types';
import { ALL_FDI_TEETH, type PerioDslField } from './constants';
import type { ChartTypeSummary } from './types';

export function cloneChartData(chart: ChartData): ChartData {
  const next = createDefaultChartData();
  for (const fdi of ALL_FDI_TEETH) {
    const key = String(fdi);
    const src = chart[key];
    if (!src) continue;
    next[key] = {
      ...createDefaultToothData(),
      ...src,
      probing_depth_buccal: [...src.probing_depth_buccal],
      probing_depth_lingual: [...src.probing_depth_lingual],
      bleeding_buccal: Array.isArray(src.bleeding_buccal) ? ([...src.bleeding_buccal] as BoolTriple) : null,
      bleeding_lingual: Array.isArray(src.bleeding_lingual) ? ([...src.bleeding_lingual] as BoolTriple) : null,
      recession_buccal: [...src.recession_buccal],
      recession_lingual: [...src.recession_lingual],
      furcation_buccal: src.furcation_buccal ? [...src.furcation_buccal] : null,
      furcation_lingual: src.furcation_lingual ? [...src.furcation_lingual] : null,
      plaque: [...normalizePlaque(src.plaque)] as PlaqueQuad,
      suppuration_buccal: Array.isArray(src.suppuration_buccal)
        ? ([...src.suppuration_buccal] as BoolTriple)
        : null,
      suppuration_lingual: Array.isArray(src.suppuration_lingual)
        ? ([...src.suppuration_lingual] as BoolTriple)
        : null,
    };
  }
  return next;
}

export function resetToothField(tooth: ToothData, field: PerioDslField): void {
  switch (field) {
    case 'PD':
      tooth.probing_depth_buccal = [null, null, null];
      tooth.probing_depth_lingual = [null, null, null];
      break;
    case 'GM':
      tooth.recession_buccal = [null, null, null];
      tooth.recession_lingual = [null, null, null];
      break;
    case 'BOP':
      tooth.bleeding_buccal = null;
      tooth.bleeding_lingual = null;
      break;
    case 'PI':
      tooth.plaque = [null, null, null, null];
      break;
    case 'MOB':
      tooth.mobility = null;
      break;
    case 'FURC':
      tooth.furcation_buccal = null;
      tooth.furcation_lingual = null;
      break;
    case 'KTW':
      tooth.keratinized_tissue_width = null;
      break;
    case 'SUP':
      tooth.suppuration_buccal = null;
      tooth.suppuration_lingual = null;
      break;
    case 'TYPE':
      tooth.tooth_type = 'natural';
      break;
  }
}

/** True when a tooth carries no recorded index values yet (tooth type aside). */
export function isToothEmpty(tooth: ToothData): boolean {
  const plaque = normalizePlaque(tooth.plaque);
  return (
    tooth.mobility == null &&
    tooth.probing_depth_buccal.every((v) => v == null) &&
    tooth.probing_depth_lingual.every((v) => v == null) &&
    tooth.recession_buccal.every((v) => v == null) &&
    tooth.recession_lingual.every((v) => v == null) &&
    !Array.isArray(tooth.bleeding_buccal) &&
    !Array.isArray(tooth.bleeding_lingual) &&
    plaque.every((v) => v === null) &&
    (tooth.furcation_buccal ?? []).every((v) => v == null) &&
    (tooth.furcation_lingual ?? []).every((v) => v == null) &&
    tooth.keratinized_tissue_width == null &&
    !Array.isArray(tooth.suppuration_buccal) &&
    !Array.isArray(tooth.suppuration_lingual)
  );
}

/** True when every tooth is still at its blank default state. */
export function isChartEmpty(chartData: ChartData): boolean {
  const normalized = buildChartData(chartData, { legacyZeroBlank: false });
  return ALL_FDI_TEETH.every((fdi) => {
    const tooth = normalized[String(fdi)];
    return !tooth || (tooth.tooth_type === 'natural' && isToothEmpty(tooth));
  });
}

export function extractChartTypeSummary(chartData?: ChartData): ChartTypeSummary {
  const summary: ChartTypeSummary = {
    missing: [],
    implant: [],
    bridge: [],
    removable: [],
    crown: [],
  };
  if (!chartData) return summary;
  const normalized = buildChartData(chartData, { legacyZeroBlank: false });
  for (const fdi of ALL_FDI_TEETH) {
    const tooth = normalized[String(fdi)];
    if (!tooth) continue;
    switch (tooth.tooth_type) {
      case 'missing':
        summary.missing.push(fdi);
        break;
      case 'implant':
        summary.implant.push(fdi);
        break;
      case 'bridge':
        summary.bridge.push(fdi);
        break;
      case 'removable':
        summary.removable.push(fdi);
        break;
      case 'crown':
        summary.crown.push(fdi);
        break;
      default:
        break;
    }
  }
  return summary;
}

export function formatChartTypeSummary(input?: string | ChartTypeSummary | ChartData): string {
  if (!input) return '';
  if (typeof input === 'string') return input.trim();
  const isSummary =
    'missing' in input &&
    'implant' in input &&
    'bridge' in input &&
    'removable' in input &&
    'crown' in input &&
    Array.isArray((input as ChartTypeSummary).missing);
  const summary = isSummary ? (input as ChartTypeSummary) : extractChartTypeSummary(input as ChartData);
  const lines: string[] = [];
  if (summary.missing.length > 0) lines.push(`缺失牙：${summary.missing.join(', ')}`);
  if (summary.implant.length > 0) lines.push(`种植体：${summary.implant.join(', ')}`);
  if (summary.bridge.length > 0) lines.push(`桥体：${summary.bridge.join(', ')}`);
  if (summary.removable.length > 0) lines.push(`活动义齿：${summary.removable.join(', ')}`);
  if (summary.crown.length > 0) lines.push(`冠修复：${summary.crown.join(', ')}`);
  return lines.join('\n');
}
