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
});
