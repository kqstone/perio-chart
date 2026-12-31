import { describe, expect, it } from 'vitest';
import {
  VOICE_AUTO_PAUSE_MS,
  VoicePreviewAligner,
  VoiceSessionEngine,
  VOICE_ROUTE,
  capPreviewText,
  extractVoiceNumbers,
  isResumeWord,
  isWakeWord,
  normalizeVoiceText,
  normalizeVoiceTranscript,
  parseVoiceUtterance,
} from '../src/voice';
import { ENTRY_ORDER_PRESETS, buildQuadrantRuns } from '../src/entrySequence';
import { siteDisplayOrder } from '../src/types';

// Synthetic transcripts modelled on clinic sample phrasing (no real patient data).
describe('voice L0 dictionary', () => {
  it('corrects homophones from samples', () => {
    expect(normalizeVoiceText('夹侧手册军班根本差送动度')).toBe('颊侧舌侧菌斑根分叉松动度');
  });
  it('corrects Bailian Paraformer errors from 2026-12-27 samples', () => {
    expect(normalizeVoiceText('左上七的额侧')).toBe('左上七的腭侧');
    expect(normalizeVoiceText('左下1到7的手侧位点')).toBe('左下1到7的舌侧位点');
    expect(normalizeVoiceText('右上夹侧开始')).toBe('右上颊侧开始');
    expect(normalizeVoiceText('现在开始报聊斋带深度')).toBe('现在开始报探诊深度');
    expect(normalizeVoiceText('先记你要注待深度')).toBe('先记你探诊深度');
    expect(normalizeVoiceText('再报牙龈炎的位置')).toBe('再报牙龈缘的位置');
    expect(normalizeVoiceText('甲员的位置')).toBe('牙龈缘的位置');
    expect(normalizeVoiceText('左上漆颊侧二度')).toBe('左上七颊侧二度');
    expect(normalizeVoiceText('左上切舌侧近远中都是二度')).toBe('左上七舌侧近远中都是二度');
    expect(normalizeVoiceText('舌侧压住在深度')).toBe('舌侧牙周袋深度');
    expect(extractVoiceNumbers('322。Send 13。132')).toEqual([3, 2, 2, 3, 1, 3, 1, 3, 2]);
  });
  it('keeps contextual corrections from harming ordinary words', () => {
    expect(normalizeVoiceText('牙龈炎需要治疗')).toBe('牙龈炎需要治疗');
    expect(normalizeVoiceText('油漆')).toBe('油漆');
    expect(normalizeVoiceText('send')).toBe('send');
  });
  it('unifies negative formats', () => {
    expect(extractVoiceNumbers('001。012。0-2。负一')).toEqual([0, 0, 1, 0, 1, 2, 0, -2, -1]);
    // 0-1 0 (GM dictation): -10 splits per site at parse level.
    expect(parseVoiceUtterance('牙龈退缩0-1 0')).toContainEqual(
      { type: 'FILL_SEQUENCE', values: [0, -1, 0] });
    expect(extractVoiceNumbers('0-2-1')).toEqual([0, -2, -1]);
    // -24 is kept as a single out-of-range token and atomically rejected by the strict DSL core.
    expect(parseVoiceUtterance('探诊深度334。-24。535')).toContainEqual(
      { type: 'FILL_SEQUENCE', values: [3, 3, 4, -24, 5, 3, 5] });
    const eNeg = new VoiceSessionEngine();
    eNeg.activate();
    const negEv = eNeg.feedFinal('探诊深度334。-24。535');
    expect(negEv.commitState).toBe('ROLLED_BACK');
    expect(negEv.dslDiagnostics?.some((d) => d.code === 'VALUE_OUT_OF_RANGE')).toBe(true);
    expect(eNeg.chart['18'].probing_depth_buccal).toEqual([null, null, null]);
  });
  it('extracts dictation numbers', () => {
    expect(extractVoiceNumbers('三二三')).toEqual([3, 2, 3]);
    expect(extractVoiceNumbers('十一')).toEqual([11]);
    expect(extractVoiceNumbers('负二负一零')).toEqual([-2, -1, 0]);
    expect(extractVoiceNumbers('323')).toEqual([3, 2, 3]);
  });
});

describe('voice L1 parser', () => {
  it('parses wake, context and sequence', () => {
    const intents = parseVoiceUtterance('小周小周，左下舌侧探诊深度，从远中往近中，三四三');
    expect(intents[0]).toEqual({ type: 'WAKE' });
    expect(intents).toContainEqual(expect.objectContaining({ type: 'SET_CONTEXT', metric: 'PD', side: 'lingual' }));
    expect(intents).toContainEqual({ type: 'FILL_SEQUENCE', values: [3, 4, 3] });
  });
  it('parses correction, pause, query, end', () => {
    expect(parseVoiceUtterance('不对是四')).toContainEqual({ type: 'CORRECT_LAST', value: 4 });
    expect(parseVoiceUtterance('先暂停')).toContainEqual({ type: 'PAUSE' });
    expect(parseVoiceUtterance('左下六舌侧探诊深度多少')).toContainEqual(
      expect.objectContaining({ type: 'QUERY', fdi: 36, metric: 'PD' }));
    expect(parseVoiceUtterance('右上七根分叉多少')).toContainEqual(
      expect.objectContaining({ type: 'QUERY', fdi: 17, metric: 'FURC' }));
    expect(parseVoiceUtterance('结束录入')).toContainEqual({ type: 'END_SESSION' });
  });
  it('parses exception default and missing tooth', () => {
    expect(parseVoiceUtterance('其他都是零')).toContainEqual({ type: 'FILL_DEFAULT', value: 0 });
    expect(parseVoiceUtterance('右上八缺牙')).toContainEqual(
      expect.objectContaining({ type: 'MARK_TOOTH_TYPE', fdi: 18, toothType: 'missing' }));
  });
});

describe('voice session engine', () => {
  it('snake walk: upper buccal distal-to-mesial then next tooth', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('小周小周，右上颊侧探诊深度');
    e.feedFinal('三四五');
    // 18 buccal storage [MB,B,DB], spoken distal->mesial = DB,B,MB
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);
    expect(e.cursor.fdi).toBe(17);
  });
  it('skips missing teeth', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上八缺牙');
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('二二二');
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);
    expect(e.chart['17'].probing_depth_buccal).toEqual([2, 2, 2]);
  });
  it('negative GM, correction and undo transaction', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('左下舌侧牙龈退缩，从远中往近中');
    e.feedFinal('负二负一零');
    expect(e.chart['38'].recession_lingual).toEqual([0, -1, -2]);
    e.feedFinal('最后一个改三');
    expect(e.chart['38'].recession_lingual).toEqual([3, -1, -2]);
    e.feedFinal('撤销');
    expect(e.chart['38'].recession_lingual).toEqual([0, -1, -2]);
  });
  it('pause blocks fills, resume restores, query answers', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('三三三');
    e.feedFinal('暂停');
    e.feedFinal('九九九');
    expect(e.chart['17'].probing_depth_buccal).toEqual([null, null, null]);
    e.feedFinal('继续录'); // bare 继续 no longer resumes (2026-12-27 ruling)
    expect(e.state).toBe('PAUSED');
    e.feedFinal('小周继续');
    e.feedFinal('四四四');
    expect(e.chart['17'].probing_depth_buccal).toEqual([4, 4, 4]);
    const ev = e.feedFinal('右上八颊侧探诊深度多少');
    expect(ev.answer).toContain('3');
  });
  it('button-press activation: host activate() dictates without wake word', () => {
    // Ruling 2026-12-27: 点按钮或喊小周小周都可进录音. A fresh engine is
    // STANDBY (cloud disconnected, local wake watch); the host button
    // calls activate().
    const e = new VoiceSessionEngine();
    expect(e.state).toBe('STANDBY');
    e.activate();
    expect(e.state).toBe('ACTIVE');
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('三四五');
    expect(e.chart['18'].probing_depth_buccal).toEqual([5, 4, 3]);
    // Saying the old wake word mid-session is a harmless confirm.
    e.feedFinal('小周小周');
    expect(e.state).toBe('ACTIVE');
    e.feedFinal('二二二');
    expect(e.chart['17'].probing_depth_buccal).toEqual([2, 2, 2]);
  });
  it('pause disconnects, 小周继续/小周小周 reconnects, 结束 returns to standby', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('三三三');
    const pauseEv = e.feedFinal('暂停');
    expect(e.state).toBe('PAUSED');
    // Host must disconnect cloud on pause (stop quota burn).
    expect(pauseEv.connectionAction).toBe('disconnect');
    e.feedFinal('九九九');
    expect(e.chart['17'].probing_depth_buccal).toEqual([null, null, null]);
    // Bare 继续 must not resume (false-trigger guard, 2026-12-27 ruling).
    const bareEv = e.feedFinal('继续');
    expect(e.state).toBe('PAUSED');
    expect(bareEv.connectionAction).toBe('none');
    // Homophone resume phrase reconnects.
    const resumeEv = e.feedFinal('小洲继续');
    expect(e.state).toBe('ACTIVE');
    expect(resumeEv.connectionAction).toBe('connect');
    e.feedFinal('四四四');
    expect(e.chart['17'].probing_depth_buccal).toEqual([4, 4, 4]);
    const endEv = e.feedFinal('结束');
    expect(e.state).toBe('STANDBY');
    expect(endEv.connectionAction).toBe('disconnect');
    e.feedFinal('五五五'); // standby dictation fills nothing
    expect(e.chart['16'].probing_depth_buccal).toEqual([null, null, null]);
    // Wake word re-enters dictation from standby (local model heard it).
    const wakeEv = e.feedFinal('小周小周');
    expect(e.state).toBe('ACTIVE');
    expect(wakeEv.connectionAction).toBe('connect');
    e.feedFinal('五五五');
    expect(e.chart['16'].probing_depth_buccal).toEqual([5, 5, 5]);
  });

  it('standby gate: only full wake word enters, 继续/小周继续/小周 alone do not', () => {
    const e = new VoiceSessionEngine();
    expect(e.state).toBe('STANDBY');
    e.feedFinal('继续');
    expect(e.state).toBe('STANDBY');
    e.feedFinal('小周继续'); // resume phrase only works from PAUSED
    expect(e.state).toBe('STANDBY');
    e.feedFinal('小周'); // bare 小周 is not the four-char wake word
    expect(e.state).toBe('STANDBY');
    e.feedFinal('三三三');
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);
    // Homophone wake word from the local model still wakes.
    const ev = e.feedFinal('小洲小洲');
    expect(e.state).toBe('ACTIVE');
    expect(ev.connectionAction).toBe('connect');
    e.feedFinal('三三三');
    expect(e.chart['18'].probing_depth_buccal).toEqual([3, 3, 3]);
    // Pause, then wake word also resumes, cursor kept.
    e.feedFinal('暂停');
    expect(e.state).toBe('PAUSED');
    e.feedFinal('小周小周');
    expect(e.state).toBe('ACTIVE');
    e.feedFinal('四四四');
    expect(e.chart['17'].probing_depth_buccal).toEqual([4, 4, 4]);
  });
  it('partial does not commit', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    const ev = e.feedPartial('三四三');
    expect(ev.commitState).toBe('PROVISIONAL');
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);
  });
  it('exception default fills remaining stage teeth', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧牙龈退缩');
    e.feedFinal('其他都是零');
    expect(e.chart['11'].recession_buccal).toEqual([0, 0, 0]);
  });

  it('after button activation fills immediately, preview provisionally', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('三三三');
    expect(e.chart['18'].probing_depth_buccal).toEqual([3, 3, 3]);
    const pv = e.previewPartial('三四');
    expect(pv.chart['17'].probing_depth_buccal[2]).toBe(3);
    expect(e.chart['17'].probing_depth_buccal).toEqual([null, null, null]);
  });
});

