import { describe, expect, it } from 'vitest';
import { decideKeypadPlacement, isTouchPointer, touchDigitValue } from '../src/touchKeypadLogic';
import { createDefaultChartData, createDefaultToothData } from '../src/types';
import { decodeChartQrPayload, encodeChartQrPayload } from '../src/chartQrCodec';

describe('touchDigitValue', () => {
  it('PD digits with +10 tier', () => {
    expect(touchDigitValue('pd', 5, false, false)).toBe(5);
    expect(touchDigitValue('pd', 3, true, false)).toBe(13);
    expect(touchDigitValue('pd', 0, true, false)).toBe(10);
    expect(touchDigitValue('pd', 5, false, true)).toBe(5); // PD has no negative
  });

  it('GM negative tiers mirror the keyboard shortcuts', () => {
    expect(touchDigitValue('gm', 3, false, true)).toBe(-3);
    expect(touchDigitValue('gm', 3, true, true)).toBe(-13);
    expect(touchDigitValue('gm', 9, true, true)).toBe(-19);
    expect(touchDigitValue('gm', 0, false, true)).toBe(0);
  });
});

describe('isTouchPointer', () => {
  it('only touch and pen open the keypad; mouse/keyboard clicks do not', () => {
    expect(isTouchPointer('touch')).toBe(true);
    expect(isTouchPointer('pen')).toBe(true);
    expect(isTouchPointer('mouse')).toBe(false);
    expect(isTouchPointer('')).toBe(false);
    expect(isTouchPointer(undefined)).toBe(false);
  });
});

describe('decideKeypadPlacement', () => {
  const vh = 800;
  const panelH = 190;

  it('cell in the upper half docks the panel at the bottom', () => {
    expect(decideKeypadPlacement({ top: 100, bottom: 120 }, vh, panelH)).toBe('bottom');
  });

  it('cell in the lower half docks the panel at the top', () => {
    expect(decideKeypadPlacement({ top: 680, bottom: 700 }, vh, panelH)).toBe('top');
  });

  it('cell that a bottom panel would cover flips to top', () => {
    // Bottom panel occupies y >= 598; cell at 590-610 would be covered.
    expect(decideKeypadPlacement({ top: 590, bottom: 610 }, vh, panelH)).toBe('top');
  });

  it('cell that a top panel would cover flips to bottom', () => {
    // Top panel occupies y <= 202; cell at 180-200 would be covered.
    expect(decideKeypadPlacement({ top: 180, bottom: 200 }, vh, panelH)).toBe('bottom');
  });
});

describe('furcation grade IV', () => {
  it('round-trips through the QR codec', async () => {
    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      furcation_buccal: [4],
      furcation_lingual: [4, 3],
    };
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = (await decodeChartQrPayload(encoded.payload)).chartData;
    expect(decoded['16'].furcation_buccal).toEqual([4]);
    expect(decoded['16'].furcation_lingual).toEqual([4, 3]);
  });
});
