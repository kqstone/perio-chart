import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultChartData, type ChartData } from '@kqstone/perio-chart';
import {
  MAX_CHART_SUMMARY_CHARS,
  buildChartStructureSummary,
  clearPreviousRound,
  compressTeethRanges,
  getPreviousRound,
  hasContinuationCue,
  setPreviousRound,
} from '../src/llm/entryContext';
import { generateAndApplyEntry } from '../src/llm/applyVoiceEntry';
import {
  buildUserMessage,
  convertTextToPerioDsl,
  type ConvertTextToDslOptions,
} from '../src/llm/llmClient';
import type { LlmConfig } from '../src/storage/localStore';

const mockConfig: LlmConfig = {
  presetId: 'deepseek',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'mock-model',
  autoFillUnmentionedTeeth: false,
  autoFillMentionedSites: true,
  enableRandom: false,
};

function makeClinicalSampleChart(): ChartData {
  const chart = createDefaultChartData();
  // Abnormal tooth types
  chart['18'].tooth_type = 'missing';
  chart['12'].tooth_type = 'missing';
  chart['36'].tooth_type = 'implant';
  chart['25'].tooth_type = 'bridge';
  chart['47'].tooth_type = 'removable';
  chart['11'].tooth_type = 'crown';

  // PD + deep pockets (>= 6)
  chart['11'].probing_depth_buccal = [3, 2, 4];
  chart['11'].probing_depth_lingual = [3, 2, 3];
  chart['13'].probing_depth_buccal = [7, 3, 6];
  chart['13'].probing_depth_lingual = [5, 2, 4];
  chart['14'].probing_depth_buccal = [8, 3, 5];
  chart['16'].probing_depth_buccal = [6, 3, 5];
  chart['24'].probing_depth_buccal = [9, 3, 6];
  chart['26'].probing_depth_lingual = [7, 2, 5];
  chart['36'].probing_depth_buccal = [4, 3, 4];
  chart['46'].probing_depth_buccal = [5, 3, 4];

  // GM, BOP, PI, MOB, FURC
  chart['13'].recession_buccal = [2, 0, 1];
  chart['16'].recession_buccal = [1, 0, 0];
  chart['26'].recession_lingual = [1, 0, 2];
  chart['16'].bleeding_buccal = [true, false, true];
  chart['26'].bleeding_lingual = [true, false, false];
  chart['14'].plaque = [true, false, true, false];
  chart['46'].mobility = 1;
  chart['46'].furcation_buccal = [2];

  return chart;
}

describe('hasContinuationCue', () => {
  it('triggers on required leading continuation cues', () => {
    const cases = [
      '接着左下6一度松动',
      '继续录下颌前牙',
      '然后26远颊出血',
      '另外18和28缺失',
      '还有36颊侧菌斑',
      '再加46颊侧二度根分叉',
      '补充16舌侧PD 5毫米',
      '同样26邻面5毫米',
      '一样，36也出血',
      '余下牙位2到3毫米',
      '剩下的PD 2-3',
      '其余牙位正常',
      '改一下16远颊为6毫米',
      '更正：26缺失',
      '纠正46松动度为一度',
      '同上，26也是',
      '上述牙位全部出血',
    ];
    for (const text of cases) {
      expect(hasContinuationCue(text), `expected cue for: ${text}`).toBe(true);
    }
  });

  it('triggers on leading conversational fillers followed by a cue', () => {
    expect(hasContinuationCue('嗯，接着26出血')).toBe(true);
    expect(hasContinuationCue('好的，另外18缺失')).toBe(true);
    expect(hasContinuationCue('   ，然后36一度松动')).toBe(true);
  });

  it('triggers on anaphoric and correction cues anywhere in the utterance', () => {
    const cases = [
      '把刚才的16改成5毫米',
      '前面说的26也出血',
      '把上面那颗改成6毫米',
      '上面说的16再加出血',
      '跟上面一样，36也出血',
      '16远颊改一下成6毫米',
      '帮我更正26的松动度',
      '请纠正一下46的根分叉',
    ];
    for (const text of cases) {
      expect(hasContinuationCue(text), `expected cue for: ${text}`).toBe(true);
    }
  });

  it('does NOT false-trigger on normal dictation or mid-sentence comparisons', () => {
    const cases = [
      '',
      '   ',
      '右上1、3到6邻面牙周袋5-8mm，余牙2-4mm，右上8、2缺失',
      '16颊侧PD 4、3、5，龈缘退缩1、0、2，远颊出血，一度松动',
      '右上1到6邻面5毫米，其余2到3毫米',
      '右上1到6邻面5毫米，剩下的2到4毫米',
      '先测16颊侧4毫米，然后舌侧5毫米',
      '16和26一样都是5毫米',
      '16颊侧和舌侧同样是4毫米',
      '16颊侧出血，还有舌侧',
      '16颊侧4毫米，不对，5毫米',
      '前牙邻面4毫米',
      '上面1到6牙周袋4毫米',
      '全口除了智齿PD 2到3毫米',
    ];
    for (const text of cases) {
      expect(hasContinuationCue(text), `expected NO cue for: ${text}`).toBe(false);
    }
  });
});

