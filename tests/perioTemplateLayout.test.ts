import { describe, expect, it } from 'vitest';
import {
  asBox,
  clampRoiAngle,
  columnBounds,
  interpolateAxis,
  mapLayout,
  normalizeLayout,
  pinColumn,
  pinRow,
  resizeRowFromTop,
  rowCellSkipped,
  rowDetect,
  setRoiBox,
  setRowHeight,
  unlockRoi,
  unpinAll,
} from '../src/templates/perioTemplateLayout';
import type { PerioChartLayout } from '../src/templates/templateTypes';

const sampleLayout: PerioChartLayout = {
  match_box: [0.1, 0.1, 0.9, 0.9],
  roi: { box: [0.1, 0.1, 0.9, 0.9], source: 'auto', mode: 'auto', locked: false, angle: 0 },
  columns: {
    upper: [
      { fdi: 18, x: 0.2, pinned: false },
      { fdi: 17, x: 0.5, pinned: false },
      { fdi: 16, x: 0.8, pinned: false },
    ],
    lower: [
      { fdi: 48, x: 0.2, pinned: false },
      { fdi: 47, x: 0.5, pinned: false },
      { fdi: 46, x: 0.8, pinned: false },
    ],
  },
  rows: [
    { id: 'r1', label: 'PD', arch: 'upper', kind: 'triplet', field: 'p', y: 0.2, h: 0.04, pinned: false },
    { id: 'r2', label: 'Furc', arch: 'upper', kind: 'symbol_furc', y: 0.3, h: 0.03, pinned: false },
    { id: 'r3', label: 'BOP', arch: 'upper', kind: 'color_bop', y: 0.4, h: 0.02, pinned: false },
  ],
};

describe('perioTemplateLayout helpers', () => {
  it('interpolates axis around pinned points', () => {
    const xs = interpolateAxis(
      [
        { value: 0.1, pinned: false },
        { value: 0.4, pinned: true },
        { value: 0.9, pinned: false },
      ],
      0.1,
      0.9,
    );
    expect(xs[1]).toBe(0.4);
    expect(xs[0]).toBeCloseTo(0.1);
    expect(xs[2]).toBeCloseTo(0.9);
  });

  it('pins columns, rows, and unpins all', () => {
    const colPinned = pinColumn(sampleLayout, 'upper', 17, 0.6);
    expect(colPinned.columns.upper[1].pinned).toBe(true);
    expect(colPinned.columns.upper[1].x).toBeCloseTo(0.6);

    const rowPinned = pinRow(colPinned, 'r1', 0.25);
    expect(rowPinned.rows[0].pinned).toBe(true);
    expect(rowPinned.rows[0].y).toBeCloseTo(0.25);

    const resized = setRowHeight(rowPinned, 'r1', 0.08);
    expect(resized.rows[0].h).toBeCloseTo(0.08);

    const topResized = resizeRowFromTop(resized, 'r1', 0.27);
    expect(topResized.rows[0].y).toBeCloseTo(0.27);
    expect(topResized.rows[0].h).toBeCloseTo(0.06);

    const cleared = unpinAll(topResized);
    expect(cleared.columns.upper.every((c) => !c.pinned)).toBe(true);
    expect(cleared.rows.every((r) => !r.pinned)).toBe(true);
  });

  it('handles ROI normalization, mapping, locking, and bounds', () => {
    expect(asBox([0.8, 0.8, 0.1, 0.1])).toEqual([0.1, 0.1, 0.8, 0.8]);
    expect(asBox([0.1, 0.1, 0.2, 0.2])).toBeNull();
    expect(clampRoiAngle(45)).toBe(15);

    const normalized = normalizeLayout(sampleLayout);
    const updated = setRoiBox(normalized, [0.2, 0.2, 0.8, 0.8], { remapRows: true });
    expect(updated.roi.locked).toBe(true);
    expect(updated.roi.source).toBe('user');
    expect(updated.rows[0].y).toBeGreaterThan(0.2);

    const unlocked = unlockRoi(updated);
    expect(unlocked.roi.locked).toBe(false);

    const mapped = mapLayout(sampleLayout, [0.0, 0.0, 1.0, 1.0]);
    expect(mapped.match_box).toEqual([0, 0, 1, 1]);
    expect(columnBounds(sampleLayout.columns.upper)).toHaveLength(4);
  });

  it('identifies furcation skip and default detect modes', () => {
    expect(rowCellSkipped(sampleLayout.rows[1], 11)).toBe(true);
    expect(rowCellSkipped(sampleLayout.rows[1], 16)).toBe(false);
    expect(rowDetect(sampleLayout.rows[0])).toBe('ocr');
    expect(rowDetect(sampleLayout.rows[2])).toBe('graphic');
  });
});
