import { describe, expect, it } from 'vitest';
import { getToothTypeLabel, resolvePerioMessages } from '../src/i18n';
import { TOOTH_TYPE_CONFIG } from '../src/types';

describe('i18n', () => {
  it('defaults to zh with crown renamed', () => {
    expect(getToothTypeLabel('crown')).toBe('冠修复');
    expect(TOOTH_TYPE_CONFIG.crown.label).toBe('冠修复');
    expect(resolvePerioMessages().toothTypeTitle).toBe('牙齿类型');
  });
  it('english labels', () => {
    expect(getToothTypeLabel('crown', 'en')).toBe('Crown');
    expect(getToothTypeLabel('bridge', 'en')).toBe('Pontic');
    expect(resolvePerioMessages('en').positive).toBe('Positive');
  });
  it('overrides win, missing falls back', () => {
    expect(getToothTypeLabel('crown', 'en', { toothTypeCrown: 'Crown Restoration' }))
      .toBe('Crown Restoration');
    expect(resolvePerioMessages('en', {}).clear).toBe('Clear');
  });
  it('index label and title keys default properly and support overrides', () => {
    const zh = resolvePerioMessages('zh');
    expect(zh.pdLabel).toBe('PD');
    expect(zh.gmLabel).toBe('GM');
    expect(zh.bopLabel).toBe('BOP');
    expect(zh.piLabel).toBe('PI');
    expect(zh.mobLabel).toBe('MOB');
    expect(zh.furcLabel).toBe('FURC');
    expect(zh.calLabel).toBe('CAL');
    expect(zh.pdTitle).toBe('探诊深度（Probing Depth）');
    expect(zh.gmTitle).toBe('龈缘位置（Gingival Margin）');
    expect(zh.bopTitle).toBe('探诊出血（Bleeding on Probing）');
    expect(zh.piTitle).toBe('菌斑指数（Plaque Index）');
    expect(zh.mobTitle).toBe('松动度（Mobility）');
    expect(zh.furcTitle).toBe('根分叉病变（Furcation Involvement）');
    expect(zh.calTitle).toBe('临床附着水平（Clinical Attachment Level）');

    const en = resolvePerioMessages('en');
    expect(en.pdLabel).toBe('PD');
    expect(en.pdTitle).toBe('Probing Depth');
    expect(en.gmTitle).toBe('Gingival Margin');
    expect(en.bopTitle).toBe('Bleeding on Probing');
    expect(en.piTitle).toBe('Plaque Index');
    expect(en.mobTitle).toBe('Mobility');
    expect(en.furcTitle).toBe('Furcation Involvement');
    expect(en.calTitle).toBe('Clinical Attachment Level');

    const overridden = resolvePerioMessages('zh', { gmLabel: 'REC', pdTitle: '探诊深度' });
    expect(overridden.gmLabel).toBe('REC');
    expect(overridden.pdTitle).toBe('探诊深度');
    expect(overridden.pdLabel).toBe('PD');
  });
});
