import { describe, expect, it } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '../src/types';
import {
  DEPTH_PX_PER_MM,
  buildQuadrantDepthLines,
  getPdSeverityStop,
  isToothSideRecorded,
  svgYToPixelY,
} from '../src/toothDepthLines';

describe('REC and PD depth lines', () => {
  it('ignores unrecorded and missing teeth', () => {
    const blank = createDefaultToothData();
    expect(isToothSideRecorded(blank, 'buccal')).toBe(false);

    const missing = { ...blank, tooth_type: 'missing' as const, probing_depth_buccal: [3, 3, 3] as [number, number, number] };
    expect(isToothSideRecorded(missing, 'buccal')).toBe(false);

    const recorded = { ...blank, probing_depth_buccal: [3, 2, 3] as [number, number, number] };
    expect(isToothSideRecorded(recorded, 'buccal')).toBe(true);
    expect(isToothSideRecorded(recorded, 'lingual')).toBe(false);
  });

  it('uses CEJ as baseline and moves apically/coronally according to view orientation', () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      recession_buccal: [0, 2, -1],
      probing_depth_buccal: [3, 4, 2],
      recession_lingual: [1, 0, 0],
      probing_depth_lingual: [3, 2, 2],
    };

    const buccal = buildQuadrantDepthLines([18, 17, 16, 15], chart, 'buccal');
    expect(buccal.recSegments).toHaveLength(1);
    expect(buccal.recSegments[0]).toHaveLength(3);

    const cejBuccal = svgYToPixelY(16, 62);
    // Upper buccal: roots UP, so positive REC/PD decreases Y, negative REC increases Y.
    // 16 is a right-quadrant tooth: points run distal, center, mesial on
    // screen, i.e. REC [-1, 2, 0] for stored [0, 2, -1].
    expect(buccal.recSegments[0][0].y).toBeCloseTo(cejBuccal + 1 * DEPTH_PX_PER_MM, 1);
    expect(buccal.recSegments[0][1].y).toBeCloseTo(cejBuccal - 2 * DEPTH_PX_PER_MM, 1);
    expect(buccal.recSegments[0][2].y).toBeCloseTo(cejBuccal, 1);
    expect(buccal.pdSegments[0][1].y).toBeCloseTo(cejBuccal - (2 + 4) * DEPTH_PX_PER_MM, 1);

    const lingual = buildQuadrantDepthLines([18, 17, 16, 15], chart, 'lingual');
    const cejLingual = svgYToPixelY(16, 62);
    // Upper lingual: crown DOWN like buccal (no lingual reversal), roots UP,
    // so positive REC/PD decreases Y
    // Screen-first point is distal: stored REC [1,0,0] / PD [3,2,2].
    expect(lingual.recSegments[0][0].y).toBeCloseTo(cejLingual, 1);
    expect(lingual.pdSegments[0][0].y).toBeCloseTo(cejLingual - 2 * DEPTH_PX_PER_MM, 1);
    expect(lingual.recSegments[0][2].y).toBeCloseTo(cejLingual - 1 * DEPTH_PX_PER_MM, 1);
    expect(lingual.pdSegments[0][2].y).toBeCloseTo(cejLingual - (1 + 3) * DEPTH_PX_PER_MM, 1);
  });

  it('connects adjacent recorded teeth and breaks across unrecorded or missing teeth', () => {
    const chart = createDefaultChartData();
    chart['18'] = { ...createDefaultToothData(), probing_depth_buccal: [3, 3, 3] };
    chart['17'] = { ...createDefaultToothData(), probing_depth_buccal: [4, 3, 2] };
    // 16 is unrecorded (all zeros) -> breaks line
    chart['15'] = { ...createDefaultToothData(), probing_depth_buccal: [2, 2, 2] };
    chart['14'] = { ...createDefaultToothData(), tooth_type: 'missing', probing_depth_buccal: [5, 5, 5] };
    chart['13'] = { ...createDefaultToothData(), recession_buccal: [1, 1, 1] };

    const { recSegments, pdSegments } = buildQuadrantDepthLines([18, 17, 16, 15, 14, 13], chart, 'buccal');
    expect(recSegments).toHaveLength(3);
    expect(pdSegments).toHaveLength(3);
    // 18 + 17 connected = 6 points
    expect(recSegments[0]).toHaveLength(6);
    // 15 alone = 3 points
    expect(recSegments[1]).toHaveLength(3);
    // 13 alone = 3 points
    expect(recSegments[2]).toHaveLength(3);
  });

  it('places BOP dots slightly coronal to CEJ and plaque dots at crown vertical center', () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      bleeding_buccal: [true, false, true],
      bleeding_lingual: [false, true, false],
      plaque: [true, true, false, true],
    };
    chart['15'] = {
      ...createDefaultToothData(),
      tooth_type: 'missing',
      bleeding_buccal: [true, true, true],
      plaque: [true, true, true, true],
    };

    const buccal = buildQuadrantDepthLines([16, 15], chart, 'buccal');
    const cejBuccal = svgYToPixelY(16, 62);
    expect(buccal.bopDots).toHaveLength(2);
    expect(buccal.bopDots[0].y).toBeGreaterThan(cejBuccal); // coronal (down) on upper buccal
    expect(buccal.plaqueDots).toHaveLength(2);
    expect(buccal.plaqueDots[0].y).toBeGreaterThan(buccal.bopDots[0].y); // deeper into crown

    const lingual = buildQuadrantDepthLines([16, 15], chart, 'lingual');
    const cejLingual = svgYToPixelY(16, 62);
    expect(lingual.bopDots).toHaveLength(1);
    expect(lingual.bopDots[0].y).toBeGreaterThan(cejLingual); // coronal (down) on upper lingual, same as buccal
    expect(lingual.plaqueDots).toHaveLength(1);
    expect(lingual.plaqueDots[0].y).toBeGreaterThan(lingual.bopDots[0].y);
  });

  it('places triangular furcation markers at molar furcation positions', () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      furcation_buccal: [2],
      furcation_lingual: [1, 3],
    };
    chart['46'] = {
      ...createDefaultToothData(),
      furcation_buccal: [1],
      furcation_lingual: [2],
    };

    const upperBuccal = buildQuadrantDepthLines([16], chart, 'buccal');
    expect(upperBuccal.furcationMarkers).toHaveLength(1);
    expect(upperBuccal.furcationMarkers[0]).toMatchObject({ grade: 2, pointing: 'down' });

    const upperLingual = buildQuadrantDepthLines([16], chart, 'lingual');
    expect(upperLingual.furcationMarkers).toHaveLength(2);
    // Stored [mesial 1, distal 3]; right quadrant screen order is distal first.
    expect(upperLingual.furcationMarkers[0]).toMatchObject({ grade: 3, pointing: 'down' });
    expect(upperLingual.furcationMarkers[1]).toMatchObject({ grade: 1, pointing: 'down' });

    const lowerBuccal = buildQuadrantDepthLines([46], chart, 'buccal');
    expect(lowerBuccal.furcationMarkers).toHaveLength(1);
    expect(lowerBuccal.furcationMarkers[0]).toMatchObject({ grade: 1, pointing: 'up' });

    const lowerLingual = buildQuadrantDepthLines([46], chart, 'lingual');
    expect(lowerLingual.furcationMarkers).toHaveLength(1);
    expect(lowerLingual.furcationMarkers[0]).toMatchObject({ grade: 2, pointing: 'up' });
  });

  it('builds semi-transparent severity gradient fills between REC and PD lines', () => {
    const chart = createDefaultChartData();
    chart['11'] = { ...createDefaultToothData(), probing_depth_buccal: [2, 4, 6] };
    chart['21'] = { ...createDefaultToothData(), probing_depth_buccal: [2, 6, 3] };

    const result = buildQuadrantDepthLines([11, 21], chart, 'buccal', 1);
    expect(result.depthFills).toHaveLength(1);

    const fill = result.depthFills[0];
    // 6 REC points + 6 reversed PD points
    expect(fill.points).toHaveLength(12);
    expect(fill.stops).toHaveLength(6);
    // 11 stored [2,4,6] renders distal-first [6,4,2]; PD=4 without BOP green.
    expect(fill.stops[0].color).toBe(getPdSeverityStop(6).color);
    expect(fill.stops[1].color).toBe(getPdSeverityStop(4).color);
    expect(fill.stops[2].color).toBe(getPdSeverityStop(2).color);
    // Midline gap of 1px applied to second tooth (21)
    expect(fill.points[3].x - fill.points[0].x).toBe(51);
  });
});

