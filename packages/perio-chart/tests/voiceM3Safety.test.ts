import { describe, expect, it } from 'vitest';
import type { DslExtension } from '../src/dsl';
import {
  VOICE_CONFIRM_TIMEOUT_MS,
  VoiceSessionEngine,
  assessVoiceWriteRisk,
  buildVoiceTtsAnnouncement,
  buildVoiceTtsSystemAlert,
  createDefaultChartData,
  detectLowConfidenceSignal,
  matchCancelCommand,
  matchConfirmCommand,
  parseVoiceUtterance,
} from '../src/index';

describe('voice M3 safety kernel — low-confidence suspend (P7A)', () => {
  it('allows normal 1-2 digit split utterances without suspending', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');

    const ev1 = e.feedFinal('3');
    expect(ev1.commitState).toBe('COMMITTED');
    expect(e.pendingConfirm).toBeNull();
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, 3]);
    expect(e.cursor.siteIndex).toBe(1);

    const ev2 = e.feedFinal('4 5');
    expect(ev2.commitState).toBe('COMMITTED');
    expect(e.pendingConfirm).toBeNull();
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);
    expect(e.cursor.fdi).toBe(17);
  });

  it('suspends on cross-tooth remainder mismatch and long number bursts, freezing cursor', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    const preCursor = { ...e.cursor };

    const ev4 = e.feedFinal('3 4 5 6');
    expect(ev4.commitState).toBe('NEEDS_CONFIRM');
    expect(ev4.lowConfReason).toBe('SITE_COUNT_MISMATCH');
    expect(ev4.pendingAction?.kind).toBe('low_confidence');
    expect(e.cursor).toEqual(preCursor);
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);

    // Smart re-dictation supersedes low_confidence pending and commits cleanly.
    const evRetry = e.feedFinal('3 4 5');
    expect(evRetry.commitState).toBe('COMMITTED');
    expect(e.pendingConfirm).toBeNull();
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);
    expect(e.cursor.fdi).toBe(17);

    // >= 10 values triggers LONG_NUMBER_BURST
    const evBurst = e.feedFinal('3 3 3 4 4 4 5 5 5 6');
    expect(evBurst.commitState).toBe('NEEDS_CONFIRM');
    expect(evBurst.lowConfReason).toBe('LONG_NUMBER_BURST');
    expect(e.cursor.fdi).toBe(17);
  });

  it('supports cancel and timeout expiry on pending low-confidence suspend', () => {
    const e = new VoiceSessionEngine();
    e.activate(1000);
    e.feedFinal('右上颊侧探诊深度', 1000);
    e.feedFinal('3 4 5 6', 1000);
    expect(e.pendingConfirm).not.toBeNull();

    const cancelEv = e.feedFinal('重报', 2000);
    expect(cancelEv.confirmOutcome).toBe('rejected');
    expect(e.pendingConfirm).toBeNull();

    e.feedFinal('3 4 5 6', 3000);
    expect(e.checkPendingTimeout(3000 + VOICE_CONFIRM_TIMEOUT_MS - 1)).toBeNull();
    const timeoutEv = e.checkPendingTimeout(3000 + VOICE_CONFIRM_TIMEOUT_MS);
    expect(timeoutEv?.confirmOutcome).toBe('timeout');
    expect(e.pendingConfirm).toBeNull();
    expect(buildVoiceTtsAnnouncement({ event: timeoutEv! })).toBeNull();
  });

  it('detects S1 unparsed-with-signal and S2 DSL_REJECTED cleanly', () => {
    const s1 = detectLowConfidenceSignal({
      rawText: '四颗智齿正常其余二毫米',
      calibratedText: '四颗智齿正常其余二毫米',
      intents: [{ type: 'IGNORE', reason: 'unparsed' }],
      metric: 'PD',
      remainingSites: 3,
    });
    expect(s1?.reason).toBe('UNPARSED_WITH_SIGNAL');

    const s2 = detectLowConfidenceSignal({
      rawText: '25',
      calibratedText: '25',
      intents: [{ type: 'FILL_SEQUENCE', values: [25] }],
      metric: 'PD',
      remainingSites: 3,
      dslDiagnostics: [
        { code: 'VALUE_OUT_OF_RANGE', severity: 'error', line: 1, column: 1, message: 'PD 超出范围' },
      ],
    });
    expect(s2?.reason).toBe('DSL_REJECTED');
  });
});

