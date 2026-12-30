import { describe, expect, it, vi } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '@kqstone/perio-chart';
import {
  DSL_EXTENSION_API_VERSION,
  applyPerioDsl as applyDsl,
  isChartEmpty,
  parsePerioDsl as parseDsl,
  serializeChartToDsl,
  type DslExtension,
} from '@kqstone/perio-chart/dsl';
import { buildPerioLlmSystemPrompt, normalizeAsrText } from '../src/llm/promptBuilder';
import {
  computeDeterministicSeed,
  generateAndApplyEntry,
  guardDefaultCommands,
  guardPdDefault,
} from '../src/llm/applyVoiceEntry';
import { buildUserMessage, convertTextToPerioDsl } from '../src/llm/llmClient';
import { loadLlmConfig } from '../src/storage/localStore';

describe('mobile PerioDSL 2.0 core integration', () => {
  it('handles deterministic v2 clinical chart rules', () => {
    const dsl = [
      '18,12 missing',
      '11,13-16 pd.prox=6',
      '24,26,27 pd.prox=7',
      'default pd=3',
    ].join('\n');

    const res = applyDsl(dsl);
    expect(res.applied).toBe(true);
    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['12'].tooth_type).toBe('missing');
    expect(res.chartData['18'].probing_depth_buccal).toEqual([null, null, null]);

    for (const fdi of [11, 13, 14, 15, 16]) {
      const t = res.chartData[String(fdi)];
      expect(t.probing_depth_buccal).toEqual([6, 3, 6]);
      expect(t.probing_depth_lingual).toEqual([6, 3, 6]);
    }
    for (const fdi of [24, 26, 27]) {
      const t = res.chartData[String(fdi)];
      expect(t.probing_depth_buccal).toEqual([7, 3, 7]);
      expect(t.probing_depth_lingual).toEqual([7, 3, 7]);
    }
  });

  it('B fills mentioned teeth empty PD sites with deterministic defaultPdValue, unmentioned teeth stay empty', () => {
    const res = applyDsl(
      ['13-17 pd.prox=6', '16 bop.b=+', '46 mob=1 furc.b=2'].join('\n'),
      { autoFillMentionedSites: true, defaultPdValue: 2 },
    );
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(res.chartData['16'].bleeding_lingual).toBeNull();
    expect(res.chartData['46'].mobility).toBe(1);
    expect(res.chartData['46'].furcation_buccal).toEqual([2]);
    expect(res.chartData['16'].probing_depth_buccal[1]).toBe(2);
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
      '@ovr 13-16 pd.prox=6',
      '16 bop=+',
      'default pd=3',
    ].join('\n'), { baseChart: base });

    expect(res.applied).toBe(true);
    expect(res.chartData['18']).toEqual(base['18']);
    expect(res.chartData['36']).toEqual(base['36']);
    expect(res.chartData['16'].recession_buccal).toEqual([2, 1, 2]);
    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(res.chartData['16'].mobility).toBe(2);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([6, 2, 6]);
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

  it('dynamically injects active extension promptHints without static extension imports', () => {
    const prompt = buildPerioLlmSystemPrompt({
      activeExtensions: [
        { id: 'demo-ext', name: '演示扩展', promptHints: '示例扩展规则：使用 @ext.demo-ext.run' },
      ],
    });
    expect(prompt).toContain('【已启用扩展语法');
    expect(prompt).toContain('demo-ext');
    expect(prompt).toContain('@ext.demo-ext.run');

    const coreOnly = buildPerioLlmSystemPrompt();
    expect(coreOnly).not.toContain('【已启用扩展语法');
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
      inputText: '右上6邻面4毫米',
      config: {} as never,
      currentChart: base,
      autoFillUnmentionedTeeth: true,
      autoFillMentionedSites: true,
      convertFn: async () => '16 pd.prox=4\ndefault pd=3',
    });
    expect(incremental).toBe(true);
    expect(pdDefaultStripped).toBe(true);
    expect(result.chartData['36']).toEqual(base['36']);
    expect(result.chartData['16'].probing_depth_buccal).toEqual([6, 5, 6]);
    expect(result.chartData['16'].probing_depth_lingual).toEqual([4, null, 4]);
    expect(result.diagnostics.some((d) => d.code === 'KEEP_SKIPPED')).toBe(true);

    const ovr = await generateAndApplyEntry({
      inputText: '右上6邻面改成4毫米',
      config: {} as never,
      currentChart: base,
      autoFillUnmentionedTeeth: true,
      autoFillMentionedSites: true,
      convertFn: async () => '@ovr 16 pd.prox=4',
    });
    expect(ovr.result.chartData['16'].probing_depth_buccal).toEqual([4, 5, 4]);
  });

  it('mounts generic DslExtension via generateAndApplyEntry', async () => {
    const mockExt: DslExtension = {
      manifest: {
        schemaVersion: 1,
        id: 'mock-hint',
        version: '1.0.0',
        extApiVersion: DSL_EXTENSION_API_VERSION,
        coreVersionRange: '>=2.0.0 <3.0.0',
        name: { zh: '模拟模板', en: 'Mock Template' },
        description: { zh: '测试', en: 'test' },
        author: 'test',
        license: 'MIT',
        runtime: 'declarative-v1',
        capabilities: ['custom_statement'],
        riskLevel: 'low',
        clinicalDataImpact: 'derived',
        consentVersion: 1,
        riskSummary: { zh: '测试', en: 'test' },
        promptHints: { zh: '使用 @ext.mock-hint.fill' },
        files: {},
      },
      parseStatement: ({ verb }) => (verb === 'fill' ? { handled: true, payload: {} } : { handled: false }),
      expandStatement: () => ({ generatedDsl: '16 pd.b=444' }),
    };

    const convertFn = vi.fn(async () => '@ext.mock-hint.fill');
    const out = await generateAndApplyEntry({
      inputText: '填入示例',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      extensions: [mockExt],
      convertFn,
    });
    expect(out.result.applied).toBe(true);
    expect(out.result.chartData['16'].probing_depth_buccal).toEqual([4, 4, 4]);
    expect(out.result.extensionProvenance[0].extensionId).toBe('mock-hint');
    expect(computeDeterministicSeed('seed')).toBe(computeDeterministicSeed('seed'));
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

    const compactPrompt = buildPerioLlmSystemPrompt();
    expect(compactPrompt).toContain('Compact Canonical');
    expect(compactPrompt).toContain('preset normal');
    expect(compactPrompt).toContain('323');
    expect(compactPrompt).toContain('-2,-1,-2');
    expect(compactPrompt).toContain('@d2m');
    expect(compactPrompt).not.toContain('PD_HEALTH');

    const flatPrompt = buildPerioLlmSystemPrompt({ serializeFormat: 'flat' });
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

  it('rejects unrecognized extension expressions and legacy aliases with neutral guidance (Decision 2B)', async () => {
    const res = await generateAndApplyEntry({
      inputText: '16颊侧异常写法',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      convertFn: async () => '16 pd.b=ext_token',
    });
    expect(res.result.applied).toBe(false);
    expect(res.result.diagnostics.some((d) => d.code === 'INVALID_VALUE')).toBe(true);

    const legacy = applyDsl('16 rec=101/000 tm=1 fi.b=2 plq=+ kmw=3', { mode: 'lenient' });
    expect(legacy.applied).toBe(false);
    expect(legacy.diagnostics.filter((d) => d.code === 'LEGACY_ALIAS_REJECTED').length).toBe(5);
  });

  it('migrates legacy auto-fill config, drops legacy extension flags, and keeps normalizeAsrText working', () => {
    expect(normalizeAsrText('左上林面夹侧蛇侧军斑根分插牙周带探针深度')).toBe('左上邻面颊侧舌侧菌斑根分叉牙周袋探诊深度');
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    try {
      store.set('perio_mobile_llm_config_v1', JSON.stringify({ autoFillDefaultPd: false, enableRandom: true }));
      const config = loadLlmConfig();
      expect(config.autoFillUnmentionedTeeth).toBe(false);
      expect(config.autoFillMentionedSites).toBe(false);
      expect('enableRandom' in config).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves explicit 0 and negative GM down to -19 and blocks implant FURC', () => {
    const res = applyDsl('16 pd.b=0 gm.b=-13\n11 gm=0');
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([0, 0, 0]);
    expect(res.chartData['16'].recession_buccal).toEqual([-13, -13, -13]);
    expect(res.chartData['11'].recession_buccal).toEqual([0, 0, 0]);

    const imp = applyDsl('16 implant\n16 furc.b=2');
    expect(imp.applied).toBe(false);
    expect(imp.diagnostics.some((d) => d.code === 'IMPLANT_FURC_BLOCKED')).toBe(true);
  });
});
