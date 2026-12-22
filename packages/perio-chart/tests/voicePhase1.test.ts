import { describe, expect, it } from 'vitest';
import {
  VoiceSessionEngine,
  extractVoiceNumbers,
  normalizeVoiceText,
  parseVoiceUtterance,
} from '../src/voice';

// Synthetic transcripts modelled on clinic sample phrasing (no real patient data).
describe('voice L0 dictionary', () => {
  it('corrects homophones from samples', () => {
    expect(normalizeVoiceText('夹侧手册军班根本差送动度')).toBe('颊侧舌侧菌斑根分叉松动度');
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
    expect(e.chart['31'].recession_lingual).toEqual([0, -1, -2]);
    e.feedFinal('最后一个改三');
    expect(e.chart['31'].recession_lingual).toEqual([3, -1, -2]);
    e.feedFinal('撤销');
    expect(e.chart['31'].recession_lingual).toEqual([0, -1, -2]);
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
