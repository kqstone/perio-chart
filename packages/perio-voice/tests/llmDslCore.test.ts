import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultChartData } from '@kqstone/perio-chart';
import type { VoiceCursor } from '../src/engine/voice';
import type { DslExtension } from '@kqstone/perio-chart/dsl';
import {
  DEFAULT_VOICE_M3_CONFIG,
  type LlmConfig,
} from '../src/llm/types';
import { generateAndApplyEntry } from '../src/llm/applyVoiceEntry';
import {
  clearPreviousRound,
  getPreviousRound,
  setPreviousRound,
} from '../src/llm/entryContext';
import type { ConvertTextToDslOptions } from '../src/llm/llmClient';
import {
  LLM_DSL_COMPACT_MAX_TOKENS,
  LLM_DSL_UPGRADE_MAX_TOKENS,
  buildRepairPrompt,
  computeDeterministicSeed,
  guardDefaultCommands,
  normalizeLlmDslOutput,
  redactOutboundPii,
  runLlmDslCore,
  stripDslCodeFences,
  toActiveExtensionPromptMeta,
} from '../src/llm/llmDslCore';
import {
  VOICE_LLM_MAX_TOKENS,
  VOICE_LLM_UPGRADE_MAX_TOKENS,
  runVoiceLlmFallback,
} from '../src/llm/voiceLlmFallback';

const MOCK_LLM: LlmConfig = {
  presetId: 'deepseek',
  baseUrl: 'https://mock.invalid/v1',
  apiKey: 'mock-key-placeholder',
  model: 'mock-model',
  autoFillUnmentionedTeeth: false,
  autoFillMentionedSites: true,
};

const CURSOR: VoiceCursor = {
  fdi: 16,
  side: 'buccal',
  siteIndex: 2,
  metric: 'PD',
  direction: 'distalToMesial',
};

const MOCK_EXT: DslExtension = {
  manifest: {
    schemaVersion: 1,
    id: 'acme.shared-ext',
    version: '1.0.0',
    extApiVersion: 1,
    coreVersionRange: '>=2.0.0 <3.0.0',
    name: { zh: '共用核心模拟扩展', en: 'Shared Core Mock Ext' },
    description: { zh: '仅用于单测', en: 'Unit test mock' },
    author: 'test',
    license: 'MIT',
    runtime: 'declarative-v1',
    capabilities: ['value_expr'],
    riskLevel: 'low',
    clinicalDataImpact: 'synthetic',
    consentVersion: 1,
    riskSummary: { zh: '测试', en: 'test' },
    promptHints: { zh: '允许 pd.b=x5 表示 5mm' },
    files: {},
  },
  parseValue({ raw, field }) {
    if (field === 'PD' && raw === 'x5') {
      return {
        handled: true,
        value: { kind: 'ext_value', extensionId: 'acme.shared-ext', field, payload: 5 },
      };
    }
    return { handled: false };
  },
  resolveValue({ value }) {
    return value.payload as number;
  },
};