describe('voice M3 safety kernel — graded confirm & CLEAR intents (P5A/P6A)', () => {
  it('parses CLEAR_TOOTH and CLEAR_ALL and forces high-risk confirmation', () => {
    expect(parseVoiceUtterance('清空这一颗', { fdi: 16 })).toContainEqual({
      type: 'CLEAR_TOOTH',
      fdi: 16,
    });
    expect(parseVoiceUtterance('清空16')).toContainEqual({
      type: 'CLEAR_TOOTH',
      fdi: 16,
    });
    expect(parseVoiceUtterance('清空全口')).toContainEqual({ type: 'CLEAR_ALL' });

    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('3 4 5'); // 18

    const evPending = e.feedFinal('清空右上八');
    expect(evPending.commitState).toBe('NEEDS_CONFIRM');
    expect(evPending.riskLevel).toBe('high');
    expect(evPending.pendingAction?.kind).toBe('high_risk');
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);

    // Single-char affirmative MUST NOT confirm high-risk actions!
    expect(matchConfirmCommand('对', 'high_risk')).toBe(false);
    expect(matchConfirmCommand('好', 'high_risk')).toBe(false);
    expect(matchConfirmCommand('是', 'high_risk')).toBe(false);
    expect(matchCancelCommand('取消')).toBe(true);
    const rejSingle = e.feedFinal('好');
    expect(rejSingle.commitState).toBe('NEEDS_CONFIRM');
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);

    // Full explicit phrase confirms and clears atomically.
    const confirmed = e.feedFinal('确认清空');
    expect(confirmed.commitState).toBe('COMMITTED');
    expect(confirmed.confirmOutcome).toBe('accepted');
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);

    // Undo restores the cleared tooth atomically.
    e.feedFinal('撤销');
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);
  });

  it('distinguishes empty-tooth missing (low) from non-empty tooth missing/implant (high)', () => {
    const e = new VoiceSessionEngine();
    e.activate();

    // Empty tooth 18 marked missing -> LOW risk, commits immediately.
    const evEmpty = e.feedFinal('右上八缺失');
    expect(evEmpty.commitState).toBe('COMMITTED');
    expect(evEmpty.riskLevel).toBe('low');
    expect(e.chart['18'].tooth_type).toBe('missing');

    // Fill 17, then mark missing -> HIGH risk double confirm.
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('3 3 3'); // writes 17 (18 skipped)
    const evMissNonEmpty = e.feedFinal('右上七缺牙');
    expect(evMissNonEmpty.commitState).toBe('NEEDS_CONFIRM');
    expect(evMissNonEmpty.riskLevel).toBe('high');
    expect(e.chart['17'].tooth_type).toBe('natural');
    expect(e.chart['17'].probing_depth_buccal).toEqual([3, 3, 3]);

    const tts = buildVoiceTtsAnnouncement({ event: evMissNonEmpty });
    expect(tts?.priority).toBe('alert');
    expect(tts?.category).toBe('confirm');

    // Tooth with furcation marked implant -> HIGH risk.
    e.cancelPending('rejected');
    e.feedFinal('根分叉右上六颊侧二度');
    const evImpFurc = e.feedFinal('右上六种植体');
    expect(evImpFurc.commitState).toBe('NEEDS_CONFIRM');
    expect(evImpFurc.riskLevel).toBe('high');
    expect(evImpFurc.riskFindings?.some((f) => f.code === 'DESTRUCTIVE_TOOTH_TYPE')).toBe(true);
  });

  it('flags bulk overwrite (>3 teeth or >9 cells) as high risk while @keep fills stay low', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    // Fill 4 teeth (18..15 buccal PD)
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('3 3 3');
    e.feedFinal('3 3 3');
    e.feedFinal('3 3 3');
    e.feedFinal('3 3 3');

    // @keep list default on empty BOP stays LOW risk.
    e.feedFinal('探诊出血右上六颊侧远中');
    const evKeep = e.feedFinal('其他位点阴性');
    expect(evKeep.commitState).toBe('COMMITTED');
    expect(evKeep.riskLevel).toBe('low');

    // Overwriting 4 teeth (12 cells) via external DSL -> HIGH risk.
    const evBulk = e.applyExternalDsl('@ovr 15-18 pd.b=444', {
      rawText: '全改4',
      calibratedText: '全改4',
      source: 'voice_llm',
    });
    expect(evBulk.commitState).toBe('NEEDS_CONFIRM');
    expect(evBulk.riskLevel).toBe('high');
    expect(evBulk.riskFindings?.some((f) => f.code === 'BULK_OVERWRITE')).toBe(true);
  });

  it('records medium-risk findings (PD>=7, jump>=4, MOB 3, overwrite) without interrupting TTS (P5A)', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');

    const evDeep = e.feedFinal('3 8 3');
    expect(evDeep.commitState).toBe('COMMITTED');
    expect(evDeep.riskLevel).toBe('medium');
    expect(evDeep.riskFindings?.some((f) => f.code === 'DEEP_PD')).toBe(true);
    expect(evDeep.riskFindings?.some((f) => f.code === 'ADJACENT_PD_JUMP')).toBe(true);
    // P5A: sequential dictation stays silent even on medium risk!
    expect(
      buildVoiceTtsAnnouncement({
        event: evDeep,
        prevCursor: { fdi: 18, side: 'buccal', siteIndex: 2, metric: 'PD', direction: 'distalToMesial' },
      }),
    ).toBeNull();

    // Verify M4 MOB === 3 via pure risk assessor
    const pre = createDefaultChartData();
    const post = createDefaultChartData();
    post['16'].mobility = 3;
    const mobRisk = assessVoiceWriteRisk({
      preChart: pre,
      postChart: post,
      patches: [{ fdi: 16, field: 'mobility', before: null, after: 3, line: 1 }],
    });
    expect(mobRisk.level).toBe('medium');
    expect(mobRisk.findings.some((f) => f.code === 'HIGH_MOB')).toBe(true);
  });
});

