import { isMolar } from '../types';
import { deepClone } from '../deepClone';
import type {
  PerioChartLayout,
  PerioLayoutColumn,
  PerioLayoutRow,
  PerioNormBox,
  PerioRoi,
  PerioRoiMode,
  PerioRoiSource,
} from './templateTypes';

const COLUMN_INSET = 0.12;
export const ROW_H_MIN = 0.006;
export const ROW_H_MAX = 0.12;
export const DRAG_THRESHOLD = 0.004;
export const ROI_ANGLE_MAX = 15;
const EMPTY_BOX: PerioNormBox = [0.04, 0.14, 0.82, 0.86];

export function interpolateAxis(values: Array<{ value: number; pinned: boolean }>, lo: number, hi: number): number[] {
  const count = values.length;
  if (count === 0) return [];
  if (count === 1) return [values[0].pinned ? values[0].value : (lo + hi) / 2];
  const pinned = values.map((item, index) => (item.pinned ? index : -1)).filter((index) => index >= 0);
  if (!pinned.length) {
    const span = hi - lo;
    return values.map((_, index) => lo + (span * index) / (count - 1));
  }
  return values.map((item, index) => {
    if (item.pinned) return item.value;
    const left = [...pinned].reverse().find((itemIndex) => itemIndex < index);
    const right = pinned.find((itemIndex) => itemIndex > index);
    if (left === undefined && right !== undefined) {
      return right ? lo + ((values[right].value - lo) * index) / right : lo;
    }
    if (right === undefined && left !== undefined) {
      const denom = count - 1 - left;
      return denom ? values[left].value + ((hi - values[left].value) * (index - left)) / denom : hi;
    }
    if (left !== undefined && right !== undefined) {
      const t = (index - left) / (right - left);
      return values[left].value + t * (values[right].value - values[left].value);
    }
    return item.value;
  });
}

export function pinColumn(layout: PerioChartLayout, arch: 'upper' | 'lower', fdi: number, x: number): PerioChartLayout {
  const next = deepClone(layout);
  const box = next.match_box;
  const innerLeft = box[0] + (box[2] - box[0]) * COLUMN_INSET;
  const cols = next.columns[arch];
  cols.forEach((col) => {
    if (col.fdi === fdi) {
      col.x = clamp01(x);
      col.pinned = true;
    }
  });
  const xs = interpolateAxis(
    cols.map((col) => ({ value: col.x, pinned: col.pinned })),
    innerLeft,
    box[2],
  );
  cols.forEach((col, index) => {
    col.x = clamp01(xs[index]);
  });
  return next;
}

export function pinRow(layout: PerioChartLayout, rowId: string, y: number): PerioChartLayout {
  const next = deepClone(layout);
  const target = next.rows.find((row) => row.id === rowId);
  if (!target) return next;
  target.y = clamp01(y);
  target.pinned = true;
  if (target.y + target.h > 1) target.y = clamp01(1 - target.h);
  return next;
}

export function setRowHeight(layout: PerioChartLayout, rowId: string, h: number): PerioChartLayout {
  const next = deepClone(layout);
  const target = next.rows.find((row) => row.id === rowId);
  if (!target) return next;
  target.h = clampRowH(h);
  target.pinned = true;
  if (target.y + target.h > 1) target.y = clamp01(1 - target.h);
  return next;
}

export function resizeRowFromTop(layout: PerioChartLayout, rowId: string, y: number): PerioChartLayout {
  const next = deepClone(layout);
  const target = next.rows.find((row) => row.id === rowId);
  if (!target) return next;
  const bottom = target.y + target.h;
  const nextY = clamp01(Math.min(y, bottom - ROW_H_MIN));
  target.h = clampRowH(bottom - nextY);
  target.y = nextY;
  target.pinned = true;
  return next;
}

export function setRowDetect(layout: PerioChartLayout, rowId: string, detect: 'ocr' | 'graphic'): PerioChartLayout {
  const next = deepClone(layout);
  const target = next.rows.find((row) => row.id === rowId);
  if (!target) return next;
  target.detect = detect;
  return next;
}

export function defaultDetect(kind: string): 'ocr' | 'graphic' {
  if (kind === 'color_bop' || kind === 'color_plaque' || kind === 'symbol_furc') return 'graphic';
  return 'ocr';
}

export function rowDetect(row: PerioLayoutRow): 'ocr' | 'graphic' {
  if (row.detect === 'ocr' || row.detect === 'graphic') return row.detect;
  return defaultDetect(row.kind);
}

export function rowAppliesToFdi(row: PerioLayoutRow, fdi: number): boolean {
  if (row.kind === 'x_axis') return false;
  if (row.kind === 'symbol_furc') return isMolar(fdi);
  return true;
}

export function rowCellSkipped(row: PerioLayoutRow, fdi: number): boolean {
  return row.kind === 'symbol_furc' && !isMolar(fdi);
}

export function unpinAll(layout: PerioChartLayout): PerioChartLayout {
  const next = deepClone(layout);
  next.columns.upper.forEach((col) => {
    col.pinned = false;
  });
  next.columns.lower.forEach((col) => {
    col.pinned = false;
  });
  next.rows.forEach((row) => {
    row.pinned = false;
  });
  return next;
}