describe('compressTeethRanges', () => {
  it('compresses consecutive teeth within a quadrant and never merges across quadrants', () => {
    expect(compressTeethRanges([])).toBe('');
    expect(compressTeethRanges([11])).toBe('11');
    expect(compressTeethRanges([11, 12])).toBe('11,12');
    expect(compressTeethRanges([11, 12, 13, 14])).toBe('11-14');
    expect(compressTeethRanges([17, 18, 21, 22, 23, 38, 41])).toBe('17,18,21-23,38,41');
  });
});

describe('buildChartStructureSummary', () => {
  it('produces a compact empty-chart summary', () => {
    const summary = buildChartStructureSummary(createDefaultChartData());
    expect(summary).toContain('空表');
    expect(summary).toContain('全口32牙未录');
    expect(summary).toContain('全部天然牙');
    expect(summary).toContain('PD 0|GM 0|BOP 0|SUP 0|PI 0|MOB 0|FURC 0');
    expect(summary.length).toBeLessThanOrEqual(MAX_CHART_SUMMARY_CHARS);
  });

  it('includes abnormal types, recorded/unrecorded teeth, metric stats, and PD>=6 deep pockets', () => {
    const summary = buildChartStructureSummary(makeClinicalSampleChart());
    expect(summary).toContain('已录8牙');
    expect(summary).toContain('缺:12,18');
    expect(summary).toContain('种:36');
    expect(summary).toContain('桥:25');
    expect(summary).toContain('活:47');
    expect(summary).toContain('冠:11');
    expect(summary).toContain('PD 8');
    expect(summary).toContain('GM 3(');
    expect(summary).toContain('BOP 2(');
    expect(summary).toContain('PI 1(14)');
    expect(summary).toContain('MOB 1(46)');
    expect(summary).toContain('FURC 1(46)');
    expect(summary).toContain('深袋PD≥6:');
    expect(summary).toContain('13(7)');
    expect(summary).toContain('24(9)');
    expect(summary).toContain('16(6)');
    expect(summary.length).toBeLessThanOrEqual(MAX_CHART_SUMMARY_CHARS);
  });

  it('handles charts with abnormal tooth types only (no recorded indices)', () => {
    const chart = createDefaultChartData();
    chart['18'].tooth_type = 'missing';
    chart['28'].tooth_type = 'missing';
    const summary = buildChartStructureSummary(chart);
    expect(summary).toContain('已录0牙；未录30牙');
    expect(summary).toContain('缺:18,28');
    expect(summary.length).toBeLessThanOrEqual(MAX_CHART_SUMMARY_CHARS);
  });

  it('enforces the length cap even on a worst-case disjoint chart', () => {
    const chart = createDefaultChartData();
    const types = ['missing', 'implant', 'bridge', 'removable', 'crown'] as const;
    const allFdi = Object.keys(chart).map(Number).sort((a, b) => a - b);
    allFdi.forEach((fdi, idx) => {
      if (idx % 2 === 0) {
        const tooth = chart[String(fdi)];
        tooth.tooth_type = types[idx % types.length];
        if (tooth.tooth_type === 'implant' || tooth.tooth_type === 'crown') {
          tooth.probing_depth_buccal = [7, 6, 8];
          tooth.recession_buccal = [1, 0, 2];
          tooth.bleeding_buccal = [true, false, true];
          tooth.plaque = [true, true, false, false];
          tooth.mobility = 1;
        }
      }
    });
    const summary = buildChartStructureSummary(chart);
    expect(summary.length).toBeLessThanOrEqual(MAX_CHART_SUMMARY_CHARS);
    expect(summary).toContain('状态:');
    expect(summary).toContain('指标:');
  });
});

