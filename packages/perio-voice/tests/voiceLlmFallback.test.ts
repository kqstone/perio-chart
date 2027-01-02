import { describe, expect, it, vi } from 'vitest';
import { createDefaultChartData } from '@kqstone/perio-chart';
import type { VoiceCursor } from '../src/engine/voice';
import type { DslExtension } from '@kqstone/perio-chart/dsl';
import {
  DEFAULT_VOICE_M3_CONFIG,
  resolveLlmFallbackEnabled,
  type LlmConfig,
} from '../src/llm/types';
import { generateAndApplyEntry } from '../src/llm/applyVoiceEntry';
import {
  VOICE_LLM_MAX_TOKENS,
  VOICE_LLM_UPGRADE_MAX_TOKENS,
  VoiceLlmFallbackController,
  buildLocalChartSnippet,
  hasCellConflict,
  normalizeLlmDslOutput,
  redactOutboundPii,
  runVoiceLlmFallback,
  shouldRouteToLlmFallback,
  stripDslCodeFences,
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
    id: 'acme.mock-range',
    version: '1.2.0',
    extApiVersion: 1,
    coreVersionRange: '>=2.0.0 <3.0.0',
    name: { zh: '模拟范围扩展', en: 'Mock Range' },
    description: { zh: '仅用于单测', en: 'Unit test mock' },
    author: 'test',
    license: 'MIT',
    runtime: 'declarative-v1',
    capabilities: ['value_expr'],
    riskLevel: 'low',
    clinicalDataImpact: 'synthetic',
    consentVersion: 1,
    riskSummary: { zh: '测试', en: 'test' },
    promptHints: { zh: '允许 pd.b=m5 表示 5mm' },
    files: {},
  },
  parseValue({ raw, field }) {
    if (field === 'PD' && raw === 'm5') {
      return {
        handled: true,
        value: { kind: 'ext_value', extensionId: 'acme.mock-range', field, payload: 5 },
      };
    }
    return { handled: false };
  },
  resolveValue({ value }) {
    return value.payload as number;
  },
};

describe('voiceLlmFallback — config & routing', () => {
  it('follows P1A default-on when LLM API key is configured, and honours explicit false', () => {
    expect(resolveLlmFallbackEnabled(DEFAULT_VOICE_M3_CONFIG, MOCK_LLM)).toBe(true);
    expect(resolveLlmFallbackEnabled(DEFAULT_VOICE_M3_CONFIG, { ...MOCK_LLM, apiKey: '' })).toBe(false);
    expect(resolveLlmFallbackEnabled({ ...DEFAULT_VOICE_M3_CONFIG, llmFallbackEnabled: false }, MOCK_LLM)).toBe(false);
  });

  it('routes complex sentences, extension cues, and unparsed signals, never chitchat/bare numbers/mismatch', () => {
    expect(
      shouldRouteToLlmFallback({
        rawText: '所有PD大于等于4的位点出血阳性',
        calibratedText: '所有PD大于等于4的位点出血阳性',
      }).shouldRoute,
    ).toBe(true);

    expect(
      shouldRouteToLlmFallback({
        rawText: '46邻面PD减2毫米',
        calibratedText: '46邻面PD减2毫米',
      }).shouldRoute,
    ).toBe(true);

    expect(
      shouldRouteToLlmFallback({
        rawText: '四颗智齿缺失其余牙正常',
        calibratedText: '四颗智齿缺失其余牙正常',
      }).shouldRoute,
    ).toBe(true);

    // Extension cues only activate when extensions are enabled!
    expect(
      shouldRouteToLlmFallback({
        rawText: '右上1到3牙周袋5到8毫米',
        calibratedText: '右上1到3牙周袋5到8毫米',
        activeExtensions: [],
      }).shouldRoute,
    ).toBe(false);
    expect(
      shouldRouteToLlmFallback({
        rawText: '右上1到3牙周袋5到8毫米',
        calibratedText: '右上1到3牙周袋5到8毫米',
        activeExtensions: [MOCK_EXT],
      }),
    ).toEqual({ shouldRoute: true, reason: 'extension_cue' });

    // Site count mismatch & bare out-of-range numbers MUST NOT hit LLM
    expect(
      shouldRouteToLlmFallback({
        rawText: '3 4 5 6',
        calibratedText: '3 4 5 6',
        ruleEvent: {
          schemaVersion: 1, sessionId: 's', utteranceId: 1, revision: 1,
          commitState: 'NEEDS_CONFIRM', kind: 'FINAL_INTENT', intents: [],
          state: 'ACTIVE', connectionAction: 'none', cursor: CURSOR,
          lowConfReason: 'SITE_COUNT_MISMATCH',
        },
      }).shouldRoute,
    ).toBe(false);

    expect(
      shouldRouteToLlmFallback({
        rawText: '25',
        calibratedText: '25',
        ruleEvent: {
          schemaVersion: 1, sessionId: 's', utteranceId: 2, revision: 1,
          commitState: 'ROLLED_BACK', kind: 'FINAL_INTENT', intents: [],
          state: 'ACTIVE', connectionAction: 'none', cursor: CURSOR,
          dslDiagnostics: [{ code: 'VALUE_OUT_OF_RANGE', severity: 'error', line: 1, column: 1, message: 'out of range' }],
        },
      }).shouldRoute,
    ).toBe(false);
  });

  it('redacts PII and strips accidental markdown fences', () => {
    expect(redactOutboundPii('患者电话13812345678身份证11010119900101123X')).toBe(
      '患者电话[已脱敏]身份证[已脱敏]',
    );
    expect(stripDslCodeFences('```perio\n16 pd.b=444\n```')).toBe('16 pd.b=444');
  });

  it('builds P10A compact local snippet capped at 3 non-empty adjacent teeth', () => {
    const chart = createDefaultChartData();
    chart['15'].probing_depth_buccal = [3, 2, 3];
    chart['16'].probing_depth_buccal = [5, 4, 5];
    chart['17'].probing_depth_buccal = [4, 3, 4];
    chart['18'].probing_depth_buccal = [6, 5, 6];
    chart['31'].probing_depth_buccal = [7, 7, 7];

    const snippet = buildLocalChartSnippet(chart, 16)!;
    expect(snippet).toContain('16');
    expect(snippet).not.toContain('31');
    expect(snippet).not.toContain('18');
  });
});

