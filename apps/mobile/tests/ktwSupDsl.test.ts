import { describe, expect, it } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '@kqstone/perio-chart';
import {
  applyPerioDsl,
  parsePerioDsl,
  serializeKtwSupToDsl,
} from '@kqstone/perio-chart/dsl';

describe('mobile PerioDSL 2.0 KTW & SUP tokens', () => {
  it('parses and applies KTW (0, 15, clear) and rejects out-of-range / decimal values', () => {
    const ok = applyPerioDsl(['16 ktw=0', '17 ktw=15', '26 ktw=2'].join('\n'));
    expect(ok.applied).toBe(true);
    expect(ok.chartData['16'].keratinized_tissue_width).toBe(0);
    expect(ok.chartData['17'].keratinized_tissue_width).toBe(15);
    expect(ok.chartData['26'].keratinized_tissue_width).toBe(2);

    const bad = applyPerioDsl(['18 ktw=16', '11 ktw=2.5'].join('\n'));
    expect(bad.applied).toBe(false);
    expect(bad.diagnostics.some((d) => d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);
    expect(bad.diagnostics.some((d) => d.code === 'NON_INTEGER_VALUE')).toBe(true);

    const cleared = applyPerioDsl('@ovr 17 ktw=_', { baseChart: ok.chartData });
    expect(cleared.applied).toBe(true);
    expect(cleared.chartData['17'].keratinized_tissue_width).toBeNull();
  });

  it('distinguishes unexamined SUP (null), examined negative (-), positive, and side clear (_)', () => {
    const res = applyPerioDsl([
      'sup + 16.mb,lc',
      '17 sup=-',
      '26 sup=-/-',
      'sup + 12.mb',
    ].join('\n'));
    expect(res.applied).toBe(true);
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

    const cleared = applyPerioDsl('@ovr 16 sup=_', { baseChart: res.chartData });
    expect(cleared.applied).toBe(true);
    expect(cleared.chartData['16'].suppuration_buccal).toBeNull();
    expect(cleared.chartData['16'].suppuration_lingual).toBeNull();
  });

  it('preserves KTW/SUP on implants and ignores them on missing teeth', () => {
    const res = applyPerioDsl([
      '26 implant ktw=1 sup.bc=+',
      '18 missing',
      '18 ktw=3 sup.mb=+',
    ].join('\n'));
    expect(res.applied).toBe(true);
    expect(res.chartData['26'].tooth_type).toBe('implant');
    expect(res.chartData['26'].keratinized_tissue_width).toBe(1);
    expect(res.chartData['26'].suppuration_buccal).toEqual([false, true, false]);
    expect(res.chartData['26'].suppuration_lingual).toBeNull();
    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['18'].keratinized_tissue_width).toBeNull();
    expect(res.chartData['18'].suppuration_buccal).toBeNull();
  });

  it('losslessly roundtrips serializeKtwSupToDsl -> applyPerioDsl in v2 syntax', () => {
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
    chart['18'].tooth_type = 'missing';

    const dsl = serializeKtwSupToDsl(chart);
    expect(dsl.startsWith('@perio 2\n')).toBe(true);
    expect(dsl).toContain('ktw=0');
    expect(dsl).toContain('ktw=15');
    expect(dsl).toContain('sup=+-+/-');
    expect(dsl).toContain('sup=-');
    expect(dsl).toContain('sup.b=+--');
    expect(dsl).not.toContain('26 sup');

    const ast = parsePerioDsl(dsl);
    expect(ast.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0);

    const round = applyPerioDsl(dsl).chartData;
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
