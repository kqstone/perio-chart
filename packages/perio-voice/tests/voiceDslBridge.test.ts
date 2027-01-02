import { describe, expect, it } from 'vitest';
import {
  applyPerioDsl,
  cloneChartData,
  parsePerioDsl,
  serializeChartToDsl,
} from '@kqstone/perio-chart/dsl';
import { createDefaultChartData } from '@kqstone/perio-chart';
import { VoiceSessionEngine } from '../src/engine/voice';
import {
  applyVoiceOpsViaDsl,
  compileVoiceOpsToDsl,
  compressVoiceTeethExpr,
} from '../src/engine/voiceDslBridge';

const LEGACY_ALIAS_RE = /\b(?:REC|PLQ|PCR|TM|FI|KMW)\b/i;

function assertValidVoiceDsl(dslText: string | undefined, preChart: ReturnType<typeof createDefaultChartData>, actualChart: ReturnType<typeof createDefaultChartData>) {
  expect(dslText).toBeTruthy();
  const text = dslText!;
  // Decision 2B: no legacy aliases ever emitted.
  expect(text).not.toMatch(LEGACY_ALIAS_RE);
  // Decision 6A: every directional seq explicitly declares @d2m or @m2d.
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (/^(?:@(?:ovr|keep)\s+)?seq\s+(?:pd|gm|bop|sup)\b/i.test(trimmed)) {
      expect(trimmed).toMatch(/@(?:d2m|m2d)\b/);
    }
  }
  const parsed = parsePerioDsl(text, { mode: 'strict' });
  expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

  const replayed = applyPerioDsl(text, { baseChart: preChart, mode: 'strict', extensions: [] });
  expect(replayed.applied).toBe(true);
  expect(replayed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  expect(replayed.chartData).toEqual(actualChart);
}

