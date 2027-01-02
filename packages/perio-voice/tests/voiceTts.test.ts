import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VOICE_TTS_CONFIG,
  VoiceEchoGate,
  VoiceTtsDegradeNotice,
  VoiceTtsScheduler,
  buildVoiceTtsAnnouncement,
  buildVoiceTtsSystemAlert,
  formatCursorTts,
  formatMetricTts,
  formatNumberTts,
  formatQueryAnswerTts,
  formatSideTts,
  formatSiteTts,
  formatToothTts,
  formatValuesTts,
  normalizeVoiceTtsConfig,
} from '../src/engine/voiceTts';
import { VoiceSessionEngine, type VoiceMetric, type VoiceProtocolEvent } from '../src/engine/voice';

const ASCII_LETTER_RE = /[A-Za-z]/;

describe('voiceTts Chinese clinical formatting', () => {
  it('formats permanent FDI teeth in both quadrant and two-digit styles', () => {
    expect(formatToothTts(18)).toBe('右上八');
    expect(formatToothTts(11)).toBe('右上一');
    expect(formatToothTts(21)).toBe('左上一');
    expect(formatToothTts(26)).toBe('左上六');
    expect(formatToothTts(31)).toBe('左下一');
    expect(formatToothTts(37)).toBe('左下七');
    expect(formatToothTts(41)).toBe('右下一');
    expect(formatToothTts(48)).toBe('右下八');

    expect(formatToothTts(16, 'fdi')).toBe('一六');
    expect(formatToothTts(24, 'fdi')).toBe('二四');
    expect(formatToothTts(38, 'fdi')).toBe('三八');
    expect(formatToothTts(41, 'fdi')).toBe('四一');

    // Invalid FDI gracefully returns empty string.
    expect(formatToothTts(99)).toBe('');
    expect(formatToothTts(19)).toBe('');
    expect(formatToothTts(51)).toBe('');
  });

  it('formats all 8 metrics purely in Chinese without ASCII abbreviations', () => {
    const metrics: VoiceMetric[] = ['PD', 'GM', 'BOP', 'PI', 'MOB', 'FURC', 'KTW', 'SUP'];
    const expected = ['探诊深度', '牙龈退缩', '探诊出血', '菌斑', '松动度', '根分叉', '角化龈宽度', '溢脓'];
    metrics.forEach((m, i) => {
      const text = formatMetricTts(m);
      expect(text).toBe(expected[i]);
      expect(text).not.toMatch(ASCII_LETTER_RE);
    });
  });

  it('formats all 24 anatomical sites strictly per docs/voice-interaction-plan.md §1.3', () => {
    // Upper anterior (13-23)
    expect(formatSiteTts(11, 'buccal', 0)).toBe('近中唇侧');
    expect(formatSiteTts(11, 'buccal', 1)).toBe('唇侧中央');
    expect(formatSiteTts(11, 'buccal', 2)).toBe('远中唇侧');
    expect(formatSiteTts(23, 'lingual', 0)).toBe('近中腭侧');
    expect(formatSiteTts(23, 'lingual', 1)).toBe('腭侧中央');
    expect(formatSiteTts(23, 'lingual', 2)).toBe('远中腭侧');

    // Upper posterior (18-14, 24-28)
    expect(formatSiteTts(16, 'buccal', 0)).toBe('近中颊侧');
    expect(formatSiteTts(16, 'buccal', 1)).toBe('颊侧中央');
    expect(formatSiteTts(16, 'buccal', 2)).toBe('远中颊侧');
    expect(formatSiteTts(28, 'lingual', 0)).toBe('近中腭侧');
    expect(formatSiteTts(28, 'lingual', 1)).toBe('腭侧中央');
    expect(formatSiteTts(28, 'lingual', 2)).toBe('远中腭侧');

    // Lower anterior (33-43)
    expect(formatSiteTts(31, 'buccal', 0)).toBe('近中唇侧');
    expect(formatSiteTts(31, 'buccal', 1)).toBe('唇侧中央');
    expect(formatSiteTts(31, 'buccal', 2)).toBe('远中唇侧');
    expect(formatSiteTts(43, 'lingual', 0)).toBe('近中舌侧');
    expect(formatSiteTts(43, 'lingual', 1)).toBe('舌侧中央');
    expect(formatSiteTts(43, 'lingual', 2)).toBe('远中舌侧');

    // Lower posterior (38-34, 44-48)
    expect(formatSiteTts(36, 'buccal', 0)).toBe('近中颊侧');
    expect(formatSiteTts(36, 'buccal', 1)).toBe('颊侧中央');
    expect(formatSiteTts(36, 'buccal', 2)).toBe('远中颊侧');
    expect(formatSiteTts(48, 'lingual', 0)).toBe('近中舌侧');
    expect(formatSiteTts(48, 'lingual', 1)).toBe('舌侧中央');
    expect(formatSiteTts(48, 'lingual', 2)).toBe('远中舌侧');

    // Fallback when fdi is unknown.
    expect(formatSideTts(undefined, 'buccal')).toBe('颊侧');
    expect(formatSideTts(undefined, 'lingual')).toBe('舌腭侧');
  });

  it('formats numbers, values, cursors, and query answers in speakable Chinese', () => {
    expect(formatNumberTts(0)).toBe('零');
    expect(formatNumberTts(6)).toBe('六');
    expect(formatNumberTts(10)).toBe('十');
    expect(formatNumberTts(15)).toBe('十五');
    expect(formatNumberTts(-2)).toBe('负二');

    expect(formatValuesTts([4, 5, 5], 'PD')).toBe('四、五、五');
    expect(formatValuesTts([2], 'MOB')).toBe('二度');
    expect(formatValuesTts([1, 2], 'FURC')).toBe('一度、二度');

    expect(formatCursorTts({ fdi: 18, side: 'buccal', siteIndex: 2, metric: 'PD', direction: 'distalToMesial' }))
      .toBe('右上八，探诊深度，颊侧');
    expect(formatCursorTts({ fdi: 16, side: 'buccal', siteIndex: 0, metric: 'MOB', direction: 'distalToMesial' }))
      .toBe('右上六，松动度');
    expect(formatCursorTts({ fdi: 21, side: 'buccal', siteIndex: 1, metric: 'KTW', direction: 'mesialToDistal' }))
      .toBe('左上一，角化龈宽度');

    // Refine 舌腭侧 strictly by arch.
    expect(formatQueryAnswerTts('右上六舌腭侧探诊深度3、2、3；左下六舌腭侧牙龈退缩0、1、2'))
      .toBe('右上六腭侧探诊深度3、2、3；左下六舌侧牙龈退缩0、1、2');
    expect(formatQueryAnswerTts('右上六PD 3、2、3')).toBe('右上六探诊深度 3、2、3');
  });
});