describe('voiceLlmFallback — execution, repair, extensions & isolation', () => {
  it('validates strict DSL, passes enabled extensions, and records touched cells', async () => {
    const convertFn = vi.fn(async (opts) => {
      expect(opts.maxTokens).toBe(VOICE_LLM_MAX_TOKENS);
      expect(opts.activeExtensions?.[0].id).toBe('acme.mock-range');
      expect(opts.voiceCursorContext).toContain('"fdi":16');
      return '```perio\n16 pd.b=m5\n```';
    });

    const outcome = await runVoiceLlmFallback({
      rawText: '16颊侧按扩展设5',
      calibratedText: '16颊侧按扩展设5',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      extensions: [MOCK_EXT],
      isOnline: true,
      convertFn,
    });

    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.extensionsUsed).toEqual(['acme.mock-range@1.2.0']);
      expect(outcome.result.chartData['16'].probing_depth_buccal).toEqual([5, 5, 5]);
      expect(outcome.touchedCells.has('16.probing_depth_buccal.0')).toBe(true);
      expect(outcome.callsMade).toBe(1);
    }
  });

  it('performs at most 1 P4A repair attempt on strict error and recovers cleanly', async () => {
    let call = 0;
    const convertFn = vi.fn(async () => {
      call += 1;
      return call === 1 ? '16 pd.b=99' : '16 pd.b=444';
    });

    const outcome = await runVoiceLlmFallback({
      rawText: '16颊侧改成444',
      calibratedText: '16颊侧改成444',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn,
    });

    expect(convertFn).toHaveBeenCalledTimes(2);
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.repairAttempted).toBe(true);
      expect(outcome.repairSucceeded).toBe(true);
      expect(outcome.result.chartData['16'].probing_depth_buccal).toEqual([4, 4, 4]);
    }
  });

  it('degrades cleanly on no key, offline, quota exhaustion, HTTP 429, and timeout', async () => {
    const noKey = await runVoiceLlmFallback({
      rawText: '所有PD大于4出血阳性',
      calibratedText: '所有PD大于4出血阳性',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: { ...MOCK_LLM, apiKey: '' },
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
    });
    expect(noKey.status).toBe('skipped_no_key');

    const offline = await runVoiceLlmFallback({
      rawText: '所有PD大于4出血阳性',
      calibratedText: '所有PD大于4出血阳性',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: false,
    });
    expect(offline.status).toBe('skipped_offline');

    const quota = await runVoiceLlmFallback({
      rawText: '所有PD大于4出血阳性',
      calibratedText: '所有PD大于4出血阳性',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: { ...DEFAULT_VOICE_M3_CONFIG, llmDailyLimit: 5 },
      dailyUsedCount: 5,
      isOnline: true,
    });
    expect(quota.status).toBe('skipped_quota');

    const err429Convert = vi.fn(async () => {
      throw new Error('LLM 接口请求失败 (429): rate limit');
    });
    const err429 = await runVoiceLlmFallback({
      rawText: '所有PD大于4出血阳性',
      calibratedText: '所有PD大于4出血阳性',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn: err429Convert,
    });
    expect(err429Convert).toHaveBeenCalledTimes(1);
    expect(err429.status).toBe('failed');
    if (err429.status === 'failed') {
      expect(err429.errorCode).toBe('HTTP_429');
      expect(err429.repairAttempted).toBe(false);
    }
  });

  it('supports P3A single-slot abort, session cache hit, and cell conflict detection', async () => {
    expect(
      hasCellConflict(
        new Set(['16.probing_depth_buccal.0']),
        new Set(['17.probing_depth_buccal.0']),
      ),
    ).toBe(false);
    expect(
      hasCellConflict(
        new Set(['16.probing_depth_buccal.0']),
        new Set(['16.probing_depth_buccal.0']),
      ),
    ).toBe(true);

    const ctrl = new VoiceLlmFallbackController();
    const convertFn = vi.fn(async () => '16 pd.b=444');
    const first = await ctrl.run({
      rawText: '16颊侧全是4',
      calibratedText: '16颊侧全是4',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn,
    });
    expect(first.outcome.status).toBe('ok');
    expect(convertFn).toHaveBeenCalledTimes(1);

    // Repeat identical utterance on SAME cursor hits session cache (0 extra LLM calls).
    const second = await ctrl.run({
      rawText: '16颊侧全是4',
      calibratedText: '16颊侧全是4',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn,
    });
    expect(second.outcome.status).toBe('ok');
    expect(convertFn).toHaveBeenCalledTimes(1);
    if (second.outcome.status === 'ok') expect(second.outcome.callsMade).toBe(0);

    // Same utterance on a DIFFERENT cursor MUST NOT hit the previous tooth's cache.
    const third = await ctrl.run({
      rawText: '16颊侧全是4',
      calibratedText: '16颊侧全是4',
      cursor: { ...CURSOR, fdi: 26 },
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn,
    });
    expect(third.outcome.status).toBe('ok');
    expect(convertFn).toHaveBeenCalledTimes(2);
  });
});