describe('voice auto-pause after 30s without effective audio input', () => {
  it('fires at exactly 30s idle, disconnects, keeps cursor, resumes via 小周继续', () => {
    const e = new VoiceSessionEngine();
    e.activate(0);
    e.feedFinal('右上颊侧探诊深度', 0);
    e.feedFinal('三三三', 0);
    expect(e.cursor.fdi).toBe(17);
    expect(e.checkAutoPause(VOICE_AUTO_PAUSE_MS - 1)).toBeNull();
    expect(e.state).toBe('ACTIVE');
    const ev = e.checkAutoPause(VOICE_AUTO_PAUSE_MS);
    expect(ev).not.toBeNull();
    expect(ev!.state).toBe('PAUSED');
    expect(ev!.pauseReason).toBe('auto');
    expect(ev!.connectionAction).toBe('disconnect');
    expect(ev!.intents).toEqual([{ type: 'AUTO_PAUSE' }]);
    expect(e.state).toBe('PAUSED');
    expect(e.pauseReason).toBe('auto');
    expect(e.cursor.fdi).toBe(17); // cursor kept across auto-pause
    // Paused dictation fills nothing; auto-pause does not re-trigger.
    e.feedFinal('九九九', VOICE_AUTO_PAUSE_MS + 5_000);
    expect(e.chart['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(e.checkAutoPause(VOICE_AUTO_PAUSE_MS + 120_000)).toBeNull();
    expect(e.autoPause()).toBeNull();
    // Bare 继续 still does not resume; 小周继续 reconnects and dictation
    // continues at the kept cursor.
    e.feedFinal('继续', VOICE_AUTO_PAUSE_MS + 121_000);
    expect(e.state).toBe('PAUSED');
    const resumeEv = e.feedFinal('小周继续', VOICE_AUTO_PAUSE_MS + 122_000);
    expect(e.state).toBe('ACTIVE');
    expect(e.pauseReason).toBeUndefined();
    expect(resumeEv.connectionAction).toBe('connect');
    e.feedFinal('四四四', VOICE_AUTO_PAUSE_MS + 123_000);
    expect(e.chart['17'].probing_depth_buccal).toEqual([4, 4, 4]);
  });

  it('speech-level audio activity resets the idle timer', () => {
    const e = new VoiceSessionEngine();
    e.activate(0);
    // Speaking with no recognized text still counts (host RMS signal).
    e.noteAudioActivity(25_000);
    expect(e.checkAutoPause(25_000 + VOICE_AUTO_PAUSE_MS - 1)).toBeNull();
    expect(e.state).toBe('ACTIVE');
    expect(e.checkAutoPause(25_000 + VOICE_AUTO_PAUSE_MS)).not.toBeNull();
    expect(e.state).toBe('PAUSED');
    expect(e.pauseReason).toBe('auto');
    // Activity while paused does not resume or re-arm anything.
    e.noteAudioActivity(200_000);
    expect(e.state).toBe('PAUSED');
    expect(e.checkAutoPause(300_000)).toBeNull();
  });

  it('recognized partial/final text resets the idle timer (auxiliary signal)', () => {
    const e = new VoiceSessionEngine();
    e.activate(0);
    e.feedPartial('三', 20_000);
    expect(e.checkAutoPause(20_000 + VOICE_AUTO_PAUSE_MS - 1)).toBeNull();
    e.feedFinal('右上颊侧探诊深度', 49_000);
    expect(e.checkAutoPause(49_000 + VOICE_AUTO_PAUSE_MS - 1)).toBeNull();
    expect(e.state).toBe('ACTIVE');
    expect(e.checkAutoPause(49_000 + VOICE_AUTO_PAUSE_MS)).not.toBeNull();
    expect(e.pauseReason).toBe('auto');
  });

  it('standby never auto-pauses; wake entry starts the timer; button resume re-arms', () => {
    const e = new VoiceSessionEngine();
    expect(e.state).toBe('STANDBY');
    expect(e.checkAutoPause(999_999)).toBeNull();
    expect(e.autoPause()).toBeNull();
    expect(e.state).toBe('STANDBY');
    // Wake word entry starts the idle timer at entry time.
    e.feedFinal('小周小周', 1_000);
    expect(e.state).toBe('ACTIVE');
    expect(e.checkAutoPause(1_000 + VOICE_AUTO_PAUSE_MS - 1)).toBeNull();
    expect(e.checkAutoPause(1_000 + VOICE_AUTO_PAUSE_MS)).not.toBeNull();
    expect(e.pauseReason).toBe('auto');
    // Button resume re-enters and re-arms from the press.
    e.activate(100_000);
    expect(e.state).toBe('ACTIVE');
    expect(e.pauseReason).toBeUndefined();
    expect(e.checkAutoPause(100_000 + VOICE_AUTO_PAUSE_MS - 1)).toBeNull();
    expect(e.checkAutoPause(100_000 + VOICE_AUTO_PAUSE_MS)).not.toBeNull();
  });

  it('manual pause is distinguishable and does not auto-trigger afterwards', () => {
    const e = new VoiceSessionEngine();
    e.activate(0);
    const ev = e.feedFinal('暂停', 1_000);
    expect(e.state).toBe('PAUSED');
    expect(e.pauseReason).toBe('manual');
    expect(ev.pauseReason).toBe('manual');
    expect(ev.connectionAction).toBe('disconnect');
    expect(e.checkAutoPause(1_000 + VOICE_AUTO_PAUSE_MS + 60_000)).toBeNull();
    expect(e.pauseReason).toBe('manual');
  });
});

describe('voice sample-recording regressions (2026-12-22)', () => {
  it('missing/implant digit lists', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上78左上68缺失');
    expect(e.chart['17'].tooth_type).toBe('missing');
    expect(e.chart['18'].tooth_type).toBe('missing');
    expect(e.chart['26'].tooth_type).toBe('missing');
    e.feedFinal('右上六左上五种植体');
    expect(e.chart['16'].tooth_type).toBe('implant');
    expect(e.chart['25'].tooth_type).toBe('implant');
  });
  it('range context + lower lingual distal walk + in-utterance correction', () => {
    const e = new VoiceSessionEngine();
    e.activate(); // dictation already entered via button/wake word
    e.feedFinal('小周，我们记录左下1到7的舌侧位点，还是从7的远中往一这样记录');
    expect(e.cursor).toMatchObject({ fdi: 37, side: 'lingual', direction: 'distalToMesial' });
    e.feedFinal('453');
    expect(e.chart['37'].probing_depth_lingual).toEqual([3, 5, 4]);
    e.feedFinal('534哦不对不对536');
    expect(e.chart['36'].probing_depth_lingual).toEqual([6, 3, 5]);
    expect(e.cursor.fdi).toBe(35);
  });
  it('negative GM from ITN hyphens and bare metric switch keeps quadrant', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('左下舌侧探诊深度从远中往近中');
    e.feedFinal('333');
    e.feedFinal('132好深度记完了现在开始记牙龈的位置');
    expect(e.cursor).toMatchObject({ metric: 'GM', side: 'lingual' });
    e.feedFinal('0-2-1');
    expect(e.chart['38'].recession_lingual).toEqual([-1, -2, 0]);
  });
  it('targeted correction with homophone tooth and 改成 group', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('不对现在有一个牙齿要改左下骨的舌侧牙龈退缩改成121');
    expect(e.chart['35'].recession_lingual).toEqual([1, 2, 1]);
  });
  it('MOB exception plus default, default does not overwrite', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('继续左下的松动度左下4二度松动其他牙都是零度');
    expect(e.chart['34'].mobility).toBe(2);
    expect(e.chart['33'].mobility).toBe(0);
    e.feedFinal('上颌其余的牙齿都是一度');
    expect(e.chart['34'].mobility).toBe(2);
  });
  it('repeat syntax and query homophones', () => {
    expect(extractVoiceNumbers('3个2')).toEqual([2, 2, 2]);
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    const ev = e.feedFinal('右上期根本擦病变是多少');
    expect(ev.answer).toContain('右上七根分叉');
    const ev2 = e.feedFinal('左下六舌侧牙椎带深度和牙龈退缩分别是多少');
    expect(ev2.answer).toContain('探诊深度');
    expect(ev2.answer).toContain('牙龈退缩');
  });
});