describe('voiceTts announcement decisions with VoiceSessionEngine', () => {
  it('never speaks PARTIAL_INTENT or standby/paused chitchat', () => {
    const engine = new VoiceSessionEngine();
    const chitchat = engine.feedFinal('张大嘴别动');
    expect(chitchat.commitState).toBe('ROLLED_BACK');
    expect(buildVoiceTtsAnnouncement({ event: chitchat, prevState: 'STANDBY' })).toBeNull();

    engine.activate();
    const partial = engine.feedPartial('三二三');
    expect(partial.kind).toBe('PARTIAL_INTENT');
    expect(buildVoiceTtsAnnouncement({ event: partial, prevState: 'ACTIVE' })).toBeNull();
  });

  it('announces wake, pause, auto-pause, resume, and end without emitting DSL', () => {
    const engine = new VoiceSessionEngine();

    const wake = engine.feedFinal('小周小周');
    expect(wake.dslText).toBeUndefined();
    const wakeAnn = buildVoiceTtsAnnouncement({ event: wake, prevState: 'STANDBY' });
    expect(wakeAnn?.category).toBe('wake');
    expect(wakeAnn?.text).toBe('在，右上八，探诊深度，颊侧');

    const wakeAgain = engine.feedFinal('小周小周');
    expect(buildVoiceTtsAnnouncement({ event: wakeAgain, prevState: 'ACTIVE' })?.text).toBe('在');

    const pause = engine.feedFinal('暂停');
    expect(pause.dslText).toBeUndefined();
    expect(buildVoiceTtsAnnouncement({ event: pause, prevState: 'ACTIVE' })?.text).toBe('已暂停');

    const ignoredWhilePaused = engine.feedFinal('继续');
    expect(buildVoiceTtsAnnouncement({ event: ignoredWhilePaused, prevState: 'PAUSED' })).toBeNull();

    const resume = engine.feedFinal('小周继续');
    expect(buildVoiceTtsAnnouncement({ event: resume, prevState: 'PAUSED' })?.text)
      .toBe('已继续，右上八，探诊深度，颊侧');

    const autoPaused = engine.autoPause()!;
    expect(autoPaused.dslText).toBeUndefined();
    expect(buildVoiceTtsAnnouncement({ event: autoPaused, prevState: 'ACTIVE' })?.text)
      .toBe('三十秒无录入，已自动暂停');

    const resumeAfterAuto = engine.feedFinal('小周继续');
    expect(buildVoiceTtsAnnouncement({ event: resumeAfterAuto, prevState: 'PAUSED' })?.text)
      .toBe('已继续，右上八，探诊深度，颊侧');

    const end = engine.feedFinal('结束录入');
    expect(end.dslText).toBeUndefined();
    expect(buildVoiceTtsAnnouncement({ event: end, prevState: 'ACTIVE' })?.text).toBe('已结束录入');
  });

  it('announces context switches, suppresses anchor+immediate numbers, and stays silent during same-stage dictation', () => {
    const engine = new VoiceSessionEngine();
    engine.activate();

    // Switch metric.
    const prev1 = { ...engine.cursor };
    const sw1 = engine.feedFinal('现在记探诊出血');
    const ann1 = buildVoiceTtsAnnouncement({ event: sw1, prevCursor: prev1, prevState: 'ACTIVE' });
    expect(ann1?.category).toBe('switch');
    expect(ann1?.text).toBe('探诊出血，右上八，颊侧');

    // Anchor + immediate numbers: suppress switch announcement so dictation isn't gated.
    const prev2 = { ...engine.cursor };
    const anchorPlusNum = engine.feedFinal('右上八颊侧三二三');
    expect(buildVoiceTtsAnnouncement({ event: anchorPlusNum, prevCursor: prev2, prevState: 'ACTIVE' })).toBeNull();

    // Same-stage continuous dictation: completely silent.
    const prev3 = { ...engine.cursor };
    const seq = engine.feedFinal('101');
    expect(buildVoiceTtsAnnouncement({ event: seq, prevCursor: prev3, prevState: 'ACTIVE' })).toBeNull();

    // Jump to 11 buccal, dictate 3 values -> auto-wraps to quadrant 2 (21 buccal).
    engine.feedFinal('现在到右上一颊侧');
    const prev4 = { ...engine.cursor };
    const wrap = engine.feedFinal('100');
    const wrapAnn = buildVoiceTtsAnnouncement({ event: wrap, prevCursor: prev4, prevState: 'ACTIVE' });
    expect(wrapAnn?.category).toBe('stage_change');
    expect(wrapAnn?.priority).toBe('low');
    expect(wrapAnn?.text).toBe('转至左上一');
    expect(wrapAnn?.interrupt).toBe(false);

    // Direction-only switch.
    const prev5 = { ...engine.cursor };
    const dir = engine.feedFinal('从远中往近中');
    expect(buildVoiceTtsAnnouncement({ event: dir, prevCursor: prev5, prevState: 'ACTIVE' })?.text)
      .toBe('改为远中到近中');
  });

  it('stays silent on exception-list entries and speaks explicit defaults', () => {
    const engine = new VoiceSessionEngine();
    engine.activate();

    const prev1 = { ...engine.cursor };
    const list1 = engine.feedFinal('溢脓右上七颊侧远中');
    // Switched from PD -> SUP: speaks metric name once at low priority.
    expect(buildVoiceTtsAnnouncement({ event: list1, prevCursor: prev1, prevState: 'ACTIVE' })?.text)
      .toBe('溢脓');

    const prev2 = { ...engine.cursor };
    const list2 = engine.feedFinal('右上六颊侧近中');
    expect(buildVoiceTtsAnnouncement({ event: list2, prevCursor: prev2, prevState: 'ACTIVE' })).toBeNull();

    const def = engine.feedFinal('其他位点阴性');
    expect(buildVoiceTtsAnnouncement({ event: def, prevCursor: engine.cursor, prevState: 'ACTIVE' })?.text)
      .toBe('其余位点已补阴性');

    engine.feedFinal('松动度');
    engine.feedFinal('右上六二度');
    const mobDef = engine.feedFinal('其他牙零度');
    expect(buildVoiceTtsAnnouncement({ event: mobDef, prevCursor: engine.cursor, prevState: 'ACTIVE' })?.text)
      .toBe('其余牙已补零度');
  });

  it('announces corrections, undo/redo (with empty stack), and tooth type marks', () => {
    const engine = new VoiceSessionEngine();
    engine.activate();

    // Empty undo stack.
    const emptyUndoCanUndo = engine.canUndo;
    const emptyUndo = engine.feedFinal('撤销');
    expect(buildVoiceTtsAnnouncement({ event: emptyUndo, prevState: 'ACTIVE', historyApplied: emptyUndoCanUndo })?.text)
      .toBe('没有可撤销的操作');

    // Dictate one group and correct last site.
    engine.feedFinal('323');
    const targetBefore = engine.lastWrite;
    expect(targetBefore).toEqual({ fdi: 18, side: 'buccal', siteIndex: 0, metric: 'PD' });
    const corrLast = engine.feedFinal('不对是4');
    expect(buildVoiceTtsAnnouncement({
      event: corrLast,
      prevState: 'ACTIVE',
      correctedTarget: targetBefore,
    })?.text).toBe('已改右上八近中颊侧为四');

    // Targeted correction.
    const corrTarget = engine.feedFinal('17录错了应该是455');
    expect(buildVoiceTtsAnnouncement({ event: corrTarget, prevState: 'ACTIVE' })?.text)
      .toBe('已改右上七，四、五、五');

    // Pending correction announced without values.
    const pending = engine.feedFinal('16录错了');
    expect(buildVoiceTtsAnnouncement({ event: pending, prevState: 'ACTIVE' })?.text)
      .toBe('请说右上六正确数值');

    // Undo / redo with history.
    const canUndoNow = engine.canUndo;
    expect(canUndoNow).toBe(true);
    const undo = engine.feedFinal('撤销');
    expect(buildVoiceTtsAnnouncement({ event: undo, prevState: 'ACTIVE', historyApplied: canUndoNow })?.text)
      .toContain('已撤销，当前');

    const canRedoNow = engine.canRedo;
    expect(canRedoNow).toBe(true);
    const redo = engine.feedFinal('重做');
    expect(buildVoiceTtsAnnouncement({ event: redo, prevState: 'ACTIVE', historyApplied: canRedoNow })?.text)
      .toContain('已重做，当前');

    // Missing tooth mark (single vs >=3): non-empty 18 triggers M3 high-risk confirm first;
    // empty 26/27/28 commit immediately.
    const miss1 = engine.feedFinal('右上八缺失');
    expect(miss1.commitState).toBe('NEEDS_CONFIRM');
    expect(buildVoiceTtsAnnouncement({ event: miss1, prevState: 'ACTIVE' })?.category)
      .toBe('confirm');
    engine.feedFinal('取消');

    const missEmpty = engine.feedFinal('左上五缺失');
    expect(buildVoiceTtsAnnouncement({ event: missEmpty, prevState: 'ACTIVE' })?.text)
      .toBe('已标左上五缺牙');

    const miss3 = engine.feedFinal('左上六七八种植体');
    expect(buildVoiceTtsAnnouncement({ event: miss3, prevState: 'ACTIVE' })?.text)
      .toBe('已标三颗牙种植体');
  });

  it('refines query answer pronunciation without altering engine.query()', () => {
    const engine = new VoiceSessionEngine();
    engine.activate();
    engine.feedFinal('现在到左下六舌侧');
    engine.feedFinal('453');
    const rawQuery = engine.query(36, 'lingual', 'PD');
    expect(rawQuery).toContain('舌腭侧');

    const qEvent = engine.feedFinal('左下六舌侧牙周袋深度多少');
    const ann = buildVoiceTtsAnnouncement({ event: qEvent, prevState: 'ACTIVE' });
    expect(ann?.category).toBe('query');
    expect(ann?.text).toBe('左下六舌侧探诊深度4、5、3');
    expect(ann?.text).not.toContain('舌腭侧');
    expect(ann?.text).not.toMatch(ASCII_LETTER_RE);
  });

  it('speaks alert on PerioDSL 2.0 strict rejections (out of range / non-molar FURC)', () => {
    const engine = new VoiceSessionEngine();
    engine.activate();

    // Non-molar furcation rejection via strict DSL core.
    const furcReject = engine.feedFinal('根分叉右上三二度');
    expect(furcReject.commitState).toBe('ROLLED_BACK');
    expect(furcReject.dslDiagnostics?.length).toBeGreaterThan(0);
    const ann1 = buildVoiceTtsAnnouncement({ event: furcReject, prevState: 'ACTIVE' });
    expect(ann1?.priority).toBe('alert');
    expect(ann1?.text).toBe('该牙不支持根分叉，已退回');

    // Synthetic out-of-range rejection.
    const rangeReject: VoiceProtocolEvent = {
      schemaVersion: 1,
      sessionId: 'test',
      utteranceId: 99,
      revision: 1,
      commitState: 'ROLLED_BACK',
      kind: 'FINAL_INTENT',
      intents: [{ type: 'FILL_SEQUENCE', values: [25] }],
      state: 'ACTIVE',
      connectionAction: 'none',
      cursor: engine.cursor,
      dslDiagnostics: [{ code: 'VALUE_OUT_OF_RANGE', severity: 'error', message: 'value out of range', line: 1, column: 1 }],
    };
    const ann2 = buildVoiceTtsAnnouncement({ event: rangeReject, prevState: 'ACTIVE' });
    expect(ann2?.priority).toBe('alert');
    expect(ann2?.text).toBe('数值超出范围，已退回');

    expect(buildVoiceTtsSystemAlert('cloud_fallback').text).toBe('云端异常，已切本地识别');
    expect(buildVoiceTtsSystemAlert('asr_error').text).toBe('识别异常，请重试');
  });
});