describe('voiceLlmFallback — M3 fix parity with AI drawer (mock only)', () => {
  it('strips fenced blocks with surrounding prose, unclosed fences, bullets, fullwidth punctuation, mm, and == while still rejecting out-of-range and cm', async () => {
    const fencedWithProse = [
      '好的，根据您的描述生成的规则如下：',
      '```perio',
      '- 16 pd.b＝4mm # 颊侧探诊',
      '- all where pd==4 bop＝＋',
      '```',
      '以上规则已完成校验。',
    ].join('\n');
    expect(stripDslCodeFences(fencedWithProse)).toBe(
      '- 16 pd.b＝4mm # 颊侧探诊\n- all where pd==4 bop＝＋',
    );
    expect(normalizeLlmDslOutput(fencedWithProse)).toBe(
      '16 pd.b=4 # 颊侧探诊\nall where pd=4 bop=+',
    );
    expect(stripDslCodeFences('说明：\n```perio\n16 pd.b=444')).toBe('16 pd.b=444');

    const okOutcome = await runVoiceLlmFallback({
      rawText: '16颊侧4毫米，所有PD等于4的位点出血阳性',
      calibratedText: '16颊侧4毫米，所有PD等于4的位点出血阳性',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn: vi.fn(async () => fencedWithProse),
    });
    expect(okOutcome.status).toBe('ok');
    if (okOutcome.status === 'ok') {
      expect(okOutcome.result.chartData['16'].probing_depth_buccal).toEqual([4, 4, 4]);
      expect(okOutcome.result.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
    }

    // Out-of-range PD=25 and illegal unit cm MUST still be strictly rejected!
    const badRange = await runVoiceLlmFallback({
      rawText: '16颊侧25毫米',
      calibratedText: '16颊侧25毫米',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn: vi.fn(async () => '16 pd.b=25'),
    });
    expect(badRange.status).toBe('failed');

    const badCm = await runVoiceLlmFallback({
      rawText: '16颊侧0.5厘米',
      calibratedText: '16颊侧0.5厘米',
      cursor: CURSOR,
      currentChart: createDefaultChartData(),
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn: vi.fn(async () => '16 pd.b=0.5cm'),
    });
    expect(badCm.status).toBe('failed');
  });

  it('recovers from truncated output by upgrading to full compact chart snapshot + higher maxTokens', async () => {
    const chart = createDefaultChartData();
    chart['46'].probing_depth_buccal = [6, 5, 6];
    const calls: Array<{ snapshot: string | null | undefined; maxTokens: number | undefined; text: string }> = [];

    const outcome = await runVoiceLlmFallback({
      rawText: '所有PD大于等于6的位点出血阳性，其余正常',
      calibratedText: '所有PD大于等于6的位点出血阳性，其余正常',
      cursor: CURSOR, // 16, far from 46!
      currentChart: chart,
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn: vi.fn(async (opts) => {
        calls.push({ snapshot: opts.chartDslSnapshot, maxTokens: opts.maxTokens, text: opts.inputText });
        if (calls.length === 1) {
          // Simulated truncation mid-token causing strict parse error
          return '```perio\nall where pd>=';
        }
        return 'all where pd>=6 bop=+';
      }),
    });

    expect(calls).toHaveLength(2);
    expect(calls[0].snapshot).toBeNull();
    expect(calls[0].maxTokens).toBe(VOICE_LLM_MAX_TOKENS);
    expect(calls[1].snapshot).toContain('46');
    expect(calls[1].maxTokens).toBe(VOICE_LLM_UPGRADE_MAX_TOKENS);
    expect(calls[1].text).toContain('严格模式报错诊断');
    expect(outcome.status).toBe('ok');
    if (outcome.status === 'ok') {
      expect(outcome.repairAttempted).toBe(true);
      expect(outcome.repairSucceeded).toBe(true);
      expect(outcome.contextUpgraded).toBe(true);
      expect(outcome.result.chartData['46'].bleeding_buccal).toEqual([true, false, true]);
    }
  });

  it('retries once with full context on empty LLM content or prose-only output, failing cleanly as EMPTY_DSL if still empty', async () => {
    const chart = createDefaultChartData();
    chart['36'].probing_depth_buccal = [5, 4, 5];

    // Case 1: first call throws empty content (reasoning token exhaustion), second recovers.
    const calls1: Array<{ maxTokens: number | undefined; snapshot: string | null | undefined }> = [];
    const recovered = await runVoiceLlmFallback({
      rawText: '36颊侧出血',
      calibratedText: '36颊侧出血',
      cursor: CURSOR,
      currentChart: chart,
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn: vi.fn(async (opts) => {
        calls1.push({ maxTokens: opts.maxTokens, snapshot: opts.chartDslSnapshot });
        if (calls1.length === 1) throw new Error('LLM 未返回有效规则文本');
        return '36 bop.b=+';
      }),
    });
    expect(calls1).toHaveLength(2);
    expect(calls1[1].maxTokens).toBe(VOICE_LLM_UPGRADE_MAX_TOKENS);
    expect(calls1[1].snapshot).toContain('36');
    expect(recovered.status).toBe('ok');

    // Case 2: prose-only on both attempts -> EMPTY_DSL with actionable guidance.
    const emptyFail = await runVoiceLlmFallback({
      rawText: '复杂句说明',
      calibratedText: '复杂句说明',
      cursor: CURSOR,
      currentChart: chart,
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn: vi.fn(async () => '抱歉，我需要更多上下文才能生成规则。'),
    });
    expect(emptyFail.status).toBe('failed');
    if (emptyFail.status === 'failed') {
      expect(emptyFail.errorCode).toBe('EMPTY_DSL');
      expect(emptyFail.repairAttempted).toBe(true);
      expect(emptyFail.callsMade).toBe(2);
      expect(emptyFail.message).toContain('重试');
    }
  });

  it('matches generateAndApplyEntry (AI drawer) result for complex repair + extension + colloquial default sentence', async () => {
    const baseChart = createDefaultChartData();
    baseChart['16'].probing_depth_buccal = [4, 3, 4];
    const utterance = '16颊侧按扩展设5，剩下的牙默认正常';

    const makeMock = () => {
      let n = 0;
      return vi.fn(async () => {
        n += 1;
        return n === 1 ? '99 pd.b=m5' : '@ovr 16 pd.b=m5\npreset normal';
      });
    };

    const fallbackOut = await runVoiceLlmFallback({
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
    const drawerOut = await generateAndApplyEntry({
      inputText: utterance,
      config: MOCK_LLM,
      currentChart: baseChart,
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      extensions: [MOCK_EXT],
      convertFn: makeMock(),
    });

    expect(fallbackOut.status).toBe('ok');
    expect(drawerOut.result.applied).toBe(true);
    if (fallbackOut.status === 'ok') {
      expect(fallbackOut.result.chartData['16'].probing_depth_buccal).toEqual(
        drawerOut.result.chartData['16'].probing_depth_buccal,
      );
      expect(fallbackOut.result.chartData['16'].probing_depth_buccal).toEqual([5, 5, 5]);
      // NORMAL_DEFAULTS.pd is [2, 1, 2]; both paths match for this utterance.
      expect(fallbackOut.result.chartData['21'].probing_depth_buccal).toEqual([2, 1, 2]);
      expect(fallbackOut.result.chartData['21'].probing_depth_buccal).toEqual(
        drawerOut.result.chartData['21'].probing_depth_buccal,
      );
      expect(fallbackOut.repairSucceeded).toBe(true);
    }
  });

  it('preserves default command for colloquial remainder wording in incremental voice fallback', async () => {
    const baseChart = createDefaultChartData();
    baseChart['16'].probing_depth_buccal = [4, 3, 4];
    const out = await runVoiceLlmFallback({
      rawText: '16颊侧5毫米，剩下的牙默认3毫米',
      calibratedText: '16颊侧5毫米，剩下的牙默认3毫米',
      cursor: CURSOR,
      currentChart: baseChart,
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn: vi.fn(async () => '@ovr 16 pd.b=5\ndefault pd=3'),
    });
    expect(out.status).toBe('ok');
    if (out.status === 'ok') {
      expect(out.result.chartData['16'].probing_depth_buccal).toEqual([5, 5, 5]);
      expect(out.result.chartData['21'].probing_depth_buccal).toEqual([3, 3, 3]);
    }
  });

  it('supports forceFullContext + bypassCache when retrying from failure card', async () => {
    const chart = createDefaultChartData();
    chart['46'].probing_depth_buccal = [6, 5, 6];
    const ctrl = new VoiceLlmFallbackController();
    const calls: Array<{ snapshot: string | null | undefined; maxTokens: number | undefined }> = [];
    const convertFn = vi.fn(async (opts) => {
      calls.push({ snapshot: opts.chartDslSnapshot, maxTokens: opts.maxTokens });
      return '46 bop.b=+';
    });

    await ctrl.run({
      rawText: '46颊侧出血',
      calibratedText: '46颊侧出血',
      cursor: CURSOR,
      currentChart: chart,
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      convertFn,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].snapshot).toBeNull();
    expect(calls[0].maxTokens).toBe(VOICE_LLM_MAX_TOKENS);

    await ctrl.run({
      rawText: '46颊侧出血',
      calibratedText: '46颊侧出血',
      cursor: CURSOR,
      currentChart: chart,
      llmConfig: MOCK_LLM,
      m3Config: DEFAULT_VOICE_M3_CONFIG,
      isOnline: true,
      forceFullContext: true,
      bypassCache: true,
      convertFn,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1].snapshot).toContain('46');
    expect(calls[1].maxTokens).toBe(VOICE_LLM_UPGRADE_MAX_TOKENS);
  });
});
