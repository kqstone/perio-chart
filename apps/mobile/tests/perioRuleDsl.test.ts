import { describe, expect, it, vi } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '@kqstone/perio-chart';
import {
  applyPerioDsl as applyCoreDsl,
  isChartEmpty,
  parsePerioDsl as parseCoreDsl,
  serializeChartToDsl,
  type ApplyDslOptions,
  type ParseDslOptions,
} from '@kqstone/perio-chart/dsl';
import { createRandomDslExtension } from '@kqstone/perio-chart/dsl-random';
import { buildPerioLlmSystemPrompt, normalizeAsrText } from '../src/llm/promptBuilder';
import { generateAndApplyEntry, guardDefaultCommands, guardPdDefault } from '../src/llm/applyVoiceEntry';
import { buildUserMessage, convertTextToPerioDsl } from '../src/llm/llmClient';
import { loadLlmConfig } from '../src/storage/localStore';

const randomExt = createRandomDslExtension();
const applyDsl = (dsl: string, opts: ApplyDslOptions = {}) =>
  applyCoreDsl(dsl, { ...opts, extensions: opts.extensions ?? [randomExt] });
const parseDsl = (dsl: string, opts: ParseDslOptions = {}) =>
  parseCoreDsl(dsl, { ...opts, extensions: opts.extensions ?? [randomExt] });

