import { describe, expect, it, vi } from 'vitest';
import {
  createDefaultChartData,
  createDefaultToothData,
} from '@kqstone/perio-chart';
import {
  GM_SIGN_CONTRACT,
  TOOTH_GROUPS,
  applyPerioDsl as applyDsl,
  extractChartTypeSummary,
  formatGmSignPromptRule,
  normalizeGmValue,
  parsePerioDsl as parseDsl,
  parseToothSpec,
  serializeChartToDsl,
} from '@kqstone/perio-chart/dsl';
import { buildPerioLlmSystemPrompt } from '../src/llm/promptBuilder';
import { generateAndApplyEntry } from '../src/llm/applyVoiceEntry';

describe('semantic tooth groups and exclusions', () => {
  it('expands all!wisdom and semantic groups with ! exclusions', () => {
    const warnings: string[] = [];
    const teeth = parseToothSpec('all!wisdom', warnings);
    expect(warnings).toEqual([]);
    expect(teeth).toHaveLength(28);
    for (const w of [18, 28, 38, 48]) expect(teeth).not.toContain(w);
    expect(parseToothSpec('molars!wisdom', warnings)).toEqual([16, 17, 26, 27, 36, 37, 46, 47]);
    expect(parseToothSpec('anterior', warnings)).toEqual([...TOOTH_GROUPS.ANTERIOR]);
    expect(parseToothSpec('all!18!28!38!48', warnings)).toHaveLength(28);
    expect(parseToothSpec('q1!17-18', warnings)).toEqual([11, 12, 13, 14, 15, 16]);
  });

  it('warns when exclusion empties tooth set', () => {
    const warnings: string[] = [];
    expect(parseToothSpec('18!18', warnings)).toEqual([]);
    expect(warnings.some((w) => w.includes('为空'))).toBe(true);
  });
});

describe('blank (_) vs true zero (0) and tri-state BOP/PI/SUP', () => {
  it('distinguishes explicit _ from 0 and protects _ from default refill', () => {
    const res = applyDsl([
      '16 pd.b=_ pd.l=0',
      '17 pd=4,_,0/0,_,4 gm.b=_,0,-2',
      'default pd=2',
    ].join('\n'));
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['16'].probing_depth_lingual).toEqual([0, 0, 0]);
    expect(res.chartData['17'].probing_depth_buccal).toEqual([4, null, 0]);
    expect(res.chartData['17'].probing_depth_lingual).toEqual([0, null, 4]);
    expect(res.chartData['17'].recession_buccal).toEqual([null, 0, -2]);
  });

  it('supports BOP/SUP/PI masks and side-level clear', () => {
    const base = createDefaultChartData();
    base['16'] = {
      ...createDefaultToothData(),
      bleeding_buccal: [false, true, true],
      plaque: [true, true, true, true],
    };
    const keepRes = applyDsl('16 bop.mb=+ bop.db=-', { baseChart: base });
    expect(keepRes.applied).toBe(true);
    expect(keepRes.chartData['16'].bleeding_buccal).toEqual([false, true, true]);
    expect(keepRes.diagnostics.some((d) => d.code === 'KEEP_SKIPPED')).toBe(true);

    const ovrRes = applyDsl('@ovr 16 bop.mb=+ bop.db=- pi=+-_-', { baseChart: base });
    expect(ovrRes.applied).toBe(true);
    expect(ovrRes.chartData['16'].bleeding_buccal).toEqual([true, true, false]);
    expect(ovrRes.chartData['16'].plaque).toEqual([true, false, null, false]);

    const clrRes = applyDsl('@ovr 16 bop.b=_ pi.m=_', { baseChart: ovrRes.chartData });
    expect(clrRes.applied).toBe(true);
    expect(clrRes.chartData['16'].bleeding_buccal).toBeNull();
    expect(clrRes.chartData['16'].plaque).toEqual([null, false, null, false]);
  });
});