export function columnBounds(cols: PerioLayoutColumn[]): number[] {
  if (cols.length < 2) return [0, 1];
  const centers = cols.map((col) => col.x);
  const bounds = [0];
  for (let index = 0; index < centers.length; index += 1) {
    if (index === 0) {
      bounds[0] = centers[0] - (centers[1] - centers[0]) / 2;
    }
    if (index < centers.length - 1) {
      bounds.push((centers[index] + centers[index + 1]) / 2);
    } else {
      bounds.push(centers[index] + (centers[index] - centers[index - 1]) / 2);
    }
  }
  return bounds;
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function clampRowH(value: number): number {
  return Math.min(ROW_H_MAX, Math.max(ROW_H_MIN, value));
}

export function clampRoiAngle(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(ROI_ANGLE_MAX, Math.max(-ROI_ANGLE_MAX, value));
}

export function asBox(value: unknown): PerioNormBox | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const nums = value.map((item) => Number(item));
  if (nums.some((item) => !Number.isFinite(item))) return null;
  let [x0, y0, x1, y1] = nums;
  if (x1 < x0) [x0, x1] = [x1, x0];
  if (y1 < y0) [y0, y1] = [y1, y0];
  x0 = clamp01(x0);
  y0 = clamp01(y0);
  x1 = Math.min(1, Math.max(x0 + 0.05, x1));
  y1 = Math.min(1, Math.max(y0 + 0.05, y1));
  if (x1 - x0 < 0.2 || y1 - y0 < 0.2) return null;
  return [x0, y0, x1, y1];
}

export function emptyRoi(box: PerioNormBox = EMPTY_BOX): PerioRoi {
  return { box: [...box], source: 'auto', mode: 'auto', locked: false, angle: 0 };
}

export function ensureRoi(layout: PerioChartLayout): PerioRoi {
  const current = layout.roi;
  const box = asBox(current?.box) || asBox(layout.match_box) || EMPTY_BOX;
  const source: PerioRoiSource = current?.source === 'user' ? 'user' : 'auto';
  const mode: PerioRoiMode = current?.mode === 'grid_lines' || current?.mode === 'florida_structure' || current?.mode === 'auto'
    ? current.mode
    : 'auto';
  return {
    box,
    source,
    mode,
    locked: Boolean(current?.locked),
    angle: clampRoiAngle(Number(current?.angle || 0)),
  };
}

export function normalizeLayout(layout: PerioChartLayout): PerioChartLayout {
  const roi = ensureRoi(layout);
  return {
    ...layout,
    match_box: roi.box,
    roi,
  };
}

export function mapLayout(layout: PerioChartLayout, destBox: PerioNormBox, destAngle?: number): PerioChartLayout {
  const source = normalizeLayout(layout);
  const src = source.match_box;
  const dst = asBox(destBox);
  if (!dst) return source;
  const sx = (dst[2] - dst[0]) / Math.max(0.05, src[2] - src[0]);
  const sy = (dst[3] - dst[1]) / Math.max(0.05, src[3] - src[1]);
  const mapX = (x: number) => clamp01(dst[0] + (x - src[0]) * sx);
  const mapY = (y: number) => clamp01(dst[1] + (y - src[1]) * sy);
  const angle = clampRoiAngle(destAngle ?? source.roi.angle);
  return {
    match_box: dst,
    roi: { ...source.roi, box: dst, angle },
    columns: {
      upper: source.columns.upper.map((col) => ({ ...col, x: mapX(col.x) })),
      lower: source.columns.lower.map((col) => ({ ...col, x: mapX(col.x) })),
    },
    rows: source.rows.map((row) => ({
      ...row,
      y: mapY(row.y),
      h: Math.max(ROW_H_MIN, row.h * sy),
    })),
  };
}

export function setRoiBox(
  layout: PerioChartLayout,
  box: PerioNormBox,
  options?: { remapRows?: boolean; source?: PerioRoiSource },
): PerioChartLayout {
  const source = normalizeLayout(layout);
  const nextBox = asBox(box);
  if (!nextBox) return source;
  const remap = options?.remapRows !== false;
  const next = remap ? mapLayout(source, nextBox, source.roi.angle) : { ...source, match_box: nextBox };
  return {
    ...next,
    match_box: nextBox,
    roi: {
      ...source.roi,
      box: nextBox,
      source: options?.source ?? 'user',
      locked: true,
      angle: next.roi?.angle ?? source.roi.angle,
    },
  };
}

export function unlockRoi(layout: PerioChartLayout): PerioChartLayout {
  const source = normalizeLayout(layout);
  return {
    ...source,
    roi: { ...source.roi, locked: false },
  };
}

export function rowColor(row: PerioLayoutRow): string {
  if (row.kind === 'triplet' && row.field === 'p') return 'rgba(22, 119, 255, 0.28)';
  if (row.kind === 'triplet') return 'rgba(114, 46, 209, 0.28)';
  if (row.kind === 'color_bop') return 'rgba(255, 77, 79, 0.28)';
  if (row.kind === 'color_plaque') return 'rgba(168, 85, 247, 0.28)';
  if (row.kind.startsWith('symbol')) return 'rgba(250, 173, 20, 0.28)';
  return 'rgba(148, 163, 184, 0.28)';
}
