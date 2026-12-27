import { describe, expect, it, vi } from 'vitest';
import { deepClone } from '../src/deepClone';

describe('deepClone without structuredClone (old Chromium / 360 browser)', () => {
  it('clones nested chart-like data and preserves undefined/NaN', () => {
    vi.stubGlobal('structuredClone', undefined);
    try {
      const src = {
        teeth: { '16': { pd: [3, null, 5], gm: undefined, note: NaN } },
        list: [1, [2, 3]],
        when: new Date(0),
      };
      const copy = deepClone(src);
      expect(copy).toEqual(src);
      expect(copy).not.toBe(src);
      expect(copy.teeth['16']).not.toBe(src.teeth['16']);
      expect('gm' in copy.teeth['16']).toBe(true);
      copy.teeth['16'].pd[0] = 9;
      expect(src.teeth['16'].pd[0]).toBe(3);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
