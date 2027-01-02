import { describe, expect, it } from 'vitest';
import type { DslExtension } from '@kqstone/perio-chart/dsl';
import { createDefaultChartData } from '@kqstone/perio-chart';
import {
  VOICE_CONFIRM_MAX_PAUSE_MS,
  VOICE_CONFIRM_TIMEOUT_MS,
  VoiceSessionEngine,
  assessVoiceWriteRisk,
  buildVoiceTtsAnnouncement,
  buildVoiceTtsSystemAlert,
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

describe('voice M3 fix — confirmation countdown pauses during TTS playback', () => {
  it('pauses high-risk timer during TTS, preserves full window after tail guard, and accepts confirm within window', () => {
    const e = new VoiceSessionEngine();
    const t0 = 10_000;
    e.activate(t0);
    e.feedFinal('右上颊侧探诊深度', t0);
    e.feedFinal('3 4 5', t0); // 18

    const pendingEv = e.feedFinal('清空右上八', t0 + 100);
    expect(pendingEv.commitState).toBe('NEEDS_CONFIRM');
    expect(pendingEv.pendingAction?.kind).toBe('high_risk');

    // TTS starts speaking immediately -> countdown pauses.
    const paused = e.pausePendingTimeout(t0 + 100);
    expect(paused?.timerPaused).toBe(true);
    expect(e.getPendingRemainingMs(t0 + 100)).toBe(VOICE_CONFIRM_TIMEOUT_MS);

    // 9s and 12s into TTS playback: must NOT expire, remaining locked at full 10s.
    expect(e.checkPendingTimeout(t0 + 9_100)).toBeNull();
    expect(e.checkPendingTimeout(t0 + 12_100)).toBeNull();
    expect(e.getPendingRemainingMs(t0 + 12_100)).toBe(VOICE_CONFIRM_TIMEOUT_MS);
    expect(e.pendingConfirm).not.toBeNull();

    // TTS finishes at t0 + 9100 with 280ms tail guard window.
    const resumed = e.resumePendingTimeout(t0 + 9_100, 280);
    expect(resumed?.timerPaused).toBe(false);
    expect(resumed?.expiresAt).toBe(t0 + 9_100 + 280 + VOICE_CONFIRM_TIMEOUT_MS);

    // Just before end of post-TTS window: still alive.
    expect(e.checkPendingTimeout(t0 + 9_100 + 280 + VOICE_CONFIRM_TIMEOUT_MS - 1)).toBeNull();

    // Spoken confirm inside the restored window commits cleanly.
    const confirmEv = e.feedFinal('确认清空', t0 + 11_000);
    expect(confirmEv.commitState).toBe('COMMITTED');
    expect(confirmEv.confirmOutcome).toBe('accepted');
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('expires exactly after post-TTS tail guard + remaining window if user stays silent', () => {
    const e = new VoiceSessionEngine();
    const t0 = 20_000;
    e.activate(t0);
    e.feedFinal('右上颊侧探诊深度', t0);
    e.feedFinal('3 4 5', t0);
    e.feedFinal('清空右上八', t0);

    e.pausePendingTimeout(t0);
    e.resumePendingTimeout(t0 + 8_500, 280);

    expect(e.checkPendingTimeout(t0 + 8_500 + 280 + VOICE_CONFIRM_TIMEOUT_MS - 1)).toBeNull();
    const timeoutEv = e.checkPendingTimeout(t0 + 8_500 + 280 + VOICE_CONFIRM_TIMEOUT_MS);
    expect(timeoutEv?.confirmOutcome).toBe('timeout');
    expect(e.pendingConfirm).toBeNull();
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);
  });

  it('allows touch confirmation while TTS is still speaking (timerPaused === true)', () => {
    const e = new VoiceSessionEngine();
    const t0 = 30_000;
    e.activate(t0);
    e.feedFinal('右上颊侧探诊深度', t0);
    e.feedFinal('3 4 5', t0);
    e.feedFinal('清空右上八', t0);
    e.pausePendingTimeout(t0);
    expect(e.pendingConfirm?.timerPaused).toBe(true);

    const confirmed = e.confirmPending(t0 + 1_500);
    expect(confirmed?.commitState).toBe('COMMITTED');
    expect(confirmed?.confirmOutcome).toBe('accepted');
    expect(e.pendingConfirm).toBeNull();
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('pauses low-confidence suspend timer during TTS and supports spoken confirm or re-dictation after', () => {
    const e = new VoiceSessionEngine();
    const t0 = 40_000;
    e.activate(t0);
    e.feedFinal('右上颊侧探诊深度', t0);
    const susp = e.feedFinal('3 4 5 6', t0);
    expect(susp.commitState).toBe('NEEDS_CONFIRM');
    expect(susp.pendingAction?.kind).toBe('low_confidence');

    e.pausePendingTimeout(t0);
    expect(e.checkPendingTimeout(t0 + 11_000)).toBeNull();
    e.resumePendingTimeout(t0 + 11_000, 280);
    expect(e.checkPendingTimeout(t0 + 11_000 + 280 + VOICE_CONFIRM_TIMEOUT_MS - 1)).toBeNull();

    // Re-dictation inside post-TTS window supersedes and commits cleanly.
    const retry = e.feedFinal('3 4 5', t0 + 13_000);
    expect(retry.commitState).toBe('COMMITTED');
    expect(e.pendingConfirm).toBeNull();
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);

    // Low-confidence confirm phrase also works inside restored window.
    const susp2 = e.feedFinal('3 4 5 6', t0 + 14_000);
    expect(susp2.commitState).toBe('NEEDS_CONFIRM');
    e.pausePendingTimeout(t0 + 14_000);
    e.resumePendingTimeout(t0 + 20_000, 280);
    const ok2 = e.feedFinal('确认', t0 + 21_500);
    expect(ok2.commitState).toBe('COMMITTED');
    expect(ok2.confirmOutcome).toBe('accepted');
  });

  it('self-heals via max-pause watchdog if speakEnd callback never arrives, and honors setConfirmTimeoutMs', () => {
    const e = new VoiceSessionEngine();
    e.setConfirmTimeoutMs(12_000);
    const t0 = 50_000;
    e.activate(t0);
    e.feedFinal('右上颊侧探诊深度', t0);
    e.feedFinal('3 4 5', t0);
    const ev = e.feedFinal('清空右上八', t0);
    expect(ev.pendingAction?.timeoutMs).toBe(12_000);

    e.pausePendingTimeout(t0);
    // Repeated pause calls must NOT extend pausedAt watchdog deadline.
    e.pausePendingTimeout(t0 + 10_000);

    // Before max pause: still paused.
    expect(e.checkPendingTimeout(t0 + VOICE_CONFIRM_MAX_PAUSE_MS - 1)).toBeNull();
    expect(e.getPendingRemainingMs(t0 + VOICE_CONFIRM_MAX_PAUSE_MS - 1)).toBe(12_000);

    // At max pause: watchdog resumes countdown with full remaining 12s.
    expect(e.checkPendingTimeout(t0 + VOICE_CONFIRM_MAX_PAUSE_MS)).toBeNull();
    expect(e.pendingConfirm?.timerPaused).toBe(false);
    expect(e.checkPendingTimeout(t0 + VOICE_CONFIRM_MAX_PAUSE_MS + 12_000 - 1)).toBeNull();

    const expired = e.checkPendingTimeout(t0 + VOICE_CONFIRM_MAX_PAUSE_MS + 12_000);
    expect(expired?.confirmOutcome).toBe('timeout');
    expect(e.pendingConfirm).toBeNull();
  });

  it('caps late resumePendingTimeout at max-pause watchdog and pauses llm_conflict cards identically', () => {
    const e = new VoiceSessionEngine();
    const t0 = 60_000;
    e.activate(t0);
    e.setPendingAction(
      {
        kind: 'llm_conflict',
        reasonCode: 'LLM_CONFLICT',
        reasonText: 'AI 结果与新录入冲突',
        rawText: '16颊侧444',
        calibratedText: '16颊侧444',
        candidateDsl: '16 pd.b=444',
        canConfirm: true,
        source: 'voice_llm',
      },
      t0,
    );
    e.pausePendingTimeout(t0);
    // Simulate a late speakEnd arriving 25s later with no intervening checkPendingTimeout tick.
    const resumed = e.resumePendingTimeout(t0 + 25_000, 0);
    expect(resumed?.expiresAt).toBe(t0 + VOICE_CONFIRM_MAX_PAUSE_MS + VOICE_CONFIRM_TIMEOUT_MS);
    expect(e.checkPendingTimeout(t0 + 25_000)?.confirmOutcome).toBe('timeout');
  });
});
