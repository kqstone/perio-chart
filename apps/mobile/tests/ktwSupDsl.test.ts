import { describe, expect, it } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '@kqstone/perio-chart';
import {
  applyPerioRuleDsl,
  parsePerioRuleDsl,
  serializeKtwSupToDsl,
} from '@kqstone/perio-chart/dsl';

describe('mobile DSL KTW & SUP tokens', () => {
  it('parses and applies KTW (0, 15, clear) and rejects out-of-range values', () => {
    const res = applyPerioRuleDsl(
      ['KTW: 16 = 0', 'KTW: 17 = 15', '26 KTW:2', 'KTW: 18 = 16', 'KTW: 11 = 2.5'].join('\n'),
      { resetScopedFields: false },
    );
    expect(res.chartData['16'].keratinized_tissue_width).toBe(0);
    expect(res.chartData['17'].keratinized_tissue_width).toBe(15);
    expect(res.chartData['26'].keratinized_tissue_width).toBe(2);
    expect(res.chartData['18'].keratinized_tissue_width).toBeNull();
    expect(res.chartData['11'].keratinized_tissue_width).toBeNull();
    expect(res.warnings.length).toBeGreaterThanOrEqual(2);

    const cleared = applyPerioRuleDsl('@OVR KTW: 17 = -', {
      baseChart: res.chartData,
      resetScopedFields: false,
    });
    expect(cleared.chartData['17'].keratinized_tissue_width).toBeNull();
  });

  it('distinguishes unexamined SUP (null), examined negative (NONE/0), positive, and CLEAR', () => {
    const res = applyPerioRuleDsl(
      ['SUP: 16 = MB,L_MID', 'SUP: 17 = NONE', 'SUP: 26 = 0', 'SUP: 12 = MB'].join('\n'),
      { resetScopedFields: false },
    );
    expect(res.chartData['16'].suppuration_buccal).toEqual([true, false, false]);
    expect(res.chartData['16'].suppuration_lingual).toEqual([false, true, false]);
    expect(res.chartData['17'].suppuration_buccal).toEqual([false, false, false]);
    expect(res.chartData['17'].suppuration_lingual).toEqual([false, false, false]);
    expect(res.chartData['26'].suppuration_buccal).toEqual([false, false, false]);
    expect(res.chartData['26'].suppuration_lingual).toEqual([false, false, false]);
    // Single-side SUP on 12 leaves lingual null (unexamined)
    expect(res.chartData['12'].suppuration_buccal).toEqual([true, false, false]);
    expect(res.chartData['12'].suppuration_lingual).toBeNull();
    // Untouched tooth stays null (unexamined)
    expect(res.chartData['11'].suppuration_buccal).toBeNull();
    expect(res.chartData['11'].suppuration_lingual).toBeNull();

    const cleared = applyPerioRuleDsl('@OVR SUP: 16 = CLEAR', {
      baseChart: res.chartData,
      resetScopedFields: false,
    });
    expect(cleared.chartData['16'].suppuration_buccal).toBeNull();
    expect(cleared.chartData['16'].suppuration_lingual).toBeNull();
  });

  it('preserves KTW/SUP on implants and ignores them on missing teeth', () => {
    const res = applyPerioRuleDsl(
      [
        'TYPE:IMPLANT: 26',
        'KTW: 26 = 1',
        'SUP: 26 = B_MID',
        'TYPE:MISSING: 18',
        'KTW: 18 = 3',
        'SUP: 18 = MB',
      ].join('\n'),
      { resetScopedFields: false },
    );
    expect(res.chartData['26'].tooth_type).toBe('implant');
    expect(res.chartData['26'].keratinized_tissue_width).toBe(1);
    expect(res.chartData['26'].suppuration_buccal).toEqual([false, true, false]);
    expect(res.chartData['26'].suppuration_lingual).toBeNull();
    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['18'].keratinized_tissue_width).toBeNull();
    expect(res.chartData['18'].suppuration_buccal).toBeNull();
  });

  it('losslessly roundtrips serializeKtwSupToDsl -> applyPerioRuleDsl', () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 0,
      suppuration_buccal: [true, false, true],
      suppuration_lingual: [false, false, false],
    };
    chart['17'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 15,
      suppuration_buccal: [false, false, false],
      suppuration_lingual: [false, false, false],
    };
    chart['12'] = {
      ...createDefaultToothData(),
      suppuration_buccal: [true, false, false],
      suppuration_lingual: null,
    };
    chart['26'] = {
      ...createDefaultToothData(),
      tooth_type: 'implant',
      keratinized_tissue_width: 2,
    };
    chart['18'] = {
      ...createDefaultToothData(),
      tooth_type: 'missing',
    };

    const dsl = serializeKtwSupToDsl(chart);
    expect(dsl).toContain('KTW: 16 = 0');
    expect(dsl).toContain('KTW: 17 = 15');
    expect(dsl).toContain('SUP: 16 = +MB,+DB,-L');
    expect(dsl).toContain('SUP: 17 = NONE');
    expect(dsl).toContain('SUP: 12 = MB');
    expect(dsl).not.toContain('SUP: 26');
    expect(dsl).not.toContain('KTW: 18');

    const parsed = parsePerioRuleDsl(dsl);
    expect(parsed.warnings).toHaveLength(0);

    const round = applyPerioRuleDsl(dsl, { resetScopedFields: false }).chartData;
    expect(round['16'].keratinized_tissue_width).toBe(0);
    expect(round['16'].suppuration_buccal).toEqual([true, false, true]);
    expect(round['16'].suppuration_lingual).toEqual([false, false, false]);
    expect(round['17'].keratinized_tissue_width).toBe(15);
    expect(round['17'].suppuration_buccal).toEqual([false, false, false]);
    expect(round['17'].suppuration_lingual).toEqual([false, false, false]);
    expect(round['12'].suppuration_buccal).toEqual([true, false, false]);
    expect(round['12'].suppuration_lingual).toBeNull();
    expect(round['26'].tooth_type).toBe('implant');
    expect(round['26'].keratinized_tissue_width).toBe(2);
    expect(round['26'].suppuration_buccal).toBeNull();
    expect(round['18'].tooth_type).toBe('missing');
    expect(round['11'].keratinized_tissue_width).toBeNull();
    expect(round['11'].suppuration_buccal).toBeNull();
  });
});
