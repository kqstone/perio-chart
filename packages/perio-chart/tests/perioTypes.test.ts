import { describe, expect, it } from 'vitest';
import {
  buildChartData,
  chartHasMeaningfulData,
  createDefaultChartData,
  createDefaultToothData,
  groupUncertainByTooth,
  isBlankTooth,
  mergeChartFillEmpty,
  normalizePlaque,
  plaqueBuccal,
  plaqueLingual,
} from '../src/types';

describe('perio types utilities', () => {
  it('builds 32 default FDI teeth and fills partial input', () => {
    const empty = createDefaultChartData();
    expect(Object.keys(empty)).toHaveLength(32);
    expect(isBlankTooth(empty['16'])).toBe(true);
    expect(chartHasMeaningfulData(empty)).toBe(false);

    const built = buildChartData({
      '16': {
        ...createDefaultToothData(),
        probing_depth_buccal: [4, 3, 2],
        plaque: [1, 0, 'x', 'true', 0, 1] as unknown as [boolean, boolean, boolean, boolean],
      },
    });
    expect(built['16'].probing_depth_buccal).toEqual([4, 3, 2]);
    expect(built['16'].plaque).toEqual([true, false, true, false]);
    expect(plaqueBuccal(built['16'].plaque)).toEqual([true, false, true]);
    expect(plaqueLingual(built['16'].plaque)).toBe(false);
    expect(chartHasMeaningfulData(built)).toBe(true);
  });

  it('normalizes plaque arrays of varying lengths', () => {
    expect(normalizePlaque()).toEqual([null, null, null, null]);
    expect(normalizePlaque(null)).toEqual([null, null, null, null]);
    expect(normalizePlaque([1, '0'])).toEqual([true, false, null, null]);
    expect(normalizePlaque(['', null, 1, 0])).toEqual([null, null, true, false]);
    expect(normalizePlaque([false, true, false, true])).toEqual([false, true, false, true]);
  });

  it('merges incoming chart only into blank cells/teeth', () => {
    const current = buildChartData({
      '11': {
        ...createDefaultToothData(),
        probing_depth_buccal: [3, null, null],
        bleeding_buccal: [true, false, false],
      },
    });
    const incoming = buildChartData({
      '11': {
        ...createDefaultToothData(),
        probing_depth_buccal: [5, 4, 2],
        bleeding_buccal: [false, true, false],
      },
      '21': {
        ...createDefaultToothData(),
        tooth_type: 'missing',
      },
    });
    const merged = mergeChartFillEmpty(current, incoming);
    expect(merged['11'].probing_depth_buccal).toEqual([3, 4, 2]);
    expect(merged['11'].bleeding_buccal).toEqual([true, true, false]);
    expect(merged['21'].tooth_type).toBe('missing');
  });

  it('groups uncertain scores below threshold by tooth and field', () => {
    const uncertain = groupUncertainByTooth({
      '16.probing_depth_buccal.1': 0.5,
      '16.probing_depth_buccal.2': 0.9,
      '16.plaque.3': 0.3,
      'bad.key': 0.1,
    });
    expect(uncertain['16'].probing_depth_buccal).toEqual([false, true, false]);
    expect(uncertain['16'].plaque).toEqual([false, false, false, true]);
  });

  it('clears furcation for implants on normalize, keeps natural', () => {
    const chart = buildChartData({
      '16': { ...createDefaultToothData(), tooth_type: 'implant', furcation_buccal: [2], furcation_lingual: [1, 3] },
      '26': { ...createDefaultToothData(), furcation_buccal: [2] },
    }, { legacyZeroBlank: false });
    expect(chart['16'].furcation_buccal).toBeNull();
    expect(chart['16'].furcation_lingual).toBeNull();
    expect(chart['26'].furcation_buccal).toEqual([2]);
  });
});