describe('complex correction sentences (build.45 field feedback)', () => {
  const active = () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('三三三'); // 18 buccal done, cursor on 17
    e.feedFinal('二二二'); // 17 buccal [2,2,2], cursor on 16
    return e;
  };
  it('FDI correction: 17录错了应该是455 replaces tooth 17, cursor unmoved', () => {
    const e = active();
    const ev = e.feedFinal('17录错了，应该是455');
    expect(ev.intents).toContainEqual(
      { type: 'CORRECT_TARGET', fdi: 17, side: undefined, metric: undefined, values: [4, 5, 5] });
    // Spoken order distal->mesial: storage [MB,B,DB] = [5,5,4].
    expect(e.chart['17'].probing_depth_buccal).toEqual([5, 5, 4]);
    expect(e.cursor.fdi).toBe(16);
    e.feedFinal('四四四');
    expect(e.chart['16'].probing_depth_buccal).toEqual([4, 4, 4]);
  });
  it('FDI correction variants parse to CORRECT_TARGET', () => {
    for (const s of ['把17改成455', '17应该是455', '17号颊侧455', '17颊侧改成455', '修改17舌侧121']) {
      const intents = parseVoiceUtterance(s);
      expect(intents, s).toContainEqual(expect.objectContaining({ type: 'CORRECT_TARGET', fdi: 17 }));
      expect(intents.some((i) => i.type === 'FILL_SEQUENCE'), s).toBe(false);
    }
    expect(parseVoiceUtterance('修改17舌侧121')).toContainEqual(
      { type: 'CORRECT_TARGET', fdi: 17, side: 'lingual', metric: undefined, values: [1, 2, 1] });
    expect(parseVoiceUtterance('左上七录错了应该是455')).toContainEqual(
      expect.objectContaining({ type: 'CORRECT_TARGET', fdi: 27, values: [4, 5, 5] }));
    expect(parseVoiceUtterance('17缺失')).toContainEqual(
      expect.objectContaining({ type: 'MARK_TOOTH_TYPE', fdi: 17, toothType: 'missing' }));
  });
  it('no-subject correction replaces last group; single value corrects last site', () => {
    const e = active();
    e.feedFinal('刚才录错了应该是455');
    expect(e.chart['17'].probing_depth_buccal).toEqual([5, 5, 4]);
    const e2 = active();
    e2.feedFinal('录错了应该是455');
    expect(e2.chart['17'].probing_depth_buccal).toEqual([5, 5, 4]);
    const e3 = active();
    e3.feedFinal('上一个录错了应该是9');
    // Single value, no tooth: last written site only (17 MB, storage index 0).
    expect(e3.chart['17'].probing_depth_buccal).toEqual([9, 2, 2]);
    const e4 = active();
    e4.feedFinal('17应该是9');
    // Single value against a named tooth: first site in walking order (DB).
    expect(e4.chart['17'].probing_depth_buccal).toEqual([2, 2, 9]);
  });
  it('split finals: 17录错了 | 应该是455 does not fill 1、7 in between', () => {
    const e = active();
    const ev = e.feedFinal('17录错了');
    expect(ev.intents).toContainEqual(expect.objectContaining({ type: 'PENDING_CORRECTION', fdi: 17 }));
    expect(e.chart['16'].probing_depth_buccal).toEqual([null, null, null]);
    expect(e.cursor.fdi).toBe(16);
    e.feedFinal('应该是455');
    expect(e.chart['17'].probing_depth_buccal).toEqual([5, 5, 4]);
    expect(e.chart['16'].probing_depth_buccal).toEqual([null, null, null]);
  });
  it('split finals: bare values continue a pending correction; 录错了 alone too', () => {
    const e = active();
    e.feedFinal('17录错了');
    e.feedFinal('455');
    expect(e.chart['17'].probing_depth_buccal).toEqual([5, 5, 4]);
    const e2 = active();
    e2.feedFinal('录错了');
    e2.feedFinal('应该是455');
    expect(e2.chart['17'].probing_depth_buccal).toEqual([5, 5, 4]);
    const e3 = active();
    e3.feedFinal('534不对');
    expect(e3.chart['16'].probing_depth_buccal).toEqual([null, null, null]);
    e3.feedFinal('536');
    expect(e3.chart['16'].probing_depth_buccal).toEqual([6, 3, 5]);
  });
  it('pending expires after one non-continuation final (normal dictation unaffected)', () => {
    const e = active();
    e.feedFinal('17录错了');
    e.feedFinal('继续四四四'); // not a bare-value continuation: dictation, pending cleared
    expect(e.chart['16'].probing_depth_buccal).toEqual([4, 4, 4]);
    e.feedFinal('应该是455'); // no pending left: last-group correction on 16
    expect(e.chart['16'].probing_depth_buccal).toEqual([5, 5, 4]);
    expect(e.chart['17'].probing_depth_buccal).toEqual([2, 2, 2]);
  });
  it('partial preview of a correction head fills nothing', () => {
    const e = active();
    for (const s of ['17', '17录错了', '17录错了应该是455']) {
      const pv = e.previewPartial(s);
      expect(pv.chart['16'].probing_depth_buccal, s).toEqual([null, null, null]);
    }
    expect(e.previewPartial('17录错了应该是455').chart['17'].probing_depth_buccal).toEqual([5, 5, 4]);
    expect(e.chart['17'].probing_depth_buccal).toEqual([2, 2, 2]); // committed untouched
  });
  it('plain dictation is not swallowed as FDI tooth', () => {
    expect(parseVoiceUtterance('455')).toContainEqual({ type: 'FILL_SEQUENCE', values: [4, 5, 5] });
    const bare = parseVoiceUtterance('17');
    expect(bare.some((i) => i.type === 'CORRECT_TARGET' || i.type === 'PENDING_CORRECTION')).toBe(false);
    expect(bare).toContainEqual({ type: 'FILL_SEQUENCE', values: [1, 7] });
    const e = active();
    e.feedFinal('455');
    expect(e.chart['16'].probing_depth_buccal).toEqual([5, 5, 4]);
  });
});

describe('voice preview aligner (build.39 field fix)', () => {
  it('duplicate-token partial burst previews at most one tooth group', () => {
    const a = new VoicePreviewAligner();
    expect(a.feedPartial(1, '三')).toBeNull(); // first frame: nothing stable yet
    a.feedPartial(1, '三三四');
    const stable = a.feedPartial(1, '三三四四三三四');
    expect(capPreviewText('三三四四三三四')).toBe('三三四');
    expect(stable).not.toBeNull();
    expect([...(stable ?? '')].length).toBeLessThanOrEqual(3);
  });
  it('same-text groups in different segments both commit; same seq only once', () => {
    const a = new VoicePreviewAligner();
    expect(a.commit(1)).toBe(true);
    expect(a.commit(2)).toBe(true); // legitimate 333 after 333, not swallowed
    expect(a.commit(2)).toBe(false); // duplicate callback idempotent
  });
  it('late partial dropped, later preview survives earlier commit', () => {
    const a = new VoicePreviewAligner();
    a.feedPartial(1, '三四三'); a.feedPartial(1, '三四三');
    a.feedPartial(2, '五四三'); a.feedPartial(2, '五四三');
    expect(a.commit(1)).toBe(true);
    expect(a.feedPartial(1, '三四三')).toBeNull();
    expect(a.pendingPreviews()).toEqual(['五四三']);
  });
  it('preview replay does not move committed cursor or chart', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    const chart = e.previewPartials(['三三四', '五四三']);
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);
    expect(e.cursor.fdi).toBe(18);
    expect(chart['18'].probing_depth_buccal.filter((v) => v != null)).toHaveLength(3);
  });
});

describe('sync-main adaptations (#109 null unexamined, #91 display order, #111 preset match)', () => {
  it('keeps BOP/SUP/PI null until voice explicitly writes them', () => {
    const e = new VoiceSessionEngine();
    expect(e.chart['18'].bleeding_buccal).toBeNull();
    expect(e.chart['18'].bleeding_lingual).toBeNull();
    expect(e.chart['18'].suppuration_buccal).toBeNull();
    expect(e.chart['18'].suppuration_lingual).toBeNull();
    expect(e.chart['18'].plaque).toEqual([null, null, null, null]);

    e.feedFinal('小周小周');
    const bopQuery = e.feedFinal('右上八颊侧探诊出血多少');
    expect(bopQuery.answer).toContain('未检查');
    const piQuery = e.feedFinal('右上八颊侧菌斑多少');
    expect(piQuery.answer).toContain('未检查');
  });

  it('writes BOP side-level examined state without touching opposite side or other teeth', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧探诊出血');
    e.feedFinal('零'); // 18 buccal DB (site 2) examined negative
    expect(e.chart['18'].bleeding_buccal).toEqual([false, false, false]);
    expect(e.chart['18'].bleeding_lingual).toBeNull();
    expect(e.chart['17'].bleeding_buccal).toBeNull();

    e.feedFinal('一'); // 18 buccal B (site 1) positive
    expect(e.chart['18'].bleeding_buccal).toEqual([false, true, false]);
    expect(e.feedFinal('右上八颊侧探诊出血多少').answer).toContain('0、1、0');
    expect(e.feedFinal('右上八舌侧探诊出血多少').answer).toContain('未检查');
  });

  it('preserves unexamined PI null sites on single-site writes and lingual writes', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧菌斑');
    e.feedFinal('一'); // 18 buccal DB (site 2) positive; MB/B/L stay null
    expect(e.chart['18'].plaque).toEqual([null, null, true, null]);
    expect(e.feedFinal('右上八颊侧菌斑多少').answer).toContain('空、空、1');
    expect(e.feedFinal('右上八舌侧菌斑多少').answer).toContain('未检查');

    e.feedFinal('右上八舌侧菌斑改成0');
    expect(e.chart['18'].plaque).toEqual([null, null, true, false]);
    expect(e.feedFinal('右上八舌侧菌斑多少').answer).toContain('0');
  });

  it('FILL_DEFAULT does not overwrite examined BOP sides or PI sites', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧探诊出血');
    e.feedFinal('一零零'); // 18 buccal [false, false, true]
    e.feedFinal('其他都是零');
    expect(e.chart['18'].bleeding_buccal).toEqual([false, false, true]);
    expect(e.chart['17'].bleeding_buccal).toEqual([false, false, false]);
    expect(e.chart['17'].bleeding_lingual).toBeNull();

    const e2 = new VoiceSessionEngine(); e2.feedFinal('小周小周');
    e2.feedFinal('右上颊侧菌斑');
    e2.feedFinal('一'); // 18 buccal DB = true
    e2.feedFinal('其他都是零');
    expect(e2.chart['18'].plaque).toEqual([false, false, true, null]);
    expect(e2.chart['17'].plaque).toEqual([false, false, false, null]);

    // Lingual default only sets plaque[3], keeping buccal sites null.
    const e3 = new VoiceSessionEngine(); e3.feedFinal('小周小周');
    e3.feedFinal('右上舌侧菌斑');
    e3.feedFinal('其他都是零');
    expect(e3.chart['18'].plaque).toEqual([null, null, null, false]);
  });

  it('clears BOP/SUP/PI/KTW when voice marks a tooth missing', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧探诊出血');
    e.feedFinal('一一一');
    e.chart['18'].suppuration_buccal = [true, false, false];
    e.chart['18'].plaque = [true, null, false, null];
    e.chart['18'].keratinized_tissue_width = 3;
    const missEv = e.feedFinal('右上八缺失');
    // M3 H2: non-empty tooth marked missing requires explicit multi-char confirmation.
    expect(missEv.commitState).toBe('NEEDS_CONFIRM');
    expect(missEv.riskLevel).toBe('high');
    const confirmEv = e.feedFinal('确认标记');
    expect(confirmEv.commitState).toBe('COMMITTED');
    expect(e.chart['18'].tooth_type).toBe('missing');
    expect(e.chart['18'].bleeding_buccal).toBeNull();
    expect(e.chart['18'].suppuration_buccal).toBeNull();
    expect(e.chart['18'].plaque).toEqual([null, null, null, null]);
    expect(e.chart['18'].keratinized_tissue_width).toBeNull();
  });

  it('matches #91 right-quadrant render order and #111 quadrant-clockwise route', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('三四五');
    // Stored anatomically [MB, B, DB] = [5, 4, 3]; rendered [2,1,0] -> [3, 4, 5].
    expect(siteDisplayOrder(18).map((i) => e.chart['18'].probing_depth_buccal[i])).toEqual([3, 4, 5]);
    e.feedFinal('左上颊侧探诊深度');
    e.feedFinal('六七八');
    expect(siteDisplayOrder(21).map((i) => e.chart['21'].probing_depth_buccal[i])).toEqual([6, 7, 8]);

    const cw = ENTRY_ORDER_PRESETS.find((p) => p.id === 'quadrant-clockwise')!;
    const runs = buildQuadrantRuns(cw.config.quadrantOrder);
    expect(cw.config.quadrantOrder).toEqual([1, 2, 3, 4]);
    expect(runs.map((r) => [r.quadrants, r.dir])).toEqual([
      [[1, 2], 'ltr'],
      [[3, 4], 'rtl'],
    ]);
    expect(VOICE_ROUTE.map((s) => [Math.floor(s.teeth[0] / 10), s.side, s.direction])).toEqual([
      [1, 'buccal', 'distalToMesial'],
      [2, 'buccal', 'mesialToDistal'],
      [2, 'lingual', 'distalToMesial'],
      [1, 'lingual', 'mesialToDistal'],
      [3, 'buccal', 'distalToMesial'],
      [4, 'buccal', 'mesialToDistal'],
      [4, 'lingual', 'distalToMesial'],
      [3, 'lingual', 'mesialToDistal'],
    ]);
  });
});

