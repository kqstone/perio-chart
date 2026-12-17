import { describe, expect, it } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '../src/types';
import { applyPerioRuleDsl, buildPerioLlmSystemPrompt, parsePerioRuleDsl } from '../example/mobile/src/llm/perioRuleDsl';

describe('perioRuleDsl', () => {
  it('handles the user example: UR 1,3-6 prox 5-8, UL 4/6/7 prox 5-9, remaining 2-4, UR 8,2 missing', () => {
    const dsl = [
      'MISSING: 18, 12',
      'PD: 11, 13-16 PROX = 5-8',
      'PD: 24, 26, 27 PROX = 5-9',
      'PD_DEFAULT: 2-4',
    ].join('\n');

    const res = applyPerioRuleDsl(dsl, { seed: 42 });

    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['12'].tooth_type).toBe('missing');
    expect(res.chartData['18'].probing_depth_buccal).toEqual([0, 0, 0]);
    expect(res.chartData['12'].probing_depth_lingual).toEqual([0, 0, 0]);

    // 11, 13, 14, 15, 16 proximal sites in [5, 8], mid sites in [2, 4]
    for (const fdi of [11, 13, 14, 15, 16]) {
      const t = res.chartData[String(fdi)];
      expect(t.probing_depth_buccal[0]).toBeGreaterThanOrEqual(5);
      expect(t.probing_depth_buccal[0]).toBeLessThanOrEqual(8);
      expect(t.probing_depth_buccal[2]).toBeGreaterThanOrEqual(5);
      expect(t.probing_depth_buccal[2]).toBeLessThanOrEqual(8);
      expect(t.probing_depth_lingual[0]).toBeGreaterThanOrEqual(5);
      expect(t.probing_depth_lingual[0]).toBeLessThanOrEqual(8);
      expect(t.probing_depth_lingual[2]).toBeGreaterThanOrEqual(5);
      expect(t.probing_depth_lingual[2]).toBeLessThanOrEqual(8);

      expect(t.probing_depth_buccal[1]).toBeGreaterThanOrEqual(2);
      expect(t.probing_depth_buccal[1]).toBeLessThanOrEqual(4);
      expect(t.probing_depth_lingual[1]).toBeGreaterThanOrEqual(2);
      expect(t.probing_depth_lingual[1]).toBeLessThanOrEqual(4);
    }

    // 24, 26, 27 proximal sites in [5, 9], mid sites in [2, 4]
    for (const fdi of [24, 26, 27]) {
      const t = res.chartData[String(fdi)];
      for (const val of [
        t.probing_depth_buccal[0],
        t.probing_depth_buccal[2],
        t.probing_depth_lingual[0],
        t.probing_depth_lingual[2],
      ]) {
        expect(val).toBeGreaterThanOrEqual(5);
        expect(val).toBeLessThanOrEqual(9);
      }
      expect(t.probing_depth_buccal[1]).toBeGreaterThanOrEqual(2);
      expect(t.probing_depth_buccal[1]).toBeLessThanOrEqual(4);
    }

    // Other remaining teeth (e.g., 17, 21, 36, 46) in [2, 4]
    for (const fdi of [17, 21, 36, 46]) {
      const t = res.chartData[String(fdi)];
      for (const v of [...t.probing_depth_buccal, ...t.probing_depth_lingual]) {
        expect(v).toBeGreaterThanOrEqual(2);
        expect(v).toBeLessThanOrEqual(4);
      }
    }
  });

  it('auto-fills 1-3mm locally when PD_DEFAULT is omitted', () => {
    const dsl = [
      'PD: 13-17 PROX = 5-8',
      'BOP: 16 B',
      'TM: 46 = 1',
      'FI: 46 B = 2',
    ].join('\n');

    const res = applyPerioRuleDsl(dsl, { seed: 7 });

    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(res.chartData['16'].bleeding_lingual).toEqual([false, false, false]);
    expect(res.chartData['46'].mobility).toBe(1);
    expect(res.chartData['46'].furcation_buccal).toEqual([2]);

    for (const v of [...res.chartData['36'].probing_depth_buccal, ...res.chartData['36'].probing_depth_lingual]) {
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(3);
    }
  });

  it('respects SCOPE_TEETH and SCOPE_FIELDS without touching out-of-scope teeth or indices', () => {
    const base = createDefaultChartData();
    base['18'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [6, 5, 6],
      bleeding_buccal: [true, false, true],
    };
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [2, 2, 2],
      recession_buccal: [2, 1, 2],
      bleeding_buccal: [true, true, true],
      mobility: 2,
    };
    base['36'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [7, 4, 7],
      mobility: 1,
    };

    const dsl = [
      'SCOPE_TEETH: 11-17',
      'SCOPE_FIELDS: PD',
      'PD: 13-16 PROX = 5-8',
      'BOP: 16 ALL', // should be ignored because SCOPE_FIELDS is PD
      'PD_DEFAULT: 2-4',
    ].join('\n');

    const res = applyPerioRuleDsl(dsl, { baseChart: base, seed: 11 });

    // Out-of-scope teeth remain completely untouched
    expect(res.chartData['18']).toEqual(base['18']);
    expect(res.chartData['36']).toEqual(base['36']);

    // Out-of-scope fields on in-scope tooth 16 remain untouched
    expect(res.chartData['16'].recession_buccal).toEqual([2, 1, 2]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(res.chartData['16'].mobility).toBe(2);

    // In-scope PD on 16 was updated
    expect(res.chartData['16'].probing_depth_buccal[0]).toBeGreaterThanOrEqual(5);
    expect(res.chartData['16'].probing_depth_buccal[0]).toBeLessThanOrEqual(8);
    expect(res.chartData['16'].probing_depth_buccal[1]).toBeGreaterThanOrEqual(2);
    expect(res.chartData['16'].probing_depth_buccal[1]).toBeLessThanOrEqual(4);

    // Warning emitted for out-of-scope BOP instruction
    expect(res.warnings.some((w) => w.includes('BOP'))).toBe(true);
  });

  it('rejects cross-quadrant tooth ranges safely and includes scope constraints in system prompt', () => {
    const parsed = parsePerioRuleDsl('PD: 17-22 ALL = 5');
    expect(parsed.pdRules).toEqual([]);
    expect(parsed.warnings.some((w) => w.includes('跨象限'))).toBe(true);

    const prompt = buildPerioLlmSystemPrompt({
      uiScopeTeeth: [11, 12, 13, 14, 15, 16, 17],
      uiScopeFields: ['PD'],
    });
    expect(prompt).toContain('11,12,13,14,15,16,17');
    expect(prompt).toContain('PD');
  });
});

