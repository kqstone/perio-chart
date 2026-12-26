import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { deflateSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  ALL_PERIO_ITEMS,
  DEFAULT_PERIO_ITEMS,
  PERIO_MESSAGES,
  PerioChartBoard,
  QR_PAYLOAD_PREFIX,
  UPPER_TEETH_LEFT_TO_RIGHT,
  LOWER_TEETH_LEFT_TO_RIGHT,
  autoRevealDataItems,
  buildChartData,
  buildQuadrantDepthLines,
  calcAttachedGingiva,
  computeKtwStats,
  computeSupStats,
  createDefaultChartData,
  createDefaultToothData,
  decodeChartQrPayload,
  DEPTH_PX_PER_MM,
  encodeChartQrPayload,
  hasKtwData,
  hasSupData,
  isBlankTooth,
  isMolar,
  mergeChartFillEmpty,
  mergeKtwValue,
  mergeSupSide,
  normalizeKtw,
  svgYToPixelY,
} from '../src';
import { getArchRowSpecs } from '../src/boardRows';
import { TOOTH_SVG_SPECS } from '../src/toothSvgPaths';

describe('KTW & SUP core data model', () => {
  it('distinguishes null vs 0 for KTW and null vs all-false for SUP/BOP and null vs false for PI', () => {
    const empty = createDefaultChartData();
    expect(empty['16'].keratinized_tissue_width).toBeNull();
    expect(empty['16'].suppuration_buccal).toBeNull();
    expect(empty['16'].suppuration_lingual).toBeNull();
    expect(empty['16'].bleeding_buccal).toBeNull();
    expect(empty['16'].bleeding_lingual).toBeNull();
    expect(empty['16'].plaque).toEqual([null, null, null, null]);
    expect(hasKtwData(empty)).toBe(false);
    expect(hasSupData(empty)).toBe(false);
    expect(isBlankTooth(empty['16'])).toBe(true);

    const ktwZero = createDefaultToothData();
    ktwZero.keratinized_tissue_width = 0;
    expect(isBlankTooth(ktwZero)).toBe(false);
    expect(hasKtwData({ '16': ktwZero })).toBe(true);

    const supAllNeg = createDefaultToothData();
    supAllNeg.suppuration_buccal = [false, false, false];
    supAllNeg.suppuration_lingual = [false, false, false];
    expect(isBlankTooth(supAllNeg)).toBe(false);
    expect(hasSupData({ '16': supAllNeg })).toBe(true);
  });

  it('normalizes KTW bounds and rejects out-of-range / non-integer values', () => {
    expect(normalizeKtw(0)).toBe(0);
    expect(normalizeKtw(15)).toBe(15);
    expect(normalizeKtw(null)).toBeNull();
    expect(normalizeKtw(undefined)).toBeNull();
    expect(normalizeKtw(-1)).toBeNull();
    expect(normalizeKtw(16)).toBeNull();
    expect(normalizeKtw(2.5)).toBeNull();
    expect(normalizeKtw(Number.NaN)).toBeNull();
  });

  it('clears KTW/SUP on missing teeth while preserving them on implants (clearing FURC only)', () => {
    const raw = createDefaultChartData();
    raw['16'] = {
      ...createDefaultToothData(),
      tooth_type: 'missing',
      keratinized_tissue_width: 3,
      suppuration_buccal: [true, false, false],
      suppuration_lingual: [false, true, false],
    };
    raw['26'] = {
      ...createDefaultToothData(),
      tooth_type: 'implant',
      furcation_buccal: [2],
      furcation_lingual: [1, 2],
      keratinized_tissue_width: 1,
      suppuration_buccal: [false, true, false],
      suppuration_lingual: [false, false, false],
    };

    const built = buildChartData(raw, { legacyZeroBlank: false });
    expect(built['16'].keratinized_tissue_width).toBeNull();
    expect(built['16'].suppuration_buccal).toBeNull();
    expect(built['16'].suppuration_lingual).toBeNull();

    expect(built['26'].furcation_buccal).toBeNull();
    expect(built['26'].furcation_lingual).toBeNull();
    expect(built['26'].keratinized_tissue_width).toBe(1);
    expect(built['26'].suppuration_buccal).toEqual([false, true, false]);
    expect(built['26'].suppuration_lingual).toEqual([false, false, false]);
  });

  it('computes derived attached gingiva AG = max(0, KTW - central buccal PD)', () => {
    const t = createDefaultToothData();
    t.keratinized_tissue_width = 5;
    t.probing_depth_buccal = [3, 3, 4];
    expect(calcAttachedGingiva(t)).toBe(2);

    t.keratinized_tissue_width = 2;
    t.probing_depth_buccal = [3, 5, 3];
    expect(calcAttachedGingiva(t)).toBe(0);

    t.keratinized_tissue_width = 0;
    t.probing_depth_buccal = [2, 2, 2];
    expect(calcAttachedGingiva(t)).toBe(0);

    t.probing_depth_buccal = [2, null, 2];
    expect(calcAttachedGingiva(t)).toBeNull();
  });

  it('never overwrites KTW=0 in mergeChartFillEmpty and ORs SUP sites', () => {
    const cur = createDefaultChartData();
    cur['16'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 0,
      suppuration_buccal: [false, true, false],
    };
    const inc = createDefaultChartData();
    inc['16'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 4,
      suppuration_buccal: [true, false, false],
      suppuration_lingual: [false, false, true],
    };
    const merged = mergeChartFillEmpty(cur, inc);
    expect(merged['16'].keratinized_tissue_width).toBe(0);
    expect(merged['16'].suppuration_buccal).toEqual([true, true, false]);
    expect(merged['16'].suppuration_lingual).toEqual([false, false, true]);
  });
});

