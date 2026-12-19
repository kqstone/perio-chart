import { describe, expect, it } from 'vitest';
import {
  LOWER_TEETH_LEFT_TO_RIGHT,
  UPPER_TEETH_LEFT_TO_RIGHT,
} from '../src/types';
import {
  TOOTH_SVG_SPECS,
  countCubicBeziers,
} from '../src/toothSvgPaths';

const ALL_32_FDI = [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT];

describe('32 teeth SVG specifications', () => {
  it('defines all 32 FDI teeth with both buccal and lingual views', () => {
    expect(Object.keys(TOOTH_SVG_SPECS)).toHaveLength(32);
    for (const fdi of ALL_32_FDI) {
      const spec = TOOTH_SVG_SPECS[fdi];
      expect(spec).toBeDefined();
      expect(spec.fdi).toBe(fdi);
      expect(spec.buccal.outline).toMatch(/^M\s+.*Z$/);
      expect(spec.lingual.outline).toMatch(/^M\s+.*Z$/);
    }
  });

  it('uses 6-15 cubic Bezier segments per tooth view and matches bezierCount', () => {
    for (const fdi of ALL_32_FDI) {
      const spec = TOOTH_SVG_SPECS[fdi];
      for (const side of ['buccal', 'lingual'] as const) {
        const s = spec[side];
        const actualCount =
          countCubicBeziers(s.outline) +
          s.behindPaths.reduce((sum, p) => sum + countCubicBeziers(p), 0) +
          s.frontPaths.reduce((sum, p) => sum + countCubicBeziers(p), 0);

        expect(actualCount).toBe(s.bezierCount);
        expect(actualCount).toBeGreaterThanOrEqual(6);
        expect(actualCount).toBeLessThanOrEqual(15);
      }
    }
  });

  it('includes a flat horizontal CEJ baseline at cejY as the first frontPath', () => {
    for (const fdi of ALL_32_FDI) {
      const spec = TOOTH_SVG_SPECS[fdi];
      for (const side of ['buccal', 'lingual'] as const) {
        const s = spec[side];
        const cejPath = s.frontPaths[0];
        expect(cejPath).toBeDefined();
        const match = cejPath.match(/^M\s+([\d.]+)\s+([\d.]+)\s+L\s+([\d.]+)\s+([\d.]+)$/);
        expect(match).not.toBeNull();
        expect(Number(match![2])).toBe(s.cejY);
        expect(Number(match![4])).toBe(s.cejY);
      }
    }
  });
});
