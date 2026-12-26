import { describe, expect, it } from 'vitest';
import { VOICE_HOMOPHONES, normalizeVoiceText } from '../src/llm/voiceNormalize';
import { buildPerioLlmSystemPrompt } from '../src/llm/promptBuilder';

describe('voiceNormalize', () => {
  it('corrects key dental homophones from clinic samples and legacy fixes', () => {
    expect(normalizeVoiceText('夹侧加侧假侧夹车颊测')).toBe('颊侧颊侧颊侧颊侧颊侧');
    expect(normalizeVoiceText('蛇侧手册舌测')).toBe('舌侧舌侧舌侧');
    expect(normalizeVoiceText('额侧额车')).toBe('腭侧腭侧');
    expect(normalizeVoiceText('进中远终林面')).toBe('近中远中邻面');
    expect(normalizeVoiceText('军班军斑均班菌班均斑')).toBe('菌斑菌斑菌斑菌斑菌斑');
    expect(normalizeVoiceText('送动度生动度松动毒')).toBe('松动度松动度松动度');
    expect(normalizeVoiceText('根本差根分差跟分叉根本擦根分擦根分插')).toBe(
      '根分叉根分叉根分叉根分叉根分叉根分叉',
    );
    expect(normalizeVoiceText('太冷初写探针出血探诊出雪太能出血')).toBe(
      '探诊出血探诊出血探诊出血探诊出血',
    );
    expect(normalizeVoiceText('探针深度')).toBe('探诊深度');
    expect(normalizeVoiceText('牙银退缩牙龈退宿牙龈园')).toBe('牙龈退缩牙龈退缩牙龈缘');
    expect(normalizeVoiceText('牙椎带牙周带牙椎鸟椎')).toBe('牙周袋牙周袋牙周牙周');
    expect(normalizeVoiceText('缺十缺是种子体又上')).toBe('缺失缺失种植体右上');
    expect(normalizeVoiceText('上骨下骨上期下期一堵二堵')).toBe('上五下五上七下七一度二度');
  });

  it('never alters ASCII digits, ranges, signs, repeated digits, or punctuation', () => {
    const cases = [
      '右上1、3到6邻面牙周袋5-8mm，余牙2-4mm，右上8、2缺失',
      '16颊侧333，舌侧222',
      '11 退缩 -2mm, 0-2-1',
      '24, 26, 27 PROX = 5-9',
      '46 2.5mm',
    ];
    for (const input of cases) {
      expect(normalizeVoiceText(input)).toBe(input);
    }
    expect(normalizeVoiceText('夹侧1、3到6 5-8mm 333')).toBe('颊侧1、3到6 5-8mm 333');
    expect(normalizeVoiceText('又上16 牙椎带 5-8mm，龈缘 -2')).toBe('右上16 牙周袋 5-8mm，龈缘 -2');
  });

  it('collapses 3+ repeated Chinese stutter chars without affecting digits', () => {
    expect(normalizeVoiceText('深深深度度五到八')).toBe('深度五到八');
    expect(normalizeVoiceText('深深深度度度')).toBe('深度');
    expect(normalizeVoiceText('333 222 111')).toBe('333 222 111');
  });

  it('is idempotent and excludes wake/undo control words', () => {
    expect(Object.values(VOICE_HOMOPHONES)).not.toContain('小周小周');
    expect(Object.values(VOICE_HOMOPHONES)).not.toContain('撤销');
    expect(normalizeVoiceText('小洲小洲车销撤消')).toBe('小洲小洲车销撤消');

    const sample = '又上16夹侧牙椎带5-8mm，军班均斑，根本擦，蛇侧退缩-2，探针深度333';
    const once = normalizeVoiceText(sample);
    expect(normalizeVoiceText(once)).toBe(once);
  });

  it('keeps prompt hotword list updated without control words', () => {
    const prompt = buildPerioLlmSystemPrompt();
    expect(prompt).toContain('腭侧');
    expect(prompt).toContain('阳性');
    expect(prompt).toContain('阴性');
    expect(prompt).not.toContain('小周小周');
    expect(prompt).not.toContain('暂停');
    expect(prompt).not.toContain('继续');
    expect(prompt).not.toContain('结束录入');
  });
});