describe('getPdSeverityStop colour scale', () => {
  it('maps PD boundaries, with PD=4 split by BOP', () => {
    const green = getPdSeverityStop(3).color;
    const yellow = getPdSeverityStop(4, true).color;
    const lightRed = getPdSeverityStop(5).color;
    const darkRed = getPdSeverityStop(6).color;
    expect(getPdSeverityStop(0).color).toBe(green);
    expect(getPdSeverityStop(4, false).color).toBe(green);
    expect(getPdSeverityStop(4, true).color).toBe(yellow);
    expect(getPdSeverityStop(5, false).color).toBe(lightRed);
    expect(getPdSeverityStop(5, true).color).toBe(lightRed);
    expect(getPdSeverityStop(6).color).toBe(darkRed);
    expect(getPdSeverityStop(7).color).toBe(darkRed);
    expect(new Set([green, yellow, lightRed, darkRed]).size).toBe(4);
  });

  it('uses BOP of the same site for the PD=4 fill stop', () => {
    const chart = createDefaultChartData();
    chart['11'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [4, 4, 4],
      bleeding_buccal: [false, true, false],
    };
    const fill = buildQuadrantDepthLines([11], chart, 'buccal').depthFills[0];
    expect(fill.stops.map((s) => s.color)).toEqual([
      getPdSeverityStop(4, false).color,
      getPdSeverityStop(4, true).color,
      getPdSeverityStop(4, false).color,
    ]);
  });

  it('shows no furcation marker for implants', () => {
    const chart = createDefaultChartData();
    chart['16'] = { ...createDefaultToothData(), tooth_type: 'implant', furcation_buccal: [2], furcation_lingual: [1, 3] };
    expect(buildQuadrantDepthLines([16], chart, 'buccal').furcationMarkers).toHaveLength(0);
    expect(buildQuadrantDepthLines([16], chart, 'lingual').furcationMarkers).toHaveLength(0);
    chart['16'] = { ...chart['16'], tooth_type: 'natural' };
    expect(buildQuadrantDepthLines([16], chart, 'buccal').furcationMarkers).toHaveLength(1);
  });
});