describe('voice M3 safety kernel — read-only gate (P9A) & applyExternalDsl', () => {
  it('hard-locks engine in STANDBY and blocks wake/writes/external DSL when readOnly', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    const lockEv = e.setReadOnly(true, '已归档锁定');
    expect(lockEv?.connectionAction).toBe('disconnect');
    expect(e.state).toBe('STANDBY');
    expect(e.activate()).toBe(false);
    expect(e.state).toBe('STANDBY');

    const wakeEv = e.feedFinal('小周小周');
    expect(wakeEv.readOnlyBlocked).toBe(true);
    expect(e.state).toBe('STANDBY');

    const extEv = e.applyExternalDsl('16 pd.b=444', {
      rawText: '16颊侧444',
      calibratedText: '16颊侧444',
      source: 'voice_llm',
    });
    expect(extEv.readOnlyBlocked).toBe(true);
    expect(e.chart['16'].probing_depth_buccal).toEqual([null, null, null]);

    const tts = buildVoiceTtsAnnouncement({ event: wakeEv });
    expect(tts?.priority).toBe('alert');
    expect(tts?.category).toBe('readonly');
    expect(buildVoiceTtsSystemAlert('lock_lost').priority).toBe('alert');
  });

  it('commits external DSL atomically with undo support and passes enabled extensions through', () => {
    const mockExt: DslExtension = {
      manifest: {
        schemaVersion: 1,
        id: 'acme.mock-demo',
        version: '1.0.0',
        extApiVersion: 1,
        coreVersionRange: '>=2.0.0 <3.0.0',
        name: { zh: '测试扩展', en: 'Mock Demo' },
        description: { zh: '仅用于单测', en: 'Test only' },
        author: 'test',
        license: 'MIT',
        runtime: 'declarative-v1',
        capabilities: ['value_expr'],
        riskLevel: 'low',
        clinicalDataImpact: 'synthetic',
        consentVersion: 1,
        riskSummary: { zh: '测试', en: 'test' },
        files: {},
      },
      parseValue({ raw, field, line, column }) {
        if (field === 'PD' && raw === 'mock5') {
          return {
            handled: true,
            value: { kind: 'ext_value', extensionId: 'acme.mock-demo', field, payload: 5 },
          };
        }
        void line;
        void column;
        return { handled: false };
      },
      resolveValue({ value }) {
        return value.payload as number;
      },
    };

    const e = new VoiceSessionEngine();
    e.activate();
    const revBefore = e.chartRevision;

    // Without extension: strict mode rejects.
    const rejected = e.applyExternalDsl('16 pd.b=mock5', {
      rawText: '16颊侧mock5',
      calibratedText: '16颊侧mock5',
      source: 'voice_llm',
    });
    expect(rejected.commitState).toBe('ROLLED_BACK');
    expect(rejected.lowConfReason).toBe('DSL_REJECTED');

    // With enabled extension: commits atomically and records provenance.
    const applied = e.applyExternalDsl('16 pd.b=mock5', {
      rawText: '16颊侧mock5',
      calibratedText: '16颊侧mock5',
      extensions: [mockExt],
      source: 'voice_llm',
    });
    expect(applied.commitState).toBe('COMMITTED');
    expect(applied.extensionsUsed).toEqual(['acme.mock-demo@1.0.0']);
    expect(e.chart['16'].probing_depth_buccal).toEqual([5, 5, 5]);
    expect(e.chartRevision).toBeGreaterThan(revBefore);
    expect(e.getWritesSince(revBefore).has('16.probing_depth_buccal.0')).toBe(true);

    // Atomic undo reverts entire LLM transaction.
    e.feedFinal('撤销');
    expect(e.chart['16'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('advances cursor & updates lastCommittedWrites after confirming a suspended rule write', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    const susp = e.feedFinal('3 4 5 6');
    expect(susp.commitState).toBe('NEEDS_CONFIRM');
    expect(e.cursor.fdi).toBe(18);

    const confirmed = e.confirmPending();
    expect(confirmed?.commitState).toBe('COMMITTED');
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);
    expect(e.chart['17'].probing_depth_buccal).toEqual([null, null, 6]);
    expect(e.cursor.fdi).toBe(17);
    expect(e.cursor.siteIndex).toBe(1);
    expect(e.lastCommittedWrites.length).toBe(4);
  });

  it('escalates mismatched burst to high_risk when it would overwrite >3 teeth', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    // Seed 4 teeth (18..15)
    e.feedFinal('3 3 3');
    e.feedFinal('3 3 3');
    e.feedFinal('3 3 3');
    e.feedFinal('3 3 3');
    e.setCursor({ fdi: 18, side: 'buccal', siteIndex: 2, metric: 'PD', direction: 'distalToMesial' });

    // 10-value burst overwriting 18..15 (4 teeth) MUST escalate to high_risk
    const ev = e.feedFinal('4 4 4 4 4 4 4 4 4 4');
    expect(ev.commitState).toBe('NEEDS_CONFIRM');
    expect(ev.pendingAction?.kind).toBe('high_risk');
    expect(matchConfirmCommand('确认', 'high_risk')).toBe(false);
    expect(e.feedFinal('确认').commitState).toBe('NEEDS_CONFIRM');
  });
});
