import { describe, expect, it } from 'vitest';
import { buildQuadrantDepthLines, DEPTH_PX_PER_MM, svgYToPixelY, TOOTH_COL_WIDTH } from '../src/toothDepthLines';
import { createDefaultChartData, isRightSideTooth, siteDisplayOrder } from '../src/types';

describe('right-quadrant site display order', () => {
  it('right quadrants render distal-first, left mesial-first', () => {
    for (const fdi of [11, 16, 18, 41, 46, 48]) {
      expect(isRightSideTooth(fdi)).toBe(true);
      expect(siteDisplayOrder(fdi)).toEqual([2, 1, 0]);
    }
    for (const fdi of [21, 26, 28, 31, 36, 38]) {
      expect(isRightSideTooth(fdi)).toBe(false);
      expect(siteDisplayOrder(fdi)).toEqual([0, 1, 2]);
    }
  });

  it('depth line points run screen left-to-right with mesial towards midline', () => {
    const chart = createDefaultChartData();
    // Stored [mesial, center, distal] = [9, 3, 5] on both sides.
    chart['16'].probing_depth_buccal = [9, 3, 5];
    chart['26'].probing_depth_buccal = [9, 3, 5];
    const cej = svgYToPixelY(16, 62);
    const y = (pd: number) => cej - pd * DEPTH_PX_PER_MM;

    const right = buildQuadrantDepthLines([16], chart, 'buccal');
    expect(right.pdSegments[0].map((pt) => pt.x)).toEqual(
      [...right.pdSegments[0].map((pt) => pt.x)].sort((a, b) => a - b),
    );
    // Screen order distal(5), center(3), mesial(9).
    expect(right.pdSegments[0][0].y).toBeCloseTo(y(5), 1);
    expect(right.pdSegments[0][1].y).toBeCloseTo(y(3), 1);
    expect(right.pdSegments[0][2].y).toBeCloseTo(y(9), 1);

    const left = buildQuadrantDepthLines([26], chart, 'buccal');
    expect(left.pdSegments[0][0].y).toBeCloseTo(y(9), 1);
    expect(left.pdSegments[0][2].y).toBeCloseTo(y(5), 1);
  });

  it('BOP/PI dots and lingual furcation pair sit on their anatomical side', () => {
    const chart = createDefaultChartData();
    chart['16'].bleeding_buccal = [true, false, false]; // mesial only
    chart['16'].plaque = [false, false, true, false]; // distal only
    chart['16'].furcation_lingual = [2, 3]; // [mesial, distal]
    chart['26'].bleeding_buccal = [true, false, false];
    const center = TOOTH_COL_WIDTH / 2;

    const right = buildQuadrantDepthLines([16], chart, 'buccal');
    expect(right.bopDots[0].x).toBeGreaterThan(center); // mesial towards midline
    expect(right.plaqueDots[0].x).toBeLessThan(center); // distal away

    const left = buildQuadrantDepthLines([26], chart, 'buccal');
    expect(left.bopDots[0].x).toBeLessThan(center);

    const furc = buildQuadrantDepthLines([16], chart, 'lingual').furcationMarkers;
    expect(furc).toHaveLength(2);
    const byX = [...furc].sort((a, b) => a.x - b.x);
    expect(byX[0].grade).toBe(3); // distal on screen left
    expect(byX[1].grade).toBe(2); // mesial on screen right
  });
});