describe('voiceDslBridge compilation & teeth compression', () => {
  it('compresses unordered and ordered tooth expressions accurately', () => {
    expect(compressVoiceTeethExpr([18, 17, 16, 15], true)).toBe('18-15');
    expect(compressVoiceTeethExpr([21, 22, 23, 25], true)).toBe('21-23,25');
    expect(compressVoiceTeethExpr([18, 16, 17], true)).toBe('18,16-17');
    expect(compressVoiceTeethExpr([11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27, 28], false)).toBe('upper');
    expect(compressVoiceTeethExpr([31, 32, 33, 34, 35, 36, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48], false)).toBe('lower');
    expect(compressVoiceTeethExpr([16, 17, 18, 26, 27], false)).toBe('16-18,26,27');
  });

  it('rejects out-of-range values strictly without silent clamping', () => {
    const base = createDefaultChartData();
    const ktwRes = applyVoiceOpsViaDsl(
      [{ kind: 'valued_sites', writes: [{ fdi: 16, side: 'buccal', siteIndex: 1, metric: 'KTW', value: 18 }] }],
      base,
    );
    expect(ktwRes.result.applied).toBe(false);
    expect(ktwRes.result.diagnostics.some((d) => d.severity === 'error' && d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);
    expect(ktwRes.result.chartData['16'].keratinized_tissue_width).toBeNull();

    const pdRes = applyVoiceOpsViaDsl(
      [{ kind: 'valued_sites', writes: [{ fdi: 16, side: 'buccal', siteIndex: 0, metric: 'PD', value: 20 }] }],
      base,
    );
    expect(pdRes.result.applied).toBe(false);
    expect(pdRes.result.diagnostics.some((d) => d.severity === 'error' && d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);

    const mobRes = applyVoiceOpsViaDsl(
      [{ kind: 'valued_sites', writes: [{ fdi: 16, side: 'buccal', siteIndex: 0, metric: 'MOB', value: 4 }] }],
      base,
    );
    expect(mobRes.result.applied).toBe(false);
    expect(mobRes.result.diagnostics.some((d) => d.severity === 'error' && d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);
  });

  it('rejects FURC writes on implants and single-root teeth via DSL core', () => {
    const base = createDefaultChartData();
    base['16'].tooth_type = 'implant';
    const implantRes = applyVoiceOpsViaDsl(
      [{ kind: 'valued_sites', writes: [{ fdi: 16, side: 'buccal', siteIndex: 0, metric: 'FURC', value: 2 }] }],
      base,
    );
    expect(implantRes.result.applied).toBe(false);
    expect(implantRes.result.diagnostics.some((d) => d.severity === 'error' && d.code === 'IMPLANT_FURC_BLOCKED')).toBe(true);

    const anteriorRes = applyVoiceOpsViaDsl(
      [{ kind: 'valued_sites', writes: [{ fdi: 11, side: 'buccal', siteIndex: 0, metric: 'FURC', value: 1 }] }],
      base,
    );
    expect(anteriorRes.result.applied).toBe(false);
    expect(anteriorRes.result.diagnostics.some((d) => d.severity === 'error' && d.code === 'SINGLE_ROOT_FURC_BLOCKED')).toBe(true);
  });

  it('preserves upper molar palatal FURC ML vs DL separately', () => {
    const base = createDefaultChartData();
    const { dslText, result } = applyVoiceOpsViaDsl(
      [{ kind: 'valued_sites', writes: [{ fdi: 16, side: 'lingual', siteIndex: 1, metric: 'FURC', value: 2 }] }],
      base,
    );
    expect(dslText).toBe('16 furc.dl=2');
    expect(result.applied).toBe(true);
    expect(result.chartData['16'].furcation_lingual).toEqual([null, 2]);
  });

  it('emits @ovr only when target cell already holds a different value', () => {
    const base = createDefaultChartData();
    const blankCompile = compileVoiceOpsToDsl(
      [{ kind: 'valued_sites', writes: [{ fdi: 16, side: 'buccal', siteIndex: 2, metric: 'PD', value: 4 }] }],
      base,
    );
    expect(blankCompile.dslText).toBe('16 pd.db=4');

    base['16'].probing_depth_buccal = [null, null, 6];
    const ovrCompile = compileVoiceOpsToDsl(
      [{ kind: 'valued_sites', writes: [{ fdi: 16, side: 'buccal', siteIndex: 2, metric: 'PD', value: 4 }] }],
      base,
    );
    expect(ovrCompile.dslText).toBe('@ovr 16 pd.db=4');
  });
});

describe('VoiceSessionEngine PerioDSL 2.0 integration', () => {
  it('emits strict, replay-equivalent DSL for every write intent category', () => {
    const e = new VoiceSessionEngine();
    e.activate();

    const step = (text: string) => {
      const pre = cloneChartData(e.chart);
      const ev = e.feedFinal(text);
      assertValidVoiceDsl(ev.dslText, pre, e.chart);
      return ev;
    };

    // MARK_TOOTH_TYPE
    const evMiss = step('右上八缺失');
    expect(evMiss.dslText).toContain('18 missing');
    const evImp = step('左上六种植体');
    expect(evImp.dslText).toContain('26 implant');

    // FILL_SEQUENCE PD (explicit @d2m)
    e.feedFinal('右上颊侧探诊深度');
    const evPd = step('345 632');
    expect(evPd.dslText).toContain('seq pd 17-16 b @d2m: 345 632');

    // FILL_SEQUENCE negative GM (CSV triple)
    e.feedFinal('右上颊侧牙龈退缩');
    const evGm = step('负二负一零');
    expect(evGm.dslText).toContain('@d2m: -2,-1,0');

    // FILL_RANGE BOP
    const evRange = step('右上一到右上五腭侧出血都是101');
    expect(evRange.dslText).toContain('bop.l=');

    // SET_LIST_SITE (SUP, no default emitted -> unreported stays null)
    const evSup = step('溢脓右上六颊侧远中');
    expect(evSup.dslText).toBe('sup + 16.db');
    expect(e.chart['17'].suppuration_buccal).toBeNull();

    // FILL_LIST_DEFAULT (explicit sentence only)
    const evListDef = step('其他位点阴性');
    expect(evListDef.dslText).toBe('default sup=-');

    // SET_LIST_VALUE (PI lingual preserves null on buccal)
    const evPi = step('菌斑右上七舌侧中央');
    expect(evPi.dslText).toBe('pi + 17.l');
    expect(e.chart['17'].plaque).toEqual([null, null, null, true]);

    // FILL_DEFAULT (PI buccal only, uses @keep when not inside an active PI exception list)
    const ePi = new VoiceSessionEngine();
    ePi.activate();
    ePi.feedFinal('右上颊侧菌斑');
    const prePi = cloneChartData(ePi.chart);
    const evPiDef = ePi.feedFinal('其他都是零');
    assertValidVoiceDsl(evPiDef.dslText, prePi, ePi.chart);
    expect(evPiDef.dslText).toContain('@keep');
    expect(evPiDef.dslText).toContain('pi.m=-');
    expect(ePi.chart['17'].plaque).toEqual([false, false, false, null]);

    // SET_MOB_TOOTH + jaw-scoped FILL_DEFAULT
    step('松动度右上六二度');
    const evMobDef = step('上颌其余的牙齿都是一度');
    expect(evMobDef.dslText).toContain('default 11-17,21-28 mob=1');
    expect(e.chart['31'].mobility).toBeNull();

    // SET_LIST_VALUE FURC upper molar palatal DL
    const evFurc = step('根分叉右上七舌侧远中二度');
    expect(evFurc.dslText).toBe('17 furc.dl=2');
    expect(e.chart['17'].furcation_lingual).toEqual([null, 2]);

    // KTW sequential
    e.feedFinal('角化龈宽度');
    const evKtw = step('3 4');
    expect(evKtw.dslText).toContain('seq ktw 17-16: 3 4');

    // CORRECT_TARGET (@ovr)
    const evCorr = step('17颊侧探诊深度改成455');
    expect(evCorr.dslText).toMatch(/^@ovr /);
    expect(e.chart['17'].probing_depth_buccal).toEqual([5, 5, 4]);

    // CORRECT_LAST (@ovr)
    const evCorrLast = step('不对是5');
    expect(evCorrLast.dslText).toMatch(/^@ovr /);
  });

  it('never emits DSL for control or query utterances (Decision 4A)', () => {
    const e = new VoiceSessionEngine();
    expect(e.feedFinal('小周小周').dslText).toBeUndefined();
    expect(e.feedFinal('右上颊侧探诊深度').dslText).toBeUndefined();
    const w = e.feedFinal('三四五');
    expect(w.dslText).toBeTruthy();
    expect(e.feedFinal('右上八颊侧探诊深度多少').dslText).toBeUndefined();
    expect(e.feedFinal('撤销').dslText).toBeUndefined();
    expect(e.feedFinal('重做').dslText).toBeUndefined();
    expect(e.feedFinal('暂停').dslText).toBeUndefined();
    expect(e.feedFinal('小周继续').dslText).toBeUndefined();
    expect(e.autoPause()?.dslText).toBeUndefined();
    e.activate();
    expect(e.feedFinal('结束录入').dslText).toBeUndefined();
  });

  it('round-trips voice-dictated charts idempotently in Flat and Compact Canonical DSL', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上八缺失');
    e.feedFinal('左上六种植体');
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('345 10,4,6');
    e.feedFinal('右上颊侧牙龈退缩');
    e.feedFinal('负二负一零');
    e.feedFinal('探诊出血右上七颊侧远中');
    e.feedFinal('菌斑右上七舌侧中央');
    e.feedFinal('根分叉右上七舌侧远中二度');
    e.feedFinal('角化龈宽度');
    e.feedFinal('0 3');

    for (const compact of [false, true]) {
      const exported = e.exportDsl({ compact });
      expect(exported).toContain('@perio 2');
      expect(exported).not.toMatch(LEGACY_ALIAS_RE);
      const reapplied = applyPerioDsl(exported, { mode: 'strict', extensions: [] });
      expect(reapplied.applied).toBe(true);
      expect(reapplied.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(reapplied.chartData).toEqual(e.chart);
      expect(serializeChartToDsl(reapplied.chartData, { compact })).toBe(exported);
    }
  });

  it('handles partial previews via DSL without mutating chart, undo stack, or audit log', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    const preAuditLen = e.getAuditLog().length;
    const preChart = cloneChartData(e.chart);

    const preview = e.previewPartial('345');
    expect(preview.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);
    expect(preview.event.dslText).toBe('seq pd 18 b @d2m: 345');
    // Committed state untouched
    expect(e.chart).toEqual(preChart);
    expect(e.getAuditLog()).toHaveLength(preAuditLen);
  });

  it('preserves undo/redo with lastWrites and records PII-free DSL audit trail', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    const f1 = e.feedFinal('345');
    expect(f1.dslPatches?.length).toBe(3);

    const u = e.feedFinal('撤销');
    expect(u.kind).toBe('ROLLBACK');
    expect(u.dslText).toBeUndefined();
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);

    const r = e.feedFinal('重做');
    expect(r.kind).toBe('ROLLBACK');
    expect(r.dslText).toBeUndefined();
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);

    const log = e.getAuditLog();
    expect(log.map((x) => x.kind)).toEqual(['apply', 'undo', 'redo']);
    expect(log[0]).toMatchObject({
      dslSource: 'voice',
      dslVersion: 2,
      dslText: 'seq pd 18 b @d2m: 345',
      patchCount: 3,
      affectedTeeth: [18],
      extensionsUsed: [],
    });
    expect(JSON.stringify(log)).not.toMatch(/patient|apiKey|sk-/i);
  });

  it('atomically rejects invalid out-of-range utterances without moving cursor', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('角化龈宽度');
    const preCursor = { ...e.cursor };
    // Negative KTW passes speech number parsing and reaches DSL core, which rejects it strictly.
    const ev = e.feedFinal('负一');
    expect(ev.commitState).toBe('ROLLED_BACK');
    expect(ev.dslDiagnostics?.some((d) => d.severity === 'error' && d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);
    expect(e.chart['18'].keratinized_tissue_width).toBeNull();
    expect(e.cursor).toEqual(preCursor);
    expect(e.getAuditLog().some((x) => x.kind === 'rejected')).toBe(true);
  });

  it('never executes extension syntax in continuous voice core path', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    const ev = e.feedFinal('5-8~s');
    // No extension mounted; audit never records any extension.
    expect(e.getAuditLog().every((x) => x.extensionsUsed.length === 0)).toBe(true);
    expect(ev.dslText ?? '').not.toContain('~s');
  });

  it('compiles separated two-digit PD and negative GM triples accurately via PerioDSL 2.0', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上八缺失');
    e.feedFinal('右上颊侧探诊深度');
    const prePd = cloneChartData(e.chart);
    const evPd = e.feedFinal('345 10,4,6');
    assertValidVoiceDsl(evPd.dslText, prePd, e.chart);
    expect(evPd.dslText).toBe('seq pd 17-16 b @d2m: 345 10,4,6');
    expect(e.chart['17'].probing_depth_buccal).toEqual([5, 4, 3]);
    expect(e.chart['16'].probing_depth_buccal).toEqual([6, 4, 10]);
    expect(e.chart['15'].probing_depth_buccal).toEqual([null, null, null]);

    e.feedFinal('右上颊侧牙龈退缩');
    const preGm = cloneChartData(e.chart);
    const evGm = e.feedFinal('负十二 负十 零');
    assertValidVoiceDsl(evGm.dslText, preGm, e.chart);
    expect(evGm.dslText).toBe('seq gm 17 b @d2m: -12,-10,0');
    expect(e.chart['17'].recession_buccal).toEqual([0, -10, -12]);
  });
});