describe('KTW & SUP stats, merge rules, and visual severity', () => {
  it('excludes null KTW from denominator and distinguishes unexamined SUP from 0%', () => {
    const empty = createDefaultChartData();
    const emptyKtw = computeKtwStats(empty);
    expect(emptyKtw.recordedTeeth).toBe(0);
    expect(emptyKtw.mean).toBeNull();
    expect(emptyKtw.min).toBeNull();

    const emptySup = computeSupStats(empty);
    expect(emptySup.hasData).toBe(false);
    expect(emptySup.percent).toBeNull();

    const chart = createDefaultChartData();
    chart['16'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [3, 3, 3],
      bleeding_buccal: [true, false, false],
      keratinized_tissue_width: 0,
      suppuration_buccal: [false, false, false],
      suppuration_lingual: [false, false, false],
    };
    chart['17'] = {
      ...createDefaultToothData(),
      probing_depth_buccal: [2, 2, 2],
      keratinized_tissue_width: 1,
    };
    chart['26'] = {
      ...createDefaultToothData(),
      tooth_type: 'implant',
      probing_depth_buccal: [4, 2, 4],
      keratinized_tissue_width: 2,
    };

    const ktwStats = computeKtwStats(chart);
    expect(ktwStats.recordedTeeth).toBe(3);
    expect(ktwStats.mean).toBe(1);
    expect(ktwStats.min).toBe(0);
    // Decision #4: KTW === 2 is NOT counted in lt2Count!
    expect(ktwStats.lt2Count).toBe(2);
    expect(ktwStats.eq0Count).toBe(1);
    expect(ktwStats.natural.recordedTeeth).toBe(2);
    expect(ktwStats.implant.recordedTeeth).toBe(1);
    expect(ktwStats.agZeroCount).toBe(3);

    const negSupStats = computeSupStats(chart);
    expect(negSupStats.hasData).toBe(true);
    expect(negSupStats.totalSites).toBe(6);
    expect(negSupStats.positiveSites).toBe(0);
    expect(negSupStats.percent).toBe(0);

    chart['16'].suppuration_buccal = [true, true, false];
    const posSupStats = computeSupStats(chart);
    expect(posSupStats.positiveSites).toBe(2);
    expect(posSupStats.coPositiveSites).toBe(1);
    expect(posSupStats.positiveTeeth).toBe(1);
  });

  it('implements KTW min with >=2 review flag and SUP per-site OR', () => {
    expect(mergeKtwValue(null, 0)).toEqual({ value: 0, conflict: false, needsReview: false, diff: null });
    expect(mergeKtwValue(0, 1)).toEqual({ value: 0, conflict: true, needsReview: false, diff: 1 });
    expect(mergeKtwValue(4, 1)).toEqual({ value: 1, conflict: true, needsReview: true, diff: 3 });
    expect(mergeKtwValue(2, 4)).toEqual({ value: 2, conflict: true, needsReview: true, diff: 2 });

    expect(mergeSupSide(undefined, undefined)).toEqual({ value: null, conflictIndices: [] });
    expect(mergeSupSide(null, null)).toEqual({ value: null, conflictIndices: [] });
    expect(mergeSupSide(undefined, [false, true, false])).toEqual({
      value: [false, true, false],
      conflictIndices: [],
    });
    expect(mergeSupSide([true, false, false], [false, false, true])).toEqual({
      value: [true, false, true],
      conflictIndices: [0, 2],
    });
  });

  it('applies Decision #4 strictly: KTW=2 normal, KTW=1 warning, KTW=0 bold zero', () => {
    const chart = createDefaultChartData();
    chart['11'].keratinized_tissue_width = 0;
    chart['12'].keratinized_tissue_width = 1;
    chart['13'].keratinized_tissue_width = 2;
    chart['14'].keratinized_tissue_width = 4;
    chart['16'].bleeding_buccal = [true, false, true];
    chart['16'].suppuration_buccal = [true, true, false];

    const lines = buildQuadrantDepthLines([11, 12, 13, 14, 16], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    // KTW is a single buccal central value per tooth; each tooth builds 3 knots
    // (screen x = center - 12, center, center + 12 for these teeth) connected by
    // a smooth PCHIP curve sampled into ktwSegments (no numeric badges). With
    // all-blank GM (=0), knots sit at d = KTW (0/1/2/4 mm apical to CEJ, upper
    // arch -Y at 4.2px/mm). Tooth 16 unrecorded ends the segment.
    expect(lines.ktwSegments).toHaveLength(1);
    const seg = lines.ktwSegments[0];
    const yAt = (x: number) => seg.find((pt) => pt.x === x)?.y;
    const knotXs = [13, 25, 37, 63, 75, 87, 113, 125, 137, 163, 175, 187];
    knotXs.forEach((x) => expect(yAt(x)).toBeDefined());
    // Smooth sampling inserts interior points between knots.
    expect(seg.length).toBeGreaterThan(knotXs.length);
    // Flat within each tooth when GM is uniformly blank (=0).
    expect(yAt(25)).toBe(yAt(13));
    expect(yAt(37)).toBe(yAt(13));
    expect(yAt(75)).toBe(yAt(63));
    expect(yAt(87)).toBe(yAt(63));
    expect(yAt(125)).toBe(yAt(113));
    expect(yAt(137)).toBe(yAt(113));
    expect(yAt(175)).toBe(yAt(163));
    expect(yAt(187)).toBe(yAt(163));
    // Steps between adjacent teeth (segment-end -> segment-start).
    expect(yAt(63)! - yAt(37)!).toBeCloseTo(-4.2, 5);
    expect(yAt(113)! - yAt(87)!).toBeCloseTo(-4.2, 5);
    expect(yAt(163)! - yAt(137)!).toBeCloseTo(-8.4, 5);
    // Monotone smooth transitions between adjacent teeth (upper arch: Y non-increasing).
    for (let i = 1; i < seg.length; i++) {
      expect(seg[i].x).toBeGreaterThan(seg[i - 1].x);
      expect(seg[i].y).toBeLessThanOrEqual(seg[i - 1].y);
    }
    // Lingual never draws the KTW line.
    const linLines = buildQuadrantDepthLines([11, 12, 13, 14, 16], chart, 'lingual', 0, false, ALL_PERIO_ITEMS);
    expect(linLines.ktwSegments).toHaveLength(0);
    // Unrecorded tooth breaks the line; an isolated tooth keeps its own
    // smooth 3-knot buccal segment.
    chart['13'].keratinized_tissue_width = null;
    const broken = buildQuadrantDepthLines([11, 12, 13, 14], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    expect(broken.ktwSegments).toHaveLength(2);
    expect(broken.ktwSegments[0][0].x).toBe(13);
    expect(broken.ktwSegments[0][broken.ktwSegments[0].length - 1].x).toBe(87);
    expect(broken.ktwSegments[1][0].x).toBe(163);
    expect(broken.ktwSegments[1][broken.ktwSegments[1].length - 1].x).toBe(187);
    const isoY = broken.ktwSegments[1][0].y;
    broken.ktwSegments[1].forEach((pt) => expect(pt.y).toBe(isoY));
    chart['13'].keratinized_tissue_width = 2;
    // Co-positive BOP + SUP share one center: the yellow diamond overlays
    // the middle of the red BOP circle; SUP-only is flagged as such.
    expect(lines.bopDots).toHaveLength(2);
    expect(lines.supDots).toHaveLength(2);
    expect(lines.supDots[0].coPositiveWithBop).toBe(false);
    expect(lines.supDots[1]).toEqual({ ...lines.bopDots[1], coPositiveWithBop: true });

    const html = renderToString(
      createElement(PerioChartBoard, {
        chartData: chart,
        visibleItems: ALL_PERIO_ITEMS,
        onToothChange: () => undefined,
      }),
    );
    expect(html).toContain('ktw-zero');
    expect(html).toContain('ktw-low');
    expect(html).toContain('depth-line-ktw');
    expect(html).not.toContain('ktw-badge');
    expect(html).toContain('tooth-dot-sup');
    expect(html).toContain('tooth-dot-sup on-bop');
  });

  it('orders SUP adjacent to BOP (both sides) and KTW buccal-only adjacent to GM', () => {
    const upper = getArchRowSpecs(true, false, false, false, ALL_PERIO_ITEMS);
    const upperKeys = upper.map((r) => r.key);
    expect(upperKeys.indexOf('top-ktw')).toBe(upperKeys.indexOf('top-rec') + 1);
    expect(upperKeys.indexOf('top-sup')).toBe(upperKeys.indexOf('top-bop') + 1);
    expect(upperKeys.indexOf('bottom-sup')).toBe(upperKeys.indexOf('bottom-bop') + 1);
    expect(upperKeys).not.toContain('bottom-ktw');

    const lower = getArchRowSpecs(false, false, false, false, ALL_PERIO_ITEMS);
    const lowerKeys = lower.map((r) => r.key);
    expect(lowerKeys).not.toContain('top-ktw');
    expect(lowerKeys.indexOf('bottom-ktw')).toBe(lowerKeys.indexOf('bottom-rec') - 1);
    expect(lowerKeys.indexOf('bottom-sup')).toBe(lowerKeys.indexOf('bottom-bop') - 1);
    expect(lowerKeys.indexOf('top-sup')).toBe(lowerKeys.indexOf('top-bop') - 1);
  });

  it('keeps zh and en i18n keys aligned', () => {
    expect(Object.keys(PERIO_MESSAGES.zh).sort()).toEqual(Object.keys(PERIO_MESSAGES.en).sort());
  });
});

describe('KTW smooth curve anchored at central buccal site', () => {
  const depthToY = (fdi: number, d: number) => {
    const cejY = TOOTH_SVG_SPECS[fdi].buccal.cejY;
    const apicalDir = cejY > 55 ? -1 : 1;
    return Number((svgYToPixelY(fdi, cejY) + apicalDir * d * DEPTH_PX_PER_MM).toFixed(2));
  };

  const yAtX = (seg: { x: number; y: number }[], x: number) => {
    const pt = seg.find((p) => p.x === x);
    expect(pt, `missing knot point at x=${x}`).toBeDefined();
    return pt!.y;
  };

  const interpYAtX = (seg: { x: number; y: number }[], x: number) => {
    for (let i = 0; i < seg.length - 1; i++) {
      const a = seg[i];
      const b = seg[i + 1];
      if (x >= a.x && x <= b.x) {
        if (b.x === a.x) return a.y;
        const t = (x - a.x) / (b.x - a.x);
        return a.y + (b.y - a.y) * t;
      }
    }
    throw new Error(`x=${x} out of segment range`);
  };

  it('anchors center exactly at GMmid + KTW and converges sides by 0.5 * (GMside - GMmid)', () => {
    const chart = createDefaultChartData();
    // Tooth 21 (left quadrant, screen order [0, 1, 2]): gm=[0, 2, 4], ktw=3
    // dMid = 2 + 3 = 5
    // dLeft = max(0, 5 + 0.5*(0 - 2)) = 4
    // dRight = max(4, 5 + 0.5*(4 - 2)) = 6
    chart['21'].recession_buccal = [0, 2, 4];
    chart['21'].keratinized_tissue_width = 3;
    // Tooth 22: gm=[1, 3, 2], ktw=2
    // dMid = 5, dLeft = max(1, 5 + 0.5*(1 - 3)) = 4, dRight = max(2, 5 + 0.5*(2 - 3)) = 4.5
    chart['22'].recession_buccal = [1, 3, 2];
    chart['22'].keratinized_tissue_width = 2;

    const upper = buildQuadrantDepthLines([21, 22], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    expect(upper.ktwSegments).toHaveLength(1);
    const seg = upper.ktwSegments[0];
    expect(seg.length).toBeGreaterThan(6);
    expect(yAtX(seg, 13)).toBe(depthToY(21, 4));
    expect(yAtX(seg, 25)).toBe(depthToY(21, 5));
    expect(yAtX(seg, 37)).toBe(depthToY(21, 6));
    expect(yAtX(seg, 63)).toBe(depthToY(22, 4));
    expect(yAtX(seg, 75)).toBe(depthToY(22, 5));
    expect(yAtX(seg, 87)).toBe(depthToY(22, 4.5));
    // Central anchor is exact (dMid = gmMid + ktw => KTW * 4.2 px apical of GM).
    expect(yAtX(seg, 25) - yAtX(upper.recSegments[0], 25)).toBeCloseTo(-3 * DEPTH_PX_PER_MM, 1);
    expect(yAtX(seg, 75) - yAtX(upper.recSegments[0], 75)).toBeCloseTo(-2 * DEPTH_PX_PER_MM, 1);

    // Lower left arch: apical direction is +Y.
    chart['33'].recession_buccal = [0, 2, 4];
    chart['33'].keratinized_tissue_width = 3;
    const lower = buildQuadrantDepthLines([33], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    expect(lower.ktwSegments).toHaveLength(1);
    const lowerSeg = lower.ktwSegments[0];
    expect(yAtX(lowerSeg, 13)).toBe(depthToY(33, 4));
    expect(yAtX(lowerSeg, 25)).toBe(depthToY(33, 5));
    expect(yAtX(lowerSeg, 37)).toBe(depthToY(33, 6));
    expect(yAtX(lowerSeg, 37)).toBeGreaterThan(yAtX(lowerSeg, 25));
    expect(yAtX(lowerSeg, 25)).toBeGreaterThan(yAtX(lowerSeg, 13));
    expect(yAtX(lowerSeg, 25) - yAtX(lower.recSegments[0], 25)).toBeCloseTo(3 * DEPTH_PX_PER_MM, 1);
  });

  it('clamps sides to GM when GMside >> GMmid so implied side KTW is 0', () => {
    const chart = createDefaultChartData();
    // gm=[8, 0, 10], ktw=2 => dMid=2
    // Raw formula: 2 + 0.5*(8-0) = 6 < 8 => clamped to 8 (implied KTW=0)
    // Raw formula: 2 + 0.5*(10-0) = 7 < 10 => clamped to 10 (implied KTW=0)
    chart['21'].recession_buccal = [8, 0, 10];
    chart['21'].keratinized_tissue_width = 2;

    const upper = buildQuadrantDepthLines([21], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    expect(upper.ktwSegments).toHaveLength(1);
    const seg = upper.ktwSegments[0];
    const rec = upper.recSegments[0];
    expect(yAtX(seg, 13)).toBe(depthToY(21, 8));
    expect(yAtX(seg, 25)).toBe(depthToY(21, 2));
    expect(yAtX(seg, 37)).toBe(depthToY(21, 10));
    expect(yAtX(seg, 13)).toBe(yAtX(rec, 13));
    expect(yAtX(seg, 37)).toBe(yAtX(rec, 37));
    // Every sampled point stays at or apical to GM (upper arch: y <= gmY).
    seg.forEach((pt) => {
      expect(pt.y).toBeLessThanOrEqual(interpYAtX(rec, pt.x) + 1e-6);
    });
  });

  it('places central anchor on central GM when KTW=0 and never crosses coronal to GM', () => {
    const chart = createDefaultChartData();
    // gm=[-1, 2, 5], ktw=0 => dMid=2 (exact on central GM)
    // d0 = max(-1, 2 + 0.5*(-1 - 2)) = max(-1, 0.5) = 0.5 (apical to GM=-1)
    // d2 = max(5, 2 + 0.5*(5 - 2)) = max(5, 3.5) = 5 (clamped to GM=5)
    chart['21'].recession_buccal = [-1, 2, 5];
    chart['21'].keratinized_tissue_width = 0;

    const upper = buildQuadrantDepthLines([21], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    const seg = upper.ktwSegments[0];
    const rec = upper.recSegments[0];
    expect(yAtX(seg, 13)).toBe(depthToY(21, 0.5));
    expect(yAtX(seg, 25)).toBe(depthToY(21, 2));
    expect(yAtX(seg, 37)).toBe(depthToY(21, 5));
    expect(yAtX(seg, 25)).toBe(yAtX(rec, 25));
    expect(yAtX(seg, 37)).toBe(yAtX(rec, 37));
    seg.forEach((pt) => {
      expect(pt.y).toBeLessThanOrEqual(interpYAtX(rec, pt.x) + 1e-6);
    });
  });

  it('mirrors right-quadrant site order and entire smooth curve across the midline', () => {
    const chart = createDefaultChartData();
    // Asymmetric GM: mesial(0)=1, center(1)=3, distal(2)=5, ktw=2 => dMid=5
    // Side values: gm=1 -> max(1, 5 + 0.5*(1-3)) = 4; gm=5 -> max(5, 5 + 0.5*(5-3)) = 6
    chart['11'].recession_buccal = [1, 3, 5];
    chart['11'].keratinized_tissue_width = 2;
    chart['21'].recession_buccal = [1, 3, 5];
    chart['21'].keratinized_tissue_width = 2;

    const upper = buildQuadrantDepthLines([11, 21], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    expect(upper.ktwSegments).toHaveLength(1);
    const seg = upper.ktwSegments[0];
    // 11 (right): distal -> center -> mesial => d = 6, 5, 4
    expect(yAtX(seg, 13)).toBe(depthToY(11, 6));
    expect(yAtX(seg, 25)).toBe(depthToY(11, 5));
    expect(yAtX(seg, 37)).toBe(depthToY(11, 4));
    // 21 (left): mesial -> center -> distal => d = 4, 5, 6
    expect(yAtX(seg, 63)).toBe(depthToY(21, 4));
    expect(yAtX(seg, 75)).toBe(depthToY(21, 5));
    expect(yAtX(seg, 87)).toBe(depthToY(21, 6));
    // Entire sampled curve is strictly mirrored across midline x = 50.
    const leftPoints = seg.filter((p) => p.x <= 50).map((p) => p.y);
    const rightPoints = seg.filter((p) => p.x >= 50).map((p) => p.y).reverse();
    expect(leftPoints).toEqual(rightPoints);

    // Lower right (43) also mirrors distal -> center -> mesial.
    // gm=[0, 2, 5], ktw=2 => dMid=4; distal(2)=5 -> max(5, 4+1.5)=5.5; mesial(0)=0 -> max(0, 4-1)=3
    chart['43'].recession_buccal = [0, 2, 5];
    chart['43'].keratinized_tissue_width = 2;
    const lowerRight = buildQuadrantDepthLines([43], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    const lrSeg = lowerRight.ktwSegments[0];
    expect(yAtX(lrSeg, 13)).toBe(depthToY(43, 5.5));
    expect(yAtX(lrSeg, 25)).toBe(depthToY(43, 4));
    expect(yAtX(lrSeg, 37)).toBe(depthToY(43, 3));
  });

  it('treats blank GM as 0, keeps negative GM un-clamped, and never lets samples cross coronal to GM', () => {
    const chart = createDefaultChartData();
    // Partial blank GM: mesial=null (->0), center=2, distal=null (->0), ktw=3
    // dMid=5, d0=d2=max(0, 5 + 0.5*(0-2))=4
    chart['21'].recession_buccal = [null, 2, null];
    chart['21'].keratinized_tissue_width = 3;
    // Negative GM: gm=[-4, -2, -1], ktw=2
    // dMid=0 (on CEJ), d0=max(-4, 0-1)=-1 (coronal to CEJ), d2=max(-1, 0+0.5)=0.5
    chart['22'].recession_buccal = [-4, -2, -1];
    chart['22'].keratinized_tissue_width = 2;
    // Stress case: sharp GM peak where clamped side knots could otherwise cause spline overshoot above GM.
    chart['23'].recession_buccal = [0, 9, 0];
    chart['23'].keratinized_tissue_width = 0;

    const upper = buildQuadrantDepthLines([21, 22, 23], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    expect(upper.ktwSegments).toHaveLength(1);
    const seg = upper.ktwSegments[0];
    const rec = upper.recSegments[0];
    const cej22 = Number(svgYToPixelY(22, TOOTH_SVG_SPECS[22].buccal.cejY).toFixed(2));

    expect(yAtX(seg, 13)).toBe(depthToY(21, 4));
    expect(yAtX(seg, 25)).toBe(depthToY(21, 5));
    expect(yAtX(seg, 37)).toBe(depthToY(21, 4));

    expect(yAtX(seg, 63)).toBe(depthToY(22, -1));
    expect(yAtX(seg, 75)).toBe(cej22);
    expect(yAtX(seg, 87)).toBe(depthToY(22, 0.5));
    expect(yAtX(seg, 63)).toBeGreaterThan(cej22);
    expect(yAtX(seg, 87)).toBeLessThan(cej22);

    // Every sample across all 3 teeth must stay at or apical to GM (upper: y <= gmY).
    seg.forEach((pt) => {
      expect(pt.y).toBeLessThanOrEqual(interpYAtX(rec, pt.x) + 1e-6);
    });

    // Same invariant on the lower arch (lower: y >= gmY).
    chart['31'].recession_buccal = [0, 9, 0];
    chart['31'].keratinized_tissue_width = 0;
    chart['32'].recession_buccal = [8, 0, 8];
    chart['32'].keratinized_tissue_width = 1;
    const lower = buildQuadrantDepthLines([31, 32], chart, 'buccal', 0, false, ALL_PERIO_ITEMS);
    lower.ktwSegments[0].forEach((pt) => {
      expect(pt.y).toBeGreaterThanOrEqual(interpYAtX(lower.recSegments[0], pt.x) - 1e-6);
    });
  });

  it('breaks at missing, bridge, removable, and unrecorded teeth and stays buccal-only', () => {
    const chart = createDefaultChartData();
    chart['21'].keratinized_tissue_width = 2;
    chart['22'] = { ...createDefaultToothData(), tooth_type: 'missing', keratinized_tissue_width: 3 };
    chart['23'].keratinized_tissue_width = 2;
    chart['24'] = { ...createDefaultToothData(), tooth_type: 'bridge', keratinized_tissue_width: 3 };
    chart['25'].keratinized_tissue_width = 2;
    chart['26'] = { ...createDefaultToothData(), tooth_type: 'removable', keratinized_tissue_width: 3 };
    chart['27'].keratinized_tissue_width = 2;
    chart['28'].keratinized_tissue_width = null;

    const buccal = buildQuadrantDepthLines(
      [21, 22, 23, 24, 25, 26, 27, 28],
      chart,
      'buccal',
      0,
      false,
      ALL_PERIO_ITEMS,
    );
    expect(buccal.ktwSegments).toHaveLength(4);
    buccal.ktwSegments.forEach((seg) => expect(seg.length).toBeGreaterThanOrEqual(3));

    const lingual = buildQuadrantDepthLines(
      [21, 23, 25, 27],
      chart,
      'lingual',
      0,
      false,
      ALL_PERIO_ITEMS,
    );
    expect(lingual.ktwSegments).toHaveLength(0);
  });
});

describe('PC1 v4 QR codec (KTW/SUP/BOP/PI)', () => {
  it('always emits version 4 even when chart has no KTW/SUP/BOP/PI data', async () => {
    const chart = createDefaultChartData();
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.chartData['16'].keratinized_tissue_width).toBeNull();
    expect(decoded.chartData['16'].suppuration_buccal).toBeNull();
    expect(decoded.chartData['16'].bleeding_buccal).toBeNull();
    expect(decoded.chartData['16'].plaque).toEqual([null, null, null, null]);
    expect(decoded.summary.supExamined).toBe(false);
    expect(decoded.summary.bopExamined).toBe(false);
    expect(decoded.summary.piExamined).toBe(false);
    expect(decoded.summary.ktwRecordedTeeth).toBe(0);
  });

  it('roundtrips KTW (0, 1, 2, 15, null) and SUP (null vs all-false vs positive)', async () => {
    const chart = createDefaultChartData();
    chart['18'] = { ...createDefaultToothData(), tooth_type: 'missing' };
    chart['16'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 0,
      suppuration_buccal: [true, false, true],
      suppuration_lingual: [false, false, false],
    };
    chart['17'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 15,
      suppuration_buccal: [false, false, false],
      suppuration_lingual: [false, false, false],
    };
    chart['26'] = {
      ...createDefaultToothData(),
      tooth_type: 'implant',
      keratinized_tissue_width: 2,
      suppuration_buccal: [false, true, false],
      suppuration_lingual: [true, false, false],
    };
    chart['11'] = {
      ...createDefaultToothData(),
      keratinized_tissue_width: 1,
    };

    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.chartData['18'].keratinized_tissue_width).toBeNull();
    expect(decoded.chartData['18'].suppuration_buccal).toBeNull();
    expect(decoded.chartData['16'].keratinized_tissue_width).toBe(0);
    expect(decoded.chartData['16'].suppuration_buccal).toEqual([true, false, true]);
    expect(decoded.chartData['16'].suppuration_lingual).toEqual([false, false, false]);
    expect(decoded.chartData['17'].keratinized_tissue_width).toBe(15);
    expect(decoded.chartData['17'].suppuration_buccal).toEqual([false, false, false]);
    expect(decoded.chartData['26'].tooth_type).toBe('implant');
    expect(decoded.chartData['26'].keratinized_tissue_width).toBe(2);
    expect(decoded.chartData['26'].suppuration_buccal).toEqual([false, true, false]);
    expect(decoded.chartData['26'].suppuration_lingual).toEqual([true, false, false]);
    expect(decoded.chartData['11'].keratinized_tissue_width).toBe(1);
    expect(decoded.chartData['11'].suppuration_buccal).toBeNull();
    expect(decoded.chartData['12'].keratinized_tissue_width).toBeNull();
    expect(decoded.summary.ktwRecordedTeeth).toBe(4);
    expect(decoded.summary.ktwLt2Teeth).toBe(2);
    expect(decoded.summary.supExamined).toBe(true);
    expect(decoded.summary.supPositiveSites).toBe(4);
  });

  it('compactly encodes full-mouth all-negative SUP distinct from unexamined', async () => {
    const chart = createDefaultChartData();
    for (const fdi of [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT]) {
      chart[String(fdi)].suppuration_buccal = [false, false, false];
      chart[String(fdi)].suppuration_lingual = [false, false, false];
    }
    const encoded = await encodeChartQrPayload({ chartData: chart, includeMeta: false });
    const decoded = await decodeChartQrPayload(encoded.payload);
    expect(decoded.version).toBe(4);
    expect(decoded.chartData['11'].suppuration_buccal).toEqual([false, false, false]);
    expect(decoded.chartData['11'].suppuration_lingual).toEqual([false, false, false]);
    expect(decoded.summary.supExamined).toBe(true);
    expect(decoded.summary.supPositiveSites).toBe(0);
    expect(encoded.qrCharLength).toBeLessThan(80);
  });

  it('still decodes v2 payloads with KTW=null, SUP=null, and legacy BOP/PI false arrays', async () => {
    const bytes: number[] = [2, 0];
    let cur = 0;
    let bits = 0;
    const writeBits = (val: number, width: number) => {
      for (let i = width - 1; i >= 0; i -= 1) {
        cur = (cur << 1) | ((val >>> i) & 1);
        bits += 1;
        if (bits === 8) {
          bytes.push(cur);
          cur = 0;
          bits = 0;
        }
      }
    };
    for (const fdi of [...UPPER_TEETH_LEFT_TO_RIGHT, ...LOWER_TEETH_LEFT_TO_RIGHT]) {
      writeBits(0, 3); // natural
      writeBits(0, 1); // no details
      void isMolar(fdi);
    }
    if (bits > 0) bytes.push(cur << (8 - bits));
    const compressed = deflateSync(new Uint8Array(bytes), { level: 9 });
    const payload = `${QR_PAYLOAD_PREFIX}${Buffer.from(compressed).toString('base64')}`;
    const decoded = await decodeChartQrPayload(payload);
    expect(decoded.version).toBe(2);
    expect(decoded.chartData['16'].keratinized_tissue_width).toBeNull();
    expect(decoded.chartData['16'].suppuration_buccal).toBeNull();
    expect(decoded.chartData['16'].bleeding_buccal).toEqual([false, false, false]);
    expect(decoded.chartData['16'].plaque).toEqual([false, false, false, false]);
  });

  it('rejects future unknown versions with upgrade message', async () => {
    const compressed = deflateSync(new Uint8Array([5, 0]), { level: 9 });
    const payload = `${QR_PAYLOAD_PREFIX}${Buffer.from(compressed).toString('base64')}`;
    await expect(decodeChartQrPayload(payload)).rejects.toThrow('请升级');
  });

  it('auto-reveals ktw/sup via autoRevealDataItems after decoding v4', async () => {
    const chart = createDefaultChartData();
    chart['16'].keratinized_tissue_width = 0;
    expect(autoRevealDataItems(DEFAULT_PERIO_ITEMS, chart)).toContain('ktw');
    expect(autoRevealDataItems(DEFAULT_PERIO_ITEMS, chart)).not.toContain('sup');
  });
});