describe('mobile PerioDSL 2.0 integration', () => {
  it('handles the user example in v2 syntax with random extension', () => {
    const dsl = [
      '18,12 missing',
      '11,13-16 pd.prox=5-8',
      '24,26,27 pd.prox=5-9',
      'default pd=2-4',
    ].join('\n');

    const res = applyDsl(dsl, { seed: 42 });
    expect(res.applied).toBe(true);
    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['12'].tooth_type).toBe('missing');
    expect(res.chartData['18'].probing_depth_buccal).toEqual([null, null, null]);

    for (const fdi of [11, 13, 14, 15, 16]) {
      const t = res.chartData[String(fdi)];
      for (const v of [t.probing_depth_buccal[0], t.probing_depth_buccal[2], t.probing_depth_lingual[0], t.probing_depth_lingual[2]]) {
        expect(v).toBeGreaterThanOrEqual(5);
        expect(v).toBeLessThanOrEqual(8);
      }
      expect(t.probing_depth_buccal[1]).toBeGreaterThanOrEqual(2);
      expect(t.probing_depth_buccal[1]).toBeLessThanOrEqual(4);
    }

    for (const fdi of [24, 26, 27]) {
      const t = res.chartData[String(fdi)];
      for (const v of [t.probing_depth_buccal[0], t.probing_depth_buccal[2], t.probing_depth_lingual[0], t.probing_depth_lingual[2]]) {
        expect(v).toBeGreaterThanOrEqual(5);
        expect(v).toBeLessThanOrEqual(9);
      }
    }
  });

  it('B fills mentioned teeth empty PD sites, unmentioned teeth stay empty', () => {
    const res = applyDsl(
      ['13-17 pd.prox=5-8', '16 bop.b=+', '46 mob=1 furc.b=2'].join('\n'),
      { seed: 7, autoFillMentionedSites: true },
    );
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(res.chartData['16'].bleeding_lingual).toBeNull();
    expect(res.chartData['46'].mobility).toBe(1);
    expect(res.chartData['46'].furcation_buccal).toEqual([2]);
    expect(res.chartData['16'].probing_depth_buccal[1]).toBeGreaterThanOrEqual(1);
    expect(res.chartData['16'].probing_depth_buccal[1]).toBeLessThanOrEqual(3);
    expect(res.chartData['36'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('respects @scope teeth and fields without touching out-of-scope data', () => {
    const base = createDefaultChartData();
    base['18'].probing_depth_buccal = [6, 5, 6];
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [2, 2, 2],
      recession_buccal: [2, 1, 2],
      bleeding_buccal: [true, true, true],
      mobility: 2,
    };
    base['36'].probing_depth_buccal = [7, 4, 7];

    const res = applyDsl([
      '@scope teeth=11-17 fields=pd',
      '@ovr 13-16 pd.prox=5-8',
      '16 bop=+',
      'default pd=2-4',
    ].join('\n'), { baseChart: base, seed: 11 });

    expect(res.applied).toBe(true);
    expect(res.chartData['18']).toEqual(base['18']);
    expect(res.chartData['36']).toEqual(base['36']);
    expect(res.chartData['16'].recession_buccal).toEqual([2, 1, 2]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(res.chartData['16'].mobility).toBe(2);
    expect(res.chartData['16'].probing_depth_buccal[0]).toBeGreaterThanOrEqual(5);
    expect(res.chartData['16'].probing_depth_buccal[0]).toBeLessThanOrEqual(8);
    expect(res.diagnostics.some((d) => d.code === 'OUT_OF_SCOPE')).toBe(true);
  });

  it('rejects cross-quadrant ranges and embeds UI scope constraints in system prompt', () => {
    const parsed = parseDsl('17-22 pd=5');
    expect(parsed.diagnostics.some((d) => d.code === 'CROSS_QUADRANT_RANGE')).toBe(true);

    const prompt = buildPerioLlmSystemPrompt({
      uiScopeTeeth: [11, 12, 13, 14, 15, 16, 17],
      uiScopeFields: ['PD'],
    });
    expect(prompt).toContain('@scope teeth=11,12,13,14,15,16,17');
    expect(prompt).toContain('@scope fields=pd');
  });

  it('detects empty vs non-empty charts for first-fill vs incremental entry', () => {
    expect(isChartEmpty(createDefaultChartData())).toBe(true);
    const chart = createDefaultChartData();
    chart['16'].probing_depth_buccal = [3, 2, 3];
    expect(isChartEmpty(chart)).toBe(false);
    const missingOnly = createDefaultChartData();
    missingOnly['18'].tooth_type = 'missing';
    expect(isChartEmpty(missingOnly)).toBe(false);
  });

  it('incremental entry defaults to @keep unless @ovr is specified, and guards default/preset lines', async () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [6, 5, 6],
      recession_buccal: [2, 1, 2],
      bleeding_buccal: [true, false, true],
      mobility: 2,
    };
    base['36'].probing_depth_buccal = [7, 4, 7];

    const { result, incremental, pdDefaultStripped } = await generateAndApplyEntry({
      inputText: '右上6邻面3到4毫米',
      config: {} as never,
      currentChart: base,
      autoFillUnmentionedTeeth: true,
      autoFillMentionedSites: true,
      enableRandom: true,
      convertFn: async () => '16 pd.prox=3-4\ndefault pd=2-4',
    });
    expect(incremental).toBe(true);
    expect(pdDefaultStripped).toBe(true);
    expect(result.chartData['36']).toEqual(base['36']);
    expect(result.chartData['16'].probing_depth_buccal).toEqual([6, 5, 6]);
    expect(result.chartData['16'].probing_depth_lingual[0]).toBeGreaterThanOrEqual(3);
    expect(result.chartData['16'].probing_depth_lingual[0]).toBeLessThanOrEqual(4);
    expect(result.diagnostics.some((d) => d.code === 'KEEP_SKIPPED')).toBe(true);

    const ovr = await generateAndApplyEntry({
      inputText: '右上6邻面改成3到4毫米',
      config: {} as never,
      currentChart: base,
      autoFillUnmentionedTeeth: true,
      autoFillMentionedSites: true,
      enableRandom: true,
      convertFn: async () => '@ovr 16 pd.prox=3-4',
    });
    expect(ovr.result.chartData['16'].probing_depth_buccal[0]).toBeGreaterThanOrEqual(3);
    expect(ovr.result.chartData['16'].probing_depth_buccal[0]).toBeLessThanOrEqual(4);
    expect(ovr.result.chartData['16'].probing_depth_buccal[1]).toBe(5);
  });

  it('guards default and preset normal commands in incremental mode', () => {
    const dsl = '16 pd.b=4\ndefault gm=0 bop=- ktw=3';
    expect(guardPdDefault(dsl, '16颊侧4毫米，余牙默认', true)).toEqual({ dslText: dsl, stripped: false });
    expect(guardDefaultCommands(dsl, '16颊侧4毫米', true)).toEqual({ dslText: '16 pd.b=4', stripped: true });
    expect(guardDefaultCommands(dsl, '16颊侧4毫米', false).stripped).toBe(false);

    const normalDsl = '16 pd.b=4\npreset normal\npreset normal 11-17 pd=323';
    expect(guardDefaultCommands(normalDsl, '16颊侧4毫米', true)).toEqual({ dslText: '16 pd.b=4', stripped: true });
    expect(guardDefaultCommands(normalDsl, '16颊侧4毫米，其余正常', true)).toEqual({ dslText: normalDsl, stripped: false });
    expect(guardDefaultCommands(normalDsl, '16颊侧4毫米，其他牙健康', true)).toEqual({ dslText: normalDsl, stripped: false });
  });

  it('uses Compact Canonical by default and supports Flat switch in promptBuilder and llmClient', async () => {
    const chart = createDefaultChartData();
    chart['18'].tooth_type = 'missing';
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [5, 3, 6],
      probing_depth_lingual: [4, 3, 5],
      mobility: 1,
    };

    const compactPrompt = buildPerioLlmSystemPrompt({ enableRandom: false });
    expect(compactPrompt).toContain('Compact Canonical');
    expect(compactPrompt).toContain('preset normal');
    expect(compactPrompt).toContain('323');
    expect(compactPrompt).toContain('-2,-1,-2');
    expect(compactPrompt).toContain('@d2m');
    expect(compactPrompt).not.toContain('PD_HEALTH');

    const flatPrompt = buildPerioLlmSystemPrompt({ enableRandom: false, serializeFormat: 'flat' });
    expect(flatPrompt).toContain('Flat Canonical');

    const userMsg = buildUserMessage({
      userText: '更新16',
      chartDslSnapshot: serializeChartToDsl(chart, { compact: true }),
    });
    expect(userMsg).toContain('【当前表 PerioDSL 2.0 状态】');
    expect(userMsg).toContain('@perio 2');

    const fetchSpy = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '16 mob=2' } }] }),
    }));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      await convertTextToPerioDsl({
        inputText: '16二度松动',
        config: {
          presetId: 'deepseek',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'mock-key',
          model: 'mock-model',
          autoFillUnmentionedTeeth: false,
          autoFillMentionedSites: true,
          enableRandom: false,
        },
        currentChart: chart,
      });
      const body = JSON.parse(String((fetchSpy.mock.calls[0] as unknown[])[1] ? ((fetchSpy.mock.calls[0] as unknown[])[1] as { body: string }).body : '{}'));
      expect(body.messages[1].content).toContain('@perio 2');
      expect(body.messages[1].content).toContain('18 missing');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects clinical random ranges and legacy aliases (Decision 2B)', async () => {
    const res = await generateAndApplyEntry({
      inputText: '16颊侧5到8',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      enableRandom: false,
      convertFn: async () => '16 pd.b=5-8',
    });
    expect(res.result.applied).toBe(false);
    expect(res.result.diagnostics.some((d) => d.code === 'RANDOM_DISABLED_IN_CLINICAL')).toBe(true);

    const legacy = applyDsl('16 rec=101/000 tm=1 fi.b=2 plq=+ kmw=3', { mode: 'lenient' });
    expect(legacy.applied).toBe(false);
    expect(legacy.diagnostics.filter((d) => d.code === 'LEGACY_ALIAS_REJECTED').length).toBe(5);
  });

  it('migrates legacy auto-fill config and keeps normalizeAsrText working', () => {
    expect(normalizeAsrText('左上林面夹侧蛇侧军斑根分插牙周带探针深度')).toBe('左上邻面颊侧舌侧菌斑根分叉牙周袋探诊深度');
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    try {
      store.set('perio_mobile_llm_config_v1', JSON.stringify({ autoFillDefaultPd: false }));
      const config = loadLlmConfig();
      expect(config.autoFillUnmentionedTeeth).toBe(false);
      expect(config.autoFillMentionedSites).toBe(false);
      expect(config.enableRandom).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves explicit 0 and negative GM down to -19 and blocks implant FURC', () => {
    const res = applyDsl('16 pd.b=0 gm.b=-13\n11 gm=0', { seed: 3 });
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([0, 0, 0]);
    expect(res.chartData['16'].recession_buccal).toEqual([-13, -13, -13]);
    expect(res.chartData['11'].recession_buccal).toEqual([0, 0, 0]);

    const imp = applyDsl('16 implant\n16 furc.b=2');
    expect(imp.applied).toBe(false);
    expect(imp.diagnostics.some((d) => d.code === 'IMPLANT_FURC_BLOCKED')).toBe(true);
  });
});