describe('VoiceTtsScheduler throttling and interruption', () => {
  it('respects enabled flag, dedups rapid identical switches, and never stacks backlog', () => {
    const sched = new VoiceTtsScheduler();
    const sw1 = { text: '探诊出血，右上八，颊侧', priority: 'normal' as const, category: 'switch' as const, interrupt: true, coalesceKey: 'switch' };
    const sw2 = { text: '牙龈退缩，右上八，颊侧', priority: 'normal' as const, category: 'switch' as const, interrupt: true, coalesceKey: 'switch' };

    expect(sched.schedule(sw1, false, 1000)).toEqual({ action: 'drop', reason: 'disabled' });
    const d1 = sched.schedule(sw1, true, 1000);
    expect(d1.action).toBe('speak');
    // Same text within 450ms is deduped.
    expect(sched.schedule(sw1, true, 1200)).toEqual({ action: 'drop', reason: 'switch_dedup' });
    // New switch replaces previous switch immediately (flush=true, no queue backlog).
    const d2 = sched.schedule(sw2, true, 1250);
    expect(d2.action).toBe('speak');
    if (d2.action === 'speak') expect(d2.flush).toBe(true);
  });

  it('throttles low-priority stage changes and prevents them from interrupting higher priorities', () => {
    const sched = new VoiceTtsScheduler();
    const stage1 = { text: '转至左上一', priority: 'low' as const, category: 'stage_change' as const, interrupt: false, coalesceKey: 'stage_change' };
    const stage2 = { text: '转至右上二', priority: 'low' as const, category: 'stage_change' as const, interrupt: false, coalesceKey: 'stage_change' };
    const query = { text: '右上六探诊深度3、2、3', priority: 'high' as const, category: 'query' as const, interrupt: true, coalesceKey: 'query' };

    const d1 = sched.schedule(stage1, true, 1000);
    expect(d1.action).toBe('speak');
    if (d1.action === 'speak') sched.onSpeakEnd(d1.utteranceId);

    // Within 1500ms cooldown -> dropped.
    expect(sched.schedule(stage2, true, 2000)).toEqual({ action: 'drop', reason: 'stage_throttled' });

    // After cooldown -> allowed.
    const d2 = sched.schedule(stage2, true, 2600);
    expect(d2.action).toBe('speak');

    // High priority interrupts low priority.
    const d3 = sched.schedule(query, true, 2700);
    expect(d3.action).toBe('speak');
    // While high priority is speaking, low priority is dropped.
    expect(sched.schedule(stage1, true, 5000)).toEqual({ action: 'drop', reason: 'busy_higher_priority' });
  });

  it('dedups identical alerts within 3000ms but interrupts immediately on different alerts', () => {
    const sched = new VoiceTtsScheduler();
    const a1 = { text: '数值超出范围，已退回', priority: 'alert' as const, category: 'reject' as const, interrupt: true, coalesceKey: 'reject' };
    const a2 = { text: '该牙不支持根分叉，已退回', priority: 'alert' as const, category: 'reject' as const, interrupt: true, coalesceKey: 'reject' };

    expect(sched.schedule(a1, true, 1000).action).toBe('speak');
    expect(sched.schedule(a1, true, 3000)).toEqual({ action: 'drop', reason: 'alert_dedup' });
    expect(sched.schedule(a2, true, 3100).action).toBe('speak');
    expect(sched.schedule(a1, true, 4100).action).toBe('speak');
  });
});

