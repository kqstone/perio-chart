import { describe, expect, it } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '../src/types';
import { applyPerioRuleDsl, buildPerioLlmSystemPrompt, isChartEmpty, normalizeAsrText, parsePerioRuleDsl } from '../example/mobile/src/llm/perioRuleDsl';
import { generateAndApplyEntry, guardPdDefault } from '../example/mobile/src/llm/applyVoiceEntry';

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

  it('detects empty vs non-empty charts for first-fill vs incremental entry', () => {
    expect(isChartEmpty(createDefaultChartData())).toBe(true);
    const chart = createDefaultChartData();
    chart['16'] = { ...createDefaultToothData(), probing_depth_buccal: [3, 2, 3] };
    expect(isChartEmpty(chart)).toBe(false);
    const missingOnly = createDefaultChartData();
    missingOnly['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
    expect(isChartEmpty(missingOnly)).toBe(false);
  });

  it('incremental entry on a non-empty chart only changes mentioned teeth/indices', async () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [6, 5, 6],
      recession_buccal: [2, 1, 2],
      bleeding_buccal: [true, false, true],
      mobility: 2,
    };
    base['36'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [7, 4, 7],
      probing_depth_lingual: [7, 4, 7],
      mobility: 1,
    };

    const { result, incremental, pdDefaultStripped } = await generateAndApplyEntry({
      inputText: '右上6邻面改成3到4毫米',
      config: {} as never,
      currentChart: base,
      autoFillDefaultPd: true,
      convertFn: async () => ['PD: 16 PROX = 3-4', 'PD_DEFAULT: 2-4'].join('\n'),
    });

    expect(incremental).toBe(true);
    // PD_DEFAULT was not explicitly dictated, so it must not overwrite others.
    expect(pdDefaultStripped).toBe(true);
    expect(result.chartData['36']).toEqual(base['36']);
    // Mentioned sites updated, unmentioned indices on the same tooth kept.
    expect(result.chartData['16'].probing_depth_buccal[0]).toBeGreaterThanOrEqual(3);
    expect(result.chartData['16'].probing_depth_buccal[0]).toBeLessThanOrEqual(4);
    expect(result.chartData['16'].probing_depth_buccal[1]).toBe(5);
    expect(result.chartData['16'].recession_buccal).toEqual([2, 1, 2]);
    expect(result.chartData['16'].bleeding_buccal).toEqual([true, false, true]);
    expect(result.chartData['16'].mobility).toBe(2);
    // No auto-fill on untouched teeth.
    expect(result.chartData['11'].probing_depth_buccal).toEqual([0, 0, 0]);
  });

  it('keeps PD_DEFAULT in incremental entry only when remaining teeth are dictated', () => {
    const dsl = 'PD: 16 PROX = 5-8\nPD_DEFAULT: 2-4';
    expect(guardPdDefault(dsl, '右上6邻面5到8，余牙2到4', true)).toEqual({ dslText: dsl, stripped: false });
    expect(guardPdDefault(dsl, '右上6邻面5到8', true).stripped).toBe(true);
    expect(guardPdDefault(dsl, '右上6邻面5到8', false).stripped).toBe(false);
  });

  it('first fill on an empty chart still auto-fills unmentioned sites', async () => {
    const { result, incremental } = await generateAndApplyEntry({
      inputText: '右上6邻面5到8毫米',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillDefaultPd: true,
      convertFn: async () => 'PD: 16 PROX = 5-8',
    });
    expect(incremental).toBe(false);
    for (const v of result.chartData['36'].probing_depth_buccal) {
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(3);
    }
  });
  it('normalizeAsrText fixes homophones and stutter, prompt carries correction guidance', () => {
    expect(normalizeAsrText('左上林面夹侧蛇侧军斑根分插牙周带探针深度')).toBe('左上邻面颊侧舌侧菌斑根分叉牙周袋探诊深度');
    expect(normalizeAsrText('深深深度度五到八')).toBe('深度五到八');
    expect(normalizeAsrText('右上1到7邻面5到8')).toBe('右上1到7邻面5到8');
    expect(buildPerioLlmSystemPrompt()).toContain('语音识别纠错');
  });
});