describe('llmDslCore — shared helpers & token source of truth', () => {
  it('shares token cap constants directly with voiceLlmFallback', () => {
    expect(VOICE_LLM_MAX_TOKENS).toBe(LLM_DSL_COMPACT_MAX_TOKENS);
    expect(VOICE_LLM_UPGRADE_MAX_TOKENS).toBe(LLM_DSL_UPGRADE_MAX_TOKENS);
    expect(LLM_DSL_COMPACT_MAX_TOKENS).toBe(512);
    expect(LLM_DSL_UPGRADE_MAX_TOKENS).toBe(1024);
  });

  it('redacts outbound phone numbers, 15/18-digit IDs, and API keys on input and previousRound', async () => {
    expect(
      redactOutboundPii('电话13912345678 证11010119900101123X 旧110101900101123 key sk-abcdefghijklmn'),
    ).toBe('电话[已脱敏] 证[已脱敏] 旧[已脱敏] key [已脱敏]');

    const captured: ConvertTextToDslOptions[] = [];
    const out = await runLlmDslCore({
      inputText: '接着13800138000刚才那颗16颊侧4',
      currentChart: createDefaultChartData(),
      config: MOCK_LLM,
      validationMode: 'strict',
      previousRound: {
        inputText: '患者110101199001011234电话13900139000',
        dslText: '@meta note=sk-secretkey123456\n16 bop.b=+',
      },
      convertFn: vi.fn(async (opts) => {
        captured.push(opts);
        return '16 pd.b=444';
      }),
    });

    expect(out.status).toBe('ok');
    expect(captured).toHaveLength(1);
    expect(captured[0].inputText).not.toContain('13800138000');
    expect(captured[0].inputText).toContain('[已脱敏]');
    expect(captured[0].previousRound?.inputText).not.toContain('110101199001011234');
    expect(captured[0].previousRound?.inputText).not.toContain('13900139000');
    expect(captured[0].previousRound?.dslText).not.toContain('sk-secretkey123456');
  });

  it('normalizes noisy fenced output and preserves @meta while rejecting invalid values and cm', () => {
    expect(stripDslCodeFences('前文\n```perio\n16 pd.b=4\n```\n后文')).toBe('16 pd.b=4');
    expect(stripDslCodeFences('前文\n```perio\n16 pd.b=4')).toBe('16 pd.b=4');

    const normalized = normalizeLlmDslOutput([
      '```perio',
      '# 注释行应被去掉',
      '说明文字应被去掉',
      '@meta note=患者复查',
      '- 16 pd.b＝4mm； # 颊侧',
      '2. all where pd==4 bop＝＋',
      '```',
    ].join('\n'));
    expect(normalized).toBe(
      '@meta note=患者复查\n16 pd.b=4 # 颊侧\nall where pd=4 bop=+',
    );
    expect(normalizeLlmDslOutput('16 pd.b=0.5cm')).toBe('16 pd.b=0.5cm');
  });

  it('unifies colloquial default/normal guard rules across incremental mode', () => {
    const dsl = '16 pd.b=4\ndefault pd=3\npreset normal';
    expect(guardDefaultCommands(dsl, '16颊侧4', true)).toEqual({
      dslText: '16 pd.b=4',
      stripped: true,
    });
    expect(guardDefaultCommands(dsl, '16颊侧4，剩下的默认3，其余正常', true)).toEqual({
      dslText: dsl,
      stripped: false,
    });
    expect(guardDefaultCommands(dsl, '16颊侧4，剩余牙正常', true)).toEqual({
      dslText: '16 pd.b=4\ndefault pd=3\npreset normal',
      stripped: false,
    });
    expect(guardDefaultCommands(dsl, '16颊侧4，默认3', true)).toEqual({
      dslText: '16 pd.b=4\ndefault pd=3',
      stripped: true,
    });
    expect(guardDefaultCommands(dsl, '16颊侧4', false)).toEqual({
      dslText: dsl,
      stripped: false,
    });
  });

  it('maps extension prompt metadata and builds mode-aware repair prompts', () => {
    expect(toActiveExtensionPromptMeta([MOCK_EXT])).toEqual([
      {
        id: 'acme.shared-ext',
        name: '共用核心模拟扩展',
        promptHints: '允许 pd.b=x5 表示 5mm',
      },
    ]);
    const emptyPrompt = buildRepairPrompt({
      sanitizedInput: '16颊侧出血',
      previousDsl: '',
      diagnostics: [],
      validationMode: 'strict',
      upgradedContext: true,
    });
    expect(emptyPrompt).toContain('上次未生成有效 PerioDSL 2.0 语句');
  });
});