describe('VoiceEchoGate half-duplex ASR drop window', () => {
  it('blocks during speech and tail guard window, ignores stale utteranceId, and self-heals via watchdog', () => {
    const gate = new VoiceEchoGate(280, 12_000);
    expect(gate.shouldDropAsr(0)).toBe(false);

    gate.onSpeakStart('tts-1', 1000);
    expect(gate.shouldDropAsr(1000)).toBe(true);
    expect(gate.shouldDropAsr(2500)).toBe(true);

    // End tts-1 at 2500 -> blocked through 2779, open at 2780.
    gate.onSpeakEnd('tts-1', 2500);
    expect(gate.shouldDropAsr(2779)).toBe(true);
    expect(gate.remainingMs(2700)).toBe(80);
    expect(gate.shouldDropAsr(2780)).toBe(false);

    // Overlapping utterances: stale end for tts-1 must not unlock tts-2.
    gate.onSpeakStart('tts-2', 3000);
    gate.onSpeakEnd('tts-1', 3100);
    expect(gate.shouldDropAsr(3500)).toBe(true);

    // Watchdog auto-releases if callback is lost after 12s.
    expect(gate.shouldDropAsr(14_999)).toBe(true);
    expect(gate.shouldDropAsr(15_000)).toBe(false);

    // Reset releases immediately.
    gate.onSpeakStart('tts-3', 20_000);
    expect(gate.shouldDropAsr(20_100)).toBe(true);
    gate.reset();
    expect(gate.shouldDropAsr(20_100)).toBe(false);
  });

  it('distinguishes isSpeaking from tail guard window and self-heals on watchdog timeout', () => {
    const gate = new VoiceEchoGate(280, 12_000);
    expect(gate.isSpeaking(0)).toBe(false);

    gate.onSpeakStart('tts-a', 1_000);
    expect(gate.isSpeaking(1_500)).toBe(true);
    expect(gate.isGated(1_500)).toBe(true);

    // After speakEnd, isSpeaking is false while tail guard keeps isGated true.
    gate.onSpeakEnd('tts-a', 2_000);
    expect(gate.isSpeaking(2_100)).toBe(false);
    expect(gate.isGated(2_100)).toBe(true);
    expect(gate.isGated(2_280)).toBe(false);

    // Watchdog self-heals isSpeaking if speakEnd never arrives.
    gate.onSpeakStart('tts-b', 5_000);
    expect(gate.isSpeaking(16_999)).toBe(true);
    expect(gate.isSpeaking(17_000)).toBe(false);
    expect(gate.isGated(17_000)).toBe(false);
  });
});