describe('previousRound store', () => {
  beforeEach(() => {
    clearPreviousRound();
  });

  it('stores shallow copies and clears cleanly', () => {
    expect(getPreviousRound()).toBeNull();
    const input = { inputText: '16颊侧出血', dslText: 'BOP: 16 B' };
    setPreviousRound(input);
    input.inputText = 'mutated';

    const loaded = getPreviousRound();
    expect(loaded).toEqual({ inputText: '16颊侧出血', dslText: 'BOP: 16 B' });
    if (loaded) loaded.dslText = 'mutated';
    expect(getPreviousRound()).toEqual({ inputText: '16颊侧出血', dslText: 'BOP: 16 B' });

    clearPreviousRound();
    expect(getPreviousRound()).toBeNull();
  });
});

describe('buildUserMessage & llmClient wiring', () => {
  it('returns raw userText unchanged when no context is provided', () => {
    expect(buildUserMessage({ userText: '16颊侧出血' })).toBe('16颊侧出血');
  });

  it('formats chart structure summary and previous round instructions explicitly', () => {
    const onlySummary = buildUserMessage({
      userText: '16颊侧出血',
      chartStructureSummary: '状态:空表，全口32牙未录',
    });
    expect(onlySummary).toContain('【当前表状态】');
    expect(onlySummary).toContain('状态:空表，全口32牙未录');
    expect(onlySummary).not.toContain('【上一轮参考');
    expect(onlySummary).toContain('【本轮输入】\n16颊侧出血');

    const withPrev = buildUserMessage({
      userText: '还有26颊侧出血',
      chartStructureSummary: '状态:已录1牙(16)',
      previousRound: { inputText: '16颊侧出血', dslText: 'BOP: 16 B' },
    });
    expect(withPrev).toContain('【当前表状态】');
    expect(withPrev).toContain('仅供指代消解');
    expect(withPrev).toContain('只输出本轮变更，不要重复上一轮 DSL');
    expect(withPrev).toContain('纠正/修改类除外');
    expect(withPrev).toContain('原文：16颊侧出血');
    expect(withPrev).toContain('BOP: 16 B');
    expect(withPrev).toContain('【本轮输入】\n还有26颊侧出血');
  });

  it('passes assembled user message in convertTextToPerioDsl fetch payload', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'BOP: 26 B' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    try {
      await convertTextToPerioDsl({
        inputText: '16颊侧出血',
        config: mockConfig,
      });
      const body1 = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(body1.messages[1].content).toBe('16颊侧出血');

      await convertTextToPerioDsl({
        inputText: '还有26颊侧出血',
        config: mockConfig,
        chartStructureSummary: '状态:已录1牙(16)',
        previousRound: { inputText: '16颊侧出血', dslText: 'BOP: 16 B' },
      });
      const body2 = JSON.parse(String(fetchSpy.mock.calls[1][1]?.body)) as {
        messages: Array<{ role: string; content: string }>;
      };
      expect(body2.messages[1].content).toContain('【当前表状态】');
      expect(body2.messages[1].content).toContain('【上一轮参考');
      expect(body2.messages[1].content).toContain('BOP: 16 B');
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

describe('generateAndApplyEntry limited carryover', () => {
  beforeEach(() => {
    clearPreviousRound();
  });

  it('does not carry previous round by default when no continuation cue is present', async () => {
    setPreviousRound({ inputText: '16颊侧出血', dslText: '16 bop.b=+' });
    const captured: ConvertTextToDslOptions[] = [];
    const mockConvert = vi.fn(async (opts: ConvertTextToDslOptions) => {
      captured.push(opts);
      return '26 pd.prox=5-6';
    });

    const out = await generateAndApplyEntry({
      inputText: '26邻面5到6毫米',
      config: mockConfig,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      enableRandom: true,
      convertFn: mockConvert,
    });

    expect(out.carriedOver).toBe(false);
    expect(captured).toHaveLength(1);
    expect(captured[0].previousRound).toBeUndefined();
    expect(captured[0].serializeFormat).toBe('compact');
    expect(captured[0].chartStructureSummary).toContain('空表');
    expect(getPreviousRound()).toEqual({
      inputText: '26邻面5到6毫米',
      dslText: '26 pd.prox=5-6',
    });
  });

  it('carries previous round when continuation cue is present and updates store on success', async () => {
    const first = await generateAndApplyEntry({
      inputText: '16颊侧出血',
      config: mockConfig,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      convertFn: vi.fn(async () => '16 bop.b=+'),
    });
    expect(first.carriedOver).toBe(false);

    const captured: ConvertTextToDslOptions[] = [];
    const second = await generateAndApplyEntry({
      inputText: '还有26颊侧出血',
      config: mockConfig,
      currentChart: first.result.chartData,
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      convertFn: vi.fn(async (opts: ConvertTextToDslOptions) => {
        captured.push(opts);
        return '26 bop.b=+';
      }),
    });

    expect(second.carriedOver).toBe(true);
    expect(captured[0].previousRound).toEqual({
      inputText: '16颊侧出血',
      dslText: '16 bop.b=+',
    });
    expect(captured[0].chartDslSnapshot).toContain('@perio 2');
    expect(captured[0].chartDslSnapshot).toContain('16 bop.b=+');
    expect(captured[0].chartStructureSummary).toContain('已录1牙(16)');
    expect(getPreviousRound()).toEqual({
      inputText: '还有26颊侧出血',
      dslText: '26 bop.b=+',
    });
  });

  it('does not error or carry over when cue is present but no previous round exists (or after clear)', async () => {
    setPreviousRound({ inputText: '16颊侧出血', dslText: '16 bop.b=+' });
    clearPreviousRound();

    const captured: ConvertTextToDslOptions[] = [];
    const out = await generateAndApplyEntry({
      inputText: '接着26颊侧出血',
      config: mockConfig,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      convertFn: vi.fn(async (opts: ConvertTextToDslOptions) => {
        captured.push(opts);
        return '26 bop.b=+';
      }),
    });

    expect(out.carriedOver).toBe(false);
    expect(captured[0].previousRound).toBeUndefined();
    expect(captured[0].chartStructureSummary).toContain('空表');
  });

  it('does not overwrite previous round when convertFn throws', async () => {
    setPreviousRound({ inputText: '16颊侧出血', dslText: '16 bop.b=+' });

    await expect(
      generateAndApplyEntry({
        inputText: '还有26颊侧出血',
        config: mockConfig,
        currentChart: createDefaultChartData(),
        autoFillUnmentionedTeeth: false,
        autoFillMentionedSites: true,
        convertFn: vi.fn(async () => {
          throw new Error('network error');
        }),
      }),
    ).rejects.toThrow('network error');

    expect(getPreviousRound()).toEqual({
      inputText: '16颊侧出血',
      dslText: '16 bop.b=+',
    });
  });

  it('passes structured v2 diagnostics on repair loop retry and stores final repaired DSL', async () => {
    const prev = { inputText: '16颊侧出血', dslText: '16 bop.b=+' };
    setPreviousRound(prev);

    const captured: ConvertTextToDslOptions[] = [];
    const mockConvert = vi.fn(async (opts: ConvertTextToDslOptions) => {
      captured.push(opts);
      if (captured.length === 1) {
        return '99 pd.b=5';
      }
      return '26 pd.b=5';
    });

    const out = await generateAndApplyEntry({
      inputText: '接着刚才那颗旁边26颊侧5毫米',
      config: mockConfig,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      convertFn: mockConvert,
    });

    expect(out.carriedOver).toBe(true);
    expect(out.repairAttempted).toBe(true);
    expect(out.repairSucceeded).toBe(true);
    expect(captured).toHaveLength(2);
    expect(captured[0].previousRound).toEqual(prev);
    expect(captured[1].previousRound).toEqual(prev);
    expect(captured[1].inputText).toContain('INVALID_TOOTH');
    expect(captured[1].inputText).toContain('actual="99"');
    expect(captured[1].inputText).toContain('fix=');
    expect(captured[1].chartStructureSummary).toBe(captured[0].chartStructureSummary);
    expect(getPreviousRound()).toEqual({
      inputText: '接着刚才那颗旁边26颊侧5毫米',
      dslText: '26 pd.b=5',
    });
  });

  it('supports injecting options.previousRound to override the singleton store', async () => {
    setPreviousRound({ inputText: 'stored', dslText: '11 bop.b=+' });
    const captured: ConvertTextToDslOptions[] = [];

    const outNull = await generateAndApplyEntry({
      inputText: '接着26颊侧出血',
      config: mockConfig,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      previousRound: null,
      convertFn: vi.fn(async (opts: ConvertTextToDslOptions) => {
        captured.push(opts);
        return '26 bop.b=+';
      }),
    });
    expect(outNull.carriedOver).toBe(false);
    expect(captured[0].previousRound).toBeUndefined();

    const injected = { inputText: 'injected', dslText: '46 mob=1' };
    const outInjected = await generateAndApplyEntry({
      inputText: '还有26颊侧出血',
      config: mockConfig,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      previousRound: injected,
      convertFn: vi.fn(async (opts: ConvertTextToDslOptions) => {
        captured.push(opts);
        return '26 bop.b=+';
      }),
    });
    expect(outInjected.carriedOver).toBe(true);
    expect(captured[1].previousRound).toEqual(injected);
  });
});