describe('llmDslCore — retry, upgrade, error handling & scoping', () => {
  it('upgrades compact-first to full snapshot + upgradeMaxTokens on error and on empty response', async () => {
    const chart = createDefaultChartData();
    chart['46'].probing_depth_buccal = [6, 5, 6];

    const calls1: ConvertTextToDslOptions[] = [];
    const upgraded = await runLlmDslCore({
      inputText: '所有PD>=6位点出血',
      currentChart: chart,
      config: MOCK_LLM,
      validationMode: 'strict',
      contextMode: 'compact-first',
      localChartSnippet: null,
      initialMaxTokens: LLM_DSL_COMPACT_MAX_TOKENS,
      upgradeMaxTokens: LLM_DSL_UPGRADE_MAX_TOKENS,
      convertFn: vi.fn(async (opts) => {
        calls1.push(opts);
        return calls1.length === 1 ? 'all where pd>=' : 'all where pd>=6 bop=+';
      }),
    });

    expect(upgraded.status).toBe('ok');
    expect(calls1).toHaveLength(2);
    expect(calls1[0].chartDslSnapshot).toBeNull();
    expect(calls1[0].maxTokens).toBe(512);
    expect(calls1[1].chartDslSnapshot).toContain('46');
    expect(calls1[1].maxTokens).toBe(1024);
    if (upgraded.status === 'ok') {
      expect(upgraded.repairAttempted).toBe(true);
      expect(upgraded.repairSucceeded).toBe(true);
      expect(upgraded.contextUpgraded).toBe(true);
      expect(upgraded.result.chartData['46'].bleeding_buccal).toEqual([true, false, true]);
    }

    const calls2: ConvertTextToDslOptions[] = [];
    const emptyRecovered = await runLlmDslCore({
      inputText: '46颊侧出血',
      currentChart: chart,
      config: MOCK_LLM,
      validationMode: 'strict',
      contextMode: 'compact-first',
      localChartSnippet: null,
      initialMaxTokens: LLM_DSL_COMPACT_MAX_TOKENS,
      upgradeMaxTokens: LLM_DSL_UPGRADE_MAX_TOKENS,
      convertFn: vi.fn(async (opts) => {
        calls2.push(opts);
        if (calls2.length === 1) throw new Error('LLM 未返回有效规则文本');
        return '46 bop.b=+';
      }),
    });
    expect(emptyRecovered.status).toBe('ok');
    expect(calls2).toHaveLength(2);
    expect(calls2[1].maxTokens).toBe(1024);
    expect(calls2[1].chartDslSnapshot).toContain('46');
  });

  it('respects maxRepairRetries: 0 and does not retry HTTP 429, HTTP 500, timeout, or external abort', async () => {
    const noRetryConvert = vi.fn(async () => '16 pd.b=99');
    const noRetry = await runLlmDslCore({
      inputText: '16颊侧99',
      currentChart: createDefaultChartData(),
      config: MOCK_LLM,
      validationMode: 'strict',
      maxRepairRetries: 0,
      convertFn: noRetryConvert,
    });
    expect(noRetryConvert).toHaveBeenCalledTimes(1);
    expect(noRetry.status).toBe('ok');
    if (noRetry.status === 'ok') {
      expect(noRetry.repairAttempted).toBe(false);
      expect(noRetry.result.applied).toBe(false);
    }

    for (const [errMsg, expectedCode] of [
      ['LLM 接口请求失败 (429): rate limit', 'HTTP_429'],
      ['LLM 接口请求失败 (500): server error', 'HTTP_500'],
    ] as const) {
      const fn = vi.fn(async () => {
        throw new Error(errMsg);
      });
      const res = await runLlmDslCore({
        inputText: '16颊侧4',
        currentChart: createDefaultChartData(),
        config: MOCK_LLM,
        validationMode: 'strict',
        convertFn: fn,
      });
      expect(fn).toHaveBeenCalledTimes(1);
      expect(res.status).toBe('error');
      if (res.status === 'error') {
        expect(res.errorCode).toBe(expectedCode);
        expect(res.repairAttempted).toBe(false);
      }
    }

    const timeoutFn = vi.fn(async () => {
      const err = new Error('The operation was aborted due to timeout');
      err.name = 'AbortError';
      throw err;
    });
    const timeoutRes = await runLlmDslCore({
      inputText: '16颊侧4',
      currentChart: createDefaultChartData(),
      config: MOCK_LLM,
      validationMode: 'strict',
      convertFn: timeoutFn,
    });
    expect(timeoutFn).toHaveBeenCalledTimes(1);
    expect(timeoutRes.status).toBe('error');
    if (timeoutRes.status === 'error') {
      expect(timeoutRes.errorCode).toBe('TIMEOUT');
    }

    const ac = new AbortController();
    ac.abort(new Error('cancelled'));
    const abortFn = vi.fn(async () => '16 pd.b=4');
    const abortRes = await runLlmDslCore({
      inputText: '16颊侧4',
      currentChart: createDefaultChartData(),
      config: MOCK_LLM,
      validationMode: 'strict',
      signal: ac.signal,
      convertFn: abortFn,
    });
    expect(abortFn).toHaveBeenCalledTimes(0);
    expect(abortRes.status).toBe('aborted');
  });

  it('passes extensions, uiScopeTeeth/Fields, and gates previousRound carryover by cue', async () => {
    const captured: ConvertTextToDslOptions[] = [];
    const prev = { inputText: '16颊侧出血', dslText: '16 bop.b=+' };

    await runLlmDslCore({
      inputText: '26颊侧按扩展设5',
      currentChart: createDefaultChartData(),
      config: MOCK_LLM,
      validationMode: 'lenient',
      extensions: [MOCK_EXT],
      uiScopeTeeth: [26],
      uiScopeFields: ['PD'],
      previousRound: prev,
      convertFn: vi.fn(async (opts) => {
        captured.push(opts);
        return '26 pd.b=x5';
      }),
    });
    expect(captured[0].previousRound).toBeUndefined();
    expect(captured[0].activeExtensions?.[0].id).toBe('acme.shared-ext');
    expect(captured[0].uiScopeTeeth).toEqual([26]);
    expect(captured[0].uiScopeFields).toEqual(['PD']);

    const carried = await runLlmDslCore({
      inputText: '还有26颊侧按扩展设5',
      currentChart: createDefaultChartData(),
      config: MOCK_LLM,
      validationMode: 'lenient',
      extensions: [MOCK_EXT],
      previousRound: prev,
      convertFn: vi.fn(async (opts) => {
        captured.push(opts);
        return '26 pd.b=x5';
      }),
    });
    expect(carried.status).toBe('ok');
    if (carried.status === 'ok') {
      expect(carried.carriedOver).toBe(true);
      expect(carried.result.chartData['26'].probing_depth_buccal).toEqual([5, 5, 5]);
    }
    expect(captured[1].previousRound).toEqual(prev);
  });
});

