import { describe, expect, it } from 'vitest';
import { computeMobileLayout } from '../src/voice/layoutMode';

describe('computeMobileLayout', () => {
  it('detects landscape tablet, portrait phone, and compact landscape phone accurately', () => {
    expect(computeMobileLayout(1280, 800)).toEqual({
      isLandscape: true,
      isCompactHeight: false,
      showLandscapeRowLabels: true,
    });
    expect(computeMobileLayout(412, 915)).toEqual({
      isLandscape: false,
      isCompactHeight: false,
      showLandscapeRowLabels: false,
    });
    expect(computeMobileLayout(844, 390)).toEqual({
      isLandscape: true,
      isCompactHeight: true,
      showLandscapeRowLabels: true,
    });
    expect(computeMobileLayout(640, 480)).toEqual({
      isLandscape: true,
      isCompactHeight: true,
      showLandscapeRowLabels: false,
    });
    expect(computeMobileLayout(800, 800).isLandscape).toBe(false);
  });
});
