import { describe, expect, it } from 'vitest';
import { getArchRowSpecs } from '../src/boardRows';
import { buildQuadrantDepthLines } from '../src/toothDepthLines';
import { getToothSideSvg } from '../src/toothSvgPaths';
import { createDefaultChartData } from '../src/types';

const labels = (
  isUpper: boolean,
  side: 'buccal' | 'lingual',
  invertLingual = false,
  hideToothChart = false,
) =>
  getArchRowSpecs(isUpper, true, invertLingual, hideToothChart)
    .filter((r) => r.side === side && r.row !== 'svg')
    .map((r) => r.label);

describe('lingual entry-row order', () => {
  it('normal display: lingual order matches buccal order of the same arch', () => {
    expect(labels(true, 'buccal')).toEqual(['PD', 'GM', 'CAL', 'BOP', 'PI', 'FURC']);
    expect(labels(true, 'lingual')).toEqual(labels(true, 'buccal'));
    expect(labels(false, 'buccal')).toEqual(['FURC', 'PI', 'BOP', 'CAL', 'GM', 'PD']);
    expect(labels(false, 'lingual')).toEqual(labels(false, 'buccal'));
  });

  it('inverted display: lingual order mirrors, buccal unchanged', () => {
    expect(labels(true, 'lingual', true)).toEqual(['FURC', 'PI', 'BOP', 'CAL', 'GM', 'PD']);
    expect(labels(false, 'lingual', true)).toEqual(['PD', 'GM', 'CAL', 'BOP', 'PI', 'FURC']);
    expect(labels(true, 'buccal', true)).toEqual(labels(true, 'buccal'));
    expect(labels(false, 'buccal', true)).toEqual(labels(false, 'buccal'));
  });

  it('hideToothChart removes svg rows only', () => {
    const rows = getArchRowSpecs(true, false, false, true);
    expect(rows.some((r) => r.row === 'svg')).toBe(false);
    expect(rows.filter((r) => r.row === 'pd')).toHaveLength(2);
    expect(getArchRowSpecs(true, false).filter((r) => r.row === 'svg')).toHaveLength(2);
  });
});

describe('inverted lingual tooth chart', () => {
  it('flips lingual cejY only, including prosthetic variants', () => {
    expect(getToothSideSvg(16, 'lingual')?.cejY).toBe(62);
    expect(getToothSideSvg(16, 'lingual', 'natural', true)?.cejY).toBe(48);
    expect(getToothSideSvg(46, 'lingual', 'natural', true)?.cejY).toBe(62);
    expect(getToothSideSvg(16, 'buccal', 'natural', true)?.cejY).toBe(62);
    expect(getToothSideSvg(46, 'buccal', 'natural', true)?.cejY).toBe(48);
    for (const type of ['implant', 'crown', 'bridge', 'removable'] as const) {
      expect(getToothSideSvg(16, 'lingual', type, true)?.cejY).toBe(48);
      expect(getToothSideSvg(46, 'lingual', type, true)?.cejY).toBe(62);
    }
  });

  it('depth lines and furcation markers follow the flipped cejY', () => {
    const chart = createDefaultChartData();
    chart['16'].probing_depth_lingual = [3, 4, 5];
    chart['16'].furcation_lingual = [2, 0];
    chart['46'].probing_depth_lingual = [3, 4, 5];
    chart['46'].furcation_lingual = [2];

    const upperNormal = buildQuadrantDepthLines([16], chart, 'lingual');
    const upperInverted = buildQuadrantDepthLines([16], chart, 'lingual', 0, true);
    expect(upperNormal.furcationMarkers[0].pointing).toBe('down');
    expect(upperInverted.furcationMarkers[0].pointing).toBe('up');
    // PD line extends apically: up in normal upper, down when inverted.
    expect(upperNormal.pdSegments[0][0].y).toBeLessThan(upperNormal.recSegments[0][0].y);
    expect(upperInverted.pdSegments[0][0].y).toBeGreaterThan(
      upperInverted.recSegments[0][0].y,
    );

    const lowerNormal = buildQuadrantDepthLines([46], chart, 'lingual');
    const lowerInverted = buildQuadrantDepthLines([46], chart, 'lingual', 0, true);
    expect(lowerNormal.furcationMarkers[0].pointing).toBe('up');
    expect(lowerInverted.furcationMarkers[0].pointing).toBe('down');
  });
});