describe('KTW/SUP dictation (2026-12-27 sample, PDF ground truth)', () => {
  const ktwOf = (e: VoiceSessionEngine, fdi: number) => e.chart[String(fdi)].keratinized_tissue_width;
  const supPositives = (e: VoiceSessionEngine) => {
    const out: string[] = [];
    for (const [fdi, t] of Object.entries(e.chart)) {
      for (const [arr, side] of [[t.suppuration_buccal, 'B'], [t.suppuration_lingual, 'L']] as const) {
        arr?.forEach((b, i) => { if (b) out.push(`${fdi}${side}${i}`); });
      }
    }
    return out.sort();
  };

  it('normalizes KTW/SUP ASR variants in tooth context only', () => {
    expect(normalizeVoiceText('从右上期开始')).toBe('从右上七开始');
    expect(normalizeVoiceText('从右下气开始')).toBe('从右下七开始');
    expect(normalizeVoiceText('左上午的额侧远中')).toBe('左上五的腭侧远中');
    expect(normalizeVoiceText('右下午的舌侧近中')).toBe('右下五的舌侧近中');
    expect(normalizeVoiceText('我直接报一溢脓的喂点吧')).toBe('我直接报溢脓的位点吧');
    expect(normalizeVoiceText('右下五的颊侧镜中')).toBe('右下五的颊侧近中');
    expect(normalizeVoiceText('右上四颊远中')).toBe('右上四颊侧远中');
    expect(normalizeVoiceText('星期')).toBe('星期'); // 期 outside tooth ref survives
  });

  it('KTW sequential route 17→27, 47→37 matches PDF, with anchor and correction', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上八左上八右下八左下八缺失');
    e.feedFinal('好现在开始录角化龈宽度');
    expect(e.cursor).toMatchObject({ metric: 'KTW', fdi: 17 });
    e.feedFinal('从右上七开始');
    e.feedFinal('三三二五五五六'); // 17..11
    e.feedFinal('现在到左上一');
    expect(e.cursor.fdi).toBe(21);
    e.feedFinal('七五五五五三三'); // 21..27, 25 first reported 5
    e.feedFinal('有一个错误左上五应该是四');
    e.feedFinal('角化龈宽度应该是四'); // repeated correction, same value
    e.feedFinal('现在到下颌');
    expect(e.cursor.fdi).toBe(47);
    e.feedFinal('从右下七开始');
    e.feedFinal('一一二一一二二'); // 47..41
    e.feedFinal('到左下一');
    e.feedFinal('二二一一二一一'); // 31..37
    const upper = [17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27].map((f) => ktwOf(e, f));
    const lower = [47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37].map((f) => ktwOf(e, f));
    expect(upper).toEqual([3, 3, 2, 5, 5, 5, 6, 7, 5, 5, 5, 4, 3, 3]);
    expect(lower).toEqual([1, 1, 2, 1, 1, 2, 2, 2, 2, 1, 1, 2, 1, 1]);
    expect(ktwOf(e, 18)).toBeNull();
    expect(e.feedFinal('左上五角化龈宽度是多少').answer).toContain('4毫米');
  });

  it('KTW two-digit value stays one tooth, missing teeth skipped on route', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上八右上七缺失');
    e.feedFinal('角化龈宽度');
    expect(e.cursor.fdi).toBe(16); // 18/17 missing -> route starts at 16
    e.feedFinal('十二三');
    expect(ktwOf(e, 16)).toBe(12);
    expect(ktwOf(e, 15)).toBe(3);
  });

  it('SUP exception list writes only named positives, rest null until finished', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上八左上八右下八左下八缺失');
    e.feedFinal('现在录溢脓也是从右上七开始我直接报溢脓的位点吧');
    expect(e.cursor.metric).toBe('SUP');
    for (const s of [
      '右上七颊侧远中', '右上六颊侧近中', '右上四颊侧远中和颊侧中央',
      '左上三颊侧远中', '左上四颊侧近中', '左上五颊侧近中', '左上五腭侧远中',
      '下颌', '右下五颊侧近中', '右下四颊侧中央',
      '左下五舌侧近中和远中', '右下五舌侧近中',
    ]) e.feedFinal(s);
    // PDF: 13 positive sites (site index mesial0/center1/distal2).
    expect(supPositives(e)).toEqual([
      '14B1', '14B2', '16B0', '17B2', '23B2', '24B0', '25B0', '25L2',
      '35L0', '35L2', '44B1', '45B0', '45L0',
    ]);
    expect(e.chart['17'].suppuration_buccal).toEqual([false, false, true]);
    expect(e.chart['17'].suppuration_lingual).toBeNull(); // opposite side unexamined
    expect(e.chart['11'].suppuration_buccal).toBeNull(); // unreported tooth unexamined
    expect(e.chart['35'].suppuration_buccal).toBeNull();
    expect(e.feedFinal('右上七溢脓多少').answer).toContain('颊侧远中阳性');
    expect(e.feedFinal('左上一溢脓多少').answer).toContain('未检查');
  });

  it('SUP list survives ASR homophone shapes from the sample transcript', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('现在录溢脓');
    e.feedFinal('右上7远家'); // 17 颊侧远中
    e.feedFinal('右上6近价'); // 16 颊侧近中
    e.feedFinal('左上午颊侧近中'); // 25 颊侧近中
    e.feedFinal('左上五的额侧远中'); // 25 腭侧远中
    e.feedFinal('右下五的颊侧镜中'); // 45 颊侧近中
    e.feedFinal('颊侧中央'); // tooth omitted -> still 45
    expect(supPositives(e)).toEqual(['16B0', '17B2', '25B0', '25L2', '45B0', '45B1']);
  });

  it('explicit 其余都是阴性 batches SUP negatives, positives preserved', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上八缺失');
    e.feedFinal('现在录溢脓');
    e.feedFinal('右上七颊侧远中');
    e.feedFinal('其余都是阴性');
    expect(supPositives(e)).toEqual(['17B2']);
    expect(e.chart['11'].suppuration_buccal).toEqual([false, false, false]);
    expect(e.chart['11'].suppuration_lingual).toEqual([false, false, false]);
    expect(e.chart['18'].suppuration_buccal).toBeNull(); // missing stays null
  });

  it('site-list shape does not write SUP outside SUP context', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('现在到左上七颊侧');
    expect(e.chart['27'].suppuration_buccal).toBeNull();
    expect(e.cursor.metric).toBe('PD');
  });
});

describe('KTW/SUP raw-transcript split shapes', () => {
  it('chitchat and filler words do not fill KTW values', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('角化龈宽度从右上七开始');
    e.feedFinal('好嘴巴长大一点');
    e.feedFinal('三');
    expect(e.chart['17'].keratinized_tissue_width).toBe(3);
    expect(e.cursor.fdi).toBe(16);
    e.feedFinal('有一个错误');
    expect(e.chart['16'].keratinized_tissue_width).toBeNull();
  });
  it('quadrant head split across finals: 左上的。| 五应该是4', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('角化龈宽度');
    e.feedFinal('左上的');
    e.feedFinal('五应该是4');
    expect(e.chart['25'].keratinized_tissue_width).toBe(4);
  });
  it('quadrant head split: 右下。| 五的颊侧近中 writes 45 not last tooth', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('现在录溢脓');
    e.feedFinal('左上五颊侧近中');
    e.feedFinal('右下');
    e.feedFinal('五的颊侧近中');
    expect(e.chart['45'].suppuration_buccal).toEqual([true, false, false]);
    expect(e.chart['25'].suppuration_buccal).toEqual([true, false, false]);
  });
});

describe('exception lists: no implicit default, explicit 其他位点阴性 only (2026-12-27 ruling)', () => {
  it('BOP list + 报完了 fills nothing; explicit 其他位点阴性 fills both sides', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上八左上八右下八左下八缺失');
    e.feedFinal('探诊出血右上七颊侧远中和颊侧中央');
    e.feedFinal('左上五腭侧近中');
    e.feedFinal('右下六舌侧远中');
    e.feedFinal('报完了'); // finish fills nothing (new ruling)
    expect(e.chart['11'].bleeding_buccal).toBeNull();
    expect(e.chart['17'].bleeding_lingual).toBeNull();
    e.feedFinal('其他位点阴性'); // explicit designation fills
    expect(e.chart['17'].bleeding_buccal).toEqual([false, true, true]);
    expect(e.chart['17'].bleeding_lingual).toEqual([false, false, false]);
    expect(e.chart['25'].bleeding_lingual).toEqual([true, false, false]);
    expect(e.chart['46'].bleeding_lingual).toEqual([false, false, true]);
    expect(e.chart['11'].bleeding_buccal).toEqual([false, false, false]);
    expect(e.chart['31'].bleeding_lingual).toEqual([false, false, false]);
    expect(e.chart['18'].bleeding_buccal).toBeNull(); // missing
    // Explicit fill is one undoable transaction.
    e.feedFinal('撤销');
    expect(e.chart['11'].bleeding_buccal).toBeNull();
    e.feedFinal('重做');
    expect(e.chart['11'].bleeding_buccal).toEqual([false, false, false]);
  });

  it('PI list + switching metric fills nothing; explicit 其他位置菌斑阴性 fills', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('菌斑左上五颊侧近中');
    e.feedFinal('右下五舌侧中央'); // lingual single site -> plaque[3]
    e.feedFinal('探诊深度'); // metric switch fills nothing (new ruling)
    expect(e.cursor.metric).toBe('PD');
    expect(e.chart['11'].plaque).toEqual([null, null, null, null]);
    expect(e.chart['25'].plaque).toEqual([true, null, null, null]);
    // Explicit sentence with metric word applies to that metric.
    e.feedFinal('其他位置菌斑阴性');
    expect(e.chart['25'].plaque).toEqual([true, false, false, false]);
    expect(e.chart['45'].plaque).toEqual([false, false, false, true]);
    expect(e.chart['11'].plaque).toEqual([false, false, false, false]);
  });

  it('SUP list + 结束 ends session and fills nothing', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('溢脓右上七颊侧远中');
    e.feedFinal('结束');
    expect(e.state).toBe('STANDBY');
    expect(e.chart['17'].suppuration_buccal).toEqual([false, false, true]);
    expect(e.chart['11'].suppuration_lingual).toBeNull();
    expect(e.chart['17'].suppuration_lingual).toBeNull();
  });

  it('MOB list + 没了 fills nothing; explicit 其他牙都是零度 defaults to 0', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('左下八缺失');
    e.feedFinal('松动度右上六二度');
    e.feedFinal('左下五一 度');
    e.feedFinal('没了'); // finish fills nothing (new ruling)
    expect(e.chart['11'].mobility).toBeNull();
    e.feedFinal('其他牙都是零度');
    expect(e.chart['11'].mobility).toBe(0);
    expect(e.chart['16'].mobility).toBe(2);
    expect(e.chart['35'].mobility).toBe(1);
    expect(e.chart['38'].mobility).toBeNull(); // missing
  });

  it('sequential BOP dictation does not trigger list finish on switch or 报完', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧探诊出血');
    e.feedFinal('一零一'); // 18 buccal sequential
    e.feedFinal('报完了');
    expect(e.chart['17'].bleeding_buccal).toBeNull();
    e.feedFinal('探诊深度');
    expect(e.chart['17'].bleeding_buccal).toBeNull();
    expect(e.chart['17'].bleeding_lingual).toBeNull();
  });

  it('list then sequential numbers of same metric cancels default fill', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('探诊出血右上七颊侧远中');
    e.feedFinal('一零一'); // back to sequential BOP at cursor
    e.feedFinal('报完了');
    expect(e.chart['11'].bleeding_buccal).toBeNull();
  });
});

