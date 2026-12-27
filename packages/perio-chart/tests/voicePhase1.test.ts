import { describe, expect, it } from 'vitest';
import {
  VoicePreviewAligner,
  VoiceSessionEngine,
  VOICE_ROUTE,
  capPreviewText,
  extractVoiceNumbers,
  normalizeVoiceText,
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
    // -24 is a misheard digit pair, never a PD value: split per site.
    expect(parseVoiceUtterance('探诊深度334。-24。535')).toContainEqual(
      { type: 'FILL_SEQUENCE', values: [3, 3, 4, -2, 4, 5, 3, 5] });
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
    e.feedFinal('继续录');
    e.feedFinal('四四四');
    expect(e.chart['17'].probing_depth_buccal).toEqual([4, 4, 4]);
    const ev = e.feedFinal('右上八颊侧探诊深度多少');
    expect(ev.answer).toContain('3');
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

  it('wake gate blocks fills before wake, preview fills provisionally', () => {
    const e = new VoiceSessionEngine();
    e.feedFinal('三三三');
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);
    e.feedFinal('小周小周');
    const pv = e.previewPartial('三四');
    expect(pv.chart['18'].probing_depth_buccal[2]).toBe(3);
    expect(e.chart['18'].probing_depth_buccal).toEqual([null, null, null]);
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
    e.feedFinal('右上八缺失');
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