describe('cross-path parity & explicit shell differences', () => {
  beforeEach(() => {
    clearPreviousRound();
  });

  it('produces identical DSL and chart output across AI panel and voice fallback for noisy fenced + extension + colloquial defaults + repair', async () => {
    const baseChart = createDefaultChartData();
    baseChart['16'].probing_depth_buccal = [4, 3, 4];
    const utterance = '16颊侧按扩展设5，剩下的牙默认正常';

    const makeMock = () => {
      let n = 0;
      return vi.fn(async () => {
        n += 1;
        if (n === 1) return '99 pd.b=x5';
        return '说明文字：\n```perio\n- @ovr 16 pd.b＝x5\n- preset normal\n```';
      });
    };

    const panelOut = await generateAndApplyEntry({
      inputText: utterance,
      config: MOCK_LLM,
      currentChart: baseChart,
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      extensions: [MOCK_EXT],
      convertFn: makeMock(),
    });
    const voiceOut = await runVoiceLlmFallback({
      rawText: utterance,
      calibratedText: utterance,
      cursor: CURSOR,
      currentChart: baseChart,
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      extensions: [MOCK_EXT],
      isOnline: true,
      convertFn: makeMock(),
    });

    expect(panelOut.result.applied).toBe(true);
    expect(voiceOut.status).toBe('ok');
    if (voiceOut.status === 'ok') {
      expect(voiceOut.dslText).toBe(panelOut.dslText);
      expect(voiceOut.result.chartData['16'].probing_depth_buccal).toEqual([5, 5, 5]);
      expect(voiceOut.result.chartData).toEqual(panelOut.result.chartData);
      expect(voiceOut.seed).toBe(computeDeterministicSeed(utterance));
    }
  });

  it('preserves explicit shell differences between AI panel and continuous voice fallback', async () => {
    const chart = createDefaultChartData();
    chart['46'].probing_depth_buccal = [6, 5, 6];

    // AI panel shell: full context, no maxTokens cap, no voiceCursorContext, updates previousRound, rethrows errors.
    const panelCalls: ConvertTextToDslOptions[] = [];
    await generateAndApplyEntry({
      inputText: '16颊侧4',
      config: MOCK_LLM,
      currentChart: chart,
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      convertFn: vi.fn(async (opts) => {
        panelCalls.push(opts);
        return '16 pd.b=444';
      }),
    });
    expect(panelCalls[0].chartDslSnapshot).toContain('46');
    expect(panelCalls[0].maxTokens).toBeUndefined();
    expect(panelCalls[0].voiceCursorContext).toBeUndefined();
    expect(getPreviousRound()).toEqual({ inputText: '16颊侧4', dslText: '16 pd.b=444' });

    await expect(
      generateAndApplyEntry({
        inputText: '16颊侧4',
        config: MOCK_LLM,
        currentChart: chart,
        autoFillUnmentionedTeeth: false,
        autoFillMentionedSites: true,
        convertFn: vi.fn(async () => {
          throw new Error('LLM 接口请求失败 (429): rate limit');
        }),
      }),
    ).rejects.toThrow('(429)');

    // Voice fallback shell: compact-first + 512 token cap, voiceCursorContext, quota circuit breaker, does NOT mutate previousRound singleton.
    setPreviousRound({ inputText: 'keep-me', dslText: '11 bop.b=+' });
    const voiceCalls: ConvertTextToDslOptions[] = [];
    const voiceOk = await runVoiceLlmFallback({
      rawText: '46颊侧出血',
      calibratedText: '46颊侧出血',
      cursor: CURSOR,
      currentChart: chart,
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn: vi.fn(async (opts) => {
        voiceCalls.push(opts);
        return '46 bop.b=+';
      }),
    });
    expect(voiceOk.status).toBe('ok');
    expect(voiceCalls[0].chartDslSnapshot).toBeNull();
    expect(voiceCalls[0].maxTokens).toBe(512);
    expect(voiceCalls[0].voiceCursorContext).toContain('"fdi":16');
    expect(getPreviousRound()).toEqual({ inputText: 'keep-me', dslText: '11 bop.b=+' });

    const quotaBlocked = await runVoiceLlmFallback({
      rawText: '46颊侧出血',
      calibratedText: '46颊侧出血',
      cursor: CURSOR,
      currentChart: chart,
      llmConfig: MOCK_LLM,
      m3Config: { ...DEFAULT_VOICE_M3_CONFIG, llmSessionLimit: 1 },
      sessionUsedCount: 1,
      isOnline: true,
      convertFn: vi.fn(async () => '46 bop.b=+'),
    });
    expect(quotaBlocked.status).toBe('skipped_quota');
  });

  it('does not clobber previousRound on prose-only empty DSL or worsen strict error count on retry', async () => {
    setPreviousRound({ inputText: '16颊侧出血', dslText: '16 bop.b=+' });
    const emptyOut = await generateAndApplyEntry({
      inputText: '复杂描述',
      config: MOCK_LLM,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: true,
      convertFn: vi.fn(async () => '抱歉，无法解析这段话。'),
    });
    expect(emptyOut.dslText).toBe('');
    expect(getPreviousRound()).toEqual({ inputText: '16颊侧出血', dslText: '16 bop.b=+' });

    let n = 0;
    const worseRetry = await runLlmDslCore({
      inputText: '16颊侧',
      currentChart: createDefaultChartData(),
      config: MOCK_LLM,
      validationMode: 'strict',
      convertFn: vi.fn(async () => {
        n += 1;
        return n === 1 ? '99 pd.b=4' : '99 pd.b=4\n98 pd.b=5';
      }),
    });
    expect(worseRetry.status).toBe('ok');
    if (worseRetry.status === 'ok') {
      expect(worseRetry.dslText).toBe('99 pd.b=4');
      expect(worseRetry.repairSucceeded).toBe(false);
    }
  });
});