describe('SKIP and deterministic @keep/@ovr', () => {
  it('blocks explicit rules and defaults on skipped teeth', () => {
    const res = applyDsl(['16 pd.prox=5', 'skip 16', 'skip 17', 'default pd=2'].join('\n'));
    expect(res.applied).toBe(true);
    expect(res.chartData['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(res.chartData['11'].probing_depth_buccal[0]).toBe(2);
    expect(res.diagnostics.some((d) => d.code === 'SKIP_BLOCKED' && d.tooth === 16)).toBe(true);
  });
});

describe('clinical safety gates & GM sign contract', () => {
  it('blocks out-of-range values, decimals, cm units, and single-root FURC atomically', () => {
    for (const line of ['16 pd.b=34', '16 pd.b=1.5cm', '16 pd.b=-1', '16 gm.b=-25', '16 mob=4', '16 furc.b=5', '11 furc.b=2', '16 pd.b=4.5']) {
      const res = applyDsl(line);
      expect(res.applied, line).toBe(false);
      expect(res.diagnostics.some((d) => d.severity === 'error'), line).toBe(true);
    }

    expect(GM_SIGN_CONTRACT.formula).toBe('CAL = PD + GM');
    expect(formatGmSignPromptRule()).toContain(GM_SIGN_CONTRACT.positiveLabel);
    expect(normalizeGmValue(-0.2)).toBe(0);
    expect(Object.is(normalizeGmValue(-0.2), -0)).toBe(false);
  });
});

describe('1-shot diagnostic repair loop in generateAndApplyEntry', () => {
  it('does NOT retry when first output has zero errors', async () => {
    const convertFn = vi.fn(async () => '16 pd.b=455');
    const out = await generateAndApplyEntry({
      inputText: '16颊侧4、5、5毫米',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      convertFn,
    });
    expect(convertFn).toHaveBeenCalledTimes(1);
    expect(out.repairAttempted).toBe(false);
    expect(out.result.chartData['16'].probing_depth_buccal).toEqual([4, 5, 5]);
  });

  it('retries once with line:col + expected/actual/fix diagnostics and adopts repaired DSL', async () => {
    const convertFn = vi
      .fn()
      .mockResolvedValueOnce('16 pd.db=20\n16 bop.b=+')
      .mockResolvedValueOnce('16 pd.db=6\n16 bop.b=+');

    const out = await generateAndApplyEntry({
      inputText: '16远颊6毫米颊侧出血',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      convertFn,
    });
    expect(convertFn).toHaveBeenCalledTimes(2);
    expect(convertFn.mock.calls[1][0].inputText).toContain('VALUE_OUT_OF_RANGE');
    expect(convertFn.mock.calls[1][0].inputText).toContain('actual="20"');
    expect(convertFn.mock.calls[1][0].inputText).toContain('expected=');
    expect(convertFn.mock.calls[1][0].inputText).toContain('fix=');
    expect(out.repairAttempted).toBe(true);
    expect(out.repairSucceeded).toBe(true);
    expect(out.result.chartData['16'].probing_depth_buccal[2]).toBe(6);
    expect(out.result.chartData['16'].bleeding_buccal).toEqual([true, true, true]);
  });

  it('caps repair at 1 retry and degrades gracefully on exception', async () => {
    const convertFn = vi
      .fn()
      .mockResolvedValueOnce('16 pd.db=20')
      .mockRejectedValueOnce(new Error('network timeout'));

    const out = await generateAndApplyEntry({
      inputText: '16远颊异常',
      config: {} as never,
      currentChart: createDefaultChartData(),
      autoFillUnmentionedTeeth: false,
      autoFillMentionedSites: false,
      convertFn,
    });
    expect(convertFn).toHaveBeenCalledTimes(2);
    expect(out.repairAttempted).toBe(true);
    expect(out.repairSucceeded).toBe(false);
    expect(out.result.applied).toBe(false);
  });
});

describe('relative delta (+= / -=) & Compact token budget regression', () => {
  it('supports deterministic relative delta and rejects negative magnitude', () => {
    const base = createDefaultChartData();
    base['11'].probing_depth_buccal = [6, 5, 7];
    base['11'].probing_depth_lingual = [6, null, 4];

    const dec = applyDsl('@ovr 11 pd-=2', { baseChart: base });
    expect(dec.applied).toBe(true);
    expect(dec.chartData['11'].probing_depth_buccal).toEqual([4, 3, 5]);
    expect(dec.chartData['11'].probing_depth_lingual).toEqual([4, null, 2]);

    const bad = parseDsl('11 pd-=-2');
    expect(bad.diagnostics.some((d) => d.severity === 'error')).toBe(true);
  });

  it('keeps Compact Canonical full 32-tooth summary <= 1100 chars and prompt reflects chart summary', () => {
    const chart = createDefaultChartData();
    for (const fdi of [18, 28, 38, 48]) chart[String(fdi)].tooth_type = 'missing';
    chart['26'].tooth_type = 'implant';
    for (const [k, t] of Object.entries(chart)) {
      if (t.tooth_type === 'missing') continue;
      t.probing_depth_buccal = [3, 2, 3];
      t.probing_depth_lingual = [3, 2, 3];
      t.recession_buccal = [-2, -1, -2];
      t.recession_lingual = [-2, -1, -2];
      t.bleeding_buccal = [false, false, false];
      t.bleeding_lingual = [false, false, false];
      t.suppuration_buccal = [false, false, false];
      t.suppuration_lingual = [false, false, false];
      t.plaque = [false, false, false, false];
      t.mobility = 0;
      t.keratinized_tissue_width = k === '26' ? 0 : 4;
    }

    const compact = serializeChartToDsl(chart, { compact: true });
    expect(compact.length).toBeLessThanOrEqual(1100);

    const summary = extractChartTypeSummary(chart);
    expect(summary.missing).toEqual([18, 28, 48, 38]);
    expect(summary.implant).toEqual([26]);
    const prompt = buildPerioLlmSystemPrompt({ currentChart: chart, incremental: true });
    expect(prompt).toContain('缺失牙：18, 28, 48, 38');
    expect(prompt).toContain('种植体：26');
    expect(prompt).toContain('增量默认 @keep');
  });
});