describe('KTW third molars + single-digit long gaps (2026-12-27 ruling)', () => {
  const ktwOf = (e: VoiceSessionEngine, fdi: number) => e.chart[String(fdi)].keratinized_tissue_width;
  it('route includes present third molars 18→28 / 48→38', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('角化龈宽度');
    expect(e.cursor.fdi).toBe(18);
    e.feedFinal('四三三二五五五六七五五五四三三二'); // 18..28 (16 teeth)
    expect([18, 17, 11, 21, 27, 28].map((f) => ktwOf(e, f))).toEqual([4, 3, 6, 7, 3, 2]);
    e.feedFinal('现在到下颌');
    expect(e.cursor.fdi).toBe(48);
    e.feedFinal('二一一二一一二二二二一一二一一二'); // 48..38
    expect([48, 47, 41, 31, 37, 38].map((f) => ktwOf(e, f))).toEqual([2, 1, 2, 2, 1, 2]);
  });
  it('anchor 从右上八开始 / 从右上七开始 both align', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('角化龈宽度从右上八开始');
    expect(e.cursor.fdi).toBe(18);
    e.feedFinal('角化龈宽度从右上七开始');
    expect(e.cursor.fdi).toBe(17);
  });
  it('single-digit finals with chitchat gaps advance one tooth each, preview does not commit', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上八左上八右下八左下八缺失');
    e.feedFinal('角化龈宽度从右上七开始');
    const pv = e.previewPartial('三');
    expect(pv.chart['17'].keratinized_tissue_width).toBe(3); // provisional
    expect(ktwOf(e, 17)).toBeNull(); // not committed
    e.feedFinal('三');
    e.feedFinal('好嘴巴长大一点'); // long gap / chitchat, cursor holds
    e.feedFinal('三'); // same digit again is a new tooth, not deduped
    e.feedFinal('录完了'); // bare finish outside a list: no-op, cursor holds
    e.feedFinal('二');
    expect([17, 16, 15].map((f) => ktwOf(e, f))).toEqual([3, 3, 2]);
    expect(e.cursor.fdi).toBe(14);
  });
});

describe('both dictation styles for every metric (2026-12-27 ruling)', () => {
  it('PD exception list: named sites with values, omission沿用, no default fill', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('探诊深度右上六颊侧远中六左下五舌侧近中五');
    expect(e.chart['16'].probing_depth_buccal).toEqual([null, null, 6]);
    expect(e.chart['35'].probing_depth_lingual).toEqual([5, null, null]);
    e.feedFinal('颊侧中央四'); // tooth omitted -> still 35, side switches
    expect(e.chart['35'].probing_depth_buccal).toEqual([null, 4, null]);
    e.feedFinal('远中七'); // tooth+side omitted -> 35 buccal distal
    expect(e.chart['35'].probing_depth_buccal).toEqual([null, 4, 7]);
    e.feedFinal('右上六颊侧远中六中央四'); // same tooth multi-site, side omitted later
    expect(e.chart['16'].probing_depth_buccal).toEqual([null, 4, 6]);
    e.feedFinal('报完了'); // PD list finish: unreported stays empty, no fill
    expect(e.chart['11'].probing_depth_buccal).toEqual([null, null, null]);
    expect(e.chart['16'].probing_depth_lingual).toEqual([null, null, null]);
    e.feedFinal('牙龈退缩'); // metric switch also fills nothing for PD
    expect(e.chart['11'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('GM exception list with negatives; anchor sentence stays sequential', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('牙龈退缩左上五颊侧远中负一中央零近中一');
    expect(e.chart['25'].recession_buccal).toEqual([1, 0, -1]);
    e.feedFinal('报完了');
    expect(e.chart['11'].recession_buccal).toEqual([null, null, null]);
    // Anchor + site word + digit run is sequential route dictation.
    const e2 = new VoiceSessionEngine(); e2.feedFinal('小周小周');
    e2.feedFinal('探诊深度现在到左上七颊侧远中四五五');
    expect(e2.chart['27'].probing_depth_buccal).toEqual([4, 5, 5]); // Q2 buccal walks mesial->distal
  });

  it('FURC exception list: named molars, unreported stay empty (no default 0)', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('根分叉右上六二度左上七一度');
    expect(e.chart['16'].furcation_buccal).toEqual([2]);
    expect(e.chart['27'].furcation_buccal).toEqual([1]);
    e.feedFinal('右上六舌侧一度'); // side named, no metric word, FURC in progress
    expect(e.chart['16'].furcation_lingual?.[0]).toBe(1);
    e.feedFinal('报完了');
    expect(e.chart['17'].furcation_buccal).toBeNull();
    expect(e.chart['46'].furcation_buccal).toBeNull();
  });

  it('KTW targeted list coexists with sequential route, cursor unmoved', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('角化龈宽度左上五四右上七三');
    expect(e.chart['25'].keratinized_tissue_width).toBe(4);
    expect(e.chart['17'].keratinized_tissue_width).toBe(3);
    expect(e.chart['11'].keratinized_tissue_width).toBeNull();
    // Sequential route still starts at 18 and resumes after targeted entries.
    e.feedFinal('角化龈宽度从右上八开始');
    e.feedFinal('二');
    expect(e.chart['18'].keratinized_tissue_width).toBe(2);
    expect(e.cursor.fdi).toBe(17);
    e.feedFinal('左上五六右上六五'); // targeted pair mid-route, no metric word
    expect(e.chart['25'].keratinized_tissue_width).toBe(6);
    expect(e.chart['16'].keratinized_tissue_width).toBe(5);
    expect(e.cursor.fdi).toBe(17); // route cursor untouched
    e.feedFinal('三'); // sequence resumes at 17
    expect(e.chart['17'].keratinized_tissue_width).toBe(3);
    expect(e.cursor.fdi).toBe(16);
  });

  it('SUP sequential 101 dictation; finish/switch fills nothing', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('溢脓');
    e.feedFinal('一零一零一零'); // 18 buccal distal->mesial, then 17
    expect(e.chart['18'].suppuration_buccal).toEqual([true, false, true]);
    expect(e.chart['17'].suppuration_buccal).toEqual([false, true, false]);
    e.feedFinal('报完了');
    expect(e.chart['11'].suppuration_buccal).toBeNull();
    e.feedFinal('探诊深度');
    expect(e.chart['11'].suppuration_lingual).toBeNull();
  });

  it('MOB and FURC sequential per-tooth dictation', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('松动度');
    e.feedFinal('零零一二'); // 18,17,16,15
    expect([18, 17, 16, 15].map((f) => e.chart[String(f)].mobility)).toEqual([0, 0, 1, 2]);
    e.feedFinal('报完了'); // sequential: no default-0 fill
    expect(e.chart['11'].mobility).toBeNull();
    const e2 = new VoiceSessionEngine(); e2.feedFinal('小周小周');
    e2.feedFinal('根分叉');
    e2.feedFinal('一二三'); // molars only: 18,17,16
    expect(e2.chart['18'].furcation_buccal).toEqual([1]);
    expect(e2.chart['17'].furcation_buccal).toEqual([2]);
    expect(e2.chart['16'].furcation_buccal).toEqual([3]);
    expect(e2.chart['15'].furcation_buccal).toBeNull();
  });

  it('mode switch mid-metric both ways: sequence -> list -> sequence', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('三三二'); // 18 sequential
    expect(e.chart['18'].probing_depth_buccal).toEqual([2, 3, 3]);
    expect(e.cursor.fdi).toBe(17);
    e.feedFinal('左下五舌侧近中六'); // switch to list, no metric word
    expect(e.chart['35'].probing_depth_lingual).toEqual([6, null, null]);
    expect(e.cursor.fdi).toBe(17); // route position preserved
    e.feedFinal('四四三'); // back to sequential, resumes at 17
    expect(e.chart['17'].probing_depth_buccal).toEqual([3, 4, 4]);
    expect(e.chart['11'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('BOP list then PD list fills no BOP defaults (cross-metric list switch)', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('探诊出血右上七颊侧远中');
    e.feedFinal('探诊深度左下五舌侧近中六');
    expect(e.chart['11'].bleeding_buccal).toBeNull(); // switch fills nothing
    expect(e.chart['17'].bleeding_buccal).toEqual([false, false, true]);
    expect(e.chart['35'].probing_depth_lingual).toEqual([6, null, null]);
    expect(e.chart['11'].probing_depth_buccal).toEqual([null, null, null]);
  });
});

