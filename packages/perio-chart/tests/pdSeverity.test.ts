import { describe, expect, it } from 'vitest';
import {
  getPdSeverity,
  getPdSeverityLevel,
  getPdSeverityStop,
  pdSeverityCellStyle,
} from '../src/pdSeverity';

describe('PD severity scale', () => {
  it('classifies PD/BOP into safe, warning, light and deep', () => {
    expect(getPdSeverityLevel(0)).toBe('safe');
    expect(getPdSeverityLevel(3, true)).toBe('safe');
    expect(getPdSeverityLevel(4, false)).toBe('safe');
    expect(getPdSeverityLevel(4, true)).toBe('warning');
    expect(getPdSeverityLevel(5, false)).toBe('light');
    expect(getPdSeverityLevel(5, true)).toBe('light');
    expect(getPdSeverityLevel(6)).toBe('deep');
    expect(getPdSeverityLevel(12, true)).toBe('deep');
  });

  it('keeps tooth-chart fill and cell text colours on one scale', () => {
    const cases: Array<[number, boolean]> = [
      [3, false],
      [4, false],
      [4, true],
      [5, false],
      [6, false],
      [8, true],
    ];
    for (const [pd, bop] of cases) {
      const severity = getPdSeverity(pd, bop);
      expect(getPdSeverityStop(pd, bop)).toEqual({
        color: severity.fillColor,
        opacity: severity.fillOpacity,
      });
      expect(pdSeverityCellStyle(pd, bop)).toEqual({
        '--pd-text': severity.textColor,
        '--pd-bg': severity.backgroundColor,
        '--pd-border': severity.borderColor,
      });
    }
  });

  it('uses distinct colours per level, deep darker than light', () => {
    const fills = [getPdSeverity(3), getPdSeverity(4, true), getPdSeverity(5), getPdSeverity(6)];
    expect(new Set(fills.map((s) => s.fillColor)).size).toBe(4);
    expect(new Set(fills.map((s) => s.textColor)).size).toBe(4);
    expect(getPdSeverity(6).fillColor).toBe('#dc2626');
    expect(getPdSeverity(8).textColor).toBe('#991b1b');
  });
});
