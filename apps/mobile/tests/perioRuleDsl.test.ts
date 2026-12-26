import { describe, expect, it, vi } from 'vitest';
import { createDefaultChartData, createDefaultToothData } from '@kqstone/perio-chart';
import {
  applyPerioRuleDsl as applyCoreDsl,
  isChartEmpty,
  parsePerioRuleDsl as parseCoreDsl,
  type ApplyDslOptions,
  type ParseDslOptions,
} from '@kqstone/perio-chart/dsl';
import { createRandomDslExtension } from '@kqstone/perio-chart/dsl-random';
import { buildPerioLlmSystemPrompt, normalizeAsrText } from '../src/llm/promptBuilder';
import { generateAndApplyEntry, guardDefaultCommands, guardPdDefault } from '../src/llm/applyVoiceEntry';
import { loadLlmConfig } from '../src/storage/localStore';

const randomExt = createRandomDslExtension();
const applyPerioRuleDsl = (dsl: string, opts: ApplyDslOptions = {}) =>
  applyCoreDsl(dsl, { ...opts, extensions: opts.extensions ?? [randomExt] });
const parsePerioRuleDsl = (dsl: string, opts: ParseDslOptions = {}) =>
  parseCoreDsl(dsl, { ...opts, extensions: opts.extensions ?? [randomExt] });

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
    expect(res.chartData['18'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['12'].probing_depth_lingual).toEqual([null, null, null]);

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

  it('B fills mentioned teeth empty PD sites 1-3mm, unmentioned teeth stay empty', () => {
    const dsl = [
      'PD: 13-17 PROX = 5-8',
      'BOP: 16 B',
      'TM: 46 = 1',
      'FI: 46 B = 2',
    ].join('\n');

    const res = applyPerioRuleDsl(dsl, { seed: 7 });

    expect(res.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    expect(res.chartData['16'].bleeding_lingual).toBeNull();
    expect(res.chartData['46'].mobility).toBe(1);
    expect(res.chartData['46'].furcation_buccal).toEqual([2]);

    // 16 was mentioned for PD: mid sites filled 1-3 by B.
    expect(res.chartData['16'].probing_depth_buccal[1]).toBeGreaterThanOrEqual(1);
    expect(res.chartData['16'].probing_depth_buccal[1]).toBeLessThanOrEqual(3);
    expect(res.chartData['16'].probing_depth_lingual[1]).toBeGreaterThanOrEqual(1);
    // 36 was not mentioned and A defaults off: stays empty.
    expect(res.chartData['36'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['36'].probing_depth_lingual).toEqual([null, null, null]);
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

  it('incremental entry defaults to @KEEP (only fills blanks) unless @OVR is specified', async () => {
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
      inputText: '右上6邻面3到4毫米',
      config: {} as never,
      currentChart: base,
      autoFillUnmentionedTeeth: true,
      autoFillMentionedSites: true,
      enableRandom: true,
      convertFn: async () => ['PD: 16 PROX = 3-4', 'PD_DEFAULT: 2-4'].join('\n'),
    });

    expect(incremental).toBe(true);
    // PD_DEFAULT was not explicitly dictated, so it must not overwrite others.
    expect(pdDefaultStripped).toBe(true);
    expect(result.chartData['36']).toEqual(base['36']);
    // Existing buccal proximal sites kept under default @KEEP; empty lingual proximal filled!
    expect(result.chartData['16'].probing_depth_buccal).toEqual([6, 5, 6]);
    expect(result.chartData['16'].probing_depth_lingual[0]).toBeGreaterThanOrEqual(3);
    expect(result.chartData['16'].probing_depth_lingual[0]).toBeLessThanOrEqual(4);
    expect(result.chartData['16'].probing_depth_lingual[2]).toBeGreaterThanOrEqual(3);
    expect(result.chartData['16'].probing_depth_lingual[2]).toBeLessThanOrEqual(4);
    // B still applies incrementally: empty lingual mid site filled 1-3.
    expect(result.chartData['16'].probing_depth_lingual[1]).toBeGreaterThanOrEqual(1);
    expect(result.chartData['16'].probing_depth_lingual[1]).toBeLessThanOrEqual(3);
    expect(result.chartData['16'].recession_buccal).toEqual([2, 1, 2]);
    expect(result.chartData['16'].bleeding_buccal).toEqual([true, false, true]);
    expect(result.chartData['16'].mobility).toBe(2);
    // A is forced off incrementally even though it was requested on.
    expect(result.chartData['11'].probing_depth_buccal).toEqual([null, null, null]);
    expect(result.diagnostics?.some((d) => d.code === 'KEEP_SKIPPED')).toBe(true);

    // With explicit @OVR, existing values are overwritten.
    const ovr = await generateAndApplyEntry({
      inputText: '右上6邻面改成3到4毫米',
      config: {} as never,
      currentChart: base,
      autoFillUnmentionedTeeth: true,
      autoFillMentionedSites: true,
      enableRandom: true,
      convertFn: async () => '@OVR PD: 16 PROX = 3-4',
    });
    expect(ovr.result.chartData['16'].probing_depth_buccal[0]).toBeGreaterThanOrEqual(3);
    expect(ovr.result.chartData['16'].probing_depth_buccal[0]).toBeLessThanOrEqual(4);
    expect(ovr.result.chartData['16'].probing_depth_buccal[1]).toBe(5);
  });

  it('keeps PD_DEFAULT in incremental entry only when remaining teeth are dictated', () => {
    const dsl = 'PD: 16 PROX = 5-8\nPD_DEFAULT: 2-4';
    expect(guardPdDefault(dsl, '右上6邻面5到8，余牙2到4', true)).toEqual({ dslText: dsl, stripped: false });
    expect(guardPdDefault(dsl, '右上6邻面5到8', true).stripped).toBe(true);
    expect(guardPdDefault(dsl, '右上6邻面5到8', false).stripped).toBe(false);
  });

  it('first fill: B fills mentioned tooth empty sites, A off leaves other teeth empty', async () => {
    const { result, incremental } = await generateAndApplyEntry({
      inputText: '右上6邻面5到8毫米',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      enableRandom: true,
      convertFn: async () => 'PD: 16 PROX = 5-8',
    });
    expect(incremental).toBe(false);
    expect(result.chartData['16'].probing_depth_buccal[1]).toBeGreaterThanOrEqual(1);
    expect(result.chartData['16'].probing_depth_buccal[1]).toBeLessThanOrEqual(3);
    expect(result.chartData['36'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('B is per-tooth: indices recorded on other teeth do not leak', () => {
    const res = applyPerioRuleDsl('PD: 16 PROX = 5\nBOP: 17 B', { seed: 3 });
    // 17 only recorded BOP: its PD sites stay empty.
    expect(res.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['17'].bleeding_buccal).toEqual([true, true, true]);
    // 16 recorded PD: mid sites filled.
    expect(res.chartData['16'].probing_depth_buccal[1]).toBeGreaterThanOrEqual(1);
    expect(res.chartData['16'].probing_depth_buccal[1]).toBeLessThanOrEqual(3);
  });

  it('A fills unmentioned empty teeth for involved indices only', () => {
    const res = applyPerioRuleDsl('PD: 16 PROX = 5\nTM: 46 = 1', {
      seed: 5,
      autoFillUnmentionedTeeth: true,
    });
    for (const v of [...res.chartData['36'].probing_depth_buccal, ...res.chartData['36'].probing_depth_lingual]) {
      expect(v).toBeGreaterThanOrEqual(1);
      expect(v).toBeLessThanOrEqual(3);
    }
    // TM default is blank, not 0 (no fake auto-fill count).
    expect(res.chartData['36'].mobility).toBeNull();
    expect(res.chartData['36'].furcation_buccal).toBeNull();

    const tmOnly = applyPerioRuleDsl('TM: 46 = 1', { seed: 5, autoFillUnmentionedTeeth: true });
    expect(tmOnly.chartData['36'].mobility).toBeNull();
    expect(tmOnly.summaryLines.some((line) => line.includes('未提及牙'))).toBe(false);
    expect(tmOnly.chartData['36'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('A skips non-empty and missing teeth; B never overwrites existing sites', () => {
    const base = createDefaultChartData();
    base['36'] = { ...createDefaultToothData(), probing_depth_buccal: [4, 0, 4] };
    base['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
    base['16'] = { ...createDefaultToothData(), probing_depth_buccal: [0, 6, 0] };
    const res = applyPerioRuleDsl('PD: 16 PROX = 5', {
      baseChart: base,
      seed: 9,
      resetScopedFields: false,
      autoFillUnmentionedTeeth: true,
    });
    expect(res.chartData['36'].probing_depth_buccal).toEqual([4, 0, 4]);
    expect(res.chartData['18'].tooth_type).toBe('missing');
    expect(res.chartData['18'].probing_depth_buccal).toEqual([null, null, null]);
    // Existing mid value kept, empty lingual mid filled by B.
    expect(res.chartData['16'].probing_depth_buccal[1]).toBe(6);
    expect(res.chartData['16'].probing_depth_lingual[1]).toBeGreaterThanOrEqual(1);
  });

  it('FI default is blank: B/A leave unmentioned entrances empty, explicit 0 kept', () => {
    const res = applyPerioRuleDsl('FI: 46 B = 2', { seed: 2, autoFillUnmentionedTeeth: true });
    expect(res.chartData['46'].furcation_buccal).toEqual([2]);
    expect(res.chartData['46'].furcation_lingual).toBeNull();
    expect(res.chartData['36'].furcation_buccal).toBeNull();
    expect(res.chartData['36'].furcation_lingual).toBeNull();
    expect(res.chartData['16'].furcation_lingual).toBeNull();
    expect(res.chartData['11'].furcation_buccal).toBeNull();
    // No fake auto-fill count when FI leaves unmentioned entrances blank.
    expect(res.summaryLines.some((line) => line.includes('未提及牙'))).toBe(false);

    const ml = applyPerioRuleDsl('FI: 16 ML = 2', { seed: 2 });
    expect(ml.chartData['16'].furcation_lingual).toEqual([2, null]);
    expect(ml.chartData['16'].furcation_buccal).toBeNull();

    const explicitZero = applyPerioRuleDsl('TM: 46 = 0\nFI: 46 B = 0', { seed: 2 });
    expect(explicitZero.chartData['46'].mobility).toBe(0);
    expect(explicitZero.chartData['46'].furcation_buccal).toEqual([0]);
  });

  it('migrates the legacy single auto-fill switch to A off, B follows old value', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    try {
      store.set('perio_mobile_llm_config_v1', JSON.stringify({ autoFillDefaultPd: false }));
      let config = loadLlmConfig();
      expect(config.autoFillUnmentionedTeeth).toBe(false);
      expect(config.autoFillMentionedSites).toBe(false);
      store.set('perio_mobile_llm_config_v1', JSON.stringify({ autoFillDefaultPd: true }));
      config = loadLlmConfig();
      expect(config.autoFillUnmentionedTeeth).toBe(false);
      expect(config.autoFillMentionedSites).toBe(true);
      store.clear();
      config = loadLlmConfig();
      expect(config.autoFillUnmentionedTeeth).toBe(false);
      expect(config.autoFillMentionedSites).toBe(true);
      expect(config.enableRandom).toBe(false);
      store.set('perio_mobile_llm_config_v1', JSON.stringify({ enableRandom: true }));
      config = loadLlmConfig();
      expect(config.enableRandom).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('normalizeAsrText fixes homophones and stutter, prompt carries correction guidance', () => {
    expect(normalizeAsrText('左上林面夹侧蛇侧军斑根分插牙周带探针深度')).toBe('左上邻面颊侧舌侧菌斑根分叉牙周袋探诊深度');
    expect(normalizeAsrText('深深深度度五到八')).toBe('深度五到八');
    expect(normalizeAsrText('右上1到7邻面5到8')).toBe('右上1到7邻面5到8');
    expect(buildPerioLlmSystemPrompt()).toContain('语音识别纠错');
  });
  it('accepts new index names GM/PI/MOB/FURC and keeps old REC/PLQ/TM/FI compatible', () => {
    const fresh = applyPerioRuleDsl(
      ['SCOPE_FIELDS: GM,PI,MOB,FURC', 'GM: 16 B = 2', 'PI: 16 B', 'MOB: 46 = 1', 'FURC: 46 B = 2'].join('\n'),
      { seed: 1 },
    );
    expect(fresh.chartData['16'].recession_buccal).toEqual([2, 2, 2]);
    expect(fresh.chartData['16'].plaque).toEqual([true, true, true, null]);
    expect(fresh.chartData['46'].mobility).toBe(1);
    expect(fresh.chartData['46'].furcation_buccal).toEqual([2]);

    const legacy = applyPerioRuleDsl(
      ['SCOPE_FIELDS: REC,PLQ,TM,FI', 'REC: 16 B = 2', 'PLQ: 16 B', 'TM: 46 = 1', 'FI: 46 B = 2'].join('\n'),
      { seed: 1 },
    );
    expect(legacy.chartData['16'].recession_buccal).toEqual(fresh.chartData['16'].recession_buccal);
    expect(legacy.chartData['16'].plaque).toEqual(fresh.chartData['16'].plaque);
    expect(legacy.chartData['46'].mobility).toBe(1);
    expect(legacy.chartData['46'].furcation_buccal).toEqual([2]);

    const prompt = buildPerioLlmSystemPrompt({ uiScopeFields: ['REC', 'PLQ', 'TM', 'FI'] });
    expect(prompt).toContain('SCOPE_FIELDS: <ALL | PD,GM,BOP,PI,MOB,FURC,KTW,SUP,TYPE>');
    expect(prompt).toContain('GM,PI,MOB,FURC');
    expect(prompt).toContain('MOB:1;FURC:B=2');
    expect(prompt).not.toContain('REC: <');
    expect(prompt).not.toContain('PLQ: <');
  });

  it('guards all *_DEFAULT and HEALTH / *_HEALTH commands in incremental mode', () => {
    const dsl = 'PD: 16 B = 4\nGM_DEFAULT: 0\nBOP_DEFAULT: -\nKTW_DEFAULT: 3';
    expect(guardDefaultCommands(dsl, '16颊侧4毫米', true)).toEqual({
      dslText: 'PD: 16 B = 4',
      stripped: true,
    });
    expect(guardDefaultCommands(dsl, '16颊侧4毫米，余牙默认', true)).toEqual({
      dslText: dsl,
      stripped: false,
    });

    const healthDsl = 'PD: 16 B = 4\nHEALTH\nHEALTH: 11-17\nPD_HEALTH: 3,2,3\nGM_HEALTH';
    expect(guardDefaultCommands(healthDsl, '16颊侧4毫米', true)).toEqual({
      dslText: 'PD: 16 B = 4',
      stripped: true,
    });
    expect(guardDefaultCommands(healthDsl, '16颊侧4毫米，其余健康', true)).toEqual({
      dslText: healthDsl,
      stripped: false,
    });
    expect(guardDefaultCommands(healthDsl, '16颊侧4毫米，其他牙正常', true)).toEqual({
      dslText: healthDsl,
      stripped: false,
    });
    expect(guardDefaultCommands(healthDsl, '16颊侧4毫米', false)).toEqual({
      dslText: healthDsl,
      stripped: false,
    });

    const prompt = buildPerioLlmSystemPrompt({ enableRandom: false });
    expect(prompt).toContain('HEALTH[: <FDI列表/区间/语义组/排除>]');
    expect(prompt).toContain('PD_HEALTH[: <单值 | M,Mid,D | 颊3/舌3>]');
    expect(prompt).toContain('3,2,3');
    expect(prompt).toContain('-3,-2,-3');
  });

  it('adapts LLM prompt for clinical deterministic mode (enableRandom=false) and rejects random LLM output', async () => {
    const detPrompt = buildPerioLlmSystemPrompt({ enableRandom: false });
    expect(detPrompt).toContain('临床确定性模式');
    expect(detPrompt).toContain('SEQ PD');
    expect(detPrompt).toContain('WHERE');
    expect(detPrompt).toContain('KTW');
    expect(detPrompt).toContain('SUP');
    expect(detPrompt).toContain('0~19mm');
    expect(detPrompt).toContain('-19~19mm');
    expect(detPrompt).toContain('FURC 根分叉：0~4');
    expect(detPrompt).not.toContain('按位点稳定哈希');
    expect(detPrompt).not.toContain('逐牙一致随机');
    expect(detPrompt).not.toContain('邻牙平滑相关');
    expect(detPrompt).not.toContain('PD_DEFAULT: 2-4');

    const res = await generateAndApplyEntry({
      inputText: '16颊侧5到8',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      enableRandom: false,
      convertFn: async () => 'PD: 16 B = 5-8',
    });
    expect(res.result.diagnostics.some((d) => d.code === 'RANDOM_DISABLED_IN_CLINICAL')).toBe(true);
    expect(res.result.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
  });
});

describe('zero and negative GM in DSL', () => {
  it('explicit PD 0 / GM 0 / negative GM are recorded, auto-fill does not overwrite 0', () => {
    const res = applyPerioRuleDsl(
      ['PD: 16 B = 0', 'GM: 16 B = -2', 'GM: 11 ALL = 0'].join('\n'),
      { seed: 3 },
    );
    // B fill only touches blank sites; explicit 0 stays 0.
    expect(res.chartData['16'].probing_depth_buccal).toEqual([0, 0, 0]);
    expect(res.chartData['16'].recession_buccal).toEqual([-2, -2, -2]);
    expect(res.chartData['11'].recession_buccal).toEqual([0, 0, 0]);
    expect(res.chartData['11'].recession_lingual).toEqual([0, 0, 0]);
    expect(isChartEmpty(res.chartData)).toBe(false);
  });

  it('GM below -10 down to -19 is accepted', () => {
    const res = applyPerioRuleDsl('GM: 16 B = -13', { seed: 3 });
    expect(res.chartData['16'].recession_buccal).toEqual([-13, -13, -13]);
  });

  it('implant has no furcation: TYPE implant clears FI and FI rules are ignored', () => {
    const res = applyPerioRuleDsl('TYPE: IMPLANT: 16\nFI: 16 B = 2', { seed: 3 });
    expect(res.chartData['16'].tooth_type).toBe('implant');
    expect(res.chartData['16'].furcation_buccal).toBeNull();
    expect(res.chartData['16'].furcation_lingual).toBeNull();
  });
});
