import { describe, expect, it } from 'vitest';
import {
  createDefaultChartData,
  createDefaultToothData,
  type ChartData,
} from '@kqstone/perio-chart';
import {
  FDI_DISPLAY_ORDER,
  applyPerioDsl,
  compressTeethDisplayOrder,
  serializeChartToDsl,
  serializeKtwSupToDsl,
  type ChartMeta,
} from '@kqstone/perio-chart/dsl';

function buildSection33Fixture(): { chart: ChartData; meta: ChartMeta } {
  const chart = createDefaultChartData();
  const meta: ChartMeta = {
    date: '2026-12-30',
    bl: 35,
    smoking: 'light',
    systemic: 'none',
  };

  for (const fdi of [18, 28, 38, 48]) {
    chart[String(fdi)].tooth_type = 'missing';
  }

  const healthyAnterior = [13, 12, 11, 21, 22, 23, 43, 42, 41, 31, 32, 33];
  for (const fdi of healthyAnterior) {
    chart[String(fdi)] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [2, 2, 2],
      probing_depth_lingual: [2, 2, 2],
      recession_buccal: [-2, -2, -2],
      recession_lingual: [-2, -2, -2],
      bleeding_buccal: [false, false, false],
      bleeding_lingual: [false, false, false],
      suppuration_buccal: [false, false, false],
      suppuration_lingual: [false, false, false],
      plaque: [false, false, false, false],
      mobility: 0,
      keratinized_tissue_width: 4,
    };
  }

  const healthyPremolar = [15, 24, 25, 45, 44, 35];
  for (const fdi of healthyPremolar) {
    chart[String(fdi)] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [3, 2, 3],
      probing_depth_lingual: [3, 2, 3],
      recession_buccal: [-2, -1, -2],
      recession_lingual: [-2, -1, -2],
      bleeding_buccal: [false, false, false],
      bleeding_lingual: [false, false, false],
      suppuration_buccal: [false, false, false],
      suppuration_lingual: [false, false, false],
      plaque: [false, false, false, false],
      mobility: 0,
      keratinized_tissue_width: 3,
    };
  }

  // Edge cases: partial null PD & unexamined lingual BOP/SUP on 14
  chart['14'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [4, 2, 3],
    probing_depth_lingual: [3, null, 3],
    recession_buccal: [-1, -1, -1],
    recession_lingual: [-1, -1, -1],
    bleeding_buccal: [true, false, false],
    bleeding_lingual: null,
    suppuration_buccal: [false, false, false],
    suppuration_lingual: null,
    plaque: [true, false, false, false],
    mobility: 0,
    keratinized_tissue_width: 4,
  };

  // Edge case: tri-state PI with null site on 34
  chart['34'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [3, 2, 3],
    probing_depth_lingual: [3, 2, 3],
    recession_buccal: [-2, -1, -2],
    recession_lingual: [-2, -1, -2],
    bleeding_buccal: [false, false, false],
    bleeding_lingual: [false, false, false],
    suppuration_buccal: [false, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [true, false, null, false],
    mobility: 0,
    keratinized_tissue_width: 3,
  };

  // Implant with true 0 KTW
  chart['26'] = {
    ...createDefaultToothData(),
    tooth_type: 'implant',
    probing_depth_buccal: [4, 3, 5],
    probing_depth_lingual: [4, 3, 4],
    recession_buccal: [0, 0, 1],
    recession_lingual: [0, 0, 0],
    bleeding_buccal: [false, false, true],
    bleeding_lingual: [false, false, false],
    suppuration_buccal: [false, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [false, false, true, false],
    mobility: 0,
    keratinized_tissue_width: 0,
  };

  // Crown molar
  chart['36'] = {
    ...createDefaultToothData(),
    tooth_type: 'crown',
    probing_depth_buccal: [5, 3, 6],
    probing_depth_lingual: [4, 3, 5],
    recession_buccal: [1, 0, 1],
    recession_lingual: [0, 0, 1],
    bleeding_buccal: [false, false, true],
    bleeding_lingual: [false, false, true],
    suppuration_buccal: [false, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [false, false, true, true],
    mobility: 1,
    furcation_buccal: [2],
    furcation_lingual: [1],
    keratinized_tissue_width: 2,
  };

  chart['17'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [5, 3, 4],
    probing_depth_lingual: [5, 3, 4],
    recession_buccal: [1, 0, 0],
    recession_lingual: [1, 0, 0],
    bleeding_buccal: [true, false, false],
    bleeding_lingual: [false, false, false],
    suppuration_buccal: [false, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [true, false, false, false],
    mobility: 0,
    furcation_buccal: [1],
    furcation_lingual: [0, 0],
    keratinized_tissue_width: 3,
  };

  chart['16'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [6, 3, 7],
    probing_depth_lingual: [5, 3, 6],
    recession_buccal: [2, 0, 2],
    recession_lingual: [1, 0, 1],
    bleeding_buccal: [true, false, true],
    bleeding_lingual: [true, false, true],
    suppuration_buccal: [false, false, true],
    suppuration_lingual: [false, false, false],
    plaque: [true, false, true, true],
    mobility: 1,
    furcation_buccal: [2],
    furcation_lingual: [1, null],
    keratinized_tissue_width: 2,
  };

  chart['27'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [10, 4, 6],
    probing_depth_lingual: [7, 3, 5],
    recession_buccal: [2, 1, 2],
    recession_lingual: [1, 0, 1],
    bleeding_buccal: [true, false, true],
    bleeding_lingual: [true, false, false],
    suppuration_buccal: [true, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [true, true, true, false],
    mobility: 2,
    furcation_buccal: [3],
    furcation_lingual: [2, 1],
    keratinized_tissue_width: 1,
  };

  chart['47'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [5, 3, 4],
    probing_depth_lingual: [4, 3, 4],
    recession_buccal: [1, 0, 0],
    recession_lingual: [0, 0, 0],
    bleeding_buccal: [true, false, false],
    bleeding_lingual: [false, false, false],
    suppuration_buccal: [false, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [true, false, false, false],
    mobility: 0,
    furcation_buccal: [1],
    furcation_lingual: [0],
    keratinized_tissue_width: 3,
  };

  chart['46'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [7, 4, 6],
    probing_depth_lingual: [6, 3, 5],
    recession_buccal: [2, 1, 1],
    recession_lingual: [1, 0, 1],
    bleeding_buccal: [true, true, true],
    bleeding_lingual: [true, false, true],
    suppuration_buccal: [false, false, true],
    suppuration_lingual: [false, false, false],
    plaque: [true, true, true, true],
    mobility: 2,
    furcation_buccal: [2],
    furcation_lingual: [2],
    keratinized_tissue_width: 2,
  };

  chart['37'] = {
    ...createDefaultToothData(),
    probing_depth_buccal: [4, 2, 3],
    probing_depth_lingual: [3, 2, 3],
    recession_buccal: [0, 0, 0],
    recession_lingual: [0, 0, 0],
    bleeding_buccal: [false, false, false],
    bleeding_lingual: [false, false, false],
    suppuration_buccal: [false, false, false],
    suppuration_lingual: [false, false, false],
    plaque: [false, false, false, false],
    mobility: 0,
    furcation_buccal: [0],
    furcation_lingual: [0],
    keratinized_tissue_width: 3,
  };

  return { chart, meta };
}

describe('PerioDSL 2.0 roundtrip idempotency & Compact Canonical invariants', () => {
  it('double-roundtrips full 32-tooth clinical fixture losslessly in both Flat and Compact modes', () => {
    const { chart, meta } = buildSection33Fixture();

    for (const compact of [false, true]) {
      const dsl1 = serializeChartToDsl(chart, { compact, meta });
      const res1 = applyPerioDsl(dsl1);
      expect(res1.applied, `compact=${compact}: ${res1.diagnostics.map((d) => d.message).join('; ')}`).toBe(true);
      expect(res1.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(res1.chartData).toEqual(chart);
      expect(res1.meta).toEqual(meta);

      const dsl2 = serializeChartToDsl(res1.chartData, { compact, meta: res1.meta });
      expect(dsl2).toBe(dsl1);
    }
  });

  it('keeps Compact Canonical full 32-tooth fixture within 1100 characters', () => {
    const { chart, meta } = buildSection33Fixture();
    const compact = serializeChartToDsl(chart, { compact: true, meta });
    expect(compact.length).toBeLessThanOrEqual(1100);
    // Missing teeth follow deterministic FDI_DISPLAY_ORDER: 18,28,48,38
    expect(compact).toContain('\n18,28,48,38 missing\n');
    // Zero-null gate forbids extracting default for bop/sup/pi/pd/furc when any eligible tooth has null
    const defaultLine = compact.split('\n').find((l) => l.startsWith('default '));
    expect(defaultLine).toBeDefined();
    expect(defaultLine).toContain('mob=0');
    // In this fixture ktw=4 is 13/28 (46.4% <= 50%), so strict >50% threshold does NOT extract it.
    expect(defaultLine).not.toContain('ktw=');
    expect(defaultLine).not.toContain('bop=');
    expect(defaultLine).not.toContain('sup=');
    expect(defaultLine).not.toContain('pi=');
    expect(defaultLine).not.toContain('pd=');
    expect(defaultLine).not.toContain('furc=');
  });

  it('orders teeth deterministically by FDI_DISPLAY_ORDER', () => {
    expect(compressTeethDisplayOrder([38, 18, 48, 28])).toBe('18,28,48,38');
    expect(compressTeethDisplayOrder([21, 22, 23, 11, 12, 13, 31, 32, 33, 41, 42, 43])).toBe(
      '13-11,21-23,43-41,31-33',
    );
  });

  it('enforces strict >50% threshold and zero-null gate on Compact default extraction', () => {
    // 50% exactly (2 of 4 teeth mob=0, 2 mob=1) => NOT extracted
    const exactHalf = createDefaultChartData();
    exactHalf['11'].mobility = 0;
    exactHalf['12'].mobility = 0;
    exactHalf['13'].mobility = 1;
    exactHalf['14'].mobility = 1;
    for (const fdi of FDI_DISPLAY_ORDER) {
      if (![11, 12, 13, 14].includes(fdi)) exactHalf[String(fdi)].tooth_type = 'missing';
    }
    const halfDsl = serializeChartToDsl(exactHalf, { compact: true });
    expect(halfDsl).not.toContain('default ');

    // 3 of 4 teeth mob=0 (75% > 50%), zero nulls => extracted!
    exactHalf['14'].mobility = 0;
    const overHalfDsl = serializeChartToDsl(exactHalf, { compact: true });
    expect(overHalfDsl).toContain('\ndefault mob=0\n');

    // Add 1 null tooth (50%+ non-null mode still >50%, but contains null!) => forbidden!
    exactHalf['15'].tooth_type = 'natural';
    exactHalf['15'].mobility = null;
    const withNullDsl = serializeChartToDsl(exactHalf, { compact: true });
    expect(withNullDsl).not.toContain('default ');
  });

  it('roundtrips serializeKtwSupToDsl in PerioDSL 2.0 format', () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 0,
      suppuration_buccal: [true, false, true],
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
    const res = applyPerioDsl(dsl);
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].keratinized_tissue_width).toBe(0);
    expect(res.chartData['16'].suppuration_buccal).toEqual([true, false, true]);
    expect(res.chartData['16'].suppuration_lingual).toEqual([false, false, false]);
    expect(res.chartData['12'].suppuration_buccal).toEqual([true, false, false]);
    expect(res.chartData['12'].suppuration_lingual).toBeNull();
    expect(res.chartData['26'].tooth_type).toBe('implant');
    expect(res.chartData['26'].keratinized_tissue_width).toBe(2);
    expect(res.chartData['18'].tooth_type).toBe('missing');
  });

  it('passes seeded fuzz roundtrip across 20 random mixed charts (Flat & Compact)', () => {
    let seed = 0x12345678;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];

    for (let trial = 0; trial < 20; trial += 1) {
      const chart = createDefaultChartData();
      for (const fdi of FDI_DISPLAY_ORDER) {
        const key = String(fdi);
        const r = rand();
        if (r < 0.12) {
          chart[key].tooth_type = 'missing';
          continue;
        }
        const toothType = r < 0.2 ? 'implant' : r < 0.28 ? 'crown' : 'natural';
        const tooth = createDefaultToothData();
        tooth.tooth_type = toothType;
        if (rand() < 0.85) {
          tooth.probing_depth_buccal = [
            rand() < 0.15 ? null : Math.floor(rand() * 20),
            rand() < 0.15 ? null : Math.floor(rand() * 20),
            rand() < 0.15 ? null : Math.floor(rand() * 20),
          ];
          tooth.probing_depth_lingual = [
            rand() < 0.15 ? null : Math.floor(rand() * 20),
            rand() < 0.15 ? null : Math.floor(rand() * 20),
            rand() < 0.15 ? null : Math.floor(rand() * 20),
          ];
        }
        if (rand() < 0.75) {
          tooth.recession_buccal = [
            rand() < 0.15 ? null : Math.floor(rand() * 39) - 19,
            rand() < 0.15 ? null : Math.floor(rand() * 39) - 19,
            rand() < 0.15 ? null : Math.floor(rand() * 39) - 19,
          ];
        }
        if (rand() < 0.6) {
          tooth.bleeding_buccal = [rand() < 0.3, rand() < 0.3, rand() < 0.3];
        }
        if (rand() < 0.5) {
          tooth.bleeding_lingual = [rand() < 0.3, rand() < 0.3, rand() < 0.3];
        }
        if (rand() < 0.4) {
          tooth.suppuration_buccal = [rand() < 0.2, rand() < 0.2, rand() < 0.2];
        }
        tooth.plaque = [
          pick([null, false, true]),
          pick([null, false, true]),
          pick([null, false, true]),
          pick([null, false, true]),
        ];
        if (rand() < 0.6) tooth.mobility = Math.floor(rand() * 4);
        if (rand() < 0.6) tooth.keratinized_tissue_width = Math.floor(rand() * 16);
        const isMol = [16, 17, 18, 26, 27, 28, 36, 37, 38, 46, 47, 48].includes(fdi);
        if (isMol && toothType !== 'implant' && rand() < 0.6) {
          tooth.furcation_buccal = [pick([null, 0, 1, 2, 3, 4])];
          const isUp = fdi < 30;
          tooth.furcation_lingual = isUp
            ? [pick([null, 0, 1, 2, 3, 4]), pick([null, 0, 1, 2, 3, 4])]
            : [pick([null, 0, 1, 2, 3, 4])];
          if (tooth.furcation_buccal.every((v) => v === null)) tooth.furcation_buccal = null;
          if (tooth.furcation_lingual.every((v) => v === null)) tooth.furcation_lingual = null;
        }
        chart[key] = tooth;
      }

      for (const compact of [false, true]) {
        const dsl1 = serializeChartToDsl(chart, { compact });
        const r1 = applyPerioDsl(dsl1);
        expect(r1.applied, `trial=${trial} compact=${compact} errors=${JSON.stringify(r1.diagnostics.filter((d) => d.severity === 'error'))}`).toBe(true);
        expect(r1.chartData).toEqual(chart);
        const dsl2 = serializeChartToDsl(r1.chartData, { compact });
        expect(dsl2).toBe(dsl1);
      }
    }
  });
});