describe('voiceTts config normalization and degrade notice', () => {
  it('clamps out-of-range settings and keeps safe defaults', () => {
    expect(normalizeVoiceTtsConfig(undefined)).toEqual(DEFAULT_VOICE_TTS_CONFIG);
    expect(normalizeVoiceTtsConfig({ enabled: false, rate: 5, volume: -1, tailGuardMs: 9999, toothStyle: 'fdi' })).toEqual({
      enabled: false,
      rate: 1.6,
      volume: 0,
      tailGuardMs: 1500,
      toothStyle: 'fdi',
    });
    expect(normalizeVoiceTtsConfig({ rate: 0.2, volume: 2, tailGuardMs: -50 })).toEqual({
      enabled: true,
      rate: 0.8,
      volume: 1,
      tailGuardMs: 0,
      toothStyle: 'quadrant',
    });
  });

  it('emits degradation notice only once until reset', () => {
    const notice = new VoiceTtsDegradeNotice();
    expect(notice.consume('未安装中文语音包')).toBe('语音播报不可用（未安装中文语音包），已静默降级');
    expect(notice.consume('未安装中文语音包')).toBeNull();
    notice.reset();
    expect(notice.consume('')).toBe('语音播报不可用，已静默降级');
  });

  it('speaks two-digit PD/GM values, negative query answers, and >19 rejection alerts cleanly', () => {
    expect(formatNumberTts(10)).toBe('十');
    expect(formatNumberTts(11)).toBe('十一');
    expect(formatNumberTts(12)).toBe('十二');
    expect(formatNumberTts(19)).toBe('十九');
    expect(formatNumberTts(-10)).toBe('负十');
    expect(formatNumberTts(-12)).toBe('负十二');
    expect(formatNumberTts(-19)).toBe('负十九');

    expect(formatValuesTts([10, 12, 9], 'PD')).toBe('十、十二、九');
    expect(formatValuesTts([-10, -12, 19], 'GM')).toBe('负十、负十二、十九');

    expect(formatQueryAnswerTts('右上八颊侧牙龈退缩-12、-10、9')).toBe('右上八颊侧牙龈退缩负12、负10、9');
    expect(formatQueryAnswerTts('右上八颊侧探诊深度12、10、9')).toBe('右上八颊侧探诊深度12、10、9');

    const engine = new VoiceSessionEngine();
    engine.activate();
    engine.feedFinal('右上颊侧探诊深度');
    engine.feedFinal('三三三');
    engine.feedFinal('二二二');
    const corr = engine.feedFinal('17录错了应该是10 12 9');
    expect(buildVoiceTtsAnnouncement({ event: corr, prevState: 'ACTIVE' })?.text)
      .toBe('已改右上七，十、十二、九');

    for (const bad of ['20', '二十', '负20']) {
      const rej = engine.feedFinal(bad);
      expect(rej.commitState, bad).toBe('ROLLED_BACK');
      expect(buildVoiceTtsAnnouncement({ event: rej, prevState: 'ACTIVE' })?.text, bad)
        .toBe('数值超出范围，已退回');
    }
  });
});