describe('explicit list default sentences (2026-12-27 ruling)', () => {
  it('FURC list + 报完 fills nothing; 其他牙零度 fills molars 0 only', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('右下八缺失');
    e.feedFinal('根分叉右上六二度左上七一度');
    e.feedFinal('报完了');
    expect(e.chart['17'].furcation_buccal).toBeNull();
    e.feedFinal('其他牙零度');
    expect(e.chart['16'].furcation_buccal).toEqual([2]); // reported preserved
    expect(e.chart['27'].furcation_buccal).toEqual([1]);
    expect(e.chart['17'].furcation_buccal).toEqual([0]);
    expect(e.chart['17'].furcation_lingual).toEqual([0, 0]); // upper molar 2 sites
    expect(e.chart['46'].furcation_lingual).toEqual([0]); // lower molar 1 site
    expect(e.chart['11'].furcation_buccal).toBeNull(); // non-molar untouched
    expect(e.chart['48'].furcation_buccal).toBeNull(); // missing untouched
    e.feedFinal('撤销'); // explicit fill undoable
    expect(e.chart['17'].furcation_buccal).toBeNull();
  });

  it('explicit variants: 其他都阴性 / 剩下的都阴性 / 其余位点都是阴性 / 其他都是0', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('溢脓右上七颊侧远中');
    e.feedFinal('其他都阴性');
    expect(e.chart['11'].suppuration_buccal).toEqual([false, false, false]);
    expect(e.chart['17'].suppuration_buccal).toEqual([false, false, true]);

    const e2 = new VoiceSessionEngine(); e2.feedFinal('小周小周');
    e2.feedFinal('探诊出血左上五颊侧近中');
    e2.feedFinal('剩下的都阴性');
    expect(e2.chart['11'].bleeding_lingual).toEqual([false, false, false]);
    expect(e2.chart['25'].bleeding_buccal).toEqual([true, false, false]);

    const e3 = new VoiceSessionEngine(); e3.feedFinal('小周小周');
    e3.feedFinal('菌斑右下五颊侧中央');
    e3.feedFinal('其余位点都是阴性');
    expect(e3.chart['45'].plaque).toEqual([false, true, false, false]);
    expect(e3.chart['11'].plaque).toEqual([false, false, false, false]);

    const e4 = new VoiceSessionEngine(); e4.feedFinal('小周小周');
    e4.feedFinal('松动度右上六二度');
    e4.feedFinal('其他都是0');
    expect(e4.chart['11'].mobility).toBe(0);
    expect(e4.chart['16'].mobility).toBe(2);
  });

  it('explicit sentence with metric word: 其他位点探诊出血阴性', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('探诊出血右上七颊侧远中');
    e.feedFinal('其他位点探诊出血阴性');
    expect(e.chart['11'].bleeding_buccal).toEqual([false, false, false]);
    expect(e.chart['17'].bleeding_buccal).toEqual([false, false, true]);
  });

  it('same-breath list entries + explicit default', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('探诊出血右上七颊侧远中其他位点阴性');
    expect(e.chart['17'].bleeding_buccal).toEqual([false, false, true]);
    expect(e.chart['11'].bleeding_lingual).toEqual([false, false, false]);
    const e2 = new VoiceSessionEngine(); e2.feedFinal('小周小周');
    e2.feedFinal('根分叉右上六二度其他牙零度');
    expect(e2.chart['16'].furcation_buccal).toEqual([2]);
    expect(e2.chart['17'].furcation_buccal).toEqual([0]);
  });

  it('no list context: explicit sentence does not trigger', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('其他位点阴性');
    expect(e.chart['11'].bleeding_buccal).toBeNull();
    expect(e.chart['11'].suppuration_buccal).toBeNull();
    e.feedFinal('其他位点探诊出血阴性'); // metric word but no list context
    expect(e.chart['11'].bleeding_buccal).toBeNull();
    e.feedFinal('其他牙零度');
    expect(e.chart['11'].mobility).toBeNull();
    expect(e.chart['17'].furcation_buccal).toBeNull();
  });

  it('PD/GM/KTW lists: explicit sentence fills nothing', () => {
    const e = new VoiceSessionEngine(); e.feedFinal('小周小周');
    e.feedFinal('探诊深度右上六颊侧远中六');
    e.feedFinal('其他位点阴性');
    expect(e.chart['11'].probing_depth_buccal).toEqual([null, null, null]);
    expect(e.chart['16'].probing_depth_lingual).toEqual([null, null, null]);
    const e2 = new VoiceSessionEngine(); e2.feedFinal('小周小周');
    e2.feedFinal('角化龈宽度左上五四右上七三');
    e2.feedFinal('其他牙零度');
    expect(e2.chart['11'].keratinized_tissue_width).toBeNull();
    expect(e2.chart['25'].keratinized_tissue_width).toBe(4);
  });
});

describe('display calibration (normalizeVoiceTranscript)', () => {
  it('calibrates homophones for display, keeping punctuation and digits', () => {
    expect(normalizeVoiceTranscript('左上午的额侧远中。')).toBe('左上五的腭侧远中。');
    expect(normalizeVoiceTranscript('右下四的夹侧中央')).toBe('右下四的颊侧中央');
    expect(normalizeVoiceTranscript('右下五的颊侧镜中')).toBe('右下五的颊侧近中');
    expect(normalizeVoiceTranscript('我直接报一溢脓的喂点吧')).toBe('我直接报溢脓的位点吧');
    expect(normalizeVoiceTranscript('从右上期开始，3。3。2。')).toBe('从右上七开始，3。3。2。');
    expect(normalizeVoiceTranscript('Wu.')).toBe('五.');
  });
  it('does not mangle ordinary words the parser-only rules would', () => {
    expect(normalizeVoiceTranscript('减少一点')).toBe('减少一点');
    expect(normalizeVoiceTranscript('牙龈炎')).toBe('牙龈炎');
  });
  it('matches parser calibration on the same utterance', () => {
    const raw = '左上午颊侧近中，额侧远中';
    expect(normalizeVoiceText(normalizeVoiceTranscript(raw))).toBe(normalizeVoiceText(raw));
  });
});

describe('orchestrator optimizations (cross-utterance, reverse lists, preview & manual sync)', () => {
  it('L0 calibration handles Send 13, Yling I, homophone teeth/sides, 舌，侧, and wake homophones', () => {
    expect(normalizeVoiceTranscript('Send 13。')).toBe('三13。');
    expect(normalizeVoiceTranscript('Yling I.')).toBe('101.');
    expect(normalizeVoiceTranscript('现在开始抱左上移。')).toBe('现在开始抱左上一。');
    expect(normalizeVoiceTranscript('好，从左上起额侧开始。')).toBe('好，从左上七腭侧开始。');
    expect(normalizeVoiceTranscript('右上移到右上物额侧出血都是。')).toBe('右上一到右上五腭侧出血都是。');
    expect(normalizeVoiceTranscript('左上7假设中央也是0。')).toBe('左上7颊侧中央也是0。');
    expect(normalizeVoiceTranscript('左上切舌，侧近远中都是二度。')).toBe('左上七舌侧近远中都是二度。');
    expect(normalizeVoiceTranscript('根分叉并变是多少？')).toBe('根分叉病变是多少？');
    expect(isWakeWord('小州小州')).toBe(true);
    expect(isWakeWord('小粥小粥')).toBe(true);
    expect(isWakeWord('小周')).toBe(false);
    expect(isResumeWord('小洲继续')).toBe(true);
    expect(isResumeWord('继续')).toBe(false);
    // Ordinary words remain unharmed.
    expect(normalizeVoiceTranscript('移动一下位置')).toBe('移动一下位置');
    expect(normalizeVoiceTranscript('假设情况正常')).toBe('假设情况正常');
  });

  it('cross-utterance queries (short sample pattern)', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.chart['36'].probing_depth_lingual = [4, 5, 3];
    e.chart['36'].recession_lingual = [0, 1, 2];
    e.chart['17'].furcation_buccal = [2];
    e.feedFinal('左下6。');
    e.feedFinal('舌侧牙住袋深度。');
    const q1 = e.feedFinal('和牙龈退缩分别是多少？');
    expect(q1.answer).toContain('左下六舌腭侧探诊深度4、5、3');
    expect(q1.answer).toContain('左下六舌腭侧牙龈退缩0、1、2');
    e.feedFinal('右上漆。');
    const q2 = e.feedFinal('根分叉并变是多少？');
    expect(q2.answer).toContain('右上七根分叉2度');
  });

  it('cross-utterance missing/implant tooth lists without polluting PD or swallowing digit runs', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上七八左上68。');
    e.feedFinal('右下678。');
    e.feedFinal('左下六八缺失。');
    expect([17, 18, 26, 28, 36, 38, 46, 47, 48].every((f) => e.chart[String(f)].tooth_type === 'missing')).toBe(true);
    expect(e.chart['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(e.chart['46'].probing_depth_buccal).toEqual([null, null, null]);
    e.feedFinal('右上六左上。');
    e.feedFinal('5、左下五右下5种植体。');
    expect([16, 25, 35, 45].every((f) => e.chart[String(f)].tooth_type === 'implant')).toBe(true);
    // Repeated-digit dictation strings never trigger PENDING_TOOTH_LIST.
    expect(parseVoiceUtterance('左上7553').some((i) => i.type === 'PENDING_TOOTH_LIST')).toBe(false);
    expect(parseVoiceUtterance('右上6111').some((i) => i.type === 'PENDING_TOOTH_LIST')).toBe(false);
  });

  it('plan tail 然后到 | 舌侧 does not flip side, and echo phrase does not overwrite', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧开始，然后到。');
    e.feedFinal('舌侧。');
    expect(e.cursor.side).toBe('buccal');
    e.feedFinal('674。');
    expect(e.chart['18'].probing_depth_buccal).toEqual([4, 7, 6]);
    e.feedFinal('刚刚报的78是左上漆的颊侧。');
    expect(e.chart['27'].probing_depth_buccal).toEqual([null, null, null]);
  });

  it('bare metric switch after stage wrap restores previous quadrant, side, and direction', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('我们记录左下1到7的舌侧位点，还是从七的远中往一这样记录');
    for (const v of ['453', '535', '523', '536', '322', '313', '132']) e.feedFinal(v);
    expect(e.cursor.fdi).toBe(18); // wrapped to upper right buccal
    e.feedFinal('好牙，这盖深度记完了。');
    e.feedFinal('现在开始记。');
    e.feedFinal('牙龈退呃这个牙龈的位置。');
    expect(e.cursor).toMatchObject({ fdi: 37, side: 'lingual', metric: 'GM', direction: 'distalToMesial' });
    e.feedFinal('001');
    expect(e.chart['37'].recession_lingual).toEqual([1, 0, 0]);
  });

  it('multi-turn correction merges fdi/side/metric across three finals', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('左下舌侧牙龈退缩，从远中往近中');
    e.feedFinal('呃，不对，现在有一个牙齿要改，左下五的舌侧。');
    e.feedFinal('牙龈退缩。改成。');
    e.feedFinal('121。');
    expect(e.chart['35'].recession_lingual).toEqual([1, 2, 1]);
  });

  it('self-corrected anchor uses last tooth ref while preserving KTW 左上四左上的54', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上八缺失');
    e.feedFinal('牙龈退缩右上颊侧开始');
    e.feedFinal('右上七要右上六开始。');
    expect(e.cursor.fdi).toBe(16);
    const e2 = new VoiceSessionEngine();
    e2.activate();
    e2.feedFinal('角化龈宽度');
    e2.feedFinal('现在到左上四左上的54。');
    expect(e2.chart['24'].keratinized_tissue_width).toBe(5);
    expect(e2.chart['25'].keratinized_tissue_width).toBe(4);
  });

  it('values before anchor, split range fill, split all-default, and jaw-scoped MOB default', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('左上颊侧探诊出血');
    e.feedFinal('左上七腭侧从远中往近中');
    for (const v of ['101', '111', '101', '101', '101', '101']) e.feedFinal(v); // 27..22
    e.feedFinal('101。现在开始抱右上一额侧。');
    expect(e.chart['21'].bleeding_lingual).toEqual([true, false, true]);
    expect(e.cursor).toMatchObject({ fdi: 11, side: 'lingual' });
    e.feedFinal('右上移到右上物额侧出血都是。');
    e.feedFinal('101。');
    for (const f of [11, 12, 13, 14, 15]) {
      expect(e.chart[String(f)].bleeding_lingual).toEqual([true, false, true]);
    }
    e.feedFinal('牙龈退缩');
    e.feedFinal('上颌牙额侧所有的。');
    e.feedFinal('你这个都是零原因的位置都是0。');
    expect(e.chart['11'].recession_lingual).toEqual([0, 0, 0]);
    expect(e.chart['27'].recession_lingual).toEqual([0, 0, 0]);
    expect(e.chart['31'].recession_lingual).toEqual([null, null, null]);
    e.feedFinal('松动度');
    e.feedFinal('右上6。');
    e.feedFinal('和左上72度。');
    e.feedFinal('上颌其余的牙齿都是一度。');
    expect(e.chart['16'].mobility).toBe(2);
    expect(e.chart['27'].mobility).toBe(2);
    expect(e.chart['11'].mobility).toBe(1);
    expect(e.chart['31'].mobility).toBeNull();
  });

  it('reverse PI list continuation, 也是0, and cross-utterance 只有左上的 | 5 | 右上6 | 菌斑阳性', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('菌斑？');
    e.feedFinal('呃，我只报没有菌斑的地方吧。');
    e.feedFinal('右上骨颊侧中央。');
    e.feedFinal('右上4颊侧中央。');
    e.feedFinal('右上三右上二右上一。');
    e.feedFinal('左上一。');
    e.feedFinal('左上2。');
    e.feedFinal('左上3。');
    e.feedFinal('左上4颊侧中央。');
    e.feedFinal('都是没有。');
    e.feedFinal('都是零。');
    e.feedFinal('左上7假设中央也是0。');
    for (const f of [15, 14, 13, 12, 11, 21, 22, 23, 24, 27]) {
      expect(e.chart[String(f)].plaque).toEqual([null, false, null, null]);
    }
    expect(e.chart['16'].plaque).toEqual([null, null, null, null]);
    e.feedFinal('好到上颌舌侧。');
    e.feedFinal('上颌舌侧只有左上的。');
    e.feedFinal('5。');
    e.feedFinal('右上6。');
    e.feedFinal('菌斑阳性？');
    expect(e.chart['25'].plaque).toEqual([null, null, null, true]);
    expect(e.chart['16'].plaque).toEqual([null, null, null, true]);
    expect(e.chart['28'].plaque).toEqual([null, null, null, null]);
  });

  it('positive SUP split tooth | site waits for site name instead of inheriting previous site', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('现在录溢脓');
    e.feedFinal('右上6。');
    e.feedFinal('近价。');
    e.feedFinal('右上四。');
    e.feedFinal('颊远中和颊侧中央。');
    expect(e.chart['16'].suppuration_buccal).toEqual([true, false, false]);
    expect(e.chart['14'].suppuration_buccal).toEqual([false, true, true]);
  });

  it('upper molar palatal furcation 近远中 fills both lingual entrances', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('好，现在到根分叉。');
    e.feedFinal('左上切舌，侧近远中都是二度。');
    expect(e.chart['27'].furcation_lingual).toEqual([2, 2]);
  });

  it('partial preview clones lastWrites, guards 17录, and ignores control-only commands', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    e.feedFinal('三三三');
    const pvCorr = e.previewPartial('刚才录错了应该是455');
    expect(pvCorr.chart['18'].probing_depth_buccal).toEqual([5, 5, 4]);
    expect(e.chart['18'].probing_depth_buccal).toEqual([3, 3, 3]);
    expect(e.previewPartial('17录').chart['17'].probing_depth_buccal).toEqual([null, null, null]);
    expect(e.previewPartial('撤销').chart['18'].probing_depth_buccal).toEqual([3, 3, 3]);
    expect(e.previewPartial('暂停').chart['18'].probing_depth_buccal).toEqual([3, 3, 3]);
  });

  it('patchTooth and replaceChart keep manual edits and new-chart resets in sync with engine', () => {
    const e = new VoiceSessionEngine();
    e.activate();
    e.feedFinal('右上颊侧探诊深度');
    e.patchTooth(18, 'tooth_type', 'missing');
    expect(e.cursor.fdi).toBe(17);
    e.patchTooth(16, 'probing_depth_buccal', [6, 5, 4]);
    e.feedFinal('三三三');
    expect(e.chart['17'].probing_depth_buccal).toEqual([3, 3, 3]);
    expect(e.chart['16'].probing_depth_buccal).toEqual([6, 5, 4]);
    const blank = e.chart;
    Object.keys(blank).forEach((k) => { blank[k].probing_depth_buccal = [null, null, null]; });
    e.replaceChart(blank);
    expect(e.chart['16'].probing_depth_buccal).toEqual([null, null, null]);
  });
});

describe('PD/GM two-digit values (10..19, -19..-10), disambiguation, and strict >19 rejection', () => {
  const startMetric = (metric: 'PD' | 'GM', side: 'buccal' | 'lingual' = 'buccal') => {
    const e = new VoiceSessionEngine();
    e.activate();
    const sideZh = side === 'buccal' ? '颊侧' : '舌侧';
    const metricZh = metric === 'PD' ? '探诊深度' : '牙龈退缩';
    e.feedFinal(`右上${sideZh}${metricZh}`);
    return e;
  };

  it('extracts PD/GM Chinese teens and chained teens without greedy 十 absorption or dropped 负', () => {
    expect(extractVoiceNumbers('十十二九')).toEqual([10, 12, 9]);
    expect(extractVoiceNumbers('十二十十一')).toEqual([12, 10, 11]);
    expect(extractVoiceNumbers('十十十')).toEqual([10, 10, 10]);
    expect(extractVoiceNumbers('十九十十一')).toEqual([19, 10, 11]);
    expect(extractVoiceNumbers('十二三四')).toEqual([12, 3, 4]);
    expect(extractVoiceNumbers('三十二四')).toEqual([3, 12, 4]);
    expect(extractVoiceNumbers('三四十二')).toEqual([3, 4, 12]);
    expect(extractVoiceNumbers('三、十、四')).toEqual([3, 10, 4]);
    expect(extractVoiceNumbers('一二')).toEqual([1, 2]);
    expect(extractVoiceNumbers('十二')).toEqual([12]);
    expect(extractVoiceNumbers('负十负十二负九')).toEqual([-10, -12, -9]);
    expect(extractVoiceNumbers('负十二负十负十一')).toEqual([-12, -10, -11]);
    expect(extractVoiceNumbers('负十九零十九')).toEqual([-19, 0, 19]);
    expect(extractVoiceNumbers('十零')).toEqual([10, 0]);
    expect(extractVoiceNumbers('负零')).toEqual([0]);
    expect(extractVoiceNumbers('二十')).toEqual([20]);
    expect(extractVoiceNumbers('二十五')).toEqual([25]);
    expect(extractVoiceNumbers('负二十')).toEqual([-20]);
    expect(extractVoiceNumbers('负二十五')).toEqual([-25]);
    expect(extractVoiceNumbers('负二十零')).toEqual([-20, 0]);
    expect(extractVoiceNumbers('三个十二')).toEqual([12, 12, 12]);
    expect(extractVoiceNumbers('3个10')).toEqual([10, 10, 10]);
    expect(extractVoiceNumbers('2个-12')).toEqual([-12, -12]);
    expect(extractVoiceNumbers('3个 -10')).toEqual([-10, -10, -10]);
    // 3+ digit runs are not captured by repeat syntax (never [12, 12, 12, 3]).
    expect(extractVoiceNumbers('三个123')).toEqual([3, 1, 2, 3]);
    expect(parseVoiceUtterance('10 12 9，其他都是，零', { metric: 'PD' })).toEqual([
      { type: 'FILL_SEQUENCE', values: [10, 12, 9] },
      { type: 'FILL_DEFAULT', value: 0 },
    ]);
    expect(parseVoiceUtterance('3 4 5 其他都是 0', { metric: 'PD' })).toEqual([
      { type: 'FILL_SEQUENCE', values: [3, 4, 5] },
      { type: 'FILL_DEFAULT', value: 0 },
    ]);
  });

  it('parses PD sequential dictation with 10/11/12/19 in Chinese, Arabic, and mixed forms', () => {
    const cases: Array<[string, [number | null, number | null, number | null]]> = [
      ['十十二九', [9, 12, 10]],
      ['十二十十一', [11, 10, 12]],
      ['十十十', [10, 10, 10]],
      ['十九十十一', [11, 10, 19]],
      ['十二三四', [4, 3, 12]],
      ['三十二四', [4, 12, 3]],
      ['三四十二', [12, 4, 3]],
      ['三、十、四', [4, 10, 3]],
      ['10 12 9', [9, 12, 10]],
      ['10,12,9', [9, 12, 10]],
      ['10、12、9', [9, 12, 10]],
      ['10。12。9。', [9, 12, 10]],
      ['12 3 4', [4, 3, 12]],
      ['3 12 4', [4, 12, 3]],
      ['19 10 11', [11, 10, 19]],
      ['12三四', [4, 3, 12]],
      ['3十二4', [4, 12, 3]],
      ['十12九', [9, 12, 10]],
      ['三个十二', [12, 12, 12]],
      ['3个10', [10, 10, 10]],
    ];
    for (const [text, expected18] of cases) {
      const e = startMetric('PD');
      const ev = e.feedFinal(text);
      expect(ev.commitState, text).toBe('COMMITTED');
      expect(e.chart['18'].probing_depth_buccal, text).toEqual(expected18);
      expect(e.cursor.fdi, text).toBe(17);
      expect(e.cursor.siteIndex, text).toBe(2);
    }

    // Single-value utterances advance exactly one site.
    for (const [text, v] of [['12', 12], ['10', 10], ['19', 19], ['十二', 12], ['十', 10]] as const) {
      const e = startMetric('PD');
      e.feedFinal(text);
      expect(e.chart['18'].probing_depth_buccal, text).toEqual([null, null, v]);
      expect(e.cursor.fdi, text).toBe(18);
      expect(e.cursor.siteIndex, text).toBe(1);
    }

    // 一二 / 1 2 remain two separate sites, while 十二 / 12 remain one site.
    const eSplit = startMetric('PD');
    eSplit.feedFinal('一二');
    expect(eSplit.chart['18'].probing_depth_buccal).toEqual([null, 2, 1]);
    const eSplitAr = startMetric('PD');
    eSplitAr.feedFinal('1 2');
    expect(eSplitAr.chart['18'].probing_depth_buccal).toEqual([null, 2, 1]);
  });

  it('parses GM sequential dictation with positive and negative two-digit values', () => {
    const cases: Array<[string, [number | null, number | null, number | null]]> = [
      ['负十负十二负九', [-9, -12, -10]],
      ['负十二负十负十一', [-11, -10, -12]],
      ['负十九零十九', [19, 0, -19]],
      ['十十二九', [9, 12, 10]],
      ['-10 -12 -9', [-9, -12, -10]],
      ['负10 负12 负9', [-9, -12, -10]],
      ['0 -10 0', [0, -10, 0]],
      ['0-10-2', [-2, -10, 0]],
      ['0-1 0', [0, -1, 0]],
    ];
    for (const [text, expected18] of cases) {
      const e = startMetric('GM');
      const ev = e.feedFinal(text);
      expect(ev.commitState, text).toBe('COMMITTED');
      expect(e.chart['18'].recession_buccal, text).toEqual(expected18);
      expect(e.cursor.fdi, text).toBe(17);
    }

    const eSingle = startMetric('GM');
    eSingle.feedFinal('-19');
    expect(eSingle.chart['18'].recession_buccal).toEqual([null, null, -19]);
    expect(eSingle.cursor.fdi).toBe(18);
    expect(eSingle.cursor.siteIndex).toBe(1);
  });

  it('supports two-digit values in correction sentences, split pending corrections, and self-correction', () => {
    const prepPd = () => {
      const e = startMetric('PD');
      e.feedFinal('三三三'); // 18
      e.feedFinal('二二二'); // 17, cursor -> 16
      return e;
    };

    for (const s of ['17录错了应该是10 12 9', '17录错了应该是十十二九']) {
      const e = prepPd();
      e.feedFinal(s);
      expect(e.chart['17'].probing_depth_buccal, s).toEqual([9, 12, 10]);
      expect(e.cursor.fdi, s).toBe(16);
    }

    const ePut = prepPd();
    ePut.feedFinal('把17改成12 10 9');
    expect(ePut.chart['17'].probing_depth_buccal).toEqual([9, 10, 12]);

    const eNoTrigger = prepPd();
    eNoTrigger.feedFinal('17号颊侧10 12 9');
    expect(eNoTrigger.chart['17'].probing_depth_buccal).toEqual([9, 12, 10]);

    const eLastGrp = prepPd();
    eLastGrp.feedFinal('刚才录错了应该是十十二九');
    expect(eLastGrp.chart['17'].probing_depth_buccal).toEqual([9, 12, 10]);

    const eLast = prepPd();
    eLast.feedFinal('不对是12');
    expect(eLast.chart['17'].probing_depth_buccal).toEqual([12, 2, 2]);

    const eGm = startMetric('GM');
    eGm.feedFinal('零零零');
    eGm.feedFinal('不对是负十二');
    expect(eGm.chart['18'].recession_buccal).toEqual([-12, 0, 0]);

    // Split pending corrections
    const eSplit1 = prepPd();
    eSplit1.feedFinal('17录错了');
    eSplit1.feedFinal('十十二九');
    expect(eSplit1.chart['17'].probing_depth_buccal).toEqual([9, 12, 10]);
    expect(eSplit1.chart['16'].probing_depth_buccal).toEqual([null, null, null]);

    const eSplit2 = prepPd();
    eSplit2.feedFinal('17录错了');
    eSplit2.feedFinal('应该是10 12 9');
    expect(eSplit2.chart['17'].probing_depth_buccal).toEqual([9, 12, 10]);

    // In-utterance self-correction
    const eSelf = startMetric('PD');
    eSelf.feedFinal('十十二九不对不对十十一九');
    expect(eSelf.chart['18'].probing_depth_buccal).toEqual([9, 11, 10]);
  });

  it('supports two-digit values in PD/GM exception lists without moving cursor or filling defaults', () => {
    const ePdZh = new VoiceSessionEngine();
    ePdZh.activate();
    ePdZh.feedFinal('探诊深度右上六颊侧远中十二中央十近中九');
    expect(ePdZh.chart['16'].probing_depth_buccal).toEqual([9, 10, 12]);
    expect(ePdZh.chart['11'].probing_depth_buccal).toEqual([null, null, null]);
    expect(ePdZh.cursor.fdi).toBe(18);

    const ePdAr = new VoiceSessionEngine();
    ePdAr.activate();
    ePdAr.feedFinal('探诊深度右上六颊侧远中12中央10近中9');
    expect(ePdAr.chart['16'].probing_depth_buccal).toEqual([9, 10, 12]);
    expect(ePdAr.chart['11'].probing_depth_buccal).toEqual([null, null, null]);
    expect(ePdAr.cursor.fdi).toBe(18);

    const eGmZh = new VoiceSessionEngine();
    eGmZh.activate();
    eGmZh.feedFinal('牙龈退缩左上五颊侧远中负十二中央负十近中零');
    expect(eGmZh.chart['25'].recession_buccal).toEqual([0, -10, -12]);
    expect(eGmZh.chart['11'].recession_buccal).toEqual([null, null, null]);

    const eGmAr = new VoiceSessionEngine();
    eGmAr.activate();
    eGmAr.feedFinal('牙龈退缩左上五颊侧远中-12中央-10近中11');
    expect(eGmAr.chart['25'].recession_buccal).toEqual([11, -10, -12]);
    expect(eGmAr.chart['11'].recession_buccal).toEqual([null, null, null]);
  });

  it('applies cursor-aware partitioning strategy for ambiguous unseparated Arabic runs', () => {
    // remainingSites = 3
    expect(extractVoiceNumbers('123', { metric: 'PD', remainingSites: 3 })).toEqual([1, 2, 3]);
    expect(extractVoiceNumbers('104', { metric: 'PD', remainingSites: 3 })).toEqual([1, 0, 4]);
    expect(extractVoiceNumbers('1234', { metric: 'PD', remainingSites: 3 })).toEqual([12, 3, 4]);
    expect(extractVoiceNumbers('3124', { metric: 'PD', remainingSites: 3 })).toEqual([3, 12, 4]);
    expect(extractVoiceNumbers('3412', { metric: 'PD', remainingSites: 3 })).toEqual([3, 4, 12]);
    expect(extractVoiceNumbers('10129', { metric: 'PD', remainingSites: 3 })).toEqual([10, 12, 9]);
    expect(extractVoiceNumbers('91012', { metric: 'PD', remainingSites: 3 })).toEqual([9, 10, 12]);
    expect(extractVoiceNumbers('1012', { metric: 'PD', remainingSites: 3 })).toEqual([10, 1, 2]);
    expect(extractVoiceNumbers('1123', { metric: 'PD', remainingSites: 3 })).toEqual([11, 2, 3]);
    expect(extractVoiceNumbers('121011', { metric: 'PD', remainingSites: 3 })).toEqual([12, 10, 11]);
    expect(extractVoiceNumbers('121314', { metric: 'PD', remainingSites: 3 })).toEqual([1, 2, 1, 3, 1, 4]);
    expect(extractVoiceNumbers('345632', { metric: 'PD', remainingSites: 3 })).toEqual([3, 4, 5, 6, 3, 2]);

    // remainingSites = 2
    expect(extractVoiceNumbers('123', { metric: 'PD', remainingSites: 2 })).toEqual([12, 3]);
    expect(extractVoiceNumbers('312', { metric: 'PD', remainingSites: 2 })).toEqual([3, 12]);
    expect(extractVoiceNumbers('104', { metric: 'PD', remainingSites: 2 })).toEqual([10, 4]);
    expect(extractVoiceNumbers('1210', { metric: 'PD', remainingSites: 2 })).toEqual([12, 10]);
    expect(extractVoiceNumbers('456', { metric: 'PD', remainingSites: 2 })).toEqual([4, 5, 6]);

    // remainingSites = 1
    expect(extractVoiceNumbers('12', { metric: 'PD', remainingSites: 1 })).toEqual([12]);
    expect(extractVoiceNumbers('123', { metric: 'PD', remainingSites: 1 })).toEqual([1, 2, 3]);
  });

  it('strictly rejects out-of-range PD/GM values (>19 / <-19) without writing chart or moving cursor', () => {
    const pdBad = [
      '20', '25', '二十', '二十五', '20 4 5', '二十、四、五',
      '17录错了应该是20 4 5', '探诊深度右上六颊侧远中20', '探诊深度右上六颊侧远中二十',
    ];
    for (const s of pdBad) {
      const e = startMetric('PD');
      const preCursor = { ...e.cursor };
      const ev = e.feedFinal(s);
      expect(ev.commitState, s).toBe('ROLLED_BACK');
      expect(ev.dslDiagnostics?.some((d) => d.code === 'VALUE_OUT_OF_RANGE'), s).toBe(true);
      expect(e.chart['18'].probing_depth_buccal, s).toEqual([null, null, null]);
      expect(e.chart['17'].probing_depth_buccal, s).toEqual([null, null, null]);
      expect(e.chart['16'].probing_depth_buccal, s).toEqual([null, null, null]);
      expect(e.cursor, s).toEqual(preCursor);
    }

    const gmBad = [
      '20', '二十', '-20', '负20', '负二十', '负二十五',
      '牙龈退缩左上五颊侧远中负20', '牙龈退缩左上五颊侧远中负二十',
    ];
    for (const s of gmBad) {
      const e = startMetric('GM');
      const preCursor = { ...e.cursor };
      const ev = e.feedFinal(s);
      expect(ev.commitState, s).toBe('ROLLED_BACK');
      expect(ev.dslDiagnostics?.some((d) => d.code === 'VALUE_OUT_OF_RANGE'), s).toBe(true);
      expect(e.chart['18'].recession_buccal, s).toEqual([null, null, null]);
      expect(e.chart['25'].recession_buccal, s).toEqual([null, null, null]);
      expect(e.cursor, s).toEqual(preCursor);
    }
  });

  it('preserves KTW, MOB/FURC, BOP/PI/SUP, FDI tooth refs, and preview capping for two-digit values', () => {
    const eKtw = new VoiceSessionEngine();
    eKtw.activate();
    eKtw.feedFinal('角化龈宽度');
    eKtw.feedFinal('十二三');
    expect(eKtw.chart['18'].keratinized_tissue_width).toBe(12);
    expect(eKtw.chart['17'].keratinized_tissue_width).toBe(3);

    const eBop = new VoiceSessionEngine();
    eBop.activate();
    eBop.feedFinal('探诊出血');
    eBop.feedFinal('101010');
    expect(eBop.chart['18'].bleeding_buccal).toEqual([true, false, true]);
    expect(eBop.chart['17'].bleeding_buccal).toEqual([false, true, false]);

    expect(parseVoiceUtterance('17缺失')).toContainEqual(
      expect.objectContaining({ type: 'MARK_TOOTH_TYPE', fdi: 17, toothType: 'missing' }),
    );
    expect(parseVoiceUtterance('17录错了应该是455')).toContainEqual(
      { type: 'CORRECT_TARGET', fdi: 17, side: undefined, metric: undefined, values: [4, 5, 5] },
    );

    expect(capPreviewText('三三四四三三四')).toBe('三三四');
    expect(capPreviewText('十二三四')).toBe('十二三四');
    expect(capPreviewText('10 12 9')).toBe('10 12 9');
    expect(capPreviewText('10 12 9 8')).toBe('10 12 9 ');
  });
});
